# My YouTube Chrome Plugin

YouTube getting annoying. Hope this fixes it.

A Chrome extension (Manifest V3, plain JavaScript, no build step, no dependencies) that hides videos on YouTube:

1. **Low view count:** videos with fewer views than a threshold you set (default 1,000).
2. **AI-labeled:** videos YouTube has labeled as made with AI / altered or synthetic.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome (or any Chromium browser: Edge, Brave, ...).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the **`extension`** folder inside this repository (the folder that contains `manifest.json`).
5. Pin the extension (puzzle-piece icon → pin) so its popup is one click away.
6. Open or reload a YouTube tab.

To update after pulling new code, click the reload arrow on the extension's card in `chrome://extensions`, then reload your YouTube tabs.

## Using it

Click the toolbar icon to open the popup. Changes apply immediately, with no page reload.

| Setting | Default | What it does |
| --- | --- | --- |
| Minimum views: on/off | on | Hide videos with fewer views than the threshold. |
| Threshold | 1,000 | The minimum view count. |
| Apply on: Watch sidebar / Home / Search | sidebar only | Where the views filter runs. |
| AI-labeled videos: on/off | on | Hide videos YouTube has labeled as AI-generated or altered. |
| Apply on: Watch sidebar / Home / Search | sidebar only | Where the AI filter runs. Each video it checks costs one page fetch, so turning on Home and Search means more fetches. |
| While a video is being checked | Show it, hide if labeled | "Hide it until checked" keeps items invisible until their check returns: no flash of AI videos, but lists fill in more slowly. |
| Title keywords | off | Also hide videos whose title contains one of your keywords (one per line, case-insensitive, whole words, e.g. `#ai`, `AI generated`). No fetch needed. |
| Debug | off | Instead of hiding, dim filtered videos and label each with the reason (e.g. "Filtered: 532 views < 1,000"). Items being checked get a blue outline. |

The popup also shows how many videos are hidden on the current page (split by reason), how many AI checks are queued, whether checks are paused because YouTube is rate-limiting, and how many results are cached. **Clear AI cache** forgets all cached results.

Settings are stored in `chrome.storage.sync` (they follow your Chrome profile). AI check results are cached per video in `chrome.storage.local` for 7 days.

### What is never hidden

- Live streams ("1.2K watching") and upcoming premieres or streams ("Scheduled for ...", "12 waiting") are never hidden by the views filter.
- The video you are watching is never touched; only list items are.
- Playlists and mixes are skipped.
- If a view count can't be read, or an AI check fails, the video stays visible.

## How it works

### View counts

`extension/src/viewcount.js` parses the text YouTube puts on each item:

- visible text: `1.2K views`, `3M views`, `1,234 views`, `No views`, `1.9B views`
- the accessibility label on newer items: `670 thousand views`, `1.9 million views`
- the bare count in search results: `72K` (accepted only from the metadata slot that holds views)
- live (`43 watching`) and upcoming (`Scheduled for ...`, `Premieres in ...`, `12 waiting`) are recognized and exempt

English is supported. Each language is one entry in the `LOCALES` table at the top of the file (number separators, multiplier words such as `K`/`thousand`, and the words for views/watching/waiting). To add one, copy the `en` entry, translate it, and register it under its language code. Pages in an unsupported language parse nothing, so nothing gets hidden by the views filter.

### AI labels

