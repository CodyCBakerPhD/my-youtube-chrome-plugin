'use strict';
// Browser tests: real Chromium with the extension loaded, on stand-in YouTube
// pages (tests/e2e/mock-youtube.js). No network: every request is answered
// locally or aborted, so these give the same result every run.
//
// Run with: npm run test:e2e
// First time: npm ci && npx playwright install chromium

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');
const Y = require('./mock-youtube');

const ORIGIN = 'https://www.youtube.com';
const LABELED_PAGE = Y.lookupPage(true);
const CLEAN_PAGE = Y.lookupPage(false);

/**
 * A fake youtube.com.
 *   pages:  { '/results': html, ... } served for page loads, by path.
 *   lookup: (videoId) => { labeled, status, redirect, delay } for the extension's
 *           own fetches of /watch?v=ID (the AI label check).
 */
function makeSite({ pages = {}, lookup = () => ({}) } = {}) {
  const log = { lookups: [], active: 0, maxActive: 0 };
  async function handler(route, req) {
    const u = new URL(req.url());
    if (req.resourceType() === 'document') {
      const html = pages[u.pathname];
      if (html == null) return false;
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      return true;
    }
    if (u.pathname === '/watch') {
      const id = u.searchParams.get('v');
      log.lookups.push(id);
      log.active++;
      log.maxActive = Math.max(log.maxActive, log.active);
      try {
        const r = lookup(id) || {};
        if (r.delay) await H.sleep(r.delay);
        if (r.redirect) await route.fulfill({ status: 302, headers: { location: r.redirect } });
        else if (r.status && r.status !== 200) await route.fulfill({ status: r.status, body: 'test error' });
        else await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: r.labeled ? LABELED_PAGE : CLEAN_PAGE });
      } catch (_) {
        // page closed while the answer was delayed
      } finally {
        log.active--;
      }
      return true;
    }
    return false;
  }
  return { handler, log };
}

async function withBrowser(site, fn) {
  const env = await H.launch({ site: site.handler });
  try {
    await fn(env);
  } finally {
    await env.close();
  }
}

const byId = (items) => Object.fromEntries(items.map((i) => [i.id, i]));
const hiddenIds = (items) => items.filter((i) => i.state === 'hidden').map((i) => i.id).sort();

async function waitMarked(page, root, count, extra = () => true) {
  return H.waitFor(async () => {
    const items = await H.markedItems(page, root);
    return items.length >= count && extra(items) ? items : null;
  }, { message: `${count} marked items in ${root}` });
}

const id = (prefix, n) => (prefix + 'xxxxxxxxxxx').slice(0, 10) + n; // 11 characters, like a real video ID

const SEARCH = [
  { id: id('s', 1), title: 'Popular video', views: '72K' },
  { id: id('s', 2), title: 'Tiny video', views: '999' },
  { id: id('s', 3), title: 'Medium video', views: '1.2K' },
  { id: id('s', 4), title: 'Nobody watched', views: 'No views' },
  { id: id('s', 5), title: 'Live now', live: '43 watching' },
  { id: id('s', 6), title: 'Premiere soon', upcoming: 'Scheduled for 12/7/26, 12:30 PM' },
  { id: id('s', 7), title: 'No count shown', views: null },
  { id: id('s', 8), title: 'Short one', views: '512 views', short: true },
  { id: id('s', 9), title: 'Popular short', views: '3.4M views', short: true },
];

function normalVideos(prefix, n, extra = {}) {
  return Array.from({ length: n }, (_, i) => ({ id: id(prefix, i), title: `Video ${i}`, views: '500K', ...extra }));
}

// --- Views filter -------------------------------------------------------------

