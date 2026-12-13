'use strict';

// Every setting, grouped into tabs and cards. Short cards first, long ones last (two columns).
// switches: [key, label, hint]  ·  checks: [key, label] (sub-options of the card's switch)  ·  range: [key, label]
const TABS = [
  {
    id: 'dashboard', label: 'Dashboard',
    cards: [
      {
        title: 'Look',
        switches: [
          ['dark', 'Turn on dark mode', 'Course colours stay as they are'],
          ['compactCards', 'Shrink course cards', 'Shorter course card tops'],
        ],
      },
      { title: 'Notes', switches: [['notes', 'Show notes', 'A notes box above your courses']] },
      {
        wide: true,
        title: 'Course cards',
        switches: [['cardDue', 'Show work due', 'Upcoming work under each course card']],
        checks: [
          ['cardRelative', 'Show "in 3d" instead of dates'],
          ['cardDayFirst', 'Write dates as day/month'],
          ['cardPastDue', 'Include past-due work'],
        ],
        range: ['cardCount', 'Items per card'],
      },
    ],
  },
  {
    id: 'todo', label: 'To-do',
    cards: [
      { title: 'Feedback', switches: [['hideFeedback', 'Hide feedback', 'The "Recent feedback" block']] },
      {
        wide: true,
        title: 'To-do list',
        switches: [['todo', 'Show to-do list', 'Replaces the right sidebar on the dashboard']],
        checks: [
          ['todoPreview', 'Preview details on hover'],
          ['todoHideDone', 'Hide submitted work'],
          ['todoPastDue', 'Show past-due work'],
          ['todo24h', 'Use 24-hour times'],
          ['todoColours', 'Colour titles by course'],
        ],
        range: ['todoCount', 'Items shown'],
      },
    ],
  },
  {
    id: 'more', label: 'More',
    cards: [
      { title: 'Reminders', remind: true },
      { title: 'Course files', files: true },
      { wide: true, title: 'Canvas address', host: true },
    ],
  },
];

const $ = (id) => document.getElementById(id);
const save = (obj) => browser.storage.sync.set(obj);
// Tells the background to update which scripts run where (after the power, address or Reminders switch changes).
const syncScripts = (extra = {}) => browser.runtime.sendMessage({ type: 'sync', ...extra }).catch(() => {});
let current = { ...MSC_DEFAULTS };
let canvasTab = null;     // the active tab, if it's a Canvas page
let startedOn = true;     // power state when the popup opened
let popupWindowId;        // the window the popup belongs to (Chrome's side panel needs it)

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  n.append(...kids.filter((k) => k != null));
  return n;
}

// Inputs stay in sync with storage (another window can change a setting while the popup is open).
const bound = new Map();
function bind(key, input) {
  bound.set(key, [...(bound.get(key) || []), input]);
  return input;
}
function bindCheckbox(input, key) {
  input.checked = !!current[key];
  input.addEventListener('change', () => save({ [key]: input.checked }));
  return bind(key, input);
}

function switchRow([key, label, hint]) {
  const input = bindCheckbox(h('input', { type: 'checkbox', role: 'switch' }), key);
  return h('label', { class: 'row' },
    h('span', { class: 'switch' }, input, h('span', { 'aria-hidden': 'true' })),
    h('span', { class: 'label' },
      h('span', { class: 'name' }, label),
      hint ? h('small', {}, hint) : null));
}

function checkRow([key, label]) {
  const input = bindCheckbox(h('input', { type: 'checkbox' }), key);
  return h('label', { class: 'check' }, input, h('span', { class: 'box', 'aria-hidden': 'true' }), h('span', {}, label));
}

// Slider from 1 to 10 with the number next to it.
function rangeRow([key, label]) {
  const id = 'range-' + key;
  const input = h('input', { type: 'range', id, min: '1', max: '10', step: '1' });
  const out = h('output', { for: id, 'aria-hidden': 'true' });
  input.value = current[key];
  out.textContent = current[key];
  input.addEventListener('input', () => { out.textContent = input.value; });
  input.addEventListener('change', () => save({ [key]: Number(input.value) }));
  bind(key, input);
  bind(key, out);
  return h('div', { class: 'step-field' }, h('label', { for: id }, label), h('span', { class: 'range' }, input, out));
}

