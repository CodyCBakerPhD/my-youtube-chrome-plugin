'use strict';
// Small stand-ins for YouTube pages, used by the browser tests so they run
// offline and give the same result every time.
//
// The markup copies what YouTube served on 2026-12-06 (tag names, class names,
// attributes and text formats; the player's tiles on 2026-12-09), cut down to
// the parts the extension reads.
// If YouTube changes its markup, update both this file and CONFIG in
// extension/src/content.js. The daily live check (tests/e2e/live-check.js)
// is what notices such changes.

const fs = require('fs');
const path = require('path');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Like YouTube, escape "<" so JSON inside a <script> can't end it early.
const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

function page(title, body, pageData) {
  const data = pageData ? `<script nonce="x">var ytInitialData = ${js(pageData)};</script>` : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} - YouTube</title></head>
<body>${data}<ytd-app><div id="content"><ytd-page-manager id="page-manager">${body}</ytd-page-manager></div></ytd-app></body></html>`;
}

// --- Search results: ytd-video-renderer (and Shorts lockups) -----------------
// v = { id, title, views: '72K' | null, live: '43 watching', upcoming: 'Scheduled for ...', short: true }

function searchVideo(v) {
  const href = `/watch?v=${v.id}&amp;pp=test`;
  let thumbOverlay = '<ytd-thumbnail-overlay-time-status-renderer overlay-style="DEFAULT"><badge-shape class="ytBadgeShapeHost ytBadgeShapeThumbnailDefault" role="img" aria-label="9 minutes, 15 seconds"><div class="ytBadgeShapeText">9:15</div></badge-shape></ytd-thumbnail-overlay-time-status-renderer>';
  let meta = '';
  let badges = '';
  if (v.live) {
    thumbOverlay = '';
    meta = `<span class="inline-metadata-item style-scope ytd-video-meta-block">${esc(v.live)}</span>`;
    badges = '<ytd-badge-supported-renderer id="badges"><yt-badge-supported-renderer class="ytBadgeSupportedRendererHost"><div class="badge-shape ytBadgeSupportedRendererBadgeShape"><badge-shape class="ytBadgeShapeHost ytBadgeShapeLive ytBadgeShapeModern ytBadgeShapeTypography" role="img" aria-label="LIVE"><div class="ytBadgeShapeText">LIVE</div></badge-shape></div></yt-badge-supported-renderer></ytd-badge-supported-renderer>';
  } else if (v.upcoming) {
    thumbOverlay = '<ytd-thumbnail-overlay-time-status-renderer overlay-style="UPCOMING"><badge-shape class="ytBadgeShapeHost ytBadgeShapeThumbnailDefault"><div class="ytBadgeShapeText">UPCOMING</div></badge-shape></ytd-thumbnail-overlay-time-status-renderer>';
    meta = `<span class="inline-metadata-item style-scope ytd-video-meta-block">${esc(v.upcoming)}</span>`;
  } else {
    if (v.views != null) meta += `<span class="inline-metadata-item style-scope ytd-video-meta-block">${esc(v.views)}</span>`;
    meta += '<span class="inline-metadata-item style-scope ytd-video-meta-block">6d ago</span>';
  }
  return `<ytd-video-renderer class="style-scope ytd-item-section-renderer" lockup="true" is-search="" use-search-ui=""><div id="dismissible">
  <ytd-thumbnail size="large"><a id="thumbnail" class="yt-simple-endpoint inline-block style-scope ytd-thumbnail" href="${href}"><div id="overlays">${thumbOverlay}</div></a></ytd-thumbnail>
  <div class="text-wrapper style-scope ytd-video-renderer"><div id="meta"><div id="title-wrapper"><h3 class="title-and-badge style-scope ytd-video-renderer">
    <a class="yt-simple-endpoint style-scope ytd-video-renderer" id="video-title" title="${esc(v.title)}" href="${href}"><yt-formatted-string>${esc(v.title)}</yt-formatted-string></a></h3></div>
    <ytd-video-meta-block><div id="metadata"><div id="metadata-line"><div id="separator" hidden="">•</div>${meta}</div></div></ytd-video-meta-block></div>
  ${badges}</div></div></ytd-video-renderer>`;
}

function shortsLockup(v) {
  return `<ytm-shorts-lockup-view-model-v2 class="shortsLockupViewModelHost"><ytm-shorts-lockup-view-model class="shortsLockupViewModelHost">
  <a href="/shorts/${v.id}" class="shortsLockupViewModelHostEndpoint reel-item-endpoint"><yt-thumbnail-view-model class="ytThumbnailViewModelHost"></yt-thumbnail-view-model></a>
  <div class="shortsLockupViewModelHostOutsideMetadata"><div><h3 class="shortsLockupViewModelHostMetadataTitle shortsLockupViewModelHostOutsideMetadataTitle">
    <a href="/shorts/${v.id}" class="shortsLockupViewModelHostEndpoint shortsLockupViewModelHostOutsideMetadataEndpoint" title="${esc(v.title)}"><span class="ytAttributedStringHost" role="text">${esc(v.title)}</span></a></h3>
    <div class="shortsLockupViewModelHostOutsideMetadataSubhead shortsLockupViewModelHostMetadataSubhead"><span class="ytAttributedStringHost" role="text">${esc(v.views)}</span></div></div></div>
