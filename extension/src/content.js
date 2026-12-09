/*
 * YouTube Filter: content script.
 *
 * Hides list items (watch-page sidebar and end screen, home feed, search results)
 * that have too few views or that YouTube has labeled as AI-generated/altered.
 * Depends on viewcount.js, ai-detect.js and settings.js (loaded first, same world).
 */
(function () {
  'use strict';

  // ===========================================================================
  // CONFIG: every YouTube selector and tunable lives here.
  // Selectors were checked against live youtube.com pages in December 2026.
  // When YouTube changes its markup, this object is the place to update.
  // ===========================================================================
  const CONFIG = {
    // Where each filter applies. `path` is matched against location.pathname
    // to decide which context is on screen; `root` contains that context's items;
    // `setting` is the "Apply on" checkbox (settings.views / settings.ai) that turns it on.
    contexts: [
      { name: 'sidebar', setting: 'sidebar', path: /^\/watch\/?$/, root: 'ytd-watch-next-secondary-results-renderer' },
      // Suggestions drawn inside the player: the grid shown when a video ends and
      // the "more videos" grid in fullscreen. They repeat the sidebar's videos,
      // so they follow the same checkbox.
      { name: 'endscreen', setting: 'sidebar', path: /^\/watch\/?$/, root: '.html5-video-player' },
      { name: 'home', setting: 'home', path: /^\/$/, root: 'ytd-browse[page-subtype="home"]' },
      { name: 'search', setting: 'search', path: /^\/results\/?$/, root: 'ytd-search' },
    ],

    // One element per video. When matches nest, the outermost one is used.
    items: [
      'yt-lockup-view-model',            // sidebar + home grid (current)
      'ytd-compact-video-renderer',      // sidebar (older layout)
      'ytd-video-renderer',              // search results
      'ytd-rich-grid-media',             // home grid (older layout)
      'ytd-grid-video-renderer',         // grid shelves (older layout)
      'ytm-shorts-lockup-view-model-v2', // Shorts shelves (current)
      'ytm-shorts-lockup-view-model',    // Shorts shelves (current, inner/standalone)
      'ytd-reel-item-renderer',          // Shorts shelves (older layout)
      '.ytp-modern-videowall-still',     // player: end screen + fullscreen grid (current)
      '.ytp-videowall-still',            // player: end screen (older layout)
    ],

    // If an item sits inside one of these, hide that wrapper instead (so grids reflow).
    hideWrapper: 'ytd-rich-item-renderer',

    // On or inside an item: present on playlists / mixes (not single videos). Those are skipped.
    notAVideo: [
      'yt-collection-thumbnail-view-model',
      'yt-collections-stack',
      '.ytCollectionsStackHost',
      '[data-is-list="true"]', // player tiles
      '[data-is-mix="true"]',
    ].join(', '),

    // Links that carry the video ID (a player tile is itself the link).
    videoLink: 'a[href*="/watch?v="], a[href^="/shorts/"]',
    // Lockup host carries "content-id-<videoId>" as a class (fallback for the ID).
    contentIdClass: /(?:^|\s)content-id-([\w-]{11})(?:\s|$)/,

    // Title text (first match wins; the `title` attribute is preferred when present).
    title: [
      '.ytLockupMetadataViewModelTitle',
      '.yt-lockup-metadata-view-model__title',
      '.yt-lockup-metadata-view-model-wiz__title',
      '#video-title',
      '.shortsLockupViewModelHostMetadataTitle a',
      'h3[title]',
      '.ytp-modern-videowall-still-info-title',
      '.ytp-videowall-still-info-title',
    ].join(', '),

    // Text that may hold the view count. aria-label is read before text
    // because lockups put "670 thousand views" there and only "670K" on screen.
    metadataText: [
      '.ytContentMetadataViewModelMetadataText',        // lockups (current class names)
      '.yt-content-metadata-view-model__metadata-text', // lockups (2025 class names)
      '.yt-content-metadata-view-model-wiz__metadata-text',
      '#metadata-line .inline-metadata-item',           // ytd-video-renderer / ytd-compact-video-renderer
      '.shortsLockupViewModelHostOutsideMetadataSubhead span',
      '.shortsLockupViewModelHostMetadataSubhead span',
      '#metadata-line span',
    ].join(', '),

    // Player tiles put several facts in one element, joined by a bullet:
    //   "76 • 1d ago"           current layout: count, age
    //   "Some Channel • 1.2M"   older layout: channel, count
    // `bareFrom` is the first part that may be a lone count; parts before it are names.
    joinedMetadata: [
      { selector: '.ytp-modern-videowall-still-view-count-and-date-info', bareFrom: 0 },
      { selector: '.ytp-videowall-still-info-author', bareFrom: 1 },
    ],
    joinedDelimiter: /\s*•\s*/,

    // Thumbnail badges: their text ("Upcoming") is also fed to the parser.
    thumbnailBadges: 'badge-shape, ytd-thumbnail-overlay-time-status-renderer',

    // Markers of a live stream / upcoming premiere, on or inside an item. These items are never hidden by the views filter.
    live: [
      'badge-shape.ytBadgeShapeThumbnailLive',
      'badge-shape.ytBadgeShapeLive',
      '.yt-badge-shape--thumbnail-live',
      '.badge-style-type-live-now-alpha',
      '.badge-style-type-live-now',
      'ytd-thumbnail-overlay-time-status-renderer[overlay-style="LIVE"]',
      '[data-is-live="true"]', // player tiles
    ].join(', '),
    upcoming: [
      'ytd-thumbnail-overlay-time-status-renderer[overlay-style="UPCOMING"]',
      '.badge-style-type-upcoming',
    ].join(', '),

    // An AI label rendered directly on list items. None existed on list items
    // when this was written (checked sidebar, home grid, search, Shorts shelves),
    // so every video is looked up instead. If YouTube adds one, put its selector
    // here and matching items are hidden without a lookup.
    aiListBadge: '',

    ai: {
      maxConcurrent: 3,
      cacheTtlMs: 7 * 24 * 60 * 60 * 1000,
      cachePrefix: 'ai:',
      backoffBaseMs: 5000,
      backoffMaxMs: 5 * 60 * 1000,
      maxRetries: 2,
      // In "hide until checked" mode, stop hiding an item whose lookup takes longer than this.
      maxGateMs: 15000,
      watchUrl: (id) => '/watch?v=' + encodeURIComponent(id),
    },

    scanDebounceMs: 80,
    scanMaxWaitMs: 400,
  };

  // ===========================================================================

  const YTF = globalThis.YTF;
  const ATTR = 'data-ytf';               // state on the element we hide/dim: hidden | dim | pending | ok
  const ATTR_REASON = 'data-ytf-reason';
  const ATTR_TYPE = 'data-ytf-type';     // views | ai | keyword
  const ATTR_SEEN = 'data-ytf-seen';     // on the item element itself, once processed (for the no-flash gate)
  const ITEM_SELECTOR = CONFIG.items.join(', ');

  let settings = YTF.mergeSettings(null);
  let settingsLoaded = false;

  // ---------------------------------------------------------------------------
  // Reading items
  // ---------------------------------------------------------------------------

  function activeContexts() {
    const path = location.pathname;
    return CONFIG.contexts.filter((c) => c.path.test(path));
  }

  function videoIdFromHref(href) {
    if (!href) return null;
    try {
      const u = new URL(href, location.origin);
      if (u.pathname === '/watch') return u.searchParams.get('v');
      const m = u.pathname.match(/^\/shorts\/([\w-]{11})/);
      return m ? m[1] : null;
    } catch (_) {
      return null;
    }
  }

  /** True if the item itself, or something inside it, matches. */
  function has(item, selector) {
    return item.matches(selector) || !!item.querySelector(selector);
  }

  function readVideoId(item) {
    const a = item.matches(CONFIG.videoLink) ? item : item.querySelector(CONFIG.videoLink);
    const fromLink = a && videoIdFromHref(a.getAttribute('href'));
    if (fromLink) return fromLink;
    const host = item.querySelector('[class*="content-id-"]');
    const m = host && host.className.match(CONFIG.contentIdClass);
    return m ? m[1] : null;
  }

  function readTitle(item) {
    const el = item.querySelector(CONFIG.title);
    if (!el) return '';
    return (el.getAttribute('title') || el.textContent || '').trim();
  }

  /** Decide views / live / upcoming / unknown for one item from its DOM. */
  function readViews(item) {
    if (has(item, CONFIG.live)) return { kind: 'live', count: null };
    if (has(item, CONFIG.upcoming)) return { kind: 'upcoming', count: null };

    const locale = document.documentElement.lang || 'en';
    // { text, bare }: `bare` marks text from a slot that can hold the count.
    const texts = [];
    for (const el of item.querySelectorAll(CONFIG.metadataText)) {
      const label = el.getAttribute('aria-label');
      if (label) texts.push({ text: label });
      texts.push({ text: el.textContent, bare: true });
    }
    for (const joined of CONFIG.joinedMetadata) {
      for (const el of item.querySelectorAll(joined.selector)) {
        el.textContent.split(CONFIG.joinedDelimiter).forEach((text, i) => texts.push({ text, bare: i >= joined.bareFrom }));
      }
    }
    for (const el of item.querySelectorAll(CONFIG.thumbnailBadges)) texts.push({ text: el.textContent });

    let special = null;
    for (const t of texts) {
      const r = YTF.parseViewCount(t.text, { locale });
      // A view count anywhere wins: a channel called "Upcoming ..." must not exempt its videos.
      if (r.kind === 'views') return r;
      if (r.kind === 'live' || r.kind === 'upcoming') special = special || r;
    }
    if (special) return special;

    // Search results and player tiles show only "72K". Accept a bare count,
    // but only from the slots that hold counts (never titles, names or badges).
    for (const t of texts) {
      if (!t.bare) continue;
      const r = YTF.parseViewCount(t.text, { locale, allowBare: true });
      if (r.kind === 'views') return r;
    }
    return { kind: 'unknown', count: null };
  }

  function hideTargetFor(item) {
    return (CONFIG.hideWrapper && item.closest(CONFIG.hideWrapper)) || item;
  }

  /** Outermost item elements inside a root. */
  function findItems(root) {
    const out = [];
    for (const el of root.querySelectorAll(ITEM_SELECTOR)) {
      const parentItem = el.parentElement && el.parentElement.closest(ITEM_SELECTOR);
      if (parentItem && root.contains(parentItem)) continue;
      out.push(el);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // AI lookups: cache, queue, backoff
  // ---------------------------------------------------------------------------

  // videoId -> { state: 'loading'|'queued'|'fetching'|'ai'|'clean'|'error', reason, since, retries }
  const aiStatus = new Map();
  const storageWaiting = new Set();
  const queue = [];
  let activeFetches = 0;
  let pausedUntil = 0;
  let backoffLevel = 0;
  let pumpTimer = 0;
  let scanGeneration = 0;
  const lastWanted = new Map(); // videoId -> scanGeneration in which an on-screen item needed it
  const stats = { fetched: 0, fromCache: 0, errors: 0, rateLimited: 0 };

  class RetryableError extends Error {}

  function aiNeeded() {
    return settings.ai.enabled && CONFIG.contexts.some((c) => settings.ai[c.setting]);
  }

  function queuePaused() {
    return Date.now() < pausedUntil;
  }

  /** Current AI status for a video, starting a lookup if there is none yet. */
  function aiLookup(videoId) {
    lastWanted.set(videoId, scanGeneration);
    let st = aiStatus.get(videoId);
    if (!st) {
      st = { state: 'loading', since: Date.now(), retries: 0 };
      aiStatus.set(videoId, st);
      storageWaiting.add(videoId);
      scheduleStorageRead();
    }
    return st;
  }

  let storageTimer = 0;
  function scheduleStorageRead() {
    if (storageTimer) return;
    storageTimer = setTimeout(readFromStorage, 0);
  }

  async function readFromStorage() {
    storageTimer = 0;
    const ids = [...storageWaiting];
    storageWaiting.clear();
    if (!ids.length) return;
    let got = {};
    try {
      got = await chrome.storage.local.get(ids.map((id) => CONFIG.ai.cachePrefix + id));
    } catch (e) {
      // Extension reloaded or storage unavailable: just look everything up.
    }
    const now = Date.now();
    let changed = false;
    for (const id of ids) {
      const st = aiStatus.get(id);
      if (!st || st.state !== 'loading') continue;
      const rec = got[CONFIG.ai.cachePrefix + id];
      if (rec && now - rec.t < CONFIG.ai.cacheTtlMs) {
        st.state = rec.ai ? 'ai' : 'clean';
        st.reason = rec.r || '';
        stats.fromCache++;
        changed = true;
      } else {
        st.state = 'queued';
        queue.push(id);
      }
    }
    if (changed) scheduleScan(true);
    pump();
  }

  function pump() {
    if (pumpTimer) {
      clearTimeout(pumpTimer);
      pumpTimer = 0;
    }
    if (!aiNeeded()) {
      // Filter switched off: forget queued work so it can be re-queued later.
      for (const id of queue) aiStatus.delete(id);
      queue.length = 0;
      return;
    }
    if (queuePaused()) {
      pumpTimer = setTimeout(pump, pausedUntil - Date.now() + 50);
      return;
    }
    while (activeFetches < CONFIG.ai.maxConcurrent && queue.length) {
      const id = queue.shift();
      // Skip videos that are no longer on screen (navigated away, scrolled list replaced).
      if ((lastWanted.get(id) || 0) < scanGeneration - 1) {
        aiStatus.delete(id);
        continue;
      }
      const st = aiStatus.get(id);
      if (!st) continue;
      st.state = 'fetching';
      activeFetches++;
      checkVideo(id)
        .then((res) => {
          st.state = res.ai ? 'ai' : 'clean';
          st.reason = res.reason || '';
          stats.fetched++;
          backoffLevel = Math.max(0, backoffLevel - 1);
          chrome.storage.local
            .set({ [CONFIG.ai.cachePrefix + id]: { ai: res.ai ? 1 : 0, r: st.reason, t: Date.now() } })
            .catch(() => {});
        })
        .catch((err) => {
          stats.errors++;
          // Fail open: the item stays visible.
          st.state = 'error';
          st.reason = String((err && err.message) || err);
          if (err instanceof RetryableError) {
            stats.rateLimited++;
            backOff();
            if (st.retries < CONFIG.ai.maxRetries) {
              st.retries++;
              st.state = 'queued';
              queue.push(id);
            }
          }
        })
        .finally(() => {
          activeFetches--;
          scheduleScan(true);
          pump();
        });
    }
  }

  function backOff() {
    // Several in-flight fetches often fail together; escalate once per pause, not once per failure.
    if (queuePaused()) return;
    const base = Math.min(CONFIG.ai.backoffBaseMs * Math.pow(2, backoffLevel), CONFIG.ai.backoffMaxMs);
    const wait = Math.round(base * (0.75 + Math.random() * 0.5));
    pausedUntil = Math.max(pausedUntil, Date.now() + wait);
    backoffLevel = Math.min(backoffLevel + 1, 10);
    // Items gated by "hide until checked" are released while the queue waits.
    scheduleScan(true);
  }

  async function checkVideo(id) {
    let res;
    try {
      res = await fetch(CONFIG.ai.watchUrl(id), { credentials: 'same-origin', redirect: 'manual' });
    } catch (e) {
      throw new RetryableError('network error');
    }
    // YouTube redirects to google.com/sorry when it rate-limits; with redirect:'manual' that is opaque.
    if (res.type === 'opaqueredirect') throw new RetryableError('redirected (rate limited?)');
    if (res.status === 429) throw new RetryableError('HTTP 429');
    if (res.status >= 500) throw new RetryableError('HTTP ' + res.status);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();
    const data = YTF.extractInitialJson(html, 'ytInitialData');
    const player = YTF.extractInitialJson(html, 'ytInitialPlayerResponse');
    if (!data && !player) throw new Error('no page data');
    const verdict = YTF.detectAiLabel(data, player);
    return { ai: verdict.ai, reason: verdict.reason };
  }

  async function pruneCache() {
    try {
      const all = await chrome.storage.local.get(null);
      const now = Date.now();
      const stale = Object.keys(all).filter(
        (k) => k.startsWith(CONFIG.ai.cachePrefix) && !(all[k] && now - all[k].t < CONFIG.ai.cacheTtlMs)
      );
      if (stale.length) await chrome.storage.local.remove(stale);
    } catch (_) {
      // ignore
    }
  }

  // ---------------------------------------------------------------------------
  // Evaluating and marking items
  // ---------------------------------------------------------------------------

  function formatNum(n) {
    return Number(n).toLocaleString('en-US');
  }

  /**
   * Returns { hide, pending, checking, type, reason } (or { skip }) for one item.
   * With allowLookup=false (items on pages that aren't shown) no new AI lookup is started.
   */
  function evaluate(item, ctx, allowLookup) {
    if (has(item, CONFIG.notAVideo)) return { skip: true };
    const id = readVideoId(item);
    if (!id) return { skip: true };

    const v = settings.views;
    if (v.enabled && v[ctx.setting]) {
      const r = readViews(item);
      if (r.kind === 'views' && r.count < v.threshold) {
        return { hide: true, type: 'views', reason: `${formatNum(r.count)} views < ${formatNum(v.threshold)}` };
      }
    }

    const a = settings.ai;
    if (a.enabled && a[ctx.setting]) {
      if (CONFIG.aiListBadge && item.querySelector(CONFIG.aiListBadge)) {
        return { hide: true, type: 'ai', reason: 'AI badge on item' };
      }
      if (a.keywordsEnabled) {
        const kw = YTF.matchKeyword(readTitle(item), a.keywords);
        if (kw) return { hide: true, type: 'keyword', reason: `title keyword "${kw}"` };
      }
      const st = allowLookup ? aiLookup(id) : aiStatus.get(id);
      if (!st) return {};
      if (st.state === 'ai') return { hide: true, type: 'ai', reason: st.reason || 'AI label' };
      if (st.state === 'loading' || st.state === 'queued' || st.state === 'fetching') {
        const releaseAt = st.since + CONFIG.ai.maxGateMs;
        const gateOpen = queuePaused() || Date.now() >= releaseAt;
        return { pending: !gateOpen, checking: true, releaseAt };
      }
    }
    return {};
  }

  function mark(item, result) {
    item.setAttribute(ATTR_SEEN, '');
    const target = hideTargetFor(item);
    let state = 'ok';
    let reason = '';
    let type = '';
    if (result.hide) {
      state = settings.debug ? 'dim' : 'hidden';
      reason = result.reason;
      type = result.type;
    } else if (result.pending && settings.ai.mode === 'hide-until-checked' && !settings.debug) {
      state = 'pending';
    } else if (result.checking && settings.debug) {
      state = 'checking';
      reason = 'checking AI label...';
    }
    if (target.getAttribute(ATTR) !== state) target.setAttribute(ATTR, state);
    if (reason) {
      if (target.getAttribute(ATTR_REASON) !== reason) target.setAttribute(ATTR_REASON, reason);
    } else if (target.hasAttribute(ATTR_REASON)) target.removeAttribute(ATTR_REASON);
    if (type) {
      if (target.getAttribute(ATTR_TYPE) !== type) target.setAttribute(ATTR_TYPE, type);
    } else if (target.hasAttribute(ATTR_TYPE)) target.removeAttribute(ATTR_TYPE);
  }

  function unmark(el) {
    el.removeAttribute(ATTR);
    el.removeAttribute(ATTR_REASON);
    el.removeAttribute(ATTR_TYPE);
  }

  // ---------------------------------------------------------------------------
  // Scanning
  // ---------------------------------------------------------------------------

  let scanTimer = 0;
  let releaseTimer = 0;
  let firstRequestAt = 0;

  /** Debounced scan; `soon` uses no delay (results arrived, settings changed). */
  function scheduleScan(soon) {
    const now = Date.now();
    if (!firstRequestAt) firstRequestAt = now;
    const wait = soon ? 0 : Math.min(CONFIG.scanDebounceMs, Math.max(0, firstRequestAt + CONFIG.scanMaxWaitMs - now));
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, wait);
  }

  function scan() {
    scanTimer = 0;
    firstRequestAt = 0;
    if (!settingsLoaded) return;
    scanGeneration++;
    let nextRelease = Infinity;
    for (const ctx of CONFIG.contexts) {
      for (const root of document.querySelectorAll(ctx.root)) {
        const active = ctx.path.test(location.pathname);
        for (const item of findItems(root)) {
          // Items on pages that are not shown keep their marks but cause no lookups.
          if (!active && !item.hasAttribute(ATTR_SEEN)) continue;
          const result = evaluate(item, ctx, active);
          if (result.skip) {
            item.setAttribute(ATTR_SEEN, '');
            unmark(hideTargetFor(item));
            continue;
          }
          mark(item, result);
          if (result.pending) nextRelease = Math.min(nextRelease, result.releaseAt);
        }
      }
    }
    // Re-scan when the first gated item's wait runs out, so it gets released.
    clearTimeout(releaseTimer);
    releaseTimer = 0;
    if (nextRelease !== Infinity) {
      releaseTimer = setTimeout(() => scheduleScan(true), Math.max(0, nextRelease - Date.now()) + 50);
    }
  }

  function countHidden() {
    const counts = { total: 0, views: 0, ai: 0, keyword: 0, pending: 0 };
    // A video listed twice (sidebar and end screen) is counted once.
    const counted = new Set();
    for (const ctx of activeContexts()) {
      for (const root of document.querySelectorAll(ctx.root)) {
        for (const el of root.querySelectorAll(`[${ATTR}]`)) {
          const s = el.getAttribute(ATTR);
          const hidden = s === 'hidden' || s === 'dim';
          if (!hidden && s !== 'pending' && s !== 'checking') continue;
          const id = readVideoId(el);
          if (id) {
            const key = (hidden ? 'h:' : 'p:') + id;
            if (counted.has(key)) continue;
            counted.add(key);
          }
          if (hidden) {
            counts.total++;
            const t = el.getAttribute(ATTR_TYPE);
            if (t in counts) counts[t]++;
          } else counts.pending++;
        }
      }
    }
    return counts;
  }

  // ---------------------------------------------------------------------------
  // Styles that depend on CONFIG (the static ones are in content.css)
  // ---------------------------------------------------------------------------

  function updateGlobalClasses() {
    const html = document.documentElement;
    html.classList.toggle('ytf-debug', !!settings.debug);
    for (const ctx of CONFIG.contexts) {
      const gate =
        !settings.debug &&
        settings.ai.enabled &&
        settings.ai[ctx.setting] &&
        settings.ai.mode === 'hide-until-checked';
      html.classList.toggle('ytf-gate-' + ctx.name, gate);
    }
  }

  function injectGateStyle() {
    // "Hide until checked": items are invisible from the moment YouTube inserts
    // them until this script has looked at them (ATTR_SEEN). Built from CONFIG so
    // the selectors stay in one place.
    const rules = CONFIG.contexts.map((ctx) => {
      const items = `:is(${ITEM_SELECTOR}):not([${ATTR_SEEN}]):not([${ATTR_SEEN}] *)`;
      return `html.ytf-gate-${ctx.name} ${ctx.root} ${items} { visibility: hidden !important; }`;
    });
    const style = document.createElement('style');
    style.id = 'ytf-gate-style';
    style.textContent = rules.join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------

  function clearSeenMarks() {
    // Polymer reuses item elements across navigations; forget what we saw so the
    // no-flash gate applies to the new content too.
    for (const el of document.querySelectorAll(`[${ATTR_SEEN}]`)) el.removeAttribute(ATTR_SEEN);
    scheduleScan(false);
  }

  function onMessage(msg, _sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'ytf:stats') {
      sendResponse({
        hidden: countHidden(),
        contexts: activeContexts().map((c) => c.name),
        debug: settings.debug,
        queue: queue.length + activeFetches,
        paused: queuePaused() ? Math.ceil((pausedUntil - Date.now()) / 1000) : 0,
        lookups: Object.assign({}, stats),
      });
    } else if (msg.type === 'ytf:cache-cleared') {
      aiStatus.clear();
      queue.length = 0;
      scheduleScan(true);
      sendResponse({ ok: true });
    }
  }

  async function init() {
    injectGateStyle();
    try {
      settings = await YTF.loadSettings();
    } catch (_) {
      settings = YTF.mergeSettings(null);
    }
    settingsLoaded = true;
    updateGlobalClasses();

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !changes[YTF.SETTINGS_KEY]) return;
      settings = YTF.mergeSettings(changes[YTF.SETTINGS_KEY].newValue);
      updateGlobalClasses();
      scheduleScan(true);
      pump();
    });
    chrome.runtime.onMessage.addListener(onMessage);

    const observer = new MutationObserver(() => scheduleScan(false));
    observer.observe(document.documentElement, { childList: true, subtree: true });

    document.addEventListener('yt-navigate-start', clearSeenMarks);
    document.addEventListener('yt-navigate-finish', () => scheduleScan(true));
    // The page restored from bfcache, or the tab became visible again.
    window.addEventListener('pageshow', () => scheduleScan(true));

    scheduleScan(true);
    setTimeout(pruneCache, 10000);
  }

  init();
})();