// "Download course files": opens the downloader in Firefox's sidebar (Chrome: side panel), straight from the click.
function openFiles(status) {
  const fail = (e) => {
    console.warn('More Settings for Canvas:', e);
    if (status) {
      status.textContent = `Couldn't open the ${browser.sidebarAction ? 'sidebar' : 'side panel'}. Try again.`;
      status.classList.add('bad');
      status.hidden = false;
    }
  };
  if (browser.sidebarAction) {
    browser.sidebarAction.open().then(() => window.close(), fail);
    return;
  }
  // Chrome needs the window, and the call must happen during the click, so the id comes from when the popup opened
  // (or "the current window", -2, which also stays inside the click).
  const panel = browser.sidePanel; // Chrome only (web-ext lint flags the API by name)
  panel.open({ windowId: popupWindowId ?? browser.windows.WINDOW_ID_CURRENT }).then(() => window.close(), fail);
}

function filesBlock() {
  const status = h('p', { class: 'host-status', role: 'alert', hidden: true });
  return h('div', { class: 'files' },
    h('button', { type: 'button', class: 'btn primary big', onclick: () => openFiles(status) }, 'Download course files'),
    h('small', { class: 'note' }, `Open a course in Canvas first. The list opens in the ${browser.sidebarAction ? 'sidebar' : 'side panel'}.`),
    status);
}

// "Show reminders": the card on other sites needs access to all websites, asked for from this switch (only then does
// the browser warn about all websites). The switch shows on only while reminders are on AND that access is given.
const ALL_SITES = { origins: ['https://*/*'] };
let showRemind = () => {};
function remindBlock() {
  const input = h('input', { type: 'checkbox', role: 'switch', 'aria-describedby': 'remind-status' });
  const status = h('p', { class: 'host-status', id: 'remind-status', role: 'status' });
  const allow = h('button', { type: 'button', class: 'btn primary', hidden: true }, 'Allow other sites');
  let allowed = false;
  let checked = false;   // the access check has answered
  let asking = false;    // the browser's question is open
  showRemind = (text = '', bad = false) => {
    if (asking && !text) return;
    const wants = current.remind !== false;
    input.checked = wants && allowed;
    allow.hidden = !(wants && !allowed && text === '' && checked);
    status.textContent = text || (wants && !allowed && checked
      ? `${MSC_BROWSER} isn't allowing other sites, so no reminders show.` : '');
    status.classList.toggle('bad', bad || (wants && !allowed && checked));
  };
  browser.permissions.contains(ALL_SITES).then((ok) => { allowed = ok; checked = true; showRemind(); }, () => {});
  const ask = () => {
    // Must be asked straight from the click. Firefox may close the popup for its question: remind is saved first,
    // and the background turns the card on when access is given.
    const asked = browser.permissions.request(ALL_SITES);
    asking = true;
    save({ remind: true });
    asked.then((ok) => {
      asking = false;
      allowed = ok;
      if (!ok) {
        save({ remind: false });
        current.remind = false;
        return showRemind(`${MSC_BROWSER} access wasn't allowed, so reminders stay off.`, true);
      }
      current.remind = true;
      syncScripts();
      showRemind('On. Cards show on other sites when work is due within 10 days.');
    }, () => {
      asking = false;
      save({ remind: false });
      current.remind = false;
      showRemind(`${MSC_BROWSER} access wasn't allowed, so reminders stay off.`, true);
    });
  };
  input.addEventListener('change', () => {
    if (input.checked) { input.checked = false; ask(); return; }
    current.remind = false;
    save({ remind: false }).then(() => syncScripts());
    showRemind();
  });
  allow.addEventListener('click', ask);
  browser.permissions.onRemoved?.addListener(() => {
    browser.permissions.contains(ALL_SITES).then((ok) => { allowed = ok; showRemind(); }, () => {});
  });
  return h('div', {},
    h('label', { class: 'row' },
      h('span', { class: 'switch' }, input, h('span', { 'aria-hidden': 'true' })),
      h('span', { class: 'label' },
        h('span', { class: 'name' }, 'Show reminders'),
        h('small', {}, `On other sites when work is due soon. ${MSC_BROWSER} asks to allow all websites.`))),
    status,
    allow);
}