</ytm-shorts-lockup-view-model></ytm-shorts-lockup-view-model-v2>`;
}

function searchItems(videos) {
  const normal = videos.filter((v) => !v.short).map(searchVideo).join('\n');
  const shorts = videos.filter((v) => v.short).map(shortsLockup).join('\n');
  const shelf = shorts ? `<grid-shelf-view-model><div class="ytGridShelfViewModelGridShelfRow">${shorts}</div></grid-shelf-view-model>` : '';
  return normal + shelf;
}

function searchPage(query, videos) {
  return page(query, `<ytd-search role="main"><ytd-two-column-search-results-renderer><div id="primary"><ytd-section-list-renderer><div id="contents">
<ytd-item-section-renderer><div id="contents">${searchItems(videos)}</div></ytd-item-section-renderer>
</div></ytd-section-list-renderer></div></ytd-two-column-search-results-renderer></ytd-search>`);
}

// --- Lockups: watch sidebar and home grid (yt-lockup-view-model) --------------
// v = { id, title, views: ['15 million views', '15M'] | null, live: '1.2K watching', upcoming: true }

function lockup(v, extraClass = 'ytd-item-section-renderer') {
  let badge = '<badge-shape class="ytBadgeShapeHost ytBadgeShapeThumbnailDefault ytBadgeShapeThumbnailBadge" role="img" aria-label="19 minutes, 22 seconds"><div class="ytBadgeShapeText">19:22</div></badge-shape>';
  const row = [];
  if (v.live) {
    badge = '<badge-shape class="ytBadgeShapeHost ytBadgeShapeThumbnailLive ytBadgeShapeThumbnailBadge" role="img" aria-label="LIVE"><div class="ytBadgeShapeText">LIVE</div></badge-shape>';
    row.push(`<span class="ytAttributedStringHost ytContentMetadataViewModelMetadataText" dir="auto" role="text">${esc(v.live)}</span>`);
  } else if (v.upcoming) {
    badge = '<badge-shape class="ytBadgeShapeHost ytBadgeShapeThumbnailDefault ytBadgeShapeThumbnailBadge"><div class="ytBadgeShapeText">Upcoming</div></badge-shape>';
    row.push('<span class="ytAttributedStringHost ytContentMetadataViewModelMetadataText" dir="auto" aria-label="102 waiting" role="text">102 waiting</span>');
    row.push('<span class="ytAttributedStringHost ytContentMetadataViewModelMetadataText ytContentMetadataViewModelMetadataTextLastPart" dir="auto" role="text">Scheduled for 12/7/26, 12:30 PM</span>');
  } else {
    if (v.views) row.push(`<span class="ytAttributedStringHost ytContentMetadataViewModelMetadataText" dir="auto" aria-label="${esc(v.views[0])}" role="text">${esc(v.views[1])}</span>`);
    row.push('<span class="ytAttributedStringHost ytContentMetadataViewModelMetadataText ytContentMetadataViewModelMetadataTextLastPart" dir="auto" aria-label="3 months ago" role="text">3mo ago</span>');
  }
  return `<yt-lockup-view-model class="${extraClass} lockup ytLockupViewModelWrapper"><div class="ytLockupViewModelHost ytLockupViewModelHorizontal content-id-${v.id} ytLockupViewModelCompact">
  <a href="/watch?v=${v.id}" rel="nofollow" class="ytLockupViewModelContentImage"><yt-thumbnail-view-model class="ytThumbnailViewModelHost"><yt-thumbnail-bottom-overlay-view-model><yt-thumbnail-badge-view-model class="ytThumbnailBadgeViewModelHost">${badge}</yt-thumbnail-badge-view-model></yt-thumbnail-bottom-overlay-view-model></yt-thumbnail-view-model></a>
  <div class="ytLockupViewModelMetadata"><yt-lockup-metadata-view-model class="ytLockupMetadataViewModelHost"><div class="ytLockupMetadataViewModelTextContainer">
    <h3 class="ytLockupMetadataViewModelHeadingReset" title="${esc(v.title)}"><a href="/watch?v=${v.id}" rel="nofollow" class="ytLockupMetadataViewModelTitle"><span class="ytAttributedStringHost" role="text">${esc(v.title)}</span></a></h3>
    <div class="ytLockupMetadataViewModelMetadata"><yt-content-metadata-view-model class="ytContentMetadataViewModelHost">
      <div class="ytContentMetadataViewModelMetadataRow" role="group"><span class="ytAttributedStringHost ytContentMetadataViewModelMetadataText ytContentMetadataViewModelMetadataTextLastPart" role="text">Some Channel</span></div>
      <div class="ytContentMetadataViewModelMetadataRow" role="group">${row.join('<span class="ytContentMetadataViewModelDelimiter"> • </span>')}</div>
    </yt-content-metadata-view-model></div></div></yt-lockup-metadata-view-model></div>
