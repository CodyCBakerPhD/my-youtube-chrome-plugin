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

AI_SECTION_PLACEHOLDER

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
node --test "tests/*.test.js"
```

They cover the view-count parser (sample strings copied from real pages), JSON extraction from watch-page HTML, and the AI-label detector.

## Files

```
extension/
  manifest.json
  src/
    settings.js     defaults + load/save (shared by popup and content script)
    viewcount.js    view-count parser (locale table at the top)
    ai-detect.js    JSON extraction + detectAiLabel()
    content.js      CONFIG (all selectors) + filtering, AI-check queue and cache
    content.css     hidden / dimmed / debug-label styles
  popup/            popup.html, popup.css, popup.js
  icons/
tests/              node --test unit tests
```
