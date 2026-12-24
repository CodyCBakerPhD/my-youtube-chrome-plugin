#!/usr/bin/env node
'use strict';
// Daily check against live YouTube, with the real extension loaded in Chromium.
// It answers one question: does the extension still work on today's YouTube?
//
//   node tests/e2e/live-check.js [output-dir]     (default: live-check-output/)
//
// Checks:
//   search   A search results page: the extension finds the videos, reads view
//            counts that agree with YouTube's own page data, and hides them.
//   sidebar  The same on a watch page's sidebar (yt-lockup-view-model).
//   endscreen  The same on the suggestion tiles the player draws (end screen,
//            fullscreen grid), when the player has drawn them without playing.
//   ai-data  The watch-page data the AI filter reads is still there, an ordinary
//            video is not flagged, and every video in known-ai-videos.json is.
//
// A view count is expected only on videos that have one: movies, live streams
// and premieres show none, and YouTube's own page data says which those are.
//
// Each check ends as pass, broken (the extension or YouTube's markup/data no
// longer match), blocked (YouTube refused or challenged this machine, so the
// check could not run) or skipped.
//
// Exit code: 0 passed, 1 broken, 2 blocked (search could not be checked), 3 a check crashed.
// Writes result.json, summary.md and screenshots to the output directory.

const fs = require('fs');
const path = require('path');
const H = require('./harness');
const { findAllKeys, detectAiLabel } = require('../../extension/src/ai-detect.js');
const { fromHtml, trim } = require('../tools/watch-data');

const OUT = path.resolve(process.argv[2] || 'live-check-output');
const ORIGIN = 'https://www.youtube.com';
const QUERIES = ['how to bake bread', 'beginner guitar lesson', 'space documentary', 'easy chicken recipe', 'woodworking for beginners'];
const CONTROL_VIDEO = 'jNQXAC9IVRw'; // "Me at the zoo", the first YouTube video: not AI-labeled.
const KNOWN_AI = (require('./known-ai-videos.json').videos || []).filter((v) => /^[\w-]{11}$/.test(v));
const HUGE = 1e15; // threshold that every real view count is below
// Views filter everywhere with that threshold, debug on so nothing disappears
// while it is measured; AI lookups off (checked separately).
const SETTINGS = { views: { enabled: true, threshold: HUGE, sidebar: true, home: true, search: true }, ai: { enabled: false }, debug: true };
const PLAYER = '.html5-video-player';
const SEARCH_ATTEMPTS = 3;

// Pass marks. Lists also hold playlists, mixes and channels, which the
// extension skips on purpose, so coverage is never 100%.
const MIN_LINKED = 5; // fewer video links than this: the page did not render results
const MIN_COVERAGE = 0.6; // share of the videos on the page that the extension handled
const MIN_PARSED = 0.6; // share of handled videos with a view count whose count it read
const MAX_MISREAD = 0.2; // share of read counts that disagree with YouTube's data

const checks = [];
function record(name, status, summary, details = {}) {
  checks.push({ name, status, summary, details });
  console.log(`[${status.toUpperCase()}] ${name}: ${summary}`);
  console.log(`  details: ${JSON.stringify(details)}`);
}

