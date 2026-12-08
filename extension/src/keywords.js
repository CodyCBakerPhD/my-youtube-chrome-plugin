/*
 * Title keyword matching for the optional "hide titles containing..." list.
 * Pure functions; runs as a content script and under Node for the unit tests.
 */
(function (root) {
  'use strict';

  const cache = new Map();

  /**
   * Compile one keyword into a case-insensitive whole-word matcher:
   * "#ai" matches "Cool #AI clip" but not "#aircraft"; "AI" does not match "said".
   */
  function compileKeyword(raw) {
    const w = String(raw == null ? '' : raw).trim();
    if (!w) return null;
    if (cache.has(w)) return cache.get(w);
    const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(?<![\\p{L}\\p{N}_#])' + esc + '(?![\\p{L}\\p{N}_])', 'iu');
    const m = { word: w, re };
    cache.set(w, m);
    return m;
  }

  /** First keyword from `keywords` found in `title`, or null. */
  function matchKeyword(title, keywords) {
    if (!title || !keywords) return null;
    for (const k of keywords) {
      const m = compileKeyword(k);
      if (m && m.re.test(title)) return m.word;
    }
    return null;
  }

  const api = { matchKeyword };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTF = Object.assign(root.YTF || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
