/*
 * Settings shared by the content script and the popup. Stored in
 * chrome.storage.sync under one key so a change arrives as one onChanged event.
 */
(function (root) {
  'use strict';

  const SETTINGS_KEY = 'settings';

  const DEFAULT_SETTINGS = {
    views: {
      enabled: true,
      threshold: 1000,
      // Where each filter runs. All on by default.
      // "Watch page": the sidebar and the suggestions inside the player (end screen).
      sidebar: true,
      home: true,
      search: true,
    },
    ai: {
      enabled: true,
      sidebar: true,
      home: true,
      search: true,
      // 'check-then-hide': show items at once, hide AI-labeled ones when the lookup returns.
      // 'hide-until-checked': keep items invisible until their lookup returns (no flash).
      mode: 'check-then-hide',
      keywordsEnabled: false,
      keywords: ['#ai', '#aigenerated', 'AI generated', 'AI-generated', 'made with AI'],
    },
    debug: false,
  };

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /** Fill in anything missing from `stored` with defaults (handles older saved shapes). */
  function mergeSettings(stored, defaults) {
    const d = defaults || DEFAULT_SETTINGS;
    const out = {};
    for (const key of Object.keys(d)) {
      const dv = d[key];
      const sv = isPlainObject(stored) ? stored[key] : undefined;
      if (isPlainObject(dv)) out[key] = mergeSettings(sv, dv);
      else if (Array.isArray(dv)) out[key] = Array.isArray(sv) ? sv.slice() : dv.slice();
      else out[key] = typeof sv === typeof dv ? sv : dv;
    }
    return out;
  }

  async function loadSettings() {
    const got = await chrome.storage.sync.get(SETTINGS_KEY);
    return mergeSettings(got[SETTINGS_KEY]);
  }

  async function saveSettings(settings) {
    await chrome.storage.sync.set({ [SETTINGS_KEY]: mergeSettings(settings) });
  }

  const api = { SETTINGS_KEY, DEFAULT_SETTINGS, mergeSettings, loadSettings, saveSettings };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTF = Object.assign(root.YTF || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
