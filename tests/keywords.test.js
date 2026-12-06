// Run with: node --test "tests/*.test.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { matchKeyword } = require('../extension/src/keywords.js');

const DEFAULTS = ['#ai', '#aigenerated', 'AI generated', 'AI-generated', 'made with AI'];

test('matches hashtags and phrases case-insensitively', () => {
  assert.equal(matchKeyword('Ranking funniest Sora videos #shorts #AI #funny', DEFAULTS), '#ai');
  assert.equal(matchKeyword('This AI Generated Cat Is Wild', DEFAULTS), 'AI generated');
  assert.equal(matchKeyword('An ai-generated short film', DEFAULTS), 'AI-generated');
  assert.equal(matchKeyword('Trailer (Made With AI)', DEFAULTS), 'made with AI');
});

test('whole words only', () => {
  assert.equal(matchKeyword('Best #aircraft landings', DEFAULTS), null);
  assert.equal(matchKeyword('He said AI generatedness is a word', ['AI generated']), null);
  assert.equal(matchKeyword('She said hi', ['ai']), null);
  assert.equal(matchKeyword('Tips for #ai_art', ['#ai']), null);
  assert.equal(matchKeyword('foo#ai', ['#ai']), null);
});

test('empty and odd input', () => {
  assert.equal(matchKeyword('', DEFAULTS), null);
  assert.equal(matchKeyword('Anything', []), null);
  assert.equal(matchKeyword('Anything', null), null);
  assert.equal(matchKeyword('Price (USD)?', ['(USD)?']), '(USD)?'); // regex characters are literal
  assert.equal(matchKeyword('x', ['  ', '']), null);
});
