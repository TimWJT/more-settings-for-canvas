// More Settings for Canvas - due-soon reminders on every other https site.
// Waits ~2 s after the page loads, then checks once a minute and whenever the saved reminders change.
// It only redraws when the set of cards (or their "Due in" text) actually changed.
// Tabs in the background (e.g. dozens restored at browser start) do nothing until they're first shown, and the
// minute timer stops while the tab is hidden. With reminders off or none due, the only work is one storage read.
(() => {
  'use strict';
  if (window.top !== window) return;   // top frame only

  let s = null;          // { on, remind, host, reminders }
  let lastKey = null;    // what's on screen now, to skip needless redraws
  let timer = 0;
  let hidden = false;

  function syncTimer(active) {
    if (active && !hidden) {
      if (!timer) timer = setInterval(check, 60e3);
    } else if (timer) {
      clearInterval(timer);
      timer = 0;
    }
  }

  function check() {
    if (!s || hidden || document.hidden) { syncTimer(false); return; }
    // Canvas itself (the saved extra address loads this script too) shows its own to-do list, and canvas.js draws the
    // example card there, so leave the card alone instead of clearing it.
    if (location.hostname === s.host || mscIsBuiltInHost(location.hostname)) {
      syncTimer(false);
      if (lastKey && lastKey !== '[]') mscReminderUI.clear();   // only what this script drew before the host changed
      lastKey = null;
      return;
    }
    const skip = s.on === false || !s.remind;
    const rawItems = !skip && s.reminders?.v === 2 && Array.isArray(s.reminders.items) ? s.reminders.items : [];
    const now = Date.now();
    const hasActive = rawItems.some((r) => r && (r.hidden === 0 || r.hidden === 1) && r.due > now);
    syncTimer(hasActive);
    const items = hasActive ? mscReminderUI.pick(rawItems, now) : [];
    const cards = items.map((r) => ({
      title: r.title,
      when: mscReminderUI.dueText(r.due, now),
      url: r.url,
      scope: r.scope,
      onDismiss: () => mscReminderUI.dismiss(r.url, r.scope).catch(() => {}),
    }));
    const key = JSON.stringify(cards.map((c) => [c.url, c.when, c.title, c.scope]));
    if (key === lastKey) return;
    lastKey = key;
    mscReminderUI.show(cards);
  }

  let loading = false;
  async function start() {
    startTimer = 0;
    if (hidden || document.hidden || loading || s) return;   // a hidden tab starts when it's first shown
    loading = true;
    try {
      s = await browser.storage.sync.get({ on: true, remind: true, host: '', reminders: null });
    } catch {
      return;
    } finally {
      loading = false;
    }
    if (hidden) return;
    check();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { syncTimer(false); return; }
    if (hidden) return;
    if (s) check();
    else if (!startTimer) start();
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !s) return;
    let relevant = false;
    for (const k of ['on', 'remind', 'host', 'reminders']) {
      if (k in changes) { s[k] = changes[k].newValue ?? (k === 'reminders' ? null : MSC_DEFAULTS[k]); relevant = true; }
    }
    if (relevant) check();
  });

  // Stop the minute timer while the page sits in the back/forward cache.
  // Left within the first 2 s: the first start is cancelled too, and runs when you come back.
  window.addEventListener('pagehide', () => {
    hidden = true;
    syncTimer(false);
    clearTimeout(startTimer);
    startTimer = 0;
  });
  window.addEventListener('pageshow', (e) => {
    hidden = false;
    if (!e.persisted) return;
    if (!s) { start(); return; }
    check();
  });

  // document_idle runs after the page has loaded (or nearly); wait 2 s more so we never slow the page down.
  let startTimer = setTimeout(start, 2000);
})();
