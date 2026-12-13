'use strict';
// Chrome runs this as a service worker (after settings.js) and names the API `chrome`.
globalThis.browser ??= chrome;
// More Settings for Canvas - background (event page).
// Four jobs: move old settings to the new names once, run the Canvas scripts on the extra address the user saved,
// run the reminder card on other sites only while reminders are on and allowed, and start downloads for the course
// file downloader. No work happens on wake-up other than these listeners.

// ---------- 1. One-time migration of the old add-on's settings ----------

// Makes an old value fit the new setting's type (old versions may have stored strings).
function convertOld(newKey, value) {
  const def = MSC_DEFAULTS[newKey];
  if (typeof def === 'number') return mscClamp(value, 1, 10, def);
  if (typeof def === 'string') return typeof value === 'string' ? value : def;
  if (typeof def === 'boolean') {
    if (typeof value === 'boolean') return value;
    // Date order may have been stored as text like "dd/mm" or "mm/dd".
    if (newKey === 'cardDayFirst' && typeof value === 'string') return /^d/i.test(value.trim());
    if (value === 'true' || value === 1) return true;
    if (value === 'false' || value === 0) return false;
    return def;
  }
  return value;
}

async function migrate() {
  const all = await browser.storage.sync.get(null);
  const add = {};
  const remove = [];
  for (const [oldKey, newKey] of Object.entries(MSC_OLD_KEYS)) {
    if (!(oldKey in all)) continue;
    if (newKey === 'host') {
      const clean = mscCleanHost(all[oldKey]);
      add.host = clean || '';
    } else {
      add[newKey] = convertOld(newKey, all[oldKey]);
    }
    if (oldKey !== newKey) remove.push(oldKey);
  }
  for (const key of Object.keys(all)) {
    if (MSC_DROP_KEYS.includes(key) || MSC_DROP_PREFIXES.some((p) => key.startsWith(p))) remove.push(key);
  }
  // "reminders" in the old shape (anything that isn't our { v: 2, items } object) is dropped.
  const r = all.reminders;
  if (r !== undefined && !(r && r.v === 2 && Array.isArray(r.items))) remove.push('reminders');

  if (Object.keys(add).length) await browser.storage.sync.set(add);
  if (remove.length) await browser.storage.sync.remove(remove);
}

// ---------- 2. Canvas scripts on the extra address, and the reminder card on other sites ----------

const EXTRA_ID = 'extra-canvas';
const REMIND_ID = 'reminders';
const ALL_SITES = 'https://*/*';
const BUILT_IN = ['https://*.instructure.com/*', 'https://canvas.sydney.edu.au/*'];

// Makes the registered scripts match the saved settings (or removes them). Safe to call any number of times.
// Runs one at a time: saving the address and granting access fire together, and two overlapping runs
// could both register (duplicate id) or one could remove what the other just added.
let syncing = Promise.resolve();
function syncScripts() {
  syncing = syncing.then(syncScriptsNow, syncScriptsNow);
  return syncing;
}

// Registers `script` under its id, or removes it when `script` is null. Skips the work when it's already the same
// (same sites, files and timing, so a registration kept from an older version with other files is replaced).
const scriptShape = (s) => JSON.stringify([s.matches, s.excludeMatches || [], s.js || [], s.css || [], s.runAt]);
async function setScript(id, script) {
  const [existing] = await browser.scripting.getRegisteredContentScripts({ ids: [id] });
  if (existing) {
    if (script && scriptShape(existing) === scriptShape(script)) return;
    await browser.scripting.unregisterContentScripts({ ids: [id] });
  }
  if (script) await browser.scripting.registerContentScripts([{ id, allFrames: false, ...script }]);
}

async function syncScriptsNow() {
  const { on, host, remind } = await browser.storage.sync.get({ on: true, host: '', remind: MSC_DEFAULTS.remind });
  const clean = mscCleanHost(host);
  let extra = null;
  if (clean && !mscIsBuiltInHost(clean)) {
    const origin = `https://${clean}/*`;
    // Only register where the browser has given us access, otherwise registering fails or does nothing.
    if (await browser.permissions.contains({ origins: [origin] })) extra = origin;
  }
  await setScript(EXTRA_ID, extra && {
    matches: [extra],
    css: ['canvas.css'],
    js: ['settings.js', 'content/reminder-card.js', 'content/dark.js', 'content/canvas.js'],
    runAt: 'document_start',
  });
  // The reminder card runs on other sites only while reminders are on and the user has allowed all websites
  // (asked from the Reminders switch). Off or not allowed: nothing is injected anywhere outside Canvas.
  const allSites = on !== false && remind !== false && await browser.permissions.contains({ origins: [ALL_SITES] });
  await setScript(REMIND_ID, allSites && {
    matches: [ALL_SITES],
    excludeMatches: extra ? [...BUILT_IN, extra] : BUILT_IN,
    js: ['settings.js', 'content/reminder-card.js', 'content/reminders.js'],
    runAt: 'document_idle',
  });
}

