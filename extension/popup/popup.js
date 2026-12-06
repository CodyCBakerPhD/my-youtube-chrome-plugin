'use strict';

const YTF = globalThis.YTF;
const $ = (id) => document.getElementById(id);
const CACHE_PREFIX = 'ai:';

let settings = YTF.mergeSettings(null);

// Checkbox id -> [section, key]
const CHECKBOXES = {
  'views-enabled': ['views', 'enabled'],
  'views-sidebar': ['views', 'sidebar'],
  'views-home': ['views', 'home'],
  'views-search': ['views', 'search'],
  'ai-enabled': ['ai', 'enabled'],
  'ai-sidebar': ['ai', 'sidebar'],
  'ai-home': ['ai', 'home'],
  'ai-search': ['ai', 'search'],
  'ai-keywords-enabled': ['ai', 'keywordsEnabled'],
};

function render() {
  for (const [id, [section, key]] of Object.entries(CHECKBOXES)) $(id).checked = !!settings[section][key];
  $('views-threshold').value = settings.views.threshold;
  for (const r of document.querySelectorAll('input[name="ai-mode"]')) r.checked = r.value === settings.ai.mode;
  $('ai-keywords').value = settings.ai.keywords.join('\n');
  $('debug').checked = !!settings.debug;
  updateDisabled();
}

function updateDisabled() {
  $('views-enabled').closest('section').classList.toggle('disabled-section', !settings.views.enabled);
  $('ai-enabled').closest('section').classList.toggle('disabled-section', !settings.ai.enabled);
  $('ai-keywords').disabled = !settings.ai.keywordsEnabled;
}

let saveTimer = 0;
function save(delay) {
  clearTimeout(saveTimer);
  updateDisabled();
  saveTimer = setTimeout(() => YTF.saveSettings(settings), delay || 0);
}

function bind() {
  for (const [id, [section, key]] of Object.entries(CHECKBOXES)) {
    $(id).addEventListener('change', (e) => {
      settings[section][key] = e.target.checked;
      save();
    });
  }
  $('views-threshold').addEventListener('input', (e) => {
    const n = Math.floor(Number(e.target.value));
    if (!Number.isFinite(n) || n < 0) return;
    settings.views.threshold = n;
    save(300);
  });
  for (const r of document.querySelectorAll('input[name="ai-mode"]')) {
    r.addEventListener('change', (e) => {
      if (!e.target.checked) return;
      settings.ai.mode = e.target.value;
      save();
    });
  }
  $('ai-keywords').addEventListener('input', (e) => {
    settings.ai.keywords = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
    save(400);
  });
  $('debug').addEventListener('change', (e) => {
    settings.debug = e.target.checked;
    save();
  });
  $('clear-cache').addEventListener('click', clearCache);
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ? tab.id : null;
}

async function refreshStats() {
  let r = null;
  try {
    const id = await activeTabId();
    if (id != null) r = await chrome.tabs.sendMessage(id, { type: 'ytf:stats' });
  } catch (_) {
    r = null;
  }
  if (!r) {
    $('stats-count').textContent = '–';
    $('stats-label').textContent = 'hidden on this page';
    $('stats-detail').textContent = 'Open a YouTube tab to see counts.';
    return;
  }
  const h = r.hidden;
  $('stats-count').textContent = String(h.total);
  $('stats-label').textContent = r.debug ? 'flagged on this page (debug, dimmed)' : 'hidden on this page';
  const parts = [];
  if (!r.contexts.length) {
    parts.push('Filters apply to the watch sidebar, home and search only.');
  } else {
    if (h.total) parts.push(`views ${h.views} · AI label ${h.ai} · keyword ${h.keyword}`);
    if (h.pending) parts.push(`${h.pending} being checked`);
    if (r.paused) parts.push(`lookups paused ${r.paused}s (YouTube rate limit)`);
    else if (r.queue) parts.push(`${r.queue} lookups queued`);
  }
  $('stats-detail').textContent = parts.join(' — ');
}

async function refreshCacheInfo() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
  const labeled = keys.filter((k) => all[k] && all[k].ai).length;
  $('cache-info').textContent = `${keys.length} videos cached (${labeled} labeled)`;
}

async function clearCache() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
  if (keys.length) await chrome.storage.local.remove(keys);
  try {
    const id = await activeTabId();
    if (id != null) await chrome.tabs.sendMessage(id, { type: 'ytf:cache-cleared' });
  } catch (_) {
    // Not a YouTube tab.
  }
  refreshCacheInfo();
}

async function init() {
  settings = await YTF.loadSettings();
  render();
  bind();
  refreshStats();
  refreshCacheInfo();
  setInterval(refreshStats, 1000);
  setInterval(refreshCacheInfo, 3000);
}

init();
