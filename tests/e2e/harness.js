'use strict';
// Launch Chromium with the unpacked extension loaded, plus helpers to drive it.
// Used by the offline browser tests and by the daily live check.

const { chromium } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXT_DIR = fs.realpathSync(path.join(__dirname, '..', '..', 'extension'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Requests the live check never needs: video, images, ads, tracking.
const SKIP_LIVE = /\/(api\/stats|pagead|ptracking|generate_204|youtubei\/v1\/log_event|log_event|csi_204)/;

/**
 * Start Chromium with the extension.
 *   site(route, request): answers youtube.com requests (offline tests). Anything
 *     it doesn't answer, and every request to another host, is aborted.
 *   live: let youtube.com requests go to the network (daily live check).
 */
async function launch({ site = null, live = false } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytf-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium', // full Chromium in new headless mode: it can load extensions
    headless: !process.env.HEADED,
    locale: 'en-US',
    timezoneId: 'UTC',
    viewport: { width: 1400, height: 1000 },
    args: [`--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`],
  });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('chrome-extension://') || url.startsWith('chrome://') || url.startsWith('data:')) return route.continue();
    const isYouTube = /^https:\/\/(www\.)?youtube\.com\//.test(url);
    if (live) {
      const type = req.resourceType();
      if (type === 'media' || type === 'image' || type === 'font' || SKIP_LIVE.test(url)) return route.abort();
      return route.continue();
    }
    if (isYouTube && site) {
      const handled = await site(route, req);
      if (handled !== false) return;
    }
    return route.abort();
  });

  const extensionId = await findExtensionId(context);
  return {
    context,
    extensionId,
    async close() {
      await context.close().catch(() => {});
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

async function findExtensionId(context) {
  // chrome://extensions lists it; fall back to Chrome's rule for unpacked
  // extensions (ID = first 32 hex digits of sha256(path), mapped 0-f -> a-p).
  const page = await context.newPage();
  try {
    await page.goto('chrome://extensions');
    const id = await page.evaluate(() => {
      const m = document.querySelector('extensions-manager');
      const list = m && m.shadowRoot.querySelector('extensions-item-list');
      const item = list && list.shadowRoot.querySelector('extensions-item');
      return item ? item.id : null;
    });
    if (id) return id;
  } catch (_) {
    // fall through
  } finally {
    await page.close();
  }
  const hex = crypto.createHash('sha256').update(EXT_DIR).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** Open an extension page (the popup) in a tab. */
async function openPopup(env) {
  const page = await env.context.newPage();
  await page.goto(`chrome-extension://${env.extensionId}/popup/popup.html`);
  await page.waitForFunction(() => typeof YTF !== 'undefined');
  return page;
}

/** Change settings the way the popup does (chrome.storage.sync); nested objects are merged. */
async function setSettings(env, patch) {
  const page = await openPopup(env);
  await page.evaluate(async (patch) => {
    const s = await YTF.loadSettings();
    for (const [key, value] of Object.entries(patch)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(s[key], value);
      else s[key] = value;
    }
    await YTF.saveSettings(s);
  }, patch);
  await page.close();
}

/** Ask the content script in the YouTube tab for its counts (what the popup shows). */
async function getStats(env) {
  const page = await openPopup(env);
  const r = await page.evaluate(async () => {
    // Without the "tabs" permission tabs can't be found by URL: ask each one.
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      try {
        const res = await chrome.tabs.sendMessage(t.id, { type: 'ytf:stats' });
        if (res) return res;
      } catch (_) {
        // tab without the content script
      }
    }
    return null;
  });
  await page.close();
  return r;
}

async function readLocalStorageArea(env) {
  const page = await openPopup(env);
  const all = await page.evaluate(() => chrome.storage.local.get(null));
  await page.close();
  return all;
}

/** Every element the extension marked, with what it decided and how it looks. */
function markedItems(page, root) {
  return page.evaluate((root) => {
    const out = [];
    const link = 'a[href*="/watch?v="], a[href^="/shorts/"]';
    for (const el of document.querySelectorAll(`${root} [data-ytf]`)) {
      const a = el.matches(link) ? el : el.querySelector(link); // a player tile is itself the link
      const href = a ? a.getAttribute('href') : '';
      const id = href.startsWith('/shorts/') ? href.slice(8, 19) : new URL(href, location.origin).searchParams.get('v');
      const cs = getComputedStyle(el);
      out.push({
        id,
        tag: el.tagName.toLowerCase(),
        state: el.getAttribute('data-ytf'),
        type: el.getAttribute('data-ytf-type') || '',
        reason: el.getAttribute('data-ytf-reason') || '',
        text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200),
        display: cs.display,
        visibility: cs.visibility,
      });
    }
    return out;
  }, root);
}

async function waitFor(fn, { timeout = 10000, interval = 100, message = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${message}`);
}

module.exports = { launch, openPopup, setSettings, getStats, readLocalStorageArea, markedItems, waitFor, sleep, EXT_DIR };