async function load(page, url) {
  let response;
  try {
    response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch (e) {
    return { blocked: `the page did not load (${e.message.split('\n')[0]})` };
  }
  const final = new URL(page.url());
  if (final.hostname !== 'www.youtube.com') return { blocked: `YouTube redirected to ${final.hostname}${final.pathname}` };
  const status = response ? response.status() : 0;
  if (status === 429 || status >= 500) return { blocked: `HTTP ${status}` };
  if (status >= 400) return { blocked: `HTTP ${status}` };
  return {};
}

/** Video IDs linked inside `root` (and anywhere on the page), as YouTube rendered them. */
function linkedVideos(page, root) {
  return page.evaluate((root) => {
    const ids = (scope) => {
      const s = new Set();
      if (!scope) return s;
      for (const a of scope.querySelectorAll('a[href*="/watch?v="], a[href^="/shorts/"]')) {
        const h = a.getAttribute('href');
        const m = h.match(/[?&]v=([\w-]{11})/) || h.match(/^\/shorts\/([\w-]{11})/);
        if (m) s.add(m[1]);
      }
      return s;
    };
    const r = document.querySelector(root);
    return { rootFound: !!r, linked: [...ids(r)], onPage: ids(document.querySelector('ytd-app') || document.body).size };
  }, root);
}

/**
 * Exact view counts from YouTube's own data on the search page.
 * Returns { counts: { videoId: count }, found: what the data held }.
 */
function exactCounts(page) {
  return page.evaluate(() => {
    const counts = {};
    const found = { pageData: !!window.ytInitialData, videoRenderer: 0, lockupViewModel: 0, withExactCount: 0 };
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 40) return;
      if (Array.isArray(o)) return o.forEach((x) => walk(x, depth + 1));
      if (o.lockupViewModel) found.lockupViewModel++;
      if (o.videoRenderer && o.videoRenderer.videoId) {
        found.videoRenderer++;
        const v = o.videoRenderer;
        const t = (v.viewCountText ? v.viewCountText.simpleText || (v.viewCountText.runs || []).map((r) => r.text).join('') : '').trim();
        if (/^no views$/i.test(t)) counts[v.videoId] = 0;
        else if (/views?$/i.test(t) && /\d/.test(t)) counts[v.videoId] = Number(t.replace(/\D/g, ''));
      }
      for (const k of Object.keys(o)) walk(o[k], depth + 1);
    };
    walk(window.ytInitialData, 0);
    found.withExactCount = Object.keys(counts).length;
    return { counts, found };
  });
}

/**
 * Which videos have a view count, going by YouTube's own page data:
 * { videoId: true | false }. Movies ("Animation 2016, Free with ads"), live
 * streams ("8.3K watching") and upcoming premieres have none, so the extension
 * has nothing to read on them. Videos the data does not list are left out.
 */
function viewCountsInData(page) {
  return page.evaluate(() => {
    // "479 thousand views", "1,234 views", "2.4M views", "No views"
    const VIEWS = /^(?:no views|[\d.,]+\s*(?:[kmb]|thousand|million|billion)?\s*views?)$/i;
    const out = {};
    const hasCount = (o, depth) => {
      if (typeof o === 'string') return VIEWS.test(o.trim());
      if (!o || typeof o !== 'object' || depth > 30) return false;
      if (Array.isArray(o.runs) && VIEWS.test(o.runs.map((r) => r.text).join('').trim())) return true;
      return Object.values(o).some((v) => hasCount(v, depth + 1));
    };
    // One entry per video: videoRenderer, lockupViewModel, endScreenVideoRenderer, ...
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 40) return;
      for (const [key, v] of Object.entries(o)) {
        const id = v && /(Renderer|ViewModel)$/.test(key) && (v.videoId || v.contentId);
        if (typeof id === 'string' && /^[\w-]{11}$/.test(id)) out[id] = out[id] || hasCount(v, 0);
        walk(v, depth + 1);
      }
    };
    walk(window.ytInitialData, 0);
    return out;
  });
}

/**
 * One list (search results, sidebar or player tiles): coverage, count reading, hiding.
 * `only` limits the list to these video IDs (the player also links to other things).
 */
