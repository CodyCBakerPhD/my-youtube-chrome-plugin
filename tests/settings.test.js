// Run with: node --test tests/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SETTINGS, mergeSettings } = require('../extension/src/settings.js');

test('defaults: both filters are on and run on the watch page, home and search', () => {
  for (const filter of ['views', 'ai']) {
    assert.equal(DEFAULT_SETTINGS[filter].enabled, true, `${filter}.enabled`);
    for (const place of ['sidebar', 'home', 'search']) {
      assert.equal(DEFAULT_SETTINGS[filter][place], true, `${filter}.${place}`);
    }
  }
});

test('mergeSettings: nothing stored gives the defaults', () => {
  assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(mergeSettings(undefined), DEFAULT_SETTINGS);
});

test('mergeSettings: a stored choice beats the default, missing keys get the default', () => {
  const s = mergeSettings({ views: { home: false, threshold: 500 } });
  assert.equal(s.views.home, false);
  assert.equal(s.views.threshold, 500);
  assert.equal(s.views.search, true);
  assert.equal(s.ai.home, true);
});