</div></yt-lockup-view-model>`;
}

// --- Player tiles: end screen and fullscreen "more videos" grid ----------------
// The player draws its own suggestions, outside YouTube's page components. Each
// tile is one <a>. The current layout is copied from the live player on
// 2026-12-09; the older one from the template in the same player's endscreen.js.
// v = { id, title, views: '76' | null, age: '1d ago' | null, live: true, list: true, mix: true }

const tileMeta = (parts) => parts.filter(Boolean).join(' • ');
const tileHref = (v) => `https://www.youtube.com/watch?v=${v.id}${v.list || v.mix ? '&amp;list=PLtestlist' : ''}`;
const tileAttrs = (v) => `aria-label="${esc(v.title)} 4 minutes, 27 seconds" href="${tileHref(v)}" data-is-live="${!!v.live}" data-is-list="${!!(v.list || v.mix)}" data-is-mix="${!!v.mix}"`;

function playerTile(v) {
  const meta = tileMeta([v.views, v.age === undefined ? '3mo ago' : v.age]);
  return `<a class="ytp-modern-videowall-still ytp-suggestion-set" target="" ${tileAttrs(v)}><div class="ytp-modern-videowall-still-image" style="background-image: url(&quot;https://i1.ytimg.com/vi/${v.id}/hqdefault.jpg&quot;);"><span class="ytp-modern-videowall-still-info-duration">4:27</span></div><span class="ytp-modern-videowall-still-info" aria-hidden="true"><span class="ytp-modern-videowall-still-info-bg"><span class="ytp-modern-videowall-still-info-content" style="will-change: opacity;"><span class="ytp-modern-videowall-still-info-title">${esc(v.title)}</span><span class="ytp-modern-videowall-still-info-author">Some Channel</span><span class="ytp-modern-videowall-still-view-count-and-date-info">${esc(meta)}</span><span class="ytp-modern-videowall-still-info-live">Live</span></span></span></span><span class="ytp-modern-videowall-still-listlabel-regular ytp-modern-videowall-still-listlabel" aria-hidden="true"><span class="ytp-modern-videowall-still-listlabel-icon"></span>Playlist<span class="ytp-modern-videowall-still-listlabel-length"> (<span></span>)</span></span><span class="ytp-modern-videowall-still-listlabel-mix ytp-modern-videowall-still-listlabel" aria-hidden="true"><span class="ytp-modern-videowall-still-listlabel-mix-icon"></span>Mix<span class="ytp-modern-videowall-still-listlabel-length"> (50+)</span></span></a>`;
}