async function checkList(env, page, { name, root, compare, only }) {
  const details = {};
  const look = async () => {
    const s = await linkedVideos(page, root);
    if (only) s.linked = s.linked.filter((id) => only.includes(id));
    return s;
  };
  let seen;
  const end = Date.now() + 30000;
  do {
    seen = await look();
    if (seen.linked.length >= MIN_LINKED) break;
    await H.sleep(1000);
  } while (Date.now() < end);
  details.videosOnPage = seen.linked.length;

  if (!seen.rootFound && seen.onPage >= MIN_LINKED) {
    return ['broken', `the page shows ${seen.onPage} videos but "${root}" is not on it (CONFIG.contexts root in content.js)`, details];
  }
  if (seen.linked.length < MIN_LINKED) {
    return ['blocked', `YouTube rendered only ${seen.linked.length} video links, so there was nothing to check`, details];
  }

  // YouTube keeps adding results for a while: wait until the list stops growing,
  // then give the extension's debounced scan time to run.
  let stableSince = Date.now();
  while (Date.now() - stableSince < 2500 && Date.now() < end + 15000) {
    await H.sleep(500);
    const now = await look();
    if (now.linked.length !== seen.linked.length) stableSince = Date.now();
    seen = now;
  }
  await H.sleep(1000);
  details.videosOnPage = seen.linked.length;
  const items = await H.markedItems(page, root);
  const marked = new Set(items.map((i) => i.id));
  const covered = seen.linked.filter((id) => marked.has(id));
  const isRead = (i) => /^[\d,]+ views < /.test(i.reason);
  const read = items.filter(isRead);
  // Videos without a view count (movies, live streams, premieres) are not
  // failures to read one. YouTube's page data says which those are; a video it
  // does not list is expected to have a count. If the data shows no view count
  // at all, it has changed shape and every video is expected to have one.
  const inData = await viewCountsInData(page);
  const dataHasCounts = Object.values(inData).some(Boolean);
  const noCount = dataHasCounts ? items.filter((i) => inData[i.id] === false) : [];
  const expected = items.filter((i) => !noCount.includes(i));
  const notRead = expected.filter((i) => !isRead(i));
  const readExpected = expected.length - notRead.length;
  const describe = (i) => `${i.id}: ${i.text}`;
  details.handled = covered.length;
  details.withViewCount = expected.length;
  details.countsRead = readExpected;
  details.coverage = +(covered.length / seen.linked.length).toFixed(2);
  details.parsed = expected.length ? +(readExpected / expected.length).toFixed(2) : null;
  details.missed = seen.linked.filter((id) => !marked.has(id)).slice(0, 10);
  details.notRead = notRead.slice(0, 10).map(describe);
  details.withoutViewCount = noCount.slice(0, 10).map(describe);
  if (!dataHasCounts) details.note = "YouTube's page data showed no view counts, so a count was expected on every video (viewCountsInData in live-check.js)";

  const problems = [];
  if (details.coverage < MIN_COVERAGE) {
    problems.push(`handled only ${covered.length} of ${seen.linked.length} videos (CONFIG.items / CONFIG.videoLink in content.js)`);
  }
  if (expected.length && details.parsed < MIN_PARSED) {
    const others = noCount.length ? `, not counting ${noCount.length} that have none` : '';
    problems.push(`read a view count for only ${readExpected} of ${expected.length} videos${others}, e.g. not on "${describe(notRead[0])}" (CONFIG.metadataText / CONFIG.joinedMetadata, or the parser in viewcount.js)`);
  }

  if (compare) {
    const { counts: exact, found } = await exactCounts(page);
    details.youTubeData = found;
    const misread = [];
    let compared = 0;
    for (const i of read) {
      if (!(i.id in exact)) continue;
      compared++;
      const got = Number(i.reason.split(' ')[0].replace(/,/g, ''));
      const want = exact[i.id];
      // YouTube rounds down for display ("72K" for 72,999), so allow up to 15% low.
      const ok = want === 0 ? got === 0 : got / want >= 0.85 && got / want <= 1.02;
      if (!ok) misread.push(`${i.id}: read ${got.toLocaleString('en-US')}, YouTube says ${want.toLocaleString('en-US')}`);
    }
    details.comparedWithYouTubeData = compared;
    details.misreadCount = misread.length;
    details.misread = misread.slice(0, 10);
    if (compared && misread.length / compared > MAX_MISREAD) {
      problems.push(`${misread.length} of ${compared} view counts disagree with YouTube's own data, e.g. ${misread[0]}`);
    }
  }

  // Hiding: with debug off, every video whose count was read must disappear.
  await H.setSettings(env, { debug: false });
  await H.sleep(1500);
  const after = await H.markedItems(page, root);
  const shouldHide = new Set(read.map((i) => i.id));
  const stillShown = after.filter((i) => shouldHide.has(i.id) && i.display !== 'none').map((i) => i.id);
  details.notHidden = stillShown.slice(0, 10);
  if (stillShown.length) problems.push(`${stillShown.length} videos below the threshold were not hidden (content.css / CONFIG.hideWrapper)`);
  await H.setSettings(env, { debug: true });

  if (problems.length) return ['broken', problems.join('; '), details];
  let comparison = '';
  if (compare && details.comparedWithYouTubeData) {
    comparison = `, ${details.comparedWithYouTubeData - details.misreadCount}/${details.comparedWithYouTubeData} match YouTube's data`;
  } else if (compare) {
    // Not a failure: the extension reads the page, not this data. But say so.
    comparison = `, counts not compared (YouTube's page data had ${details.youTubeData.withExactCount} exact counts${details.youTubeData.pageData ? '' : ', no ytInitialData'})`;
  }
  const counts = expected.length ? `read ${readExpected}/${expected.length} view counts` : 'none of them has a view count to read';
  const others = noCount.length && expected.length ? ` (${noCount.length} more ${noCount.length === 1 ? 'has' : 'have'} none)` : '';
  return ['pass', `handled ${covered.length}/${seen.linked.length} videos, ${counts}${others}${comparison}, hiding works`, details];
}