function logError(e) { console.error('More Settings for Canvas:', e); }

// Reminders on other sites need all-sites access, asked for from the popup's switch. A new install starts with them off
// (unless sync already brought a choice from another computer), so the popup shows a plain off switch. An update keeps
// the user's choice: if access isn't given yet, the popup offers "Allow other sites".
async function firstInstall() {
  const { remind } = await browser.storage.sync.get('remind');
  if (remind === undefined) await browser.storage.sync.set({ remind: false });
}

browser.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install' || details.reason === 'update') await migrate().catch(logError);
  if (details.reason === 'install') await firstInstall().catch(logError);
  syncScripts().catch(logError);
});
browser.runtime.onStartup.addListener(() => syncScripts().catch(logError));
// The popup saves a new address only after access is given. If the browser closed the popup while asking, the
// address is still waiting in storage.local (pendingHost): save it here once access to it has been given.
async function savePendingHost() {
  const { pendingHost } = await browser.storage.local.get('pendingHost');
  if (!pendingHost) return;
  const clean = mscCleanHost(pendingHost);
  if (clean && !mscIsBuiltInHost(clean) && await browser.permissions.contains({ origins: [`https://${clean}/*`] })) {
    await browser.storage.local.remove('pendingHost');
    const { host } = await browser.storage.sync.get({ host: '' });
    if (host !== clean) await browser.storage.sync.set({ host: clean });
  }
}
browser.permissions.onAdded.addListener(() => {
  savePendingHost().catch(logError).then(() => syncScripts()).catch(logError);
});
browser.permissions.onRemoved.addListener(() => syncScripts().catch(logError));
// No storage listener on purpose: in Chrome it would wake the service worker on every notes save and cross-off.
// The popup sends {type: 'sync'} after the power, address or Reminders switch changes; settings synced from
// another device are picked up at the next browser start (onStartup above).

// Keep the planner fetch in its signed-in Canvas tab. Serialize the much smaller reminder
// updates and claims here, so simultaneous tabs can't both read a stale timestamp.
let reminderQueue = Promise.resolve();
function reminderRequest(msg, sender) {
  const run = async () => {
    const keys = { on: true, remind: MSC_DEFAULTS.remind, host: '' };
    if (msg.action === 'save' || msg.action === 'dismiss') keys.reminders = null;
    const { on, remind, host, reminders } = await browser.storage.sync.get(keys);
    if (!on || !remind) return false;
    const now = Date.now();
    const old = reminders?.v === 2 && Array.isArray(reminders.items) ? reminders.items : [];
    if (msg.action === 'dismiss') {
      const items = old.map((r) => r.url === msg.url && r.scope === msg.scope && r.hidden >= 0
        ? { ...r, hidden: r.hidden + 1 } : r);
      await browser.storage.sync.set({ reminders: { v: 2, items } });
      return true;
    }
    const site = new URL(sender.url);
    if (!mscIsCanvasHost(site.hostname, host) || !/^[a-f0-9]{16}$/.test(msg.scope)) return false;
    const key = 'planner:' + site.origin + ':' + msg.scope;
    const state = (await browser.storage.local.get(key))[key] || {};
    if (msg.action === 'claim') {
      if (state.until > now || state.at > now - 3600e3) return false;
      await browser.storage.local.set({ [key]: { until: now + 90e3, claim: msg.claim } });
      return true;
    }
    // An expired request can't undo a newer refresh.
    if (msg.claim && msg.claim !== state.claim) return false;
    if (msg.action === 'fail') {
      await browser.storage.local.set({ [key]: { until: now + (msg.denied ? 30 * 60e3 : 30e3) } });
      return true;
    }
    if (msg.action !== 'save') return false;
    const other = [];
    const previous = new Map();
    for (const r of old) {
      if (!r?.url || r.due <= now) continue;
      // Existing unscoped records belong to their URL's site. Adopt them on its next refresh.
      if (r.scope === msg.scope || (!r.scope && r.url.startsWith(site.origin + '/'))) previous.set(r.url, r);
      else other.push(r);
    }
    const fresh = msg.items.filter((r) => r.url.startsWith(site.origin + '/')).map((r) => ({
      ...r, scope: msg.scope, hidden: r.hidden === -1 ? -1 : Math.max(0, previous.get(r.url)?.hidden || 0),
    }));
    const items = [...other, ...fresh].sort((a, b) => a.due - b.due);
    while (items.length && mscItemSize('reminders', { v: 2, items }) > MSC_ITEM_LIMIT) items.pop();
    const next = { v: 2, items };
    if (JSON.stringify(next) !== JSON.stringify(reminders)) await browser.storage.sync.set({ reminders: next });
    await browser.storage.local.set({ [key]: { at: Date.now() } });
    return true;
  };
  reminderQueue = reminderQueue.then(run, run);
  return reminderQueue;
}

// ---------- 3. Downloads for the course file downloader ----------