// Older layout: the channel and the count share one element, and the player
// places each tile itself (position: absolute, set here as it is in its stylesheet).
function oldPlayerTile(v, i = 0) {
  const meta = tileMeta([v.channel === undefined ? 'Some Channel' : v.channel, v.views]);
  return `<a class="ytp-videowall-still ytp-suggestion-set ytp-videowall-still-round-medium" target="" ${tileAttrs(v)} style="position: absolute; left: ${(i % 2) * 386}px; top: ${Math.floor(i / 2) * 218}px; width: 382px; height: 214px;"><div class="ytp-videowall-still-image" style="background-image: url(&quot;https://i1.ytimg.com/vi/${v.id}/mqdefault.jpg&quot;);"></div><span class="ytp-videowall-still-info" aria-hidden="true"><span class="ytp-videowall-still-info-bg"><span class="ytp-videowall-still-info-content"><span class="ytp-videowall-still-info-title">${esc(v.title)}</span><span class="ytp-videowall-still-info-author">${esc(meta)}</span><span class="ytp-videowall-still-info-live">Live</span><span class="ytp-videowall-still-info-duration">4:27</span></span></span></span><span class="ytp-videowall-still-listlabel-regular ytp-videowall-still-listlabel" aria-hidden="true"><span class="ytp-videowall-still-listlabel-icon"></span>Playlist<span class="ytp-videowall-still-listlabel-length"> (<span></span>)</span></span><span class="ytp-videowall-still-listlabel-mix ytp-videowall-still-listlabel" aria-hidden="true"><span class="ytp-videowall-still-listlabel-mix-icon"></span>Mix<span class="ytp-videowall-still-listlabel-length"> (50+)</span></span></a>`;
}

// player = { endScreen: [v], fullscreenGrid: [v], oldEndScreen: [v] }
function player({ endScreen, fullscreenGrid, oldEndScreen } = {}) {
  let inner = '';
  if (endScreen) {
    inner += `<div class="html5-endscreen ytp-player-content videowall-endscreen modern-videowall-endscreen ytp-modern-endscreen-limit-rows-1 ytp-show-tiles"><div class="ytp-modern-endscreen-content" aria-live="polite" aria-busy="false">${endScreen.map(playerTile).join('')}</div></div>`;
  }
  if (oldEndScreen) {
    inner += `<div class="html5-endscreen ytp-player-content videowall-endscreen ytp-endscreen-paginate ytp-show-tiles"><button class="ytp-button ytp-endscreen-previous" aria-label="Previous"></button><div class="ytp-endscreen-content" aria-live="polite" aria-busy="false" style="position: relative; width: 772px; height: 436px;">${oldEndScreen.map(oldPlayerTile).join('')}</div><button class="ytp-button ytp-endscreen-next" aria-label="Next"></button></div>`;
  }
  if (fullscreenGrid) {
    inner += `<div class="ytp-fullscreen-grid"><div class="ytp-fullscreen-grid-hover-overlay"></div><div class="ytp-fullscreen-grid-buttons-container"></div><div class="ytp-fullscreen-grid-main-content"><div class="ytp-fullscreen-grid-stills-container">${fullscreenGrid.map(playerTile).join('')}</div></div></div>`;
  }
  return `<ytd-player id="ytd-player" class="style-scope ytd-watch-flexy"><div id="container" class="style-scope ytd-player"><div id="movie_player" class="html5-video-player ytp-delhi-modern ytp-grid-scrollable ended-mode">${inner}</div></div></ytd-player>`;
}

