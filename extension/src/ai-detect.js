/*
 * AI-label detection from a fetched watch page. Pure functions, no DOM, so the
 * same file runs as a content script and under Node for the unit tests.
 *
 * Everything that depends on YouTube's data shape is in detectAiLabel() at the
 * bottom of this file. When YouTube renames a field, that is the one place to edit.
 */
(function (root) {
  'use strict';

  /**
   * Pull a JSON object assigned to a global in the page HTML, e.g.
   *   var ytInitialData = {...};
   *   window["ytInitialData"] = {...};
   * Uses brace matching instead of a regex so nested "};" inside strings can't cut it short.
   * Returns null if the variable isn't there or doesn't parse.
   */
  function extractInitialJson(html, varName) {
    if (typeof html !== 'string') return null;
    const markers = [
      'var ' + varName + ' = ',
      'window["' + varName + '"] = ',
      varName + ' = ',
    ];
    for (const marker of markers) {
      let from = 0;
      for (;;) {
        const at = html.indexOf(marker, from);
        if (at < 0) break;
        from = at + marker.length;
        let i = from;
        while (i < html.length && (html[i] === ' ' || html[i] === '\n')) i++;
        if (html[i] !== '{') continue;
        const end = matchBrace(html, i);
        if (end < 0) continue;
        try {
          return JSON.parse(html.slice(i, end + 1));
        } catch (_) {
          // Not JSON at this spot (e.g. inside a script that only mentions the name). Keep looking.
        }
      }
    }
    return null;
  }

  /** Index of the "}" closing the "{" at `start`, skipping string contents. -1 if unbalanced. */
  function matchBrace(s, start) {
    let depth = 0;
    let inStr = false;
    for (let i = start; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      if (inStr) {
        if (ch === 92 /* \ */) i++;
        else if (ch === 34 /* " */) inStr = false;
        continue;
      }
      if (ch === 34) inStr = true;
      else if (ch === 123 /* { */) depth++;
      else if (ch === 125 /* } */) {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  /**
   * Depth-first search for the first value stored under `key` anywhere in `obj`.
   * Searching by key rather than by full path keeps detection working when
   * YouTube moves a renderer to a different parent.
   */
  function findKey(obj, key, maxDepth) {
    const limit = maxDepth == null ? 40 : maxDepth;
    const stack = [[obj, 0]];
    while (stack.length) {
      const [node, depth] = stack.pop();
      if (node === null || typeof node !== 'object' || depth > limit) continue;
      if (!Array.isArray(node) && Object.prototype.hasOwnProperty.call(node, key)) return node[key];
      for (const k in node) {
        const v = node[k];
        if (v !== null && typeof v === 'object') stack.push([v, depth + 1]);
      }
    }
    return undefined;
  }

  /** Every value stored under `key` anywhere in `obj`. */
  function findAllKeys(obj, key, maxDepth) {
    const limit = maxDepth == null ? 40 : maxDepth;
    const out = [];
    const stack = [[obj, 0]];
    while (stack.length) {
      const [node, depth] = stack.pop();
      if (node === null || typeof node !== 'object' || depth > limit) continue;
      if (!Array.isArray(node) && Object.prototype.hasOwnProperty.call(node, key)) out.push(node[key]);
      for (const k in node) {
        const v = node[k];
        if (v !== null && typeof v === 'object') stack.push([v, depth + 1]);
      }
    }
    return out;
  }

  // ===========================================================================
  // detectAiLabel(): the one place that knows how YouTube marks AI content.
  // ===========================================================================
  const AI_RULES = {
    // Label under the player (long-form, since May 2026): a badge on the main video's
    // title block, videoPrimaryInfoRenderer.badges[].metadataBadgeRenderer.
    titleBadgeLabel: /^AI$/,
    titleBadgeA11y: /\bmade with ai\b/i,
    // "How this was made" section in the expanded description. The same section type
    // is also used for non-AI notes (e.g. "Auto-dubbed"), so it only counts when it
    // links to the AI help article or uses the AI wording.
    howMadeKey: 'howThisWasMadeSectionViewModel',
    aiHelpArticle: /\/youtube\/answer\/15447836(?![0-9])/,
    aiWording: /\bmade with ai\b|altered or synthetic|altered or fully generated|digitally generated/i,
  };

  /**
   * @param {object|null} data    ytInitialData of the video's watch page
   * @param {object|null} player  ytInitialPlayerResponse of the same page
   * @returns {{ai: boolean, reason: string}}
   */
  function detectAiLabel(data, player) {
    for (const primary of findAllKeys(data, 'videoPrimaryInfoRenderer')) {
      for (const b of (primary && primary.badges) || []) {
        const m = b && b.metadataBadgeRenderer;
        if (!m) continue;
        const a11y = (m.accessibilityData && m.accessibilityData.label) || '';
        if (AI_RULES.titleBadgeLabel.test(m.label || '') || AI_RULES.titleBadgeA11y.test(a11y)) {
          return { ai: true, reason: 'AI label under the player' };
        }
      }
    }
    for (const root of [data, player]) {
      for (const section of findAllKeys(root, AI_RULES.howMadeKey)) {
        const text = JSON.stringify(section);
        if (AI_RULES.aiHelpArticle.test(text) || AI_RULES.aiWording.test(text)) {
          return { ai: true, reason: 'AI disclosure in description ("How this was made")' };
        }
      }
    }
    return { ai: false, reason: '' };
  }

  const api = { extractInitialJson, findKey, findAllKeys, detectAiLabel, AI_RULES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTF = Object.assign(root.YTF || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
