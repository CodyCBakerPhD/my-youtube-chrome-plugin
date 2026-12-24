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
| Apply on: Watch page / Home / Search | all three | Where the views filter runs. "Watch page" is the sidebar next to a video plus the suggestions the player itself shows: the grid when a video ends, and the "more videos" grid in fullscreen. |
| AI-labeled videos: on/off | on | Hide videos YouTube has labeled as AI-generated or altered. |
| Apply on: Watch page / Home / Search | all three | Where the AI filter runs. Each video it checks costs one page fetch (see **Cost** below); untick Home and Search to make fewer. |
| While a video is being checked | Show it, hide if labeled | "Hide it until checked" keeps items invisible until their check returns: no flash of AI videos, but lists fill in more slowly. |
| Title keywords | off | Also hide videos whose title contains one of your keywords (one per line, case-insensitive, whole words, e.g. `#ai`, `AI generated`). No fetch needed. |
| Debug | off | Instead of hiding, dim filtered videos and label each with the reason (e.g. "Filtered: 532 views < 1,000"). Items being checked get a blue outline. |

The popup also shows how many videos are hidden on the current page (split by reason), how many AI checks are queued, whether checks are paused because YouTube is rate-limiting, and how many results are cached. **Clear AI cache** forgets all cached results.

Settings are stored in `chrome.storage.sync` (they follow your Chrome profile). Once you change any setting in the popup, all of them are saved, so a later version with new defaults keeps your choices. AI check results are cached per video in `chrome.storage.local` for 7 days.

### What is never hidden

