'use strict';
// Browser tests for the daily live check's own verdict (tests/e2e/live-check.js),
// run on stand-in pages: what it must not report as broken, and what it must.
// Like the other browser tests, nothing goes to the network.
//
// Run with: npm run test:e2e

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');
const Y = require('./mock-youtube');
const { checkList, SETTINGS } = require('./live-check');

const SIDEBAR = 'ytd-watch-next-secondary-results-renderer';
const videos = (prefix, n, extra) => Array.from({ length: n }, (_, i) => ({ id: (prefix + 'xxxxxxxxxxx').slice(0, 10) + i, title: `${prefix} ${i}`, ...extra }));

const REGULAR = videos('regular', 5, { views: ['53 thousand views', '53K'] });
const LIVE = videos('live', 4, { live: '8.3K watching' });
// The stand-in for a movie: no count in the data, none on the page.
const NO_COUNT = videos('movie', 3, { views: null });

/** The list check on a watch page whose sidebar shows `shown`, while YouTube's page data lists `data`. */
async function checkSidebar(shown, data = shown) {
  const html = Y.watchPage('mainvideo01', shown, {}, Y.watchPageData(data));
  const env = await H.launch({
    site: async (route, req) => {
      if (req.resourceType() !== 'document') return false;
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    },
  });
  try {
    await H.setSettings(env, SETTINGS);
    const page = await env.context.newPage();
    await page.goto('https://www.youtube.com/watch?v=mainvideo01');
    return await checkList(env, page, { name: 'sidebar', root: SIDEBAR, compare: false });
  } finally {
    await env.close();
  }
}

// 2026-12-24: YouTube filled the control video's suggestions with films, which
// show a genre and year instead of a view count. The check called that broken.
test('live check: videos without a view count are not failures to read one', async () => {
  const [status, summary, details] = await checkSidebar([...REGULAR, ...LIVE, ...NO_COUNT]);
  assert.equal(status, 'pass', summary);
  assert.equal(summary, 'handled 12/12 videos, read 5/5 view counts (7 more have none), hiding works');
  assert.deepEqual(details.withoutViewCount.map((t) => t.slice(0, 11)), [...LIVE, ...NO_COUNT].map((v) => v.id));
  assert.match(details.withoutViewCount[0], /8\.3K watching/);
});

test('live check: a count the extension cannot read is reported, with the video it is on', async () => {
  // YouTube's data has a count for every regular video; the page words three of them in a way the parser does not know.
  const shown = REGULAR.map((v, i) => (i < 3 ? { ...v, views: ['53 mil visualizaciones', '53 mil'] } : v));
  const [status, summary, details] = await checkSidebar([...shown, ...LIVE], [...REGULAR, ...LIVE]);
  assert.equal(status, 'broken');
  assert.match(summary, /^read a view count for only 2 of 5 videos, not counting 4 that have none, e\.g\. not on "regularxxx0: .*53 mil/);
  assert.deepEqual(details.notRead.map((t) => t.slice(0, 11)), REGULAR.slice(0, 3).map((v) => v.id));
});

test("live check: if YouTube's data shows no view counts at all, a count is expected on every video", async () => {
  const shown = [...REGULAR, ...LIVE, ...NO_COUNT];
  const [status, summary, details] = await checkSidebar(shown, shown.map((v) => ({ id: v.id, title: v.title, views: null })));
  assert.equal(status, 'broken');
  assert.match(summary, /^read a view count for only 5 of 12 videos, e\.g\. not on "livexxxxxx0: /);
  assert.match(details.note, /showed no view counts/);
});