async function checkSearch(env, page) {
  const start = new Date().getUTCDate();
  let last = null;
  for (let attempt = 0; attempt < SEARCH_ATTEMPTS; attempt++) {
    if (attempt) await H.sleep(60000);
    const q = QUERIES[(start + attempt) % QUERIES.length];
    const loaded = await load(page, `${ORIGIN}/results?search_query=${encodeURIComponent(q)}`);
    if (loaded.blocked) {
      last = ['blocked', loaded.blocked, { query: q }];
    } else {
      const [status, summary, details] = await checkList(env, page, { name: 'search', root: 'ytd-search', compare: true });
      last = [status, summary, Object.assign({ query: q }, details)];
      await page.screenshot({ path: path.join(OUT, 'search.png') }).catch(() => {});
      if (status !== 'blocked') break;
    }
    console.log(`search attempt ${attempt + 1}: ${last[1]}`);
  }
  record('search', ...last);
}

/** Returns true if the watch page loaded (the end-screen check then uses the same page). */
async function checkSidebar(env, page) {
  const loaded = await load(page, `${ORIGIN}/watch?v=${CONTROL_VIDEO}`);
  if (loaded.blocked) {
    record('sidebar', 'skipped', `watch page blocked: ${loaded.blocked}`);
    return false;
  }
  const [status, summary, details] = await checkList(env, page, { name: 'sidebar', root: 'ytd-watch-next-secondary-results-renderer', compare: false });
  await page.screenshot({ path: path.join(OUT, 'sidebar.png') }).catch(() => {});
  record('sidebar', status === 'blocked' ? 'skipped' : status, summary, details);
  return true;
}

/** The videos YouTube's page data gives the player for its end screen. */
function endScreenVideos(page) {
  return page.evaluate(() => {
    const overlay = ((window.ytInitialData || {}).playerOverlays || {}).playerOverlayRenderer || {};
    const results = ((overlay.endScreen || {}).watchNextEndScreenRenderer || {}).results || [];
    return results.map((r) => r.endScreenVideoRenderer && r.endScreenVideoRenderer.videoId).filter(Boolean);
  });
}

/**
 * The suggestion tiles inside the player. The end screen itself appears only
 * when a video ends, and this check cannot play one. But the current player
 * draws the same tiles for its fullscreen grid as soon as the page loads; when
 * it has, they are checked like any other list. Which videos to expect comes
 * from YouTube's page data, so renamed tiles show up as "not handled".
 */