- Live streams ("1.2K watching") and upcoming premieres or streams ("Scheduled for ...", "12 waiting") are never hidden by the views filter.
- Movies (YouTube's "Free with ads" films) are never hidden by the views filter either: they show a genre and year ("Animation 2016") instead of a view count.
- The video you are watching is never touched; only list items are.
- The "Up next" card that counts down to the next video when autoplay is on. Hiding the card would not stop that video from playing.
- Playlists and mixes are skipped.
- If a view count can't be read, or an AI check fails, the video stays visible.

## How it works

### View counts

`extension/src/viewcount.js` parses the text YouTube puts on each item:

- visible text: `1.2K views`, `3M views`, `1,234 views`, `No views`, `1.9B views`
- the accessibility label on newer items: `670 thousand views`, `1.9 million views`
- the bare count in search results: `72K` (accepted only from the metadata slot that holds views)
- the bare count on the player's end-screen tiles: `76 • 1d ago` (count, then age)
- live (`43 watching`) and upcoming (`Scheduled for ...`, `Premieres in ...`, `12 waiting`) are recognized and exempt
- a movie's `Animation 2016` and `Free with ads` are not counts, so movies are left alone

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

It prints every field path that mentions AI, synthetic or altered content, skipping the recommendations. If the label lives somewhere other than the two places above, adjust `AI_RULES` / `detectAiLabel()` in `ai-detect.js`. Then save that page as a test (see [Adding a real AI-labeled video](#adding-a-real-ai-labeled-video)).

**Cost.** Each check downloads one watch page (about 1.3–1.5 MB). A watch page's sidebar is about 20 checks the first time, then cached. The home feed and search results add more, and keep adding as you scroll; unticking Home and Search under the AI filter's "Apply on" limits checks to the watch page. The end screen repeats videos from the sidebar (all 12 of 12 on the page I looked at), so it adds few checks or none. YouTube may rate-limit heavy use, and the extension backs off when it does. A much lighter option would be the `youtubei/v1/next` API with a field mask (about 1 KB per video). I didn't use it because the brief asked for the watch page.

**Title keywords** (optional, off by default) are matched locally against titles, with no fetch: case-insensitive, whole words, so `#ai` doesn't match `#aircraft`.

### Page changes

YouTube is a single-page app and adds items as you scroll. The content script uses a debounced `MutationObserver` (80 ms, at most 400 ms between scans) plus YouTube's `yt-navigate-start` / `yt-navigate-finish` events.

### Selectors

All YouTube selectors are in the `CONFIG` object at the top of `extension/src/content.js`. They were checked against live pages in December 2026:

- Watch sidebar: `ytd-watch-next-secondary-results-renderer` containing `yt-lockup-view-model` items (the older `ytd-compact-video-renderer` is still supported).
- Suggestions inside the player (`.html5-video-player`): `a.ytp-modern-videowall-still` tiles, which the player uses for both the end screen (`.html5-endscreen`) and the fullscreen grid (`.ytp-fullscreen-grid`). A hidden tile's place is taken by the next suggestion. The older end screen's `a.ytp-videowall-still` tiles are supported from the player's source code only: YouTube did not serve me that layout, and since the player positions those tiles itself, a hidden one leaves a gap.
- Home: `ytd-browse[page-subtype="home"]` with `ytd-rich-item-renderer` wrapping `yt-lockup-view-model` (older: `ytd-rich-grid-media`).
- Search: `ytd-search` with `ytd-video-renderer` items, plus Shorts shelves (`ytm-shorts-lockup-view-model-v2`).

When YouTube changes its markup, that object is the place to fix it. Debug mode helps: anything the extension recognizes gets a reason label or outline.

## Permissions

- `storage`: settings and the AI-check cache.
- The content script runs only on `https://www.youtube.com/*`. That match pattern is the extension's only host access. The AI checks are same-origin requests from that page, so no separate `host_permissions` entry is needed.

No background service worker, no remote code, no analytics. The only network requests the extension makes are the AI-check fetches to youtube.com.

## Tests

There are three kinds. The extension still has no dependencies: Playwright, used by the browser tests, is a development dependency in `package.json` and is not part of the folder you load into Chrome.

| Tests | Runs | Command |
| --- | --- | --- |
| Unit tests | every push to `main` and every pull request (workflow "Tests") | `npm test` |
| Browser tests | every push to `main` and every pull request (workflow "Tests") | `npm run test:e2e` |
| Live YouTube check | daily at 12:17 UTC, on pull requests that change the extension, or by hand | `npm run check:live` |

The unit tests need only Node 20+. For the browser tests and the live check, run this once first:

```bash
npm ci
```

```bash
npx playwright install chromium
```

**Unit tests** (`tests/*.test.js`) cover the view-count parser (sample strings copied from real pages), the default settings, title-keyword matching, JSON extraction from watch-page HTML, and the AI-label detector (with trimmed real watch pages in `tests/fixtures/`).

**Browser tests** (`tests/e2e/extension.test.js`) start Chromium with the extension loaded and open stand-in YouTube pages (`tests/e2e/mock-youtube.js`, copied from YouTube's markup of December 2026). Nothing goes to the network: page loads and the extension's AI lookups are answered by the test, so the results are the same every run. They check:
- the views filter on search results, Shorts, the watch sidebar, the player's end screen and fullscreen grid, and the home grid;
- that live streams, premieres and videos with no count are never hidden;
- debug mode, and that settings changes apply without a reload;
- the AI filter: labeled videos hidden, results cached, at most 3 lookups at a time, "hide until checked" showing nothing before its check, and failed lookups (429, the "unusual traffic" redirect, 403) leaving videos visible;
- the keyword list, videos added while scrolling, in-app navigation, and the popup (hidden count, saving settings).

`tests/e2e/live-check.test.js` runs the same way and tests the live check's own verdict: videos without a view count don't make it report "broken", and a count the extension can't read does.

**Live YouTube check** (`tests/e2e/live-check.js`) loads the extension and opens a real search page and a real watch page. It checks that:
- the extension handles the videos on each page, including the player's suggestion tiles when the player has drawn them (the current player draws them at page load for its fullscreen grid; the end screen proper needs a video to finish, which the check can't do);
- it reads a view count on the videos that have one. YouTube's own page data says which those are: movies, live streams and premieres have none, and are listed in the result instead of counted as failures;
- the view counts it reads agree with the exact counts in YouTube's own page data, allowing for YouTube's rounding;
- hiding works;
- the watch-page data still has what the AI detector reads, an ordinary video is not flagged, and every video in `tests/e2e/known-ai-videos.json` is.

It ends with one of three results:
- **passed**;
- **broken**: YouTube changed something, and the details name the part of `CONFIG` or the detector to look at. When a view count could not be read, they also quote a video it happened on, and the run log lists up to ten;
- **blocked**: YouTube refused the search page on 3 tries a minute apart, so the extension could not be checked. That is not an extension bug.

If only the watch page is refused, the sidebar, end-screen and AI-data checks are marked **skipped** and the run still passes, because the search check did run. The skips show in the run's summary on the Actions tab. They don't send an email.

Screenshots and the result are saved with each run.

### Failure emails

When the daily check fails (broken, blocked, crashed, or a setup step failed), the workflow emails you the same way as the historia repository does: the `dawidd6/action-send-mail` action, sending through Gmail's SMTP server. The subject says which kind of failure it was, for example `CI Failure: YouTube Filter Daily Check (blocked)`. The body has the check's summary and a link to the run. You get one email per failing day. Pull-request runs never send email.

It needs the same two repository secrets as historia. Secrets aren't shared between repositories, so add them to this one too: **Settings → Secrets and variables → Actions → New repository secret**:
- `MAIL_USERNAME`: the Gmail address that sends the mail;
- `MAIL_PASSWORD`: that account's app password.

The recipient address is in `.github/workflows/daily-youtube-check.yml` (`to:`), as in historia.

Also good to know:
- **Scheduled runs only start once the workflow is on `main`.** After merging, you can start one straight away: Actions tab → "Daily YouTube check" → "Run workflow".
- **To test the email setup,** tick "Send the email even if the check passes" in that "Run workflow" form. You get an email with a subject starting "Test email:". If none arrives, the run's "NotifyOnFailure" job log shows the SMTP error.
- GitHub may also send its own "run failed" email for scheduled runs, depending on the "Actions" section of your [GitHub notification settings](https://github.com/settings/notifications).
- GitHub pauses scheduled workflows in a public repository after 60 days without commits. It emails a warning first, and "Enable workflow" on the Actions tab turns it back on.
- To change the time, edit the `cron` line in `.github/workflows/daily-youtube-check.yml` (it is in UTC).

### Adding a real AI-labeled video

No real labeled page is in the tests yet (see "Not verified on a labeled page" above). To add one:

1. Open a video that shows YouTube's AI label and press F5 on it. After clicking around YouTube, the page source still belongs to the first page you opened.
2. Save it with Ctrl+S / Cmd+S, choosing "Webpage, HTML only".
3. Turn it into a fixture:

   ```bash
   node tests/tools/make-fixture.js path/to/saved-page.html labeled-VIDEOID
   ```

   That writes `tests/fixtures/labeled-VIDEOID.json`. Every `labeled-*.json` becomes a unit test that the detector must flag, and the browser tests use it as their labeled page. The tool tells you whether the detector already recognizes it. If it doesn't, it lists the label-like text it found, so you know what to change in `detectAiLabel()`.
4. Add the video ID to `tests/e2e/known-ai-videos.json`. From then on, the daily check fails if YouTube's live data for that video stops being detected, and it saves the page data with the run so the detector can be fixed.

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
tests/
  *.test.js         unit tests (node --test)
  fixtures/         trimmed real watch-page data
  e2e/
    extension.test.js   browser tests on stand-in pages
    live-check.test.js  browser tests of the live check's verdict
    mock-youtube.js     the stand-in pages
    live-check.js       daily check against live YouTube
    known-ai-videos.json  videos the daily check must detect as AI-labeled
    harness.js          starts Chromium with the extension
  tools/
    make-fixture.js     saved watch page -> tests/fixtures/*.json
.github/
  workflows/tests.yml               unit + browser tests on pushes and PRs
  workflows/daily-youtube-check.yml daily live check, email on failure
package.json        test tooling only (Playwright)
```
