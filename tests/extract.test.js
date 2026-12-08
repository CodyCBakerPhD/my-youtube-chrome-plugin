// Run with: node --test tests/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractInitialJson, findKey } = require('../extension/src/ai-detect.js');

test('extracts "var x = {...};" from a script tag', () => {
  const html = '<script nonce="a">var ytInitialData = {"a":1,"b":{"c":[1,2,{"d":"}"}]}};</script>';
  assert.deepEqual(extractInitialJson(html, 'ytInitialData'), { a: 1, b: { c: [1, 2, { d: '}' }] } });
});

test('extracts window["x"] = {...} form', () => {
  const html = '<script>window["ytInitialData"] = {"ok":true};</script>';
  assert.deepEqual(extractInitialJson(html, 'ytInitialData'), { ok: true });
});

test('handles braces and escaped quotes inside strings', () => {
  const html = 'var ytInitialPlayerResponse = {"s":"a \\"quoted\\" {brace} };</script>","n":2};var meta = 1;';
  assert.deepEqual(extractInitialJson(html, 'ytInitialPlayerResponse'), { s: 'a "quoted" {brace} };</script>', n: 2 });
});

test('skips a mention that is not an assignment of JSON', () => {
  const html = 'if (window.ytInitialData = null) {}; var ytInitialData = {"real":1};';
  assert.deepEqual(extractInitialJson(html, 'ytInitialData'), { real: 1 });
});

test('returns null when absent or unparseable', () => {
  assert.equal(extractInitialJson('<html></html>', 'ytInitialData'), null);
  assert.equal(extractInitialJson('var ytInitialData = {"a":', 'ytInitialData'), null);
  assert.equal(extractInitialJson(null, 'ytInitialData'), null);
});

test('findKey finds a key at any depth, or undefined', () => {
  const obj = { a: [{ b: { target: { x: 1 } } }], c: { target: 'not first in DFS order?' } };
  assert.ok(findKey(obj, 'target') !== undefined);
  assert.deepEqual(findKey({ a: [{ b: { target: { x: 1 } } }] }, 'target'), { x: 1 });
  assert.equal(findKey({ a: 1 }, 'target'), undefined);
  assert.equal(findKey(null, 'target'), undefined);
});
