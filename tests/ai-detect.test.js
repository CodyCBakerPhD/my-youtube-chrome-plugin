// Run with: node --test tests/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { detectAiLabel } = require('../extension/src/ai-detect.js');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8')).ytInitialData;
}

// --- Real pages (trimmed), fetched signed out on 2026-12-06 -------------------

test('real page: ordinary video is not labeled', () => {
  assert.deepEqual(detectAiLabel(fixture('unlabeled-plain.json'), null), { ai: false, reason: '' });
});

test('real page: "#ai" hashtag and YouTube\'s "AI-generated video summary" are not a label', () => {
  const data = fixture('unlabeled-ai-summary.json');
  // Guard: the fixture really contains the trap text.
  assert.match(JSON.stringify(data), /AI-generated video summary/);
  assert.equal(detectAiLabel(data, null).ai, false);
});

test('real page: AI in the title/description alone is not a label', () => {
  const data = fixture('unlabeled-veo-photoreal.json');
  assert.match(JSON.stringify(data), /AI-generated/);
  assert.equal(detectAiLabel(data, null).ai, false);
});

test('missing data never throws', () => {
  assert.deepEqual(detectAiLabel(null, null), { ai: false, reason: '' });
  assert.deepEqual(detectAiLabel({}, { playabilityStatus: { status: 'LOGIN_REQUIRED' } }), { ai: false, reason: '' });
});

// --- Label shapes ------------------------------------------------------------
// These shapes are the ones two open-source projects report reading from YouTube
// (SlopStop: title badge + section wording; MixMusic: section linking to help
// article 15447836). They were NOT seen in any page fetched while building this
// extension (see README), so they are injected into a real unlabeled page here.

function withTitleBadge(data, badge) {
  const copy = JSON.parse(JSON.stringify(data));
  const primary = copy.contents.twoColumnWatchNextResults.results.results.contents.find((c) => c.videoPrimaryInfoRenderer);
  primary.videoPrimaryInfoRenderer.badges = [{ metadataBadgeRenderer: badge }];
  return copy;
}

function withHowMadeSection(data, section) {
  const copy = JSON.parse(JSON.stringify(data));
  const panel = copy.engagementPanels.find((p) => p.engagementPanelSectionListRenderer.panelIdentifier === 'engagement-panel-structured-description');
  panel.engagementPanelSectionListRenderer.content.structuredDescriptionContentRenderer.items.push({ howThisWasMadeSectionViewModel: section });
  return copy;
}

function link(url) {
  return { commandRuns: [{ onTap: { innertubeCommand: { urlEndpoint: { url } } } }] };
}

test('title badge "AI" (label under the player) counts', () => {
  const data = withTitleBadge(fixture('unlabeled-plain.json'), {
    style: 'BADGE_STYLE_TYPE_SIMPLE', label: 'AI', accessibilityData: { label: 'Content was made with AI' },
  });
  assert.deepEqual(detectAiLabel(data, null), { ai: true, reason: 'AI label under the player' });
});

test('other title badges do not count', () => {
  for (const label of ['4K', 'CC', 'New', 'AIR', 'Paid promotion']) {
    const data = withTitleBadge(fixture('unlabeled-plain.json'), { style: 'BADGE_STYLE_TYPE_SIMPLE', label });
    assert.equal(detectAiLabel(data, null).ai, false, label);
  }
});

test('"How this was made" section with AI wording counts', () => {
  const data = withHowMadeSection(fixture('unlabeled-plain.json'), {
    bodyHeader: { content: 'Made with AI' },
    bodyText: { content: 'Sounds or visuals were altered or fully generated' },
  });
  assert.equal(detectAiLabel(data, null).ai, true);
  const older = withHowMadeSection(fixture('unlabeled-plain.json'), {
    bodyHeader: { content: 'Altered or synthetic content' },
    bodyText: { content: 'Sound or visuals were significantly edited or digitally generated.' },
  });
  assert.equal(detectAiLabel(older, null).ai, true);
});

test('"How this was made" section linking to the AI help article counts in any language', () => {
  const data = withHowMadeSection(fixture('unlabeled-plain.json'), {
    bodyHeader: { content: 'Hecho con IA' },
    bodyText: Object.assign({ content: 'Más información' }, link('https://support.google.com/youtube/answer/15447836?hl=es')),
  });
  assert.equal(detectAiLabel(data, null).ai, true);
});

test('"How this was made" used for Auto-dubbed does not count', () => {
  const data = withHowMadeSection(fixture('unlabeled-plain.json'), {
    bodyHeader: { content: 'Auto-dubbed' },
    bodyText: Object.assign({ content: 'Audio tracks for some languages were automatically generated. Learn more' }, link('https://support.google.com/youtube/answer/15569972')),
  });
  assert.equal(detectAiLabel(data, null).ai, false);
});

test('help-article match is exact (no prefix matches)', () => {
  const data = withHowMadeSection(fixture('unlabeled-plain.json'), {
    bodyHeader: { content: 'Something else' },
    bodyText: Object.assign({ content: 'x' }, link('https://support.google.com/youtube/answer/154478361')),
  });
  assert.equal(detectAiLabel(data, null).ai, false);
});

test('the section is also found in the player response', () => {
  const player = { someContainer: { howThisWasMadeSectionViewModel: { bodyHeader: { content: 'Made with AI' } } } };
  assert.equal(detectAiLabel(null, player).ai, true);
});

// --- Real labeled pages ------------------------------------------------------
// Each tests/fixtures/labeled-*.json is a trimmed real watch page that showed
// YouTube's AI label. Make one with tests/tools/make-fixture.js.

const labeledFixtures = fs.readdirSync(path.join(__dirname, 'fixtures')).filter((f) => /^labeled-.*\.json$/.test(f));

if (!labeledFixtures.length) {
  test.todo('real labeled page: none saved yet (see tests/tools/make-fixture.js)');
}

for (const name of labeledFixtures) {
  test(`real labeled page: ${name} is flagged`, () => {
    const f = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
    const verdict = detectAiLabel(f.ytInitialData || null, f.ytInitialPlayerResponse || null);
    assert.equal(verdict.ai, true, f._note);
  });
}