// The one extra Canvas address (for schools not on instructure.com).
function hostBlock() {
  const input = h('input', {
    type: 'text', id: 'host-input', placeholder: 'canvas.school.edu', spellcheck: 'false', autocomplete: 'off',
    'aria-describedby': 'host-status',
  });
  input.value = current.host;
  const status = h('p', { class: 'host-status', id: 'host-status', role: 'status' });
  const setStatus = (text, bad = false) => { status.textContent = text; status.classList.toggle('bad', bad); };

  // Giving back access to an old address is done by the background (Firefox only: Chrome can't remove one address
  // from an all-sites grant).
  const denied = (prev) => setStatus(`${MSC_BROWSER} access wasn't allowed, so it wasn't saved.` +
    (prev && !mscIsBuiltInHost(prev) ? ` Still using ${prev}.` : '') + ' Click Save to ask again.', true);
  const saveHost = () => {
    const prev = current.host;
    const host = mscCleanHost(input.value);
    if (host === null) return setStatus('Type just the address, like canvas.school.edu', true);
    if (host === '') {
      save({ host: '' }).then(() => syncScripts({ oldHost: prev, newHost: '' }));
      return setStatus('Removed. Only instructure.com and canvas.sydney.edu.au are used now.');
    }
    if (mscIsBuiltInHost(host)) {
      input.value = host;
      return setStatus('That address already works. Nothing to add.');
    }
    input.value = host;
    // Ask the browser first, straight from the click (it only allows the question during a click), and only save
    // the new address once access is given, so saying no keeps the old address and its access.
    const asked = browser.permissions.request({ origins: [`https://${host}/*`] });
    // If the browser closes the popup for its question, the background saves it when access is given.
    browser.storage.local.set({ pendingHost: host }).catch(() => {});
    asked.then((ok) => {
      browser.storage.local.remove('pendingHost').catch(() => {});
      if (!ok) { input.value = prev; return denied(prev); }
      save({ host }).then(() => syncScripts({ oldHost: prev, newHost: host }));
      setStatus('Saved. Reload your Canvas tab.');
    }, () => {
      browser.storage.local.remove('pendingHost').catch(() => {});
      input.value = prev;
      denied(prev);
    });
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveHost(); });

  // Show where things stand when the popup opens.
  if (current.host && !mscIsBuiltInHost(current.host)) {
    browser.permissions.contains({ origins: [`https://${current.host}/*`] }).then((ok) => {
      if (!status.textContent) {
        if (ok) setStatus('Works on ' + current.host + '.');
        else setStatus(`${MSC_BROWSER} access wasn't allowed, so it can't run there. Click Save to ask again.`, true);
      }
    }, () => {});
  }

  return h('div', { class: 'host' },
    h('label', { for: 'host-input', class: 'note' }, 'For schools not on instructure.com. Just the address, no https://.'),
    h('div', { class: 'host-row' }, input, h('button', { type: 'button', class: 'btn primary', onclick: saveHost }, 'Save')),
    status);
}

function card(c) {
  const checks = c.checks ? h('div', { class: 'checks', 'data-parent': c.switches[0][0] }, ...c.checks.map(checkRow)) : null;
  const range = c.range ? rangeRow(c.range) : null;
  if (range && c.switches) range.dataset.parent = c.switches[0][0];
  return h('section', { class: 'card' + (c.wide ? ' wide' : '') },
    c.title ? h('h2', {}, c.title) : null,
    ...(c.switches || []).map(switchRow),
    checks,
    range,
    c.remind ? remindBlock() : null,
    c.files ? filesBlock() : null,
    c.host ? hostBlock() : null);
}

// Sub-options look quieter while their main switch is off.
function renderInactive() {
  for (const el of document.querySelectorAll('[data-parent]')) el.classList.toggle('inactive', !current[el.dataset.parent]);
}

// ---------- tabs ----------
function selectTab(id, focus = false) {
  for (const t of document.querySelectorAll('.tab')) {
    const on = t.dataset.id === id;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    if (on && focus) t.focus();
  }
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.dataset.id !== id;
  try { localStorage.setItem('mscv-tab', id); } catch { /* ignore */ }
}