// pageData: the page's ytInitialData, if any (see watchPageData).
function watchPage(videoId, sidebar, playerTiles, pageData) {
  return page(`Video ${videoId}`, `<ytd-watch-flexy video-id="${videoId}"><div id="columns"><div id="primary"><div id="player">${player(playerTiles)}</div></div>
<div id="secondary"><div id="related"><ytd-watch-next-secondary-results-renderer><div id="items"><ytd-item-section-renderer><div id="contents">
${sidebar.map((v) => lockup(v)).join('\n')}
</div></ytd-item-section-renderer></div></ytd-watch-next-secondary-results-renderer></div></div></div></ytd-watch-flexy>`, pageData);
}

// YouTube's own data for a watch page's sidebar (window.ytInitialData), in the
// shape served on 2026-12-24, cut down to the text. The extension reads the
// page, not this; the daily live check uses it to tell which videos have a
// view count. `sidebar` takes the same videos as lockup().
function watchPageData(sidebar) {
  const part = (content, accessibilityLabel) => ({ text: { content }, accessibilityLabel });
  const results = sidebar.map((v) => {
    const row = [];
    if (v.live) row.push(part(v.live, v.live));
    else {
      if (v.views) row.push(part(v.views[1], v.views[0]));
      row.push(part('3mo ago', '3 months ago'));
    }
    return {
      lockupViewModel: {
        metadata: { lockupMetadataViewModel: {
          title: { content: v.title },
          metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Some Channel' } }] }, { metadataParts: row }], delimiter: ' ' } },
        } },
        contentId: v.id,
        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      },
    };
  });
  return { contents: { twoColumnWatchNextResults: { secondaryResults: { secondaryResults: { results } } } } };
}

function homePage(videos) {
  const items = videos.map((v) => `<ytd-rich-item-renderer class="style-scope ytd-rich-grid-renderer"><div id="content">${lockup(v, 'ytd-rich-item-renderer')}</div></ytd-rich-item-renderer>`).join('\n');
  return page('Home', `<ytd-browse page-subtype="home" role="main"><ytd-two-column-browse-results-renderer><div id="primary"><ytd-rich-grid-renderer><div id="contents">${items}</div></ytd-rich-grid-renderer></div></ytd-two-column-browse-results-renderer></ytd-browse>`);
}

// --- What the extension's AI lookup fetches: /watch?v=ID ---------------------
// Built from a real, trimmed watch page (tests/fixtures/unlabeled-plain.json).
// A labeled page uses a real labeled fixture (tests/fixtures/labeled-*.json) when
// there is one, and otherwise adds the title badge in the shape reported for
// YouTube's AI label (see tests/ai-detect.test.js).

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const readFixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
const realLabeled = fs.readdirSync(FIXTURES).filter((f) => /^labeled-.*\.json$/.test(f)).sort();

function lookupData(labeled) {
  if (labeled && realLabeled.length) {
    const f = readFixture(realLabeled[0]);
    return { data: f.ytInitialData || null, player: f.ytInitialPlayerResponse || null };
  }
  const data = readFixture('unlabeled-plain.json').ytInitialData;
  if (labeled) {
    const primary = data.contents.twoColumnWatchNextResults.results.results.contents.find((c) => c.videoPrimaryInfoRenderer);
    primary.videoPrimaryInfoRenderer.badges = [{
      metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_SIMPLE', label: 'AI', accessibilityData: { label: 'Content was made with AI' } },
    }];
  }
  return { data, player: { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'x' } } };
}

function lookupPage(labeled) {
  const { data, player } = lookupData(labeled);
  return `<!DOCTYPE html><html lang="en"><head><title>watch</title></head><body>
<script nonce="x">var ytInitialPlayerResponse = ${js(player)};var meta = document.createElement('meta');</script>
<script nonce="x">var ytInitialData = ${js(data)};</script></body></html>`;
}

module.exports = { searchPage, watchPage, watchPageData, homePage, lookupPage, searchItems, searchVideo, lockup, playerTile, usesRealLabeledFixture: realLabeled.length > 0 };