async function checkEndscreen(env, page, watchLoaded) {
  if (!watchLoaded) return record('endscreen', 'skipped', 'the watch page did not load');
  const ids = await endScreenVideos(page);
  if (ids.length < MIN_LINKED) return record('endscreen', 'skipped', `YouTube's page data lists ${ids.length} end-screen videos`, { endScreenVideos: ids.length });
  const drawn = (await linkedVideos(page, PLAYER)).linked.filter((id) => ids.includes(id));
  if (drawn.length < MIN_LINKED) {
    return record('endscreen', 'skipped', `the player has drawn ${drawn.length} of its ${ids.length} suggestion tiles; it draws the rest when a video ends, which this check cannot reach`, { endScreenVideos: ids.length });
  }
  const [status, summary, details] = await checkList(env, page, { name: 'endscreen', root: PLAYER, compare: false, only: ids });
  record('endscreen', status === 'blocked' ? 'skipped' : status, summary, details);
}

/** Fetch a watch page the way the extension does (same origin, no redirects). */
async function fetchWatch(page, id) {
  const r = await page.evaluate(async (url) => {
    try {
      const res = await fetch(url, { credentials: 'same-origin', redirect: 'manual' });
      return { type: res.type, status: res.status, html: res.type === 'opaqueredirect' ? '' : await res.text() };
    } catch (e) {
      return { type: 'error', status: 0, html: '', error: String(e) };
    }
  }, `/watch?v=${encodeURIComponent(id)}`);
  if (r.type === 'opaqueredirect') return { blocked: 'redirected (YouTube rate limit)' };
  if (r.type === 'error') return { blocked: `fetch failed: ${r.error}` };
  if (r.status === 429 || r.status >= 500) return { blocked: `HTTP ${r.status}` };
  if (r.status !== 200) return { broken: `HTTP ${r.status}` };
  return { page: fromHtml(r.html), html: r.html };
}

async function checkAiData(env) {
  const page = await env.context.newPage();
  const problems = [];
  const notes = [];
  const details = {};

  // The lookups go out from a plain youtube.com page (same origin and cookies as
  // the extension's), one that has no scripts that could navigate mid-request.
  const loaded = await load(page, `${ORIGIN}/robots.txt`);
  if (loaded.blocked) return record('ai-data', 'skipped', `youtube.com blocked: ${loaded.blocked}`);

  const control = await fetchWatch(page, CONTROL_VIDEO);
  if (control.blocked) {
    notes.push(`control video: ${control.blocked}`);
  } else if (control.broken) {
    problems.push(`control video: ${control.broken}`);
  } else {
    const { ytInitialData: data, ytInitialPlayerResponse: player } = control.page;
    details.playability = player && player.playabilityStatus ? player.playabilityStatus.status : null;
    if (!data && !player) {
      if (/google\.com\/sorry|captcha|unusual traffic/i.test(control.html)) notes.push('control video: YouTube served a bot check');
      else problems.push('no ytInitialData or ytInitialPlayerResponse in the watch page (extractInitialJson in ai-detect.js)');
    } else if (!data) {
      notes.push('control video: no ytInitialData (only the player response)');
    } else {
      if (!findAllKeys(data, 'videoPrimaryInfoRenderer').length) {
        problems.push('videoPrimaryInfoRenderer is gone from the watch-page data, so the "AI label under the player" rule in detectAiLabel() can no longer match');
      }
      const v = detectAiLabel(data, player);
      if (v.ai) problems.push(`an ordinary video (${CONTROL_VIDEO}) is flagged as AI: ${v.reason}`);
    }
  }

  details.knownAiVideos = KNOWN_AI.length;
  for (const id of KNOWN_AI) {
    await H.sleep(3000);
    const r = await fetchWatch(page, id);
    if (r.blocked) {
      notes.push(`${id}: ${r.blocked}`);
      continue;
    }
    if (r.broken) {
      problems.push(`${id}: ${r.broken}`);
      continue;
    }
    const v = detectAiLabel(r.page.ytInitialData, r.page.ytInitialPlayerResponse);
    if (!v.ai) {
      const file = path.join(OUT, `not-detected-${id}.json`);
      fs.writeFileSync(file, JSON.stringify(trim(r.page), null, 1));
      problems.push(`${id} is listed as AI-labeled but was not detected (page data saved as ${path.basename(file)})`);
    }
  }

  if (problems.length) return record('ai-data', 'broken', problems.join('; '), Object.assign(details, { notes }));
  if (control.blocked || control.broken || notes.length) {
    return record('ai-data', 'skipped', notes.join('; ') || 'not checked', details);
  }
  record('ai-data', 'pass', `page data has what the detector reads; control video not flagged${KNOWN_AI.length ? `; ${KNOWN_AI.length} known AI videos detected` : '; no known AI videos listed yet'}`, details);
}