function render() {
  const tabs = $('tabs');
  const panels = $('panels');
  for (const tab of TABS) {
    tabs.append(h('button', {
      type: 'button', class: 'tab', role: 'tab', id: 'tab-' + tab.id, 'data-id': tab.id,
      'aria-controls': 'panel-' + tab.id, onclick: () => selectTab(tab.id),
    }, tab.label));
    panels.append(h('div', {
      class: 'panel', role: 'tabpanel', id: 'panel-' + tab.id, 'data-id': tab.id, 'aria-labelledby': 'tab-' + tab.id,
    }, ...tab.cards.map(card)));
  }
  tabs.addEventListener('keydown', (e) => {
    const ids = TABS.map((t) => t.id);
    const i = ids.indexOf(document.activeElement?.dataset?.id);
    if (i < 0) return;
    if (e.key === 'ArrowRight') selectTab(ids[(i + 1) % ids.length], true);
    else if (e.key === 'ArrowLeft') selectTab(ids[(i - 1 + ids.length) % ids.length], true);
    else if (e.key === 'Home') selectTab(ids[0], true);
    else if (e.key === 'End') selectTab(ids[ids.length - 1], true);
    else return;
    e.preventDefault();
  });
  let start = null;
  try { start = localStorage.getItem('mscv-tab'); } catch { /* ignore */ }
  selectTab(TABS.some((t) => t.id === start) ? start : TABS[0].id);
  renderInactive();
}

// ---------- Power button (round, icon only: the add-on works on Canvas only) ----------
// Canvas tabs switch over live. "Reload page" is offered for a fresh start when the active tab is Canvas.
function showPower() {
  const on = current.on !== false;
  $('power').setAttribute('aria-checked', String(on));
  $('power').title = on ? 'Turn everything off' : 'Turn everything on';
  document.body.classList.toggle('off', !on);
  $('rest').inert = !on;
  const changed = !!canvasTab && on !== startedOn;
  $('off-msg').textContent = on ? (changed ? 'On again.' : '') : 'Off. Nothing is changed on Canvas.';
  $('reload').hidden = !changed;
  $('off-bar').hidden = on && !changed;
}
$('power').addEventListener('click', async () => {
  const power = $('power');
  const error = $('power-error');
  const on = current.on === false;
  power.disabled = true;
  error.hidden = true;
  // Leave the last confirmed state visible until storage accepts the change.
  try {
    await save({ on });
  } catch {
    error.hidden = false;
    error.textContent = 'Couldn’t save the power setting. Try again.';
    return;
  } finally {
    power.disabled = false;
  }
  current.on = on;
  showPower();
  syncScripts();
});
$('reload').addEventListener('click', () => {
  if (canvasTab) browser.tabs.reload(canvasTab.id);
  window.close();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const [k, { newValue }] of Object.entries(changes)) {
    if (!(k in MSC_DEFAULTS)) continue;
    current[k] = newValue ?? MSC_DEFAULTS[k];
    for (const el of bound.get(k) || []) {
      if (el.tagName === 'OUTPUT') el.textContent = current[k];
      else if (el.type === 'range') el.value = current[k];
      else el.checked = !!current[k];
    }
  }
  if ('remind' in changes) showRemind();
  renderInactive();
  showPower();
});

Promise.all([
  browser.storage.sync.get(MSC_DEFAULTS).catch(() => ({ ...MSC_DEFAULTS })),
  browser.tabs.query({ active: true, currentWindow: true }).catch(() => []),
]).then(([s, [tab]]) => {
  current = { ...MSC_DEFAULTS, ...s };
  current.cardCount = mscClamp(current.cardCount, 1, 10, 4);
  current.todoCount = mscClamp(current.todoCount, 1, 10, 4);
  startedOn = current.on !== false;
  popupWindowId = tab?.windowId;
  try {
    const u = tab?.url ? new URL(tab.url) : null;
    if (u && u.protocol === 'https:' && mscIsCanvasHost(u.hostname, current.host)) canvasTab = tab;
  } catch { /* not a normal page */ }
  render();
  showPower();
  $('power').disabled = false;
});
