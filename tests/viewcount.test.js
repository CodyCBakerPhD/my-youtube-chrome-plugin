// Run with: node --test tests/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseViewCount, resolveLocale } = require('../extension/src/viewcount.js');

const views = (count) => ({ kind: 'views', count });
const live = (count) => ({ kind: 'live', count });
const upcoming = (count) => ({ kind: 'upcoming', count });
const unknown = { kind: 'unknown', count: null };

// [input, expected] pairs. Most strings are copied from real YouTube pages
// (visible text and aria-labels of sidebar, home-grid and search items).
const CASES = [
  // Visible text with "views"
  ['1 view', views(1)],
  ['12 views', views(12)],
  ['999 views', views(999)],
  ['1,234 views', views(1234)],
  ['72,242 views', views(72242)],
  ['1,234,567 views', views(1234567)],
  ['1.2K views', views(1200)],
  ['1K views', views(1000)],
  ['3M views', views(3000000)],
  ['2.5M views', views(2500000)],
  ['1.9B views', views(1900000000)],
  ['16B views', views(16000000000)],
  ['1.2k views', views(1200)],
  ['No views', views(0)],
  ['no views', views(0)],
  // aria-label wording (sidebar and home lockups)
  ['670 thousand views', views(670000)],
  ['15 million views', views(15000000)],
  ['1.9 million views', views(1900000)],
  ['2 billion views', views(2000000000)],
  // Whitespace variants
  ['  1.2K views ', views(1200)],
  ['1.2 K views', views(1200)],
  // Combined line, as in older compact renderers
  ['1.2K views • 3 days ago', views(1200)],
  ['Premiered 2 days ago · 4.1K views', views(4100)],
  ['Streamed 1 year ago · 523K views', views(523000)],
  // Live streams
  ['43 watching', live(43)],
  ['1.2K watching', live(1200)],
  ['3.3K watching', live(3300)],
  ['1,024 watching now', live(1024)],
  // Upcoming premieres / streams
  ['Scheduled for 12/7/26, 10:00 AM', upcoming(null)],
  ['Premieres in 3 hours', upcoming(null)],
  ['Premieres 12/8/26, 6:00 PM', upcoming(null)],
  ['Upcoming', upcoming(null)],
  ['12 waiting', upcoming(12)],
  ['1.1K waiting', upcoming(1100)],
  // Not view counts
  ['', unknown],
  [null, unknown],
  ['3 days ago', unknown],
  ['2w ago', unknown],
  ['Bird Watching Daily', unknown], // a channel name must not read as live
  ['Upcoming Events Channel Official', upcoming(null)], // documented limitation: prefix match
  ['Reviews', unknown],
  ['Mix', unknown],
  // A bare count is ignored unless the caller says the slot holds views
  ['72K', unknown],
  ['1.2M', unknown],
];

for (const [input, expected] of CASES) {
  test(`parseViewCount(${JSON.stringify(input)})`, () => {
    assert.deepEqual(parseViewCount(input), expected);
  });
}

test('bare counts are accepted only with allowBare', () => {
  // Search results show the short count with no "views" word.
  assert.deepEqual(parseViewCount('72K', { allowBare: true }), views(72000));
  assert.deepEqual(parseViewCount('3.4K', { allowBare: true }), views(3400));
  assert.deepEqual(parseViewCount('593', { allowBare: true }), views(593));
  assert.deepEqual(parseViewCount('1,234', { allowBare: true }), views(1234));
  assert.deepEqual(parseViewCount('6d ago', { allowBare: true }), unknown);
  assert.deepEqual(parseViewCount('Verified', { allowBare: true }), unknown);
  // Live and upcoming still win over bare
  assert.deepEqual(parseViewCount('43 watching', { allowBare: true }), live(43));
});

test('a movie has no view count: its genre, year and rating are not one', () => {
  // The text shown on YouTube's "Free with ads" films in the watch sidebar (daily check of 2026-12-24).
  for (const text of ['Animation 2016', 'Comedy 2001', 'Action & adventure 1997', 'Free with ads', 'PG', 'PG-13']) {
    assert.deepEqual(parseViewCount(text, { allowBare: true }), unknown, text);
  }
});

test('fractions round to whole views', () => {
  assert.equal(parseViewCount('1.25K views').count, 1250);
  assert.equal(parseViewCount('2.345M views').count, 2345000);
});

test('locale resolution falls back to English', () => {
  assert.equal(resolveLocale('en-US'), 'en');
  assert.equal(resolveLocale('en_GB'), 'en');
  assert.equal(resolveLocale('xx'), 'en');
  assert.equal(resolveLocale(''), 'en');
  assert.deepEqual(parseViewCount('1.2K views', { locale: 'en-GB' }), views(1200));
});
