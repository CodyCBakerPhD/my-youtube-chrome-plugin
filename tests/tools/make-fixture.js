#!/usr/bin/env node
'use strict';
// Turn a saved YouTube watch page into a test fixture.
//
//   1. Open a video that shows YouTube's AI label, in Chrome, and press F5 on it
//      (after clicking around YouTube, the page source is still the first page's).
//   2. Ctrl+S / Cmd+S, "Webpage, HTML only", save it somewhere.
//   3. node tests/tools/make-fixture.js saved-page.html labeled-<videoId>
//
// That writes tests/fixtures/labeled-<videoId>.json. Every labeled-*.json file
// becomes a test that the AI detector must flag (tests/ai-detect.test.js), and
// the browser tests use it as the "labeled" page.

const fs = require('fs');
const path = require('path');
const { fromHtml, trim, videoIdOf, MAYBE_LABEL } = require('./watch-data');
const { detectAiLabel } = require('../../extension/src/ai-detect.js');

const [input, name, ...rest] = process.argv.slice(2);
if (!input || !name || rest.length) {
  console.error('Usage: node tests/tools/make-fixture.js <saved-watch-page.html> <fixture-name>');
  process.exit(2);
}

const page = fromHtml(fs.readFileSync(input, 'utf8'));
if (!page.ytInitialData && !page.ytInitialPlayerResponse) {
  console.error('No ytInitialData or ytInitialPlayerResponse found in that file. Save the page as "HTML only" from the watch page itself.');
  process.exit(1);
}

const trimmed = trim(page);
const videoId = videoIdOf(page);
const out = Object.assign({ _note: `Trimmed from the real watch page of ${videoId || 'an unknown video'}, saved ${new Date().toISOString().slice(0, 10)}.` }, trimmed);
const file = path.join(__dirname, '..', 'fixtures', name.replace(/\.json$/, '') + '.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');

const verdict = detectAiLabel(trimmed.ytInitialData || null, trimmed.ytInitialPlayerResponse || null);
console.log(`Wrote ${path.relative(process.cwd(), file)} (${Math.round(fs.statSync(file).size / 1024)} KB) for video ${videoId || '(unknown)'}.`);
console.log(`Detector says: ${verdict.ai ? 'AI label found (' + verdict.reason + ')' : 'no AI label'}.`);
if (/^labeled-/.test(path.basename(file)) && !verdict.ai) {
  const hits = JSON.stringify(trimmed).match(new RegExp(MAYBE_LABEL.source, 'gi')) || [];
  console.log(`The tests will fail until detectAiLabel() in extension/src/ai-detect.js recognizes this page.`);
  console.log(`Possible label text in the data: ${hits.length ? [...new Set(hits)].join(', ') : 'none of the known markers'}.`);
}
