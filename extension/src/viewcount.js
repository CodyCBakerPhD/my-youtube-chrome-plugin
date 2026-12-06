/*
 * View-count parsing. Pure functions, no DOM access, so the same file runs as a
 * content script (attaches to globalThis.YTF) and under Node for the unit tests.
 *
 * YouTube writes counts in several shapes, all of which show up on real pages:
 *   visible text      "1.2K views", "3M views", "1,234 views", "No views", "72K"
 *   aria-label text   "670 thousand views", "1.9 million views"
 *   live              "43 watching", "1.2K watching"
 *   upcoming          "Scheduled for 12/7/26, 10:00 AM", "Premieres in 3 hours", "12 waiting"
 *
 * To add a language, copy the `en` entry, translate the words, set the number
 * separators, and register it in LOCALES under its BCP-47 base code ("de", "fr", ...).
 */
(function (root) {
  'use strict';

  const LOCALES = {
    en: {
      decimal: '.',
      group: [','],
      // Multiplier words/suffixes, matched case-insensitively right after the number.
      multipliers: {
        k: 1e3, thousand: 1e3,
        m: 1e6, million: 1e6,
        b: 1e9, billion: 1e9, bn: 1e9,
      },
      // Whole-text phrases that mean zero views.
      zeroViews: ['no views'],
      // Word(s) that follow a number to mean "views".
      viewWords: ['views', 'view'],
      // Word(s) that follow a number on a live stream ("1.2K watching").
      liveWords: ['watching now', 'watching'],
      // Word(s) that follow a number on an upcoming premiere/stream ("12 waiting").
      waitingWords: ['waiting'],
      // Phrases that start the text of an upcoming premiere/stream.
      upcomingPrefixes: ['scheduled for', 'premieres', 'premiering', 'upcoming'],
    },
  };

  const DEFAULT_LOCALE = 'en';
  const compiled = new Map();

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function alternation(words) {
    return words.slice().sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  }

  // Letters/digits on either side mean we are inside a longer word.
  const NOT_BEFORE = '(?<![\\p{L}\\p{N}])';
  const NOT_AFTER = '(?![\\p{L}\\p{N}])';

  function compile(code) {
    if (compiled.has(code)) return compiled.get(code);
    const loc = LOCALES[code];
    const group = '(?:' + loc.group.map(escapeRe).join('|') + ')';
    // Capture 1: integer part (with optional thousands groups). Capture 2: fraction.
    const number = `(\\d{1,3}(?:${group}\\d{3})+|\\d+)(?:${escapeRe(loc.decimal)}(\\d+))?`;
    // Capture 3: multiplier.
    const mult = `(?:\\s*(${alternation(Object.keys(loc.multipliers))})${NOT_AFTER})?`;
    const count = NOT_BEFORE + number + mult;
    const c = {
      loc,
      groupRe: new RegExp(group, 'gu'),
      bare: new RegExp(`^${count}$`, 'iu'),
      views: new RegExp(`${count}\\s*(?:${alternation(loc.viewWords)})${NOT_AFTER}`, 'iu'),
      live: new RegExp(`${count}\\s*(?:${alternation(loc.liveWords)})${NOT_AFTER}`, 'iu'),
      waiting: new RegExp(`${count}\\s*(?:${alternation(loc.waitingWords)})${NOT_AFTER}`, 'iu'),
      upcoming: new RegExp(`^(?:${alternation(loc.upcomingPrefixes)})${NOT_AFTER}`, 'iu'),
      zero: new RegExp(`^(?:${alternation(loc.zeroViews)})$`, 'iu'),
    };
    compiled.set(code, c);
    return c;
  }

  /** Pick a supported locale from a tag like "en-US"; falls back to English. */
  function resolveLocale(tag) {
    const base = String(tag || '').toLowerCase().split(/[-_]/)[0];
    return Object.prototype.hasOwnProperty.call(LOCALES, base) ? base : DEFAULT_LOCALE;
  }

  function normalize(text) {
    // NBSP and narrow NBSP appear in some locales; treat them as plain spaces.
    return String(text == null ? '' : text).replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function toNumber(c, m) {
    const intPart = m[1].replace(c.groupRe, '');
    const value = parseFloat(intPart + (m[2] ? '.' + m[2] : ''));
    const multKey = m[3] ? m[3].toLowerCase() : null;
    const mult = multKey ? c.loc.multipliers[multKey] : 1;
    return Math.round(value * mult);
  }

  /**
   * Classify one piece of metadata text.
   *
   * @param {string} text  e.g. "1.2K views", "670 thousand views", "43 watching"
   * @param {object} [opts]
   * @param {string} [opts.locale]     language tag, e.g. document.documentElement.lang
   * @param {boolean} [opts.allowBare] accept a lone count ("72K") as a view count.
   *        Only set this when the text comes from the slot YouTube uses for views.
   * @returns {{kind: 'views'|'live'|'upcoming'|'unknown', count: number|null}}
   */
  function parseViewCount(text, opts) {
    const o = opts || {};
    const c = compile(resolveLocale(o.locale));
    const t = normalize(text);
    if (!t) return { kind: 'unknown', count: null };

    if (c.zero.test(t)) return { kind: 'views', count: 0 };

    let m = c.live.exec(t);
    if (m) return { kind: 'live', count: toNumber(c, m) };
    if (c.upcoming.test(t)) return { kind: 'upcoming', count: null };
    m = c.waiting.exec(t);
    if (m) return { kind: 'upcoming', count: toNumber(c, m) };

    m = c.views.exec(t);
    if (m) return { kind: 'views', count: toNumber(c, m) };

    if (o.allowBare) {
      m = c.bare.exec(t);
      if (m) return { kind: 'views', count: toNumber(c, m) };
    }
    return { kind: 'unknown', count: null };
  }

  const api = { parseViewCount, resolveLocale, LOCALES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTF = Object.assign(root.YTF || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