YouTube shows its AI label on the watch page (under the player, as an overlay on Shorts, or in the expanded description's "How this was made" section), **not on list items**. I checked the sidebar, home grid, search results and Shorts shelves in December 2026. None of them showed an AI badge, and the search-result data for a video reported as labeled had no badge field at all. If YouTube adds one, put its selector in `CONFIG.aiListBadge` and matching items are hidden without a lookup.

So for each video in a list where the AI filter is on, the content script:

1. Checks the cache (`chrome.storage.local`, key `ai:<videoId>`, 7-day TTL; expired entries are pruned).
2. Otherwise fetches `/watch?v=<id>` (same origin, sent with your YouTube cookies), pulls `ytInitialData` and `ytInitialPlayerResponse` out of the HTML, and runs **`detectAiLabel()`** in `extension/src/ai-detect.js`. That is the one function to edit when YouTube changes its data.
3. Runs at most 3 fetches at a time and queues the rest. On HTTP 429, 5xx, a network error, or a redirect (YouTube's "unusual traffic" page), it pauses the queue: 5 s, doubling up to 5 minutes, with jitter. Each video is retried up to 2 times. **A video whose check fails stays visible.** Lookups for videos that left the screen are dropped.

`detectAiLabel()` currently treats a video as labeled if either of these is in its watch-page data:

- the main video's title block has a badge `videoPrimaryInfoRenderer.badges[].metadataBadgeRenderer` whose `label` is `AI` (or whose accessibility label says "made with AI"). This should be the label under the player.
- a `howThisWasMadeSectionViewModel` (the description's "How this was made" section) that links to YouTube's AI-disclosure help article (`/youtube/answer/15447836`, so it works in any language) or says "Made with AI", "Altered or synthetic content", "altered or fully generated" or "digitally generated". The same section type is used for "Auto-dubbed" notes, which link to a different article and don't count.

It ignores the words "AI" in titles, hashtags, and YouTube's own "AI-generated video summary" panel. The unit tests check that against real pages.

> **Not verified on a labeled page.** I could not see any AI label in the data YouTube served to the environment I built this in. That environment was signed out, from a cloud IP that YouTube was bot-checking: the player response was always a "Sign in to confirm you're not a bot" stub, and most watch-page fetches were redirected to the "unusual traffic" page. The field names above are the ones two open-source projects report reading ([SlopStop](https://github.com/liaocm/SlopStop) and [MixMusic](https://github.com/fzn0x/mixmusic/pull/160)). I confirmed the parts I could: these fields are absent on unlabeled pages, and the extraction, caching, queueing and hiding work end to end. But a video those projects list as labeled (`NWuajLluF_E`) came back here with no label fields at all. Please run the check below once on a video you can see is labeled.

**Checking the detector on a labeled video.** Open a video that shows the AI label, open DevTools (F12) → Console, and paste:

```js
(async () => {
  const id = new URLSearchParams(location.search).get('v') || location.pathname.split('/')[2];
  const html = await (await fetch('/watch?v=' + id)).text();
  const grab = (name) => {
    const at = html.indexOf(name + ' = {'); if (at < 0) return null;
    const i = html.indexOf('{', at); let depth = 0, str = false;
    for (let j = i; j < html.length; j++) {
      const c = html[j];
      if (str) { if (c === '\\') j++; else if (c === '"') str = false; continue; }
      if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return JSON.parse(html.slice(i, j + 1));
    }
  };
  const re = /\bAI\b|made with ai|synthetic|altered|15447836|howThisWasMade/i;
  const skip = /secondaryResults|endScreen|autoplay|commentsEntityPayload/;
  const walk = (o, p) => {
    if (skip.test(p)) return;
    if (o && typeof o === 'object') for (const k in o) { if (re.test(k)) console.log(p + '.' + k); walk(o[k], p + '.' + k); }
    else if (typeof o === 'string' && re.test(o)) console.log(p, '=>', o.slice(0, 120));
  };
  walk(grab('ytInitialData'), 'ytInitialData');
  walk(grab('ytInitialPlayerResponse'), 'ytInitialPlayerResponse');
})();
```

It prints every field path that mentions AI, synthetic or altered content, skipping the recommendations. If the label lives somewhere other than the two places above, adjust `AI_RULES` / `detectAiLabel()` in `ai-detect.js`, and add a trimmed copy of that page to `tests/fixtures/` with a test.

**Cost.** Each check downloads one watch page (about 1.3–1.5 MB). A watch page's sidebar is about 20 checks the first time, then cached. That's why the AI filter defaults to the sidebar only. YouTube may rate-limit heavy use, and the extension backs off when it does. A much lighter option would be the `youtubei/v1/next` API with a field mask (about 1 KB per video). I didn't use it because the brief asked for the watch page.

**Title keywords** (optional, off by default) are matched locally against titles, with no fetch: case-insensitive, whole words, so `#ai` doesn't match `#aircraft`.

### Page changes

YouTube is a single-page app and adds items as you scroll. The content script uses a debounced `MutationObserver` (80 ms, at most 400 ms between scans) plus YouTube's `yt-navigate-start` / `yt-navigate-finish` events.

### Selectors

All YouTube selectors are in the `CONFIG` object at the top of `extension/src/content.js`. They were checked against live pages in December 2026:

- Watch sidebar: `ytd-watch-next-secondary-results-renderer` containing `yt-lockup-view-model` items (the older `ytd-compact-video-renderer` is still supported).
- Home: `ytd-browse[page-subtype="home"]` with `ytd-rich-item-renderer` wrapping `yt-lockup-view-model` (older: `ytd-rich-grid-media`).
- Search: `ytd-search` with `ytd-video-renderer` items, plus Shorts shelves (`ytm-shorts-lockup-view-model-v2`).

When YouTube changes its markup, that object is the place to fix it. Debug mode helps: anything the extension recognizes gets a reason label or outline.

## Permissions

- `storage`: settings and the AI-check cache.
- The content script runs only on `https://www.youtube.com/*`. That match pattern is the extension's only host access. The AI checks are same-origin requests from that page, so no separate `host_permissions` entry is needed.

No background service worker, no remote code, no analytics. The only network requests the extension makes are the AI-check fetches to youtube.com.

## Tests

Unit tests use Node's built-in test runner (Node 18+; no packages to install):

```bash
node --test tests/*.test.js
```

They cover the view-count parser (sample strings copied from real pages), title-keyword matching, JSON extraction from watch-page HTML, and the AI-label detector (with trimmed real watch pages in `tests/fixtures/`).

## Files

```
extension/
  manifest.json
  src/
    settings.js     defaults + load/save (shared by popup and content script)
    viewcount.js    view-count parser (locale table at the top)
    keywords.js     title keyword matching
    ai-detect.js    JSON extraction + detectAiLabel()
    content.js      CONFIG (all selectors) + filtering, AI-check queue and cache
    content.css     hidden / dimmed / debug-label styles
  popup/            popup.html, popup.css, popup.js
  icons/
tests/              node --test unit tests; fixtures/ holds trimmed real watch-page data
```