test('views filter: hides low-view search results, keeps live, upcoming and unknown', async () => {
  const site = makeSite({ pages: { '/results': Y.searchPage('q', SEARCH) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { search: true }, ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    const items = byId(await waitMarked(page, 'ytd-search', SEARCH.length));

    assert.deepEqual(hiddenIds(Object.values(items)), [SEARCH[1].id, SEARCH[3].id, SEARCH[7].id].sort());
    assert.equal(items[SEARCH[1].id].reason, '999 views < 1,000');
    assert.equal(items[SEARCH[3].id].reason, '0 views < 1,000');
    assert.equal(items[SEARCH[7].id].reason, '512 views < 1,000');
    for (const v of [SEARCH[1], SEARCH[3], SEARCH[7]]) assert.equal(items[v.id].display, 'none', v.title);
    for (const v of [SEARCH[0], SEARCH[2], SEARCH[4], SEARCH[5], SEARCH[6], SEARCH[8]]) {
      assert.equal(items[v.id].state, 'ok', v.title);
      assert.notEqual(items[v.id].display, 'none', v.title);
    }
  });
});

test('views filter: watch-page sidebar lockups (yt-lockup-view-model), on by default', async () => {
  const sidebar = [
    { id: id('w', 1), title: 'Big', views: ['15 million views', '15M'] },
    { id: id('w', 2), title: 'Small', views: ['670 views', '670'] },
    { id: id('w', 3), title: 'Exactly the threshold', views: ['1 thousand views', '1K'] },
    { id: id('w', 4), title: 'Live', live: '1.2K watching' },
    { id: id('w', 5), title: 'Upcoming', upcoming: true },
    { id: id('w', 6), title: 'Just under', views: ['999 views', '999'] },
  ];
  const site = makeSite({ pages: { '/watch': Y.watchPage('mainvideo01', sidebar) } });
  await withBrowser(site, async (env) => {
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/watch?v=mainvideo01');
    const items = byId(await waitMarked(page, 'ytd-watch-next-secondary-results-renderer', sidebar.length, (all) => all.every((i) => i.state !== 'checking')));
    assert.deepEqual(hiddenIds(Object.values(items)), [sidebar[1].id, sidebar[5].id].sort());
    assert.equal(items[sidebar[1].id].reason, '670 views < 1,000');
    assert.equal(items[sidebar[1].id].display, 'none');
    // The AI filter (also on by default) checks only what the views filter kept.
    await H.waitFor(() => site.log.lookups.length >= 4, { message: 'AI lookups' });
    assert.deepEqual([...new Set(site.log.lookups)].sort(), [sidebar[0], sidebar[2], sidebar[3], sidebar[4]].map((v) => v.id).sort());
  });
});

test('debug mode dims with the reason, and settings apply without a reload', async () => {
  const site = makeSite({ pages: { '/results': Y.searchPage('q', SEARCH) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { search: true }, ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    await waitMarked(page, 'ytd-search', SEARCH.length);
    const tiny = SEARCH[1].id;
    const popular = SEARCH[0].id;

    await H.setSettings(env, { debug: true });
    let items = byId(await waitMarked(page, 'ytd-search', SEARCH.length, (all) => byId(all)[tiny].state === 'dim'));
    assert.notEqual(items[tiny].display, 'none');
    const label = await page.evaluate((v) => {
      const a = document.querySelector(`ytd-search a[href^="/watch?v=${v}"]`);
      return getComputedStyle(a.closest('[data-ytf]'), '::after').content;
    }, tiny);
    assert.match(label, /Filtered: 999 views < 1,000/);

    await H.setSettings(env, { debug: false, views: { threshold: 100000 } });
    items = byId(await waitMarked(page, 'ytd-search', SEARCH.length, (all) => byId(all)[popular].state === 'hidden'));
    assert.equal(items[popular].reason, '72,000 views < 100,000');
    assert.equal(items[tiny].state, 'hidden');

    await H.setSettings(env, { views: { enabled: false } });
    items = await waitMarked(page, 'ytd-search', SEARCH.length, (all) => all.every((i) => i.state === 'ok'));
    assert.ok(items.every((i) => i.display !== 'none'));
  });
});

test('where filters apply: on everywhere by default, home grid hides the whole tile, each place can be turned off', async () => {
  const home = [
    { id: id('h', 1), title: 'Home big', views: ['2.1 million views', '2.1M'] },
    { id: id('h', 2), title: 'Home small', views: ['12 views', '12'] },
  ];
  const site = makeSite({ pages: { '/results': Y.searchPage('q', SEARCH), '/': Y.homePage(home) } });
  await withBrowser(site, async (env) => {
    // Only the AI filter is switched off; where the views filter applies is left at its defaults.
    await H.setSettings(env, { ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    const results = await waitMarked(page, 'ytd-search', SEARCH.length);
    assert.deepEqual(hiddenIds(results), [SEARCH[1].id, SEARCH[3].id, SEARCH[7].id].sort(), 'search is on by default');

    await page.goto(ORIGIN + '/');
    const items = await waitMarked(page, 'ytd-browse', 2, (all) => all.some((i) => i.state === 'hidden'));
    assert.deepEqual(hiddenIds(items), [home[1].id], 'home is on by default');
    const small = items.find((i) => i.id === home[1].id);
    assert.equal(small.tag, 'ytd-rich-item-renderer', 'the grid tile, not just the inner lockup, is hidden');
    assert.equal(small.display, 'none');

    await H.setSettings(env, { views: { home: false } });
    const off = await waitMarked(page, 'ytd-browse', 2, (all) => all.every((i) => i.state === 'ok'));
    assert.ok(off.every((i) => i.display !== 'none'), 'turning Home off shows the tile again');
  });
});

// --- Suggestions inside the player (end screen, fullscreen grid) -----------------

test('views filter: end-screen and fullscreen-grid tiles follow the watch-page setting', async () => {
  const small = { id: id('p', 1), title: 'Small', views: '76', age: '1d ago' };
  const endScreen = [
    { id: id('p', 0), title: 'Big', views: '178K', age: '8h ago' },
    small,
    { id: id('p', 2), title: 'Exactly the threshold', views: '1K' },
    { id: id('p', 3), title: 'No count shown', views: null, age: '2d ago' },
    { id: id('p', 4), title: 'Nobody watched', views: 'No views' },
    { id: id('p', 5), title: 'Live', views: '43 watching', age: null, live: true },
    { id: id('p', 6), title: 'Live, marked only by the tile', views: '12', age: null, live: true },
    { id: id('p', 7), title: 'A playlist', views: '5', list: true },
    { id: id('p', 8), title: 'A mix', views: '5', mix: true },
  ];
  const fullscreenGrid = [small, { id: id('p', 9), title: 'Grid big', views: '2.2M' }];
  const sidebar = [{ ...small, views: ['76 views', '76'] }, { id: id('p', 9), title: 'Grid big', views: ['2.2 million views', '2.2M'] }];
  const site = makeSite({ pages: { '/watch': Y.watchPage('mainvideo01', sidebar, { endScreen, fullscreenGrid }) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/watch?v=mainvideo01');

    // Playlists and mixes are skipped, so they carry no mark.
    const items = byId(await waitMarked(page, '.html5-endscreen', endScreen.length - 2));
    assert.deepEqual(hiddenIds(Object.values(items)), [small.id, endScreen[4].id].sort());
    assert.equal(items[small.id].reason, '76 views < 1,000');
    assert.equal(items[small.id].tag, 'a');
    assert.equal(items[small.id].display, 'none');
    assert.equal(items[endScreen[4].id].reason, '0 views < 1,000');
    for (const v of [endScreen[0], endScreen[2], endScreen[3], endScreen[5], endScreen[6]]) {
      assert.equal(items[v.id].state, 'ok', v.title);
      assert.notEqual(items[v.id].display, 'none', v.title);
    }
    assert.equal(items[endScreen[7].id], undefined, 'playlist tile is left alone');
    assert.equal(items[endScreen[8].id], undefined, 'mix tile is left alone');

    const grid = await waitMarked(page, '.ytp-fullscreen-grid', fullscreenGrid.length);
    assert.deepEqual(hiddenIds(grid), [small.id]);

    // The popup counts videos, not tiles: "Small" is hidden in three places.
    const stats = await H.getStats(env);
    assert.deepEqual(stats.contexts, ['sidebar', 'endscreen']);
    assert.equal(stats.hidden.total, 2);
    assert.equal(stats.hidden.views, 2);

    await H.setSettings(env, { views: { sidebar: false } });
    const off = await waitMarked(page, '.html5-video-player', endScreen.length - 2 + fullscreenGrid.length, (all) => all.every((i) => i.state === 'ok'));
    assert.ok(off.every((i) => i.display !== 'none'));
  });
});

test('end screen: tiles the player reuses for other videos are checked again', async () => {
  const endScreen = [
    { id: id('r', 1), title: 'Small', views: '76', age: '1d ago' },
    { id: id('r', 2), title: 'Big', views: '10K', age: '2h ago' },
  ];
  const site = makeSite({ pages: { '/watch': Y.watchPage('mainvideo01', [], { endScreen }) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/watch?v=mainvideo01');
    let items = byId(await waitMarked(page, '.html5-endscreen', 2));
    assert.equal(items[endScreen[0].id].state, 'hidden');
    assert.equal(items[endScreen[1].id].state, 'ok');

    // The player keeps its tiles and rewrites their link and text for the next video.
    const next = [{ id: id('r', 3), views: '3.4M • 4y ago' }, { id: id('r', 4), views: '9 • 5mo ago' }];
    await page.evaluate((next) => {
      document.querySelectorAll('.html5-endscreen .ytp-modern-videowall-still').forEach((a, i) => {
        a.setAttribute('href', 'https://www.youtube.com/watch?v=' + next[i].id);
        a.querySelector('.ytp-modern-videowall-still-view-count-and-date-info').textContent = next[i].views;
      });
    }, next);
    items = byId(await waitMarked(page, '.html5-endscreen', 2, (all) => byId(all)[next[1].id] && byId(all)[next[1].id].state === 'hidden'));
    assert.equal(items[next[0].id].state, 'ok');
    assert.notEqual(items[next[0].id].display, 'none');
    assert.equal(items[next[1].id].reason, '9 views < 1,000');
  });
});

test('end screen, older layout: the count is read from "Channel • count"', async () => {
  const oldEndScreen = [
    { id: id('o', 1), title: 'Big', views: '79M' },
    { id: id('o', 2), title: 'Small', views: '512' },
    { id: id('o', 3), title: 'Channel named like a number, no count', channel: '404', views: null },
    { id: id('o', 4), title: 'Count spelled out', views: '1.2K views' },
    { id: id('o', 5), title: 'Live', views: '7 watching', live: true },
  ];
  const site = makeSite({ pages: { '/watch': Y.watchPage('mainvideo01', [], { oldEndScreen }) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/watch?v=mainvideo01');
    const items = byId(await waitMarked(page, '.html5-endscreen', oldEndScreen.length));
    assert.deepEqual(hiddenIds(Object.values(items)), [oldEndScreen[1].id]);
    assert.equal(items[oldEndScreen[1].id].reason, '512 views < 1,000');

    // Debug mode must not move these tiles: the player positions each one itself.
    await H.setSettings(env, { debug: true });
    await waitMarked(page, '.html5-endscreen', oldEndScreen.length, (all) => byId(all)[oldEndScreen[1].id].state === 'dim');
    const position = await page.evaluate(() => getComputedStyle(document.querySelector('.ytp-videowall-still[data-ytf="dim"]')).position);
    assert.equal(position, 'absolute');
  });
});

test('AI filter: a video in the sidebar and on the end screen is looked up once and hidden in both', async () => {
  const videos = normalVideos('z', 3);
  const labeled = videos[1].id;
  const sidebar = [videos[0], videos[1]].map((v) => ({ ...v, views: ['500 thousand views', '500K'] }));
  const endScreen = [videos[1], videos[2]];
  const site = makeSite({ pages: { '/watch': Y.watchPage('mainvideo01', sidebar, { endScreen }) }, lookup: (v) => ({ labeled: v === labeled, delay: 300 }) });
  await withBrowser(site, async (env) => {
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/watch?v=mainvideo01');
    const tiles = byId(await waitMarked(page, '.html5-endscreen', 2, (all) => all.every((i) => i.state === 'ok' || i.state === 'hidden') && all.some((i) => i.state === 'hidden')));
    assert.equal(tiles[labeled].state, 'hidden');
    assert.equal(tiles[labeled].type, 'ai');
    assert.equal(tiles[videos[2].id].state, 'ok');
    const side = byId(await waitMarked(page, 'ytd-watch-next-secondary-results-renderer', 2, (all) => all.some((i) => i.state === 'hidden')));
    assert.equal(side[labeled].state, 'hidden');
    await H.waitFor(() => site.log.active === 0, { message: 'lookups to finish' });
    assert.deepEqual([...site.log.lookups].sort(), videos.map((v) => v.id).sort(), 'one lookup per video');
    assert.equal((await H.getStats(env)).hidden.ai, 1, 'counted once');
  });
});

// --- AI label filter ----------------------------------------------------------

test('AI filter (check, then hide): labeled videos hidden, others shown, results cached', async () => {
  const videos = normalVideos('a', 6);
  const labeled = new Set([videos[1].id, videos[4].id]);
  const site = makeSite({ pages: { '/results': Y.searchPage('q', videos) }, lookup: (v) => ({ labeled: labeled.has(v), delay: 600 }) });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { enabled: false }, ai: { search: true, mode: 'check-then-hide' } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');

    // While checking, everything stays visible in this mode.
    const early = await waitMarked(page, 'ytd-search', videos.length);
    assert.ok(early.every((i) => i.visibility === 'visible' && i.display !== 'none'));

    const items = byId(await waitMarked(page, 'ytd-search', videos.length, (all) => all.filter((i) => i.state === 'hidden').length === 2));
    assert.deepEqual(hiddenIds(Object.values(items)), [...labeled].sort());
    assert.equal(items[videos[1].id].type, 'ai');
    assert.equal(items[videos[1].id].reason, 'AI label under the player');

    const cache = await H.readLocalStorageArea(env);
    assert.equal(cache['ai:' + videos[1].id].ai, 1);
    assert.equal(cache['ai:' + videos[0].id].ai, 0);
    assert.ok(Date.now() - cache['ai:' + videos[0].id].t < 60000);

    // A reload uses the cache: no new lookups, same result.
    const before = site.log.lookups.length;
    await page.reload();
    const again = await waitMarked(page, 'ytd-search', videos.length, (all) => all.filter((i) => i.state === 'hidden').length === 2);
    assert.deepEqual(hiddenIds(again), [...labeled].sort());
    await H.sleep(500);
    assert.equal(site.log.lookups.length, before, 'no lookups after reload');
  });
});

test('AI filter: at most 3 lookups at a time, each video looked up once', async () => {
  const videos = normalVideos('c', 10);
  const site = makeSite({ pages: { '/results': Y.searchPage('q', videos) }, lookup: () => ({ delay: 400 }) });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { enabled: false }, ai: { search: true } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    await H.waitFor(() => site.log.lookups.length >= videos.length && site.log.active === 0, { timeout: 15000, message: 'all lookups' });
    assert.ok(site.log.maxActive <= 3, `max ${site.log.maxActive} at once`);
    assert.ok(site.log.maxActive >= 2, 'lookups run in parallel');
    assert.equal(new Set(site.log.lookups).size, site.log.lookups.length, 'no duplicates');
  });
});

test('AI filter (hide until checked): nothing shows before it is checked', async () => {
  const videos = normalVideos('g', 4);
  const labeled = videos[2].id;
  const site = makeSite({ pages: { '/results': Y.searchPage('q', videos) }, lookup: (v) => ({ labeled: v === labeled, delay: 1500 }) });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { enabled: false }, ai: { search: true, mode: 'hide-until-checked' } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');

    const early = await waitMarked(page, 'ytd-search', videos.length);
    assert.ok(early.every((i) => i.state === 'pending' && i.visibility === 'hidden'), JSON.stringify(early));

    // An item YouTube inserts later is invisible before the script has even seen it.
    const fresh = await page.evaluate((html) => {
      const box = document.querySelector('ytd-search ytd-item-section-renderer #contents');
      box.insertAdjacentHTML('beforeend', html);
      return getComputedStyle(box.lastElementChild).visibility;
    }, Y.searchVideo({ id: id('g', 9), title: 'Added later', views: '500K' }));
    assert.equal(fresh, 'hidden');

    const items = byId(await waitMarked(page, 'ytd-search', videos.length + 1, (all) => all.every((i) => i.state === 'ok' || i.state === 'hidden')));
    assert.equal(items[labeled].state, 'hidden');
    assert.equal(items[labeled].display, 'none');
    for (const v of [videos[0], videos[1], videos[3]]) assert.equal(items[v.id].visibility, 'visible');
    assert.equal(items[id('g', 9)].visibility, 'visible');
  });
});

for (const [name, answer, retried] of [
  ['HTTP 429', { status: 429 }, true],
  ['a redirect to the "unusual traffic" page', { redirect: 'https://www.google.com/sorry/index?continue=x' }, true],
  ['HTTP 403', { status: 403 }, false],
]) {
  test(`AI filter: lookups failing with ${name} leave the videos visible`, async () => {
    const videos = normalVideos('e', 4);
    const site = makeSite({ pages: { '/results': Y.searchPage('q', videos) }, lookup: () => answer });
    await withBrowser(site, async (env) => {
      await H.setSettings(env, { views: { enabled: false }, ai: { search: true, mode: 'hide-until-checked' } });
      const page = await env.context.newPage();
      await page.goto(ORIGIN + '/results?search_query=q');
      const stats = await H.waitFor(async () => {
        const s = await H.getStats(env);
        if (!s) return null;
        if (retried) return s.lookups.rateLimited > 0 && s.paused > 0 ? s : null;
        return s.lookups.errors >= videos.length ? s : null;
      }, { message: retried ? 'lookups paused' : 'lookups failed' });
      assert.equal(stats.lookups.fetched, 0);
      const items = await waitMarked(page, 'ytd-search', videos.length, (all) => all.every((i) => i.state === 'ok'));
      assert.ok(items.every((i) => i.visibility === 'visible' && i.display !== 'none'), JSON.stringify(items));
      const n = site.log.lookups.length;
      await H.sleep(1500);
      if (retried) assert.equal(site.log.lookups.length, n, 'paused: no requests after the first batch');
      else {
        assert.equal(stats.paused, 0, 'a refused lookup is not a rate limit');
        assert.equal(site.log.lookups.length, videos.length, 'a refused lookup is not retried');
      }
    });
  });
}

test('keyword list: off by default, matches whole words in titles when on', async () => {
  const videos = [
    { id: id('k', 1), title: 'Crazy clip #ai', views: '500K' },
    { id: id('k', 2), title: 'This AI generated cat', views: '500K' },
    { id: id('k', 3), title: 'Said aloud', views: '500K' },
    { id: id('k', 4), title: 'Thai food tour', views: '500K' },
  ];
  const site = makeSite({ pages: { '/results': Y.searchPage('q', videos) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { enabled: false }, ai: { search: true } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    await H.waitFor(() => site.log.lookups.length >= 4 && site.log.active === 0, { message: 'lookups' });
    let items = await waitMarked(page, 'ytd-search', 4, (all) => all.every((i) => i.state === 'ok'));
    assert.deepEqual(hiddenIds(items), []);

    await H.setSettings(env, { ai: { keywordsEnabled: true } });
    items = byId(await waitMarked(page, 'ytd-search', 4, (all) => all.filter((i) => i.state === 'hidden').length === 2));
    assert.equal(items[videos[0].id].reason, 'title keyword "#ai"');
    assert.equal(items[videos[1].id].reason, 'title keyword "AI generated"');
    assert.equal(items[videos[1].id].type, 'keyword');
  });
});

// --- Page changes ---------------------------------------------------------------

test('items added while scrolling and pages changed in-app are filtered', async () => {
  const site = makeSite({ pages: { '/results': Y.searchPage('q', SEARCH) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { search: true }, ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    await waitMarked(page, 'ytd-search', SEARCH.length);

    // Infinite scroll: YouTube appends more results.
    const more = { id: id('m', 1), title: 'Appended', views: '12' };
    await page.evaluate((html) => document.querySelector('ytd-search ytd-item-section-renderer #contents').insertAdjacentHTML('beforeend', html), Y.searchVideo(more));
    let items = byId(await waitMarked(page, 'ytd-search', SEARCH.length + 1));
    assert.equal(items[more.id].state, 'hidden');

    // In-app navigation to a new search: same elements, new content, YouTube's events.
    const next = [
      { id: id('n', 1), title: 'Next big', views: '9.9M' },
      { id: id('n', 2), title: 'Next small', views: '42' },
    ];
    await page.evaluate((html) => {
      document.dispatchEvent(new CustomEvent('yt-navigate-start'));
      history.pushState({}, '', '/results?search_query=next');
      document.querySelector('ytd-search ytd-item-section-renderer #contents').innerHTML = html;
      document.dispatchEvent(new CustomEvent('yt-navigate-finish'));
    }, Y.searchItems(next));
    items = byId(await waitMarked(page, 'ytd-search', 2));
    assert.equal(items[next[0].id].state, 'ok');
    assert.equal(items[next[1].id].state, 'hidden');

    // In-app navigation to a watch page: the sidebar is filtered, search is not (it is no longer shown).
    await page.evaluate((html) => {
      document.dispatchEvent(new CustomEvent('yt-navigate-start'));
      history.pushState({}, '', '/watch?v=mainvideo02');
      document.querySelector('ytd-page-manager').insertAdjacentHTML('beforeend',
        '<ytd-watch-flexy><ytd-watch-next-secondary-results-renderer><div id="items">' + html + '</div></ytd-watch-next-secondary-results-renderer></ytd-watch-flexy>');
      document.dispatchEvent(new CustomEvent('yt-navigate-finish'));
    }, Y.lockup({ id: id('n', 3), title: 'Sidebar small', views: ['7 views', '7'] }));
    const side = await waitMarked(page, 'ytd-watch-next-secondary-results-renderer', 1);
    assert.equal(side[0].state, 'hidden');
    const stats = await H.getStats(env);
    assert.deepEqual(stats.contexts, ['sidebar', 'endscreen']);
    assert.equal(stats.hidden.total, 1, 'the count covers the page being shown');
  });
});

// --- Popup ------------------------------------------------------------------------

test('popup shows how many videos are hidden on the page', async () => {
  const site = makeSite({ pages: { '/results': Y.searchPage('q', SEARCH) } });
  await withBrowser(site, async (env) => {
    await H.setSettings(env, { views: { search: true }, ai: { enabled: false } });
    const page = await env.context.newPage();
    await page.goto(ORIGIN + '/results?search_query=q');
    await waitMarked(page, 'ytd-search', SEARCH.length);

    const popup = await H.openPopup(env);
    // A real popup asks for the active tab; opened as a tab it would find itself.
    // Point it at the tab whose content script answers.
    await popup.evaluate(() => {
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async () => {
        for (const t of await query({})) {
          try {
            if (await chrome.tabs.sendMessage(t.id, { type: 'ytf:stats' })) return [t];
          } catch (_) {
            // no content script in that tab
          }
        }
        return [];
      };
    });
    await popup.waitForFunction(() => document.getElementById('stats-count').textContent === '3', null, { timeout: 5000 });
    assert.equal(await popup.textContent('#stats-label'), 'hidden on this page');
    assert.match(await popup.textContent('#stats-detail'), /views 3 · AI label 0 · keyword 0/);
  });
});

test('popup controls save to chrome.storage.sync', async () => {
  const site = makeSite();
  await withBrowser(site, async (env) => {
    const popup = await H.openPopup(env);
    await popup.waitForFunction(() => document.getElementById('views-threshold').value === '1000');
    await popup.fill('#views-threshold', '2500');
    assert.equal(await popup.isChecked('#views-home'), true, 'Home is ticked by default');
    await popup.uncheck('#views-home');
    await popup.check('input[name="ai-mode"][value="hide-until-checked"]');
    await popup.check('#ai-keywords-enabled');
    await popup.fill('#ai-keywords', '#ai\nsynthetic');
    const s = await H.waitFor(async () => {
      const v = await popup.evaluate(async () => (await chrome.storage.sync.get('settings')).settings);
      return v && v.views.threshold === 2500 && v.ai.keywords.length === 2 ? v : null;
    }, { message: 'saved settings' });
    assert.equal(s.views.home, false);
    assert.equal(s.ai.mode, 'hide-until-checked');
    assert.equal(s.ai.keywordsEnabled, true);
    assert.deepEqual(s.ai.keywords, ['#ai', 'synthetic']);
  });
});