function overall() {
  if (checks.some((c) => c.status === 'broken')) return 'broken';
  const search = checks.find((c) => c.name === 'search');
  if (!search || search.status === 'blocked') return 'blocked';
  if (checks.some((c) => c.status === 'error')) return 'error';
  return 'pass';
}

/** Run one check; if it throws, record that check as an error and go on with the rest. */
async function guarded(name, fn) {
  try {
    await fn();
  } catch (err) {
    record(name, 'error', `the check crashed: ${String((err && err.message) || err).split('\n')[0]}`);
    console.error(err);
  }
}

const MEANING = {
  pass: 'The extension works on today\'s YouTube.',
  broken: 'YouTube probably changed its pages, or the extension misbehaved. The details say which part of the extension to look at; screenshots and data are in this run\'s artifacts.',
  blocked: 'YouTube refused or challenged the machine running the check, so the extension could not be checked. This is not an extension bug. If it happens every day, the check needs to run somewhere else.',
  error: 'A check crashed before it could finish (a bug in the check, not necessarily in the extension). See the run log.',
};

function writeResults(status, extra = {}) {
  const result = Object.assign({ status, checkedAt: new Date().toISOString(), checks }, extra);
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2));
  const icon = { pass: 'PASSED', broken: 'BROKEN', blocked: 'BLOCKED', error: 'ERROR' }[status];
  const rows = checks.map((c) => `| ${c.name} | ${c.status} | ${c.summary.replace(/\|/g, '\\|')} |`);
  const md = [
    `## Daily YouTube check: ${icon}`,
    '',
    MEANING[status],
    '',
    `Checked ${result.checkedAt.replace('T', ' ').slice(0, 16)} UTC${extra.userAgent ? ` with ${extra.userAgent.match(/Chrome\/[\d.]+/) || 'Chromium'}` : ''}.`,
    '',
    '| Check | Result | Details |',
    '| --- | --- | --- |',
    ...rows,
    '',
  ];
  if (extra.error) md.push('```', extra.error, '```', '');
  fs.writeFileSync(path.join(OUT, 'summary.md'), md.join('\n'));
  console.log('\n' + md.join('\n'));
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const env = await H.launch({ live: true });
  let userAgent = '';
  try {
    await H.setSettings(env, SETTINGS);
    const page = await env.context.newPage();
    userAgent = await page.evaluate(() => navigator.userAgent);
    await guarded('search', () => checkSearch(env, page));
    let watchLoaded = false;
    await guarded('sidebar', async () => {
      watchLoaded = await checkSidebar(env, page);
    });
    await guarded('endscreen', () => checkEndscreen(env, page, watchLoaded));
    await guarded('ai-data', () => checkAiData(env));
  } finally {
    await env.close();
  }
  const status = overall();
  writeResults(status, { userAgent });
  return { pass: 0, broken: 1, blocked: 2, error: 3 }[status];
}

// For tests/e2e/live-check.test.js, which runs the list check on stand-in pages.
module.exports = { checkList, SETTINGS };

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      try {
        fs.mkdirSync(OUT, { recursive: true });
        writeResults('error', { error: String((err && err.stack) || err).slice(0, 2000) });
      } catch (_) {
        // nothing more to do
      }
      process.exit(3);
    }
  );
}
