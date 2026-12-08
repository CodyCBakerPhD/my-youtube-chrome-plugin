'use strict';
// Helpers for real watch-page data: pull it out of a page's HTML and trim it
// to a size that can live in tests/fixtures.

const { extractInitialJson } = require('../../extension/src/ai-detect.js');

// Anything that may be (part of) YouTube's AI disclosure. Kept even when it
// sits in a part of the page that is otherwise dropped.
const MAYBE_LABEL = /howThisWasMade|15447836|made with ai|altered or synthetic|altered or fully generated|"label":"AI"/i;

const DROP_DATA = ['responseContext', 'topbar', 'frameworkUpdates', 'playerOverlays', 'onResponseReceivedEndpoints', 'pageVisualEffects', 'trackingParams'];
const DROP_PLAYER = ['responseContext', 'streamingData', 'playbackTracking', 'storyboards', 'captions', 'heartbeatParams', 'adPlacements', 'playerAds', 'attestation', 'frameworkUpdates', 'playerConfig', 'trackingParams', 'annotations', 'endscreen', 'adSlots', 'adBreakHeartbeatParams', 'paidContentOverlay'];

function fromHtml(html) {
  return {
    ytInitialData: extractInitialJson(html, 'ytInitialData'),
    ytInitialPlayerResponse: extractInitialJson(html, 'ytInitialPlayerResponse'),
  };
}

// Opaque tracking blobs: large, change on every load, never part of a label.
const NOISE = new Set(['trackingParams', 'clickTrackingParams', 'loggingDirectives', 'serializedShareEntity']);

function stripNoise(v) {
  if (Array.isArray(v)) return v.map(stripNoise);
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!NOISE.has(k)) out[k] = stripNoise(x);
  return out;
}

function videoIdOf({ ytInitialData: data, ytInitialPlayerResponse: player }) {
  const fromPlayer = player && player.videoDetails && player.videoDetails.videoId;
  const fromData = data && data.currentVideoEndpoint && data.currentVideoEndpoint.watchEndpoint && data.currentVideoEndpoint.watchEndpoint.videoId;
  return fromPlayer || fromData || null;
}

function dropKeys(obj, keys) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (keys.includes(k) && !MAYBE_LABEL.test(JSON.stringify(v))) continue;
    out[k] = v;
  }
  return out;
}

/** Drop the big parts that have nothing to do with the video's own labels. */
function trim({ ytInitialData: data, ytInitialPlayerResponse: player }) {
  const out = {};
  if (data) {
    const d = dropKeys(data, DROP_DATA);
    const two = d.contents && d.contents.twoColumnWatchNextResults;
    if (two) {
      const keep = {};
      if (two.results) {
        keep.results = JSON.parse(JSON.stringify(two.results));
        const list = keep.results.results && keep.results.results.contents;
        if (Array.isArray(list)) {
          // Comments and the like.
          keep.results.results.contents = list.filter((c) => !c.itemSectionRenderer || MAYBE_LABEL.test(JSON.stringify(c)));
        }
      }
      // Recommendations are not part of this video's data.
      for (const [k, v] of Object.entries(two)) {
        if (k !== 'results' && MAYBE_LABEL.test(JSON.stringify(v))) keep[k] = v;
      }
      d.contents = Object.assign({}, d.contents, { twoColumnWatchNextResults: keep });
    }
    if (Array.isArray(d.engagementPanels)) {
      d.engagementPanels = d.engagementPanels.filter((p) => {
        const id = p && p.engagementPanelSectionListRenderer && p.engagementPanelSectionListRenderer.panelIdentifier;
        return id === 'engagement-panel-structured-description' || MAYBE_LABEL.test(JSON.stringify(p));
      });
    }
    out.ytInitialData = stripNoise(d);
  }
  if (player) out.ytInitialPlayerResponse = stripNoise(dropKeys(player, DROP_PLAYER));
  return out;
}

module.exports = { fromHtml, trim, videoIdOf, MAYBE_LABEL };