// Each part of "Canvas/CODE/01 Module/file.pdf" must be a real name: not empty, not "." or "..".
function safeFilename(name) {
  if (typeof name !== 'string' || !name || name.length > 400) return false;
  if (/[\u0000-\u001f]/.test(name)) return false;
  if (name.startsWith('/') || name.includes('\\') || /^[a-z]:/i.test(name)) return false;
  return name.split('/').every((part) => part.trim() !== '' && part !== '.' && part !== '..');
}

// A successful download() call only queues a transfer. Track it until the browser
// reports its final state, including transfers that outlive this event page.
const PENDING = 'pendingDownload:';
let savingDone = Promise.resolve();
function settleDownload(id, state) {
  const run = async () => {
    const key = PENDING + id;
    const record = (await browser.storage.local.get(key))[key];
    if (!record) return;
    if (!state) {
      const [item] = await browser.downloads.search({ id });
      state = item?.state || 'missing';
    }
    if (state === 'in_progress') return;
    if (state === 'complete') {
      const history = record.history;
      const before = (await browser.storage.local.get(history))[history] || [];
      if (!before.includes(record.file)) await browser.storage.local.set({ [history]: [...before, record.file] });
    }
    // Interrupted or erased transfers stay eligible for retry.
    await browser.storage.local.remove(key);
  };
  savingDone = savingDone.then(run, run);
  return savingDone;
}
browser.downloads.onChanged.addListener(({ id, state }) => {
  if (state?.current && state.current !== 'in_progress') settleDownload(id, state.current).catch(logError);
});
browser.downloads.onErased.addListener((id) => settleDownload(id, 'missing').catch(logError));
async function reconcileDownloads() {
  const keys = Object.keys(await browser.storage.local.get(null));
  for (const key of keys) if (key.startsWith(PENDING)) {
    await settleDownload(Number(key.slice(PENDING.length))).catch(logError);
  }
}
browser.runtime.onStartup.addListener(() => reconcileDownloads().catch(logError));
browser.runtime.onInstalled.addListener(() => reconcileDownloads().catch(logError));

async function handleDownload(msg) {
  const failed = [];
  const done = [];
  let queued = 0;
  const courseId = String(msg.courseId ?? '');
  if (!/^\d+$/.test(courseId) || !Array.isArray(msg.files)) return { queued, failed: ['(bad request)'], done };
  const { host } = await browser.storage.sync.get({ host: '' });
  const extra = mscCleanHost(host) || '';

  const list = msg.files.slice(0, 3000);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, async () => {
    while (i < list.length) {
      const f = list[i++];
      const filename = typeof f?.filename === 'string' ? f.filename : '(no name)';
      let url = null;
      try { url = new URL(f.url); } catch { /* bad url */ }
      const ok = url && url.protocol === 'https:' && mscIsCanvasHost(url.hostname, extra) && safeFilename(f.filename);
      if (!ok) { failed.push(filename); continue; }
      const opts = { url: url.href, filename, conflictAction: 'uniquify', saveAs: false };
      if (MSC_BROWSER === 'Firefox' && msg.incognito) opts.incognito = true;
      let id;
      try { id = await browser.downloads.download(opts); }
      catch { failed.push(filename); continue; }
      queued++;
      if (f.id == null || !/^\d+$/.test(String(f.id))) continue;
      const history = mscHistoryKey(url.origin, courseId);
      // A tiny file can finish before the key has been written. Query once to close that race.
      try {
        await browser.storage.local.set({ [PENDING + id]: { history, file: String(f.id) } });
        await settleDownload(id);
      } catch (e) { logError(e); }
    }
  }));
  return { queued, failed, done };
}

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== browser.runtime.id) return undefined;
  // The popup changed the power, address or Reminders switch. (A message, not a storage listener: in Chrome a
  // storage listener would wake the service worker on every notes keystroke and cross-off.)
  if (msg?.type === 'sync') {
    if (MSC_BROWSER === 'Firefox') {
      // Give back access to the old address (Chrome can't remove part of an all-sites grant).
      const oldHost = mscCleanHost(msg.oldHost);
      if (oldHost && oldHost !== mscCleanHost(msg.newHost) && !mscIsBuiltInHost(oldHost)) {
        browser.permissions.remove({ origins: [`https://${oldHost}/*`] }).catch(() => {});
      }
    }
    syncScripts().then(() => sendResponse(true), (e) => { logError(e); sendResponse(false); });
    return true;
  }
  if (msg?.type === 'reminder') {
    reminderRequest(msg, sender).then(sendResponse, (e) => { logError(e); sendResponse(false); });
    return true;
  }
  if (!msg || msg.type !== 'download') return undefined;
  // Only the downloader page inside this add-on may ask for downloads.
  const page = browser.runtime.getURL('html/downloader.html');
  if (sender.id !== browser.runtime.id || typeof sender.url !== 'string' || !sender.url.startsWith(page)) return undefined;
  // sendResponse + true, not a returned promise: Chrome only waits for a reply this way.
  handleDownload(msg).then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});
