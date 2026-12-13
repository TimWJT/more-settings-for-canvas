// More Settings for Canvas - runs on Canvas pages (top frame, from document_start).
// Dark mode is content/dark.js + canvas.css. Compact cards and hiding feedback are attributes on <html> for canvas.css.
// On the dashboard it also adds: upcoming work under each course card, a to-do list in the right sidebar and a
// notes box. Everything follows the popup live through storage changes; nothing needs a page reload.
(() => {
  'use strict';
  if (window.top !== window) return;

  const root = document.documentElement;
  const ORIGIN = location.origin;
  const IS_DASHBOARD = location.pathname === '/';
  const DARK_FLAG = 'mscv-dark';
  const WORK = new Set(['assignment', 'quiz', 'discussion_topic']);
  // Short prefixes for item ids so assignment 12 and quiz 12 don't share saved state.
  const PREFIX = { assignment: 'a', quiz: 'q', discussion_topic: 'd', announcement: 'n', wiki_page: 'w',
    planner_note: 'p', calendar_event: 'e', assessment_request: 'r', sub_assignment: 's' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAY = 86400e3;
  // How far back the planner is read: past-due work (cards' "Include past-due work", to-do's "Show past-due work")
  // only shows if it was due within this many days.
  const PAST_DAYS = 21;

  // ---------- First paint: dark mode before Canvas draws anything ----------
  // The page's localStorage is read synchronously, so there's no white flash. storage.sync confirms it a moment later.
  let darkCached = true;
  try { darkCached = localStorage.getItem(DARK_FLAG) !== '0'; } catch { /* storage blocked */ }
  mscDark.set(darkCached);

  // ---------- Settings and saved data ----------
  let s = { ...MSC_DEFAULTS };
  const data = { courses: {}, itemState: {}, myTodos: [] };
  let loaded = false;
  const on = () => s.on !== false;

  function readSetting(key, value) {
    const def = MSC_DEFAULTS[key];
    if (value === undefined) return def;
    if (key === 'cardCount' || key === 'todoCount') return mscClamp(value, 1, 10, def);
    if (typeof def === 'boolean') return !!value;
    return typeof value === 'string' ? value : def;
  }

  function readMyTodos(all) {
    const keys = Object.keys(all).filter((k) => /^myTodos\d?$/.test(k)).sort();
    const now = Date.now();
    return keys.flatMap((k) => (Array.isArray(all[k]) ? all[k] : []))
      .filter((t) => t && typeof t.t === 'string' && typeof t.i === 'string' && Number.isFinite(t.d) && t.d > now - 60 * DAY);
  }

  function takeData(all) {
    for (const key of Object.keys(MSC_DEFAULTS)) if (key in all) s[key] = readSetting(key, all[key]);
    if ('courses' in all) data.courses = all.courses && typeof all.courses === 'object' ? all.courses : {};
    if ('itemState' in all) data.itemState = all.itemState && typeof all.itemState === 'object' ? all.itemState : {};
  }

  const save = (obj) => browser.storage.sync.set(obj).catch((e) => console.warn('More Settings for Canvas:', e));

  // ---------- Applying settings ----------
  function apply() {
    const dark = on() && s.dark;
    mscDark.set(dark);
    if (dark !== darkCached) {
      darkCached = dark;
      try { localStorage.setItem(DARK_FLAG, dark ? '1' : '0'); } catch { /* storage blocked */ }
    }
    root.toggleAttribute('data-mscv-compact', on() && s.compactCards);
    root.toggleAttribute('data-mscv-nofeedback', on() && s.hideFeedback);
    if (IS_DASHBOARD) {
      root.toggleAttribute('data-mscv-todo', on() && s.todo);
      if (document.readyState !== 'loading') dashboard();
    } else if (on() && s.remind) {
      refreshRemindersLater();
    }
  }

  // ---------- Canvas API ----------
  // Canvas may start JSON with "while(1);" to stop other sites reading it; strip that before parsing.
  async function getJson(url) {
    const r = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!r.ok) { const e = new Error('Canvas said ' + r.status); e.status = r.status; throw e; }
    const text = (await r.text()).replace(/^while\(1\);/, '');
    return { body: JSON.parse(text), link: r.headers.get('Link') };
  }

  // The "next page" link from Canvas's Link header, only if it stays on this Canvas site.
  function nextLink(header) {
    for (const part of (header || '').split(',')) {
      const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
      if (!m) continue;
      try {
        const u = new URL(m[1], ORIGIN);
        if (u.origin === ORIGIN) return u.href;
      } catch { /* bad link */ }
    }
    return null;
  }

  // All pages of a list (up to 10 pages).
  async function getAll(path) {
    const out = [];
    const seen = new Set();
    let url = new URL(path, ORIGIN).href;
    for (let page = 0; url && page < 10 && !seen.has(url); page++) {
      seen.add(url);
      const { body, link } = await getJson(url);
      if (!Array.isArray(body)) throw new Error('Unexpected reply');
      out.push(...body);
      url = nextLink(link);
    }
    return out;
  }

  // A Canvas link turned into a full address on this site, or null if it points anywhere else.
  function sameOriginUrl(href) {
    if (typeof href !== 'string' || !href) return null;
    try {
      const u = new URL(href, ORIGIN);
      return u.origin === ORIGIN ? u.href : null;
    } catch { return null; }
  }

  // ---------- Is this page really Canvas? ----------
  // Every Canvas page is drawn inside <div id="application" class="ic-app">. Other Instructure sites on
  // *.instructure.com (the known ones are left out in the manifest too) don't have it, so no API call is made there.
  // Known only once the page has been parsed; before that it says no without remembering it.
  let canvasPage = null;
  function isCanvasPage() {
    if (canvasPage !== null) return canvasPage;
    if (document.readyState === 'loading') return false;
    canvasPage = !!(document.getElementById('application') || document.querySelector('.ic-app'));
    return canvasPage;
  }

  // ---------- Time zone: due times are shown in the Canvas profile's zone, not the computer's ----------
  // undefined = the browser's own zone (used until the profile's zone is known, or if it can't be read).
  let zoneName;
  let zoneFmt = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  function setZone(name) {
    if (typeof name !== 'string' || !name || name === zoneName) return false;
    try {
      zoneFmt = new Intl.DateTimeFormat('en-US', { timeZone: name, year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    } catch { return false; }   // not a zone this browser knows
    zoneName = name;
    return true;
  }
  // Wall-clock parts of a timestamp in the Canvas zone: { y, mo (0-11), d, h, mi }.
  function zoned(t) {
    const o = {};
    for (const part of zoneFmt.formatToParts(t)) o[part.type] = part.value;
    return { y: +o.year, mo: +o.month - 1, d: +o.day, h: +o.hour % 24, mi: +o.minute };
  }
  // The other way: a date and time typed in the Canvas zone -> timestamp (two steps settle any DST change).
  function fromZoned(y, mo, d, h, mi) {
    const want = Date.UTC(y, mo, d, h, mi);
    let t = want;
    for (let i = 0; i < 2; i++) {
      const z = zoned(t);
      t += want - Date.UTC(z.y, z.mo, z.d, z.h, z.mi);
    }
    return t;
  }
  // Canvas puts the profile's zone in the page's ENV script ("TIMEZONE":"Australia/Sydney"); reading it costs no
  // request. Otherwise /api/v1/users/self/profile has it. Cached per Canvas site for a day in storage.local.
  function zoneFromPage() {
    for (const sc of document.querySelectorAll('script:not([src])')) {
      const text = sc.textContent;
      const i = text.indexOf('"TIMEZONE":"');
      if (i < 0) continue;
      const m = text.slice(i + 12, i + 80).match(/^([A-Za-z0-9_+\-/]+)"/);
      if (m) return m[1];
    }
    return null;
  }
  let profileRequest;
  function profile() {
    return profileRequest ??= getJson(new URL('/api/v1/users/self/profile', ORIGIN).href)
      .then((r) => r.body, () => null);
  }
  let zoneLoading = false;
  async function loadTimeZone() {
    if (zoneLoading || !isCanvasPage()) return;
    zoneLoading = true;
    const key = 'tz:' + ORIGIN;
    let name = zoneFromPage();
    if (!name) {
      const cached = (await browser.storage.local.get(key).catch(() => ({})))[key];
      if (cached && typeof cached.z === 'string' && Date.now() - cached.at < DAY) name = cached.z;
      else {
        name = (await profile())?.time_zone;
        // A failure is remembered too ('' = use the browser's zone), so it isn't asked again on every visit.
        if (typeof name !== 'string') name = '';
        browser.storage.local.set({ [key]: { z: name, at: Date.now() } }).catch(() => {});
      }
    }
    if (setZone(name)) { refreshCards(); refreshTodo(); }
  }

  // ---------- Planner items (shared by course cards, the to-do list and reminders) ----------
  const planner = { state: 'idle', items: [] };   // state: idle | loading | ok | fail

  function fromPlanner(p) {
    if (!p || typeof p !== 'object' || !p.plannable) return null;
    const type = String(p.plannable_type || '');
    const pid = String(p.plannable_id ?? p.plannable.id ?? '');
    if (!/^\d+$/.test(pid)) return null;
    const date = Date.parse(p.plannable_date || '');
    const course = p.course_id != null ? String(p.course_id) : '';
    return {
      key: (PREFIX[type] || type) + pid,
      type,
      pid,
      title: String(p.plannable.title || p.plannable.name || 'Untitled'),
      url: sameOriginUrl(p.html_url),
      course: /^\d+$/.test(course) ? course : '',
      courseName: String(p.context_name || ''),
      date: Number.isFinite(date) ? date : null,
      submitted: !!(p.submissions && p.submissions.submitted),
      complete: !!(p.planner_override && p.planner_override.marked_complete),
    };
  }

  // Use Canvas's inline user ID when available. Keep raw IDs out of reminder data.
  let scopePromise;
  async function accountScope() {
    let account;
    for (const sc of document.querySelectorAll('script:not([src])')) {
      account = sc.textContent.match(/"current_user_id"\s*:\s*"?(\d+)/)?.[1];
      if (account) break;
    }
    if (!account) account = (await profile())?.id;
    if (!account) return null;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ORIGIN + ':' + account));
    return Array.from(new Uint8Array(digest, 0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function reminder(action, extra = {}) {
    const scope = await (scopePromise ??= accountScope());
    if (!scope || !on() || !s.remind) return false;
    return browser.runtime.sendMessage({ type: 'reminder', action, scope, ...extra }).catch(() => false);
  }

  function loadPlanner(claim = null) {
    if (planner.state !== 'idle' || !isCanvasPage()) return;
    planner.state = 'loading';
    const start = new Date(Date.now() - PAST_DAYS * DAY).toISOString();
    // Cards and the to-do list show at most 10 items and reminders cover 10 days, so 60 days ahead is plenty
    // (without an end date Canvas pages through the whole rest of term).
    const end = new Date(Date.now() + 60 * DAY).toISOString();
    getAll(`/api/v1/planner/items?start_date=${encodeURIComponent(start)}&end_date=${encodeURIComponent(end)}&per_page=100`)
      .then((raw) => {
        planner.items = raw.map(fromPlanner).filter(Boolean);
        planner.state = 'ok';
      })
      .catch((e) => {
        planner.state = 'fail';
        if (on() && s.remind) reminder('fail', { claim, denied: e?.status === 401 || e?.status === 403 });
      })
      .then(() => {
        if (IS_DASHBOARD) { refreshCards(); refreshTodo(); }
        saveReminders(claim);
      });
  }

  // ---------- Courses: code + colour for up to 25 courses (add form, course names, title colours) ----------
  let coursesLoading = false;

  function cardCourseIds() {
    return [...document.querySelectorAll('#DashboardCard_Container a.ic-DashboardCard__link')]
      .map((a) => (a.getAttribute('href') || '').match(/\/courses\/(\d+)/)?.[1]).filter(Boolean);
  }

  // The list barely changes, so it's read at most once an hour per Canvas site (coursesAt:<origin> in storage.local)
  // while a saved list exists; other dashboard visits use the saved list and make no request.
  async function loadCourses() {
    if (coursesLoading || !isCanvasPage()) return;
    coursesLoading = true;
    const key = 'coursesAt:' + ORIGIN;
    const at = (await browser.storage.local.get(key).catch(() => ({})))[key] || 0;
    if (Object.keys(data.courses).length && Date.now() - at < 3600e3) return;   // stays "loading": once per page
    Promise.all([
      getAll('/api/v1/courses?per_page=100&enrollment_state=active'),
      getJson(new URL('/api/v1/users/self/colors', ORIGIN).href).then((r) => r.body).catch(() => ({})),
    ]).then(([list, colours]) => {
      browser.storage.local.set({ [key]: Date.now() }).catch(() => {});
      const custom = (colours && colours.custom_colors) || {};
      const onCards = new Set(cardCourseIds());
      // Courses on the dashboard first, then the newest terms.
      const usable = list.filter((c) => c && /^\d+$/.test(String(c.id)) && (c.course_code || c.name));
      usable.sort((a, b) => (onCards.has(String(b.id)) - onCards.has(String(a.id)))
        || ((b.enrollment_term_id || 0) - (a.enrollment_term_id || 0)));
      const courses = {};
      for (const c of usable.slice(0, 25)) {
        const colour = custom['course_' + c.id];
        courses[c.id] = {
          code: String(c.course_code || c.name).slice(0, 40),
          colour: /^#[0-9a-f]{3,8}$/i.test(colour || '') ? colour : '',
        };
      }
      if (JSON.stringify(courses) !== JSON.stringify(data.courses)) {
        data.courses = courses;
        if (mscItemSize('courses', courses) <= MSC_ITEM_LIMIT) save({ courses });
        refreshTodo();
      }
    }).catch(() => { coursesLoading = false; /* keep the saved list; try again on the next settings change */ });
  }

  // ---------- Per-item state: crossed off (x), removed from to-do (r), label (l), expiry (e, in seconds) ----------
  const itemState = (key) => data.itemState[key] || {};

  function setItemState(key, patch, date) {
    const next = { ...data.itemState };
    const cur = { ...(next[key] || {}), ...patch };
    for (const k of ['x', 'r', 'l']) if (!cur[k]) delete cur[k];
    if (cur.x || cur.r || cur.l) {
      // Forget the state 60 days after the item's date.
      cur.e = Math.round(((date ?? Date.now()) + 60 * DAY) / 1000);
      next[key] = cur;
    } else {
      delete next[key];
    }
    // Drop expired entries, then the oldest ones while the item is near the 8 KB sync limit.
    const nowSec = Date.now() / 1000;
    for (const [k, v] of Object.entries(next)) if (!v || !(v.e > nowSec)) delete next[k];
    const byAge = Object.keys(next).sort((a, b) => next[a].e - next[b].e);
    while (byAge.length && mscItemSize('itemState', next) > MSC_ITEM_LIMIT) delete next[byAge.shift()];
    data.itemState = next;
    save({ itemState: next });
    if ('x' in patch || 'r' in patch) saveReminders(); // crossed-off or removed work stops reminding you
  }

  // ---------- Your own to-dos, split over myTodos, myTodos1 ... myTodos9 to fit the per-item limit ----------
  async function saveMyTodos(list) {
    // Kept 60 days past their date (like crossed-off work), so "Show past-due work" and Done can still show them.
    const now = Date.now();
    list = list.filter((t) => t.d > now - 60 * DAY);
    const chunks = [[]];
    for (const t of list) {
      const cur = chunks[chunks.length - 1];
      cur.push(t);
      if (mscItemSize('myTodos' + (chunks.length - 1 || ''), cur) > MSC_ITEM_LIMIT) {
        cur.pop();
        if (chunks.length === 10) return false;   // full
        chunks.push([t]);
      }
    }
    const out = {};
    chunks.forEach((c, i) => { out['myTodos' + (i || '')] = c; });
    const stale = [];
    for (let i = chunks.length; i < 10; i++) stale.push('myTodos' + i);
    await browser.storage.sync.set(out);
    data.myTodos = list;
    await browser.storage.sync.remove(stale);
    return true;
  }

  function fromMine(t) {
    const course = /^\d+$/.test(t.c || '') ? t.c : '';
    return { key: 'u' + t.i, id: t.i, type: 'mine', pid: '', title: t.t, url: null, course,
      courseName: data.courses[course]?.code || '', date: t.d, submitted: false, complete: false, mine: true };
  }

  // ---------- Text for dates ----------
  // z: parts from zoned()
  function clock(z) {
    const h = z.h;
    const m = String(z.mi).padStart(2, '0');
    return s.todo24h ? `${String(h).padStart(2, '0')}:${m}` : `${h % 12 || 12}:${m}${h < 12 ? 'am' : 'pm'}`;
  }
  // "in 3d" / "2h ago"
  function shortRelative(ms) {
    const a = Math.abs(ms);
    const v = a < 3600e3 ? Math.max(1, Math.round(a / 60e3)) + 'm' : a < DAY ? Math.round(a / 3600e3) + 'h' : Math.round(a / DAY) + 'd';
    return ms >= 0 ? 'in ' + v : v + ' ago';
  }
  // "in 2 days" / "5 hours ago"
  function longRelative(ms) {
    const a = Math.abs(ms);
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const v = a < 3600e3 ? plural(Math.max(1, Math.round(a / 60e3)), 'minute')
      : a < 1.5 * DAY ? plural(Math.round(a / 3600e3), 'hour') : plural(Math.round(a / DAY), 'day');
    return ms >= 0 ? 'in ' + v : v + ' ago';
  }
  // "Mar 3 at 5:00pm (in 2 days)"
  function longDate(t) {
    const z = zoned(t);
    return `${MONTHS[z.mo]} ${z.d} at ${clock(z)} (${longRelative(t - Date.now())})`;
  }
  function cardDate(t) {
    if (s.cardRelative) return shortRelative(t - Date.now());
    const z = zoned(t);
    return s.cardDayFirst ? `${z.d}/${z.mo + 1}` : `${z.mo + 1}/${z.d}`;
  }

  // ---------- Small DOM helpers ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, onClick) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function loadingBars(n) {
    const wrap = el('div', 'mscv-bars');
    wrap.setAttribute('aria-label', 'Loading');
    wrap.setAttribute('role', 'status');
    for (let i = 0; i < n; i++) wrap.append(el('div', 'mscv-bar'));
    return wrap;
  }

  // Our own small icons (20x20, drawn with lines).
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    assignment: ['M5 2.5h6.5l3.5 3.5v11.5H5z', 'M11.5 2.5V6H15', 'M7.5 10h5M7.5 13h5'],
    quiz: ['M5.5 3.5h9v14h-9z', 'M8 3.5V2h4v1.5', 'M7.8 10.5l1.8 1.8 3-3.6'],
    discussion_topic: ['M2.5 3.5h10v7h-6l-3 2.5v-2.5h-1z', 'M14.5 7.5h3v7h-1v2.5l-3-2.5h-5v-2'],
    announcement: ['M3 8v4h3l6 4V4L6 8z', 'M15 7.2a3.5 3.5 0 0 1 0 5.6'],
    other: ['M10 2.8a7.2 7.2 0 1 1 0 14.4a7.2 7.2 0 1 1 0-14.4z', 'M6.8 10.2l2.2 2.2 4.2-4.6'],
  };
  function icon(type) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'mscv-icon');
    for (const d of ICONS[type] || ICONS.other) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }
  const TYPE_NAMES = { assignment: 'Assignment', quiz: 'Quiz', discussion_topic: 'Discussion', announcement: 'Announcement',
    mine: 'Your to-do', planner_note: 'To-do', wiki_page: 'Page', calendar_event: 'Event' };

  // ================= Dashboard =================
  const dash = { observer: null, timer: 0, giveUp: 0, wide: false, grid: null, side: null };

  // Called when settings load or change, and while Canvas is still drawing the dashboard.
  function dashboard() {
    if (!isCanvasPage()) return;
    if (on() && (s.cardDue || s.todo)) loadTimeZone();
    if (on() && (s.cardDue || s.todo || s.remind)) loadPlanner();
    if (on() && s.todo) loadCourses();
    mountNotes();
    mountCards();
    mountTodo();
    if (!(on() && (s.cardDue || s.notes || s.todo))) stopWatching();
    else if (!dash.observer) { watchDashboard(); if (dashboardReady()) watchContainers(); }
    else if (dash.wide && dashboardReady()) watchContainers();
    else if (!dash.wide && needsMoreContainers()) {
      if (dashboardReady()) watchContainers();
      else { stopWatching(); watchDashboard(); }
    }
  }

  // Are all the places we add things to on the page yet?
  function dashboardReady() {
    // The grid itself is enough (someone with no course cards still has an empty grid).
    const cards = !(s.cardDue || s.notes) || document.getElementById('DashboardCard_Container');
    const side = !s.todo || document.getElementById('right-side');
    return !!(cards && side);
  }

  // Did a newly enabled feature (or a replaced DOM node) leave a needed container unwatched?
  function needsMoreContainers() {
    const needGrid = s.cardDue || s.notes;
    const needSide = s.todo;
    return (needGrid && (!dash.grid || !dash.grid.isConnected)) || (needSide && (!dash.side || !dash.side.isConnected));
  }

  // Canvas draws the cards with React after the page loads, and may redraw them later (refetch, colour or layout
  // change), which throws our boxes away. So: watch the whole page (debounced) only until the card grid and the
  // sidebar exist (give up after 30 s), then keep a small watcher on just those two for the life of the page.
  function watchDashboard() {
    if (dash.observer || !document.body) return;
    dash.wide = true;
    dash.observer = new MutationObserver(() => {
      if (dash.timer) return;
      dash.timer = setTimeout(() => {
        dash.timer = 0;
        mountNotes();
        mountCards();
        mountTodo();
        if (dash.wide && dashboardReady()) watchContainers();
      }, 250);
    });
    dash.observer.observe(document.body, { childList: true, subtree: true });
    dash.giveUp = setTimeout(stopWatching, 30000);
  }

  function watchContainers() {
    const grid = document.getElementById('DashboardCard_Container');
    const side = document.getElementById('right-side');
    if (!dash.observer || (!grid && !side)) { stopWatching(); return; }
    dash.observer.disconnect();
    clearTimeout(dash.giveUp);
    dash.wide = false;
    dash.grid = grid;
    dash.side = side;
    if (grid) dash.observer.observe(grid, { childList: true, subtree: true });   // cards sit a few levels down
    if (side) dash.observer.observe(side, { childList: true });                // the to-do is a direct child
  }

  function stopWatching() {
    dash.observer?.disconnect();
    dash.observer = null;
    clearTimeout(dash.timer);
    clearTimeout(dash.giveUp);
    dash.timer = 0;
    dash.wide = false;
    dash.grid = null;
    dash.side = null;
  }

  // ---------- Notes box ----------
  let notes = null;
  let draft = null;
  let writeNote = Promise.resolve();
  const tooLarge = (text) => mscItemSize('notesText', text) > MSC_ITEM_LIMIT;

  function noteStatus(text, retry = false) {
    if (!notes) return;
    notes.status.textContent = text;
    notes.retry.hidden = !retry;
  }

  function describeDraft() {
    if (!draft) return noteStatus('');
    const size = mscItemSize('notesText', draft.text);
    if (size > MSC_ITEM_LIMIT) {
      noteStatus('Too long to sync (' + size + ' of ' + MSC_ITEM_LIMIT + ' bytes). Shorten it or copy the full local draft.');
    } else if (size > MSC_ITEM_LIMIT * 0.9) {
      noteStatus('Almost at the sync limit (' + size + ' of ' + MSC_ITEM_LIMIT + ' bytes).');
    } else noteStatus('');
  }

  function mountNotes() {
    if (!(on() && s.notes)) {
      if (notes) { flushNotes(); notes.wrap.remove(); notes = null; }
      return;
    }
    if (notes?.wrap.isConnected) return;
    const container = document.getElementById('DashboardCard_Container');
    if (!container?.parentNode) return;
    const wrap = el('div', 'mscv-notes');
    const area = el('textarea', 'mscv-notes-text');
    area.setAttribute('aria-label', 'Dashboard notes');
    area.placeholder = 'Notes';
    area.rows = 1;
    area.maxLength = 3000;
    area.spellcheck = true;
    area.value = draft?.text ?? s.notesText;
    const status = el('span', 'mscv-note-status');
    status.setAttribute('role', 'status');
    const retry = button('mscv-note-retry', 'Retry save', () => {
      if (draft) draft.recovered = false;
      flushNotes();
    });
    notes = { wrap, area, timer: 0, status, retry };
    if (draft && !tooLarge(draft.text)) noteStatus('Recovered a local draft. Save it to sync your changes.', true);
    else describeDraft();
    area.addEventListener('input', () => {
      growNotes();
      // Keep a recoverable local copy immediately, even if the tab closes before sync.
      const next = { text: area.value, id: crypto.randomUUID() };
      draft = next;
      describeDraft();
      browser.storage.local.set({ notesDraft: next }).catch(() => {
        if (draft === next) noteStatus('Local save failed. Copy your text before leaving this page.', !tooLarge(next.text));
      });
      clearTimeout(notes.timer);
      notes.timer = setTimeout(flushNotes, 1000);   // save 1 s after typing stops
    });
    area.addEventListener('blur', flushNotes);
    wrap.append(area, status, retry);
    container.parentNode.insertBefore(wrap, container);
    growNotes();
  }

  function growNotes() {
    if (!notes) return;
    notes.area.style.height = 'auto';
    notes.area.style.height = notes.area.scrollHeight + 2 + 'px';
  }

  function flushNotes() {
    if (!notes) return;
    clearTimeout(notes.timer);
    notes.timer = 0;
    const next = draft;
    // Recovering a draft in another dashboard must not overwrite a newer synced
    // note on blur or navigation. Editing it or explicitly retrying confirms it.
    if (!next || next.recovered || tooLarge(next.text)) return;
    // Only an acknowledged write may clear a draft. A later edit wins while a save is in flight.
    writeNote = writeNote.then(async () => {
      if (draft !== next) return;
      await browser.storage.sync.set({ notesText: next.text });
      s.notesText = next.text;
      const { notesDraft } = await browser.storage.local.get('notesDraft');
      if (draft !== next) return;
      if (notesDraft?.id === next.id) await browser.storage.local.remove('notesDraft');
      if (draft === next) { draft = null; noteStatus(''); }
    }).catch(() => {
      if (draft === next) noteStatus('Could not sync this note. Keep your draft and try again.', true);
    });
    return writeNote;
  }
  window.addEventListener('pagehide', flushNotes);

  // ---------- Upcoming work on course cards ----------
  function courseIdOf(card) {
    const a = card.querySelector('a.ic-DashboardCard__link');
    return (a?.getAttribute('href') || '').match(/\/courses\/(\d+)/)?.[1] || null;
  }

  function cardItems(courseId) {
    const now = Date.now();
    return planner.items
      .filter((it) => it.course === courseId && WORK.has(it.type) && !it.complete && it.date != null)
      .filter((it) => it.date >= now || (s.cardPastDue && !it.submitted))
      .sort((a, b) => a.date - b.date)
      .slice(0, s.cardCount);
  }

  function fillCardBox(box, courseId) {
    box.textContent = '';
    box.append(el('div', 'mscv-due-head', 'Due'));
    if (planner.state !== 'ok') { box.append(loadingBars(2)); return; }
    const items = cardItems(courseId);
    if (!items.length) { box.append(el('p', 'mscv-due-none', 'Nothing due')); return; }
    const list = el('ul', 'mscv-due-list');
    for (const it of items) {
      const li = el('li', 'mscv-due-item');
      const crossed = !!itemState(it.key).x;
      li.classList.toggle('mscv-crossed', crossed);
      li.classList.toggle('mscv-late', it.date < Date.now());
      const title = it.url ? el('a', 'mscv-due-title', it.title) : el('span', 'mscv-due-title', it.title);
      if (it.url) title.href = it.url;
      const when = cardDate(it.date);
      const toggle = button('mscv-due-when', when, () => setItemState(it.key, { x: !itemState(it.key).x }, it.date));
      toggle.setAttribute('aria-pressed', String(crossed));
      toggle.setAttribute('aria-label', `Due ${when}. Cross off ${it.title}`);
      toggle.title = crossed ? 'Uncross' : 'Cross off';
      li.append(title, toggle);
      list.append(li);
    }
    box.append(list);
  }

  // Adds a "Due" box to any card that doesn't have one yet.
  function mountCards() {
    const want = on() && s.cardDue && planner.state !== 'fail';
    const cards = document.querySelectorAll('#DashboardCard_Container .ic-DashboardCard');
    for (const card of cards) {
      const box = card.querySelector(':scope > .mscv-due');
      if (!want) { box?.remove(); continue; }
      if (box) continue;
      const courseId = courseIdOf(card);
      if (!courseId) continue;
      const nb = el('div', 'mscv-due');
      nb.dataset.course = courseId;
      fillCardBox(nb, courseId);
      card.append(nb);
    }
  }

  // Redraws every card's box (after the planner loads or a setting changes).
  function refreshCards() {
    mountCards();
    for (const box of document.querySelectorAll('#DashboardCard_Container .mscv-due')) fillCardBox(box, box.dataset.course);
  }

  // ---------- To-do list in the right sidebar ----------
  const todo = { el: null, view: 'todo', extra: 0, annExtra: 0, formOpen: false, menuKey: null, labelKey: null,
    previewTimer: 0, previewKey: null, parts: null };
  const details = new Map();   // item key -> Promise of plain text

  function mountTodo() {
    const want = on() && s.todo;
    if (!want) {
      if (todo.el) {
        hidePreview();
        todo.el.remove();
        todo.el = null;
        todo.parts = null;
        todo.menuKey = null;
        todo.labelKey = null;
        todo.formOpen = false;
      }
      return;
    }
    if (todo.el?.isConnected) return;
    const side = document.getElementById('right-side');
    if (!side) return;
    if (!todo.el) buildTodo();
    side.prepend(todo.el);
    refreshTodo();
  }

  function buildTodo() {
    const sec = el('section', 'mscv-todo');
    sec.id = 'mscv-todo';
    sec.setAttribute('aria-labelledby', 'mscv-todo-h');

    const head = el('div', 'mscv-todo-head');
    const h = el('h2', 'mscv-h', 'To do');
    h.id = 'mscv-todo-h';
    const seg = el('div', 'mscv-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Show');
    const segTodo = button('mscv-seg-btn', 'To do', () => setView('todo'));
    const segDone = button('mscv-seg-btn', 'Done', () => setView('done'));
    seg.append(segTodo, segDone);
    const add = button('mscv-add-btn', '+ Add', () => {
      todo.formOpen = !todo.formOpen;
      if (todo.formOpen && (todo.labelKey || todo.menuKey)) { todo.labelKey = null; todo.menuKey = null; refreshTodo(); }
      refreshForm(true);
    });
    add.setAttribute('aria-expanded', 'false');
    add.setAttribute('aria-controls', 'mscv-add-form');
    head.append(h, seg, add);

    const form = buildForm();
    const status = el('p', 'mscv-status');
    status.setAttribute('role', 'status');
    const list = el('ul', 'mscv-list');
    list.setAttribute('aria-labelledby', 'mscv-todo-h');
    const more = button('mscv-more', 'View more', () => { todo.extra += 3; refreshTodo(); });

    const annH = el('h2', 'mscv-h mscv-ann-h', 'Announcements');
    annH.id = 'mscv-ann-h';
    const annList = el('ul', 'mscv-list');
    annList.setAttribute('aria-labelledby', 'mscv-ann-h');
    const annMore = button('mscv-more', 'View more', () => { todo.annExtra += 3; refreshTodo(); });

    const preview = el('div', 'mscv-preview');
    preview.id = 'mscv-preview';
    preview.setAttribute('role', 'tooltip');
    preview.hidden = true;

    sec.append(head, form, status, list, more, annH, annList, annMore, preview);
    todo.el = sec;
    todo.parts = { segTodo, segDone, add, form, status, list, more, annH, annList, annMore, preview };

    // Close an open menu when clicking anywhere else. Added once, even if the list is rebuilt (power or to-do off and on).
    if (!todo.clickBound) {
      todo.clickBound = true;
      document.addEventListener('click', (e) => {
        if (todo.menuKey && !e.target.closest?.('.mscv-menu, .mscv-menu-btn')) { todo.menuKey = null; refreshTodo(); }
      }, true);
    }
  }

  function setView(view) {
    todo.view = view;
    todo.extra = 0;
    todo.menuKey = null;
    todo.labelKey = null;
    refreshTodo();
  }

  // "+ Add" form: name, course, date, time.
  function buildForm() {
    const form = el('form', 'mscv-form');
    form.id = 'mscv-add-form';
    form.hidden = true;
    const field = (label, input) => {
      const l = el('label', 'mscv-field');
      l.append(el('span', null, label), input);
      return l;
    };
    const name = el('input');
    name.type = 'text';
    name.required = true;
    name.maxLength = 100;
    name.name = 'name';
    const course = el('select');
    course.name = 'course';
    const date = el('input');
    date.type = 'date';
    date.required = true;
    date.name = 'date';
    const time = el('input');
    time.type = 'time';
    time.value = '23:59';
    time.name = 'time';
    const error = el('p', 'mscv-form-error');
    error.setAttribute('role', 'alert');
    const actions = el('div', 'mscv-form-actions');
    const ok = el('button', 'mscv-btn mscv-primary', 'Add to-do');
    ok.type = 'submit';
    const cancel = button('mscv-btn', 'Cancel', () => { todo.formOpen = false; refreshForm(); todo.parts.add.focus(); });
    actions.append(ok, cancel);
    form.append(field('Name', name), field('Course', course), field('Date', date), field('Time', time), error, actions);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = name.value.trim();
      // Typed in the Canvas profile's time zone, like the dates shown in the list.
      const dm = date.value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const tm = (time.value || '23:59').match(/^(\d{2}):(\d{2})/);
      const when = dm && tm ? fromZoned(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2]) : NaN;
      if (!title) { error.textContent = 'Type a name.'; name.focus(); return; }
      if (!Number.isFinite(when)) { error.textContent = 'Pick a date.'; date.focus(); return; }
      if (when <= Date.now()) { error.textContent = 'Pick a time in the future.'; date.focus(); return; }
      const t = { i: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: title, c: course.value, d: when };
      const okSaved = await saveMyTodos([...data.myTodos, t]).catch(() => false);
      if (!okSaved) { error.textContent = "Couldn't save. Remove some to-dos and try again."; return; }
      name.value = '';
      date.value = '';
      time.value = '23:59';
      error.textContent = '';
      todo.formOpen = false;
      if (todo.view !== 'todo') todo.view = 'todo';
      refreshTodo();
      todo.parts.add.focus();
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { todo.formOpen = false; refreshForm(); todo.parts.add.focus(); }
    });
    return form;
  }

  function refreshForm(focus = false) {
    const { form, add } = todo.parts;
    form.hidden = !todo.formOpen;
    add.setAttribute('aria-expanded', String(todo.formOpen));
    const select = form.querySelector('select');
    const keep = select.value;
    select.textContent = '';
    const none = el('option', null, 'No course');
    none.value = '';
    select.append(none);
    for (const [id, c] of Object.entries(data.courses)) {
      const o = el('option', null, c.code);
      o.value = id;
      select.append(o);
    }
    select.value = keep in data.courses ? keep : '';
    if (focus && todo.formOpen) form.querySelector('input').focus();
  }

  function todoItems() {
    const now = Date.now();
    const all = [...planner.items, ...data.myTodos.map(fromMine)].filter((it) => it.type !== 'announcement');
    const isDone = (it) => !!itemState(it.key).r || it.complete || (it.submitted && s.todoHideDone);
    if (todo.view === 'done') return all.filter(isDone).sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
    return all.filter((it) => !isDone(it))
      .filter((it) => it.date == null || it.date >= now || (s.todoPastDue && !it.submitted))
      .sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity));
  }

  function announcementItems() {
    return planner.items.filter((it) => it.type === 'announcement' && !itemState(it.key).r)
      .sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
  }

  // Redraws the lists. Keeps keyboard focus on the same item's control after redrawing.
  function refreshTodo() {
    if (!todo.el?.isConnected) return;
    const p = todo.parts;
    const focused = document.activeElement;
    const focusItem = focused && todo.el.contains(focused) ? focused.closest('[data-key]') : null;
    const focusWhat = focusItem ? (focused.dataset.role || '') : '';
    const focusKey = focusItem?.dataset.key;

    p.segTodo.setAttribute('aria-pressed', String(todo.view === 'todo'));
    p.segDone.setAttribute('aria-pressed', String(todo.view === 'done'));
    hidePreview();
    refreshForm();

    p.status.textContent = planner.state === 'fail' ? "Couldn't load from Canvas. Reload the page to try again." : '';
    p.list.textContent = '';
    p.annList.textContent = '';
    if (planner.state === 'loading' || planner.state === 'idle') {
      p.list.append(el('li', 'mscv-loading-li'));
      p.list.lastChild.append(loadingBars(3));
      p.more.hidden = true;
      p.annList.append(el('li', 'mscv-loading-li'));
      p.annList.lastChild.append(loadingBars(2));
      p.annMore.hidden = true;
      return;
    }

    const items = todoItems();
    const limit = s.todoCount + todo.extra;
    for (const it of items.slice(0, limit)) p.list.append(itemRow(it));
    if (!items.length) p.list.append(el('li', 'mscv-empty', todo.view === 'done' ? 'Nothing done yet' : 'Nothing to do'));
    p.more.hidden = items.length <= limit;

    const anns = announcementItems();
    const annLimit = s.todoCount + todo.annExtra;
    for (const it of anns.slice(0, annLimit)) p.annList.append(itemRow(it));
    if (!anns.length) p.annList.append(el('li', 'mscv-empty', planner.state === 'fail' ? '' : 'No announcements this week'));
    p.annMore.hidden = anns.length <= annLimit;

    if (focusKey) {
      const row = todo.el.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
      const target = row?.querySelector(`[data-role="${focusWhat}"]`) || row?.querySelector('[data-role="menu-btn"]');
      target?.focus();
    }
  }

  function itemRow(it) {
    const st = itemState(it.key);
    const li = el('li', 'mscv-item');
    li.dataset.key = it.key;
    li.classList.toggle('mscv-crossed', !!st.x);
    const now = Date.now();
    const soon = it.type !== 'announcement' && !it.submitted && it.date != null && it.date - now < 6 * 3600e3;
    li.classList.toggle('mscv-soon', soon);

    const body = el('div', 'mscv-body');
    const title = it.url ? el('a', 'mscv-title', it.title) : el('span', 'mscv-title', it.title);
    title.dataset.role = 'title';
    if (it.url) title.href = it.url;
    const colour = data.courses[it.course]?.colour;
    if (s.todoColours && colour && readableOn(colour, on() && s.dark)) title.style.color = colour;
    const line1 = el('div', 'mscv-line');
    line1.append(title);
    if (st.l) line1.append(el('span', 'mscv-label', st.l));
    body.append(line1);
    const courseName = it.courseName || data.courses[it.course]?.code || '';
    if (courseName) body.append(el('div', 'mscv-course', courseName));
    if (it.date != null) body.append(el('div', 'mscv-date', longDate(it.date)));
    if (todo.labelKey === it.key) body.append(labelEditor(it));

    const menuBtn = button('mscv-menu-btn', '⋯', () => {
      todo.menuKey = todo.menuKey === it.key ? null : it.key;
      if (todo.menuKey) todo.labelKey = null;
      refreshTodo();
      if (todo.menuKey) todo.el.querySelector('.mscv-menu [role="menuitem"]')?.focus();
    });
    menuBtn.dataset.role = 'menu-btn';
    menuBtn.setAttribute('aria-label', 'Options for ' + it.title);
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-expanded', String(todo.menuKey === it.key));

    li.append(icon(it.type === 'mine' || !ICONS[it.type] ? 'other' : it.type), body, menuBtn);
    if (todo.menuKey === it.key) li.append(itemMenu(it));

    // Hover (or keyboard focus) preview after ~300 ms.
    li.addEventListener('mouseenter', () => schedulePreview(li, it));
    li.addEventListener('mouseleave', hidePreview);
    title.addEventListener('focus', () => schedulePreview(li, it));
    title.addEventListener('blur', hidePreview);
    return li;
  }

  function itemMenu(it) {
    const st = itemState(it.key);
    const menu = el('div', 'mscv-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Options for ' + it.title);
    const close = () => { todo.menuKey = null; };
    const entry = (text, fn) => {
      const b = button('mscv-menu-item', text, () => { close(); fn(); refreshTodo(); });
      b.setAttribute('role', 'menuitem');
      b.dataset.role = 'menu-btn';   // focus returns to the item's menu button after the redraw
      b.tabIndex = -1;
      menu.append(b);
    };
    if (it.type === 'announcement') entry(st.r ? 'Put back' : 'Hide', () => setItemState(it.key, { r: !st.r }, it.date));
    else entry(st.r ? 'Put back in To do' : 'Remove', () => setItemState(it.key, { r: !st.r }, it.date));
    entry(st.x ? 'Uncross' : 'Cross off', () => setItemState(it.key, { x: !st.x }, it.date));
    entry(st.l ? 'Change label' : 'Label', () => { todo.labelKey = it.key; });
    if (it.mine) {
      entry('Delete', () => {
        saveMyTodos(data.myTodos.filter((t) => t.i !== it.id)).catch((e) => console.warn('More Settings for Canvas:', e));
        setItemState(it.key, { x: 0, r: 0, l: '' });
      });
    }

    // Arrow keys move through the menu, Escape closes it.
    menu.addEventListener('keydown', (e) => {
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') items[(i + 1) % items.length].focus();
      else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length].focus();
      else if (e.key === 'Home') items[0].focus();
      else if (e.key === 'End') items[items.length - 1].focus();
      else if (e.key === 'Escape' || e.key === 'Tab') {
        close();
        refreshTodo();
        todo.el.querySelector(`[data-key="${CSS.escape(it.key)}"] .mscv-menu-btn`)?.focus();
        if (e.key === 'Tab') return;
      } else return;
      e.preventDefault();
    });
    return menu;
  }

  // Small inline box for an item's label (up to 20 characters; empty removes it).
  function labelEditor(it) {
    const form = el('form', 'mscv-label-form');
    const input = el('input');
    input.type = 'text';
    input.maxLength = 20;
    input.value = itemState(it.key).l || '';
    input.setAttribute('aria-label', 'Label for ' + it.title);
    input.placeholder = 'Label';
    input.dataset.role = 'label';
    const ok = el('button', 'mscv-btn mscv-primary', 'Save');
    ok.type = 'submit';
    const done = (value) => {
      todo.labelKey = null;
      if (value !== null) setItemState(it.key, { l: value.trim().slice(0, 20) }, it.date);
      refreshTodo();
      todo.el.querySelector(`[data-key="${CSS.escape(it.key)}"] .mscv-menu-btn`)?.focus();
    };
    const cancel = button('mscv-btn', 'Cancel', () => done(null));
    form.addEventListener('submit', (e) => { e.preventDefault(); done(input.value); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); done(null); } });
    form.append(input, ok, cancel);
    setTimeout(() => input.focus(), 0);
    return form;
  }

  // ---------- Hover preview ----------
  function htmlToText(html) {
    // DOMParser makes an inert document: no scripts run and no images load.
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    // Code and styles aren't readable text.
    for (const n of doc.querySelectorAll('script, style, noscript, template')) n.remove();
    const text = (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
    return text.length > 300 ? text.slice(0, 297).trimEnd() + '…' : text;
  }

  function loadDetails(it) {
    if (details.has(it.key)) return details.get(it.key);
    let p;
    const base = `/api/v1/courses/${it.course}`;
    if (it.mine) p = Promise.resolve('Your to-do');
    else if (!it.course || !it.pid) p = Promise.resolve('');
    else if (it.type === 'assignment') p = getJson(new URL(`${base}/assignments/${it.pid}`, ORIGIN).href).then((r) => htmlToText(r.body.description));
    else if (it.type === 'quiz') p = getJson(new URL(`${base}/quizzes/${it.pid}`, ORIGIN).href).then((r) => htmlToText(r.body.description));
    else if (it.type === 'discussion_topic' || it.type === 'announcement') p = getJson(new URL(`${base}/discussion_topics/${it.pid}`, ORIGIN).href).then((r) => htmlToText(r.body.message));
    else p = Promise.resolve('');
    p = p.catch(() => { details.delete(it.key); return "Couldn't load the details."; });
    details.set(it.key, p);
    return p;
  }

  function schedulePreview(li, it) {
    clearTimeout(todo.previewTimer);
    if (!s.todoPreview || todo.menuKey || todo.labelKey) return;
    todo.previewTimer = setTimeout(() => showPreview(li, it), 300);
  }

  function showPreview(li, it) {
    const box = todo.parts.preview;
    if (!li.isConnected) return;
    todo.previewKey = it.key;
    box.textContent = '';
    box.append(el('div', 'mscv-preview-type', TYPE_NAMES[it.type] || 'Item'), el('div', 'mscv-preview-title', it.title));
    const text = el('div', 'mscv-preview-text', it.mine ? 'Your to-do' : 'Loading details…');
    box.append(text);
    box.style.top = li.offsetTop + li.offsetHeight + 'px';
    box.hidden = false;
    li.setAttribute('aria-describedby', box.id);
    if (!it.mine) {
      loadDetails(it).then((t) => {
        if (todo.previewKey === it.key) text.textContent = t || 'No details.';
      });
    }
  }

  function hidePreview() {
    clearTimeout(todo.previewTimer);
    todo.previewKey = null;
    if (todo.parts) todo.parts.preview.hidden = true;
    todo.el?.querySelector('[aria-describedby="mscv-preview"]')?.removeAttribute('aria-describedby');
  }

  // ================= Reminders =================
  // Saves unsubmitted work due in the next 10 days so the reminder script can show it on other sites.
  // Course colours are picked in Canvas and can be too dark for dark mode or too pale for light mode.
  // Contrast 4.5:1 or better against the to-do list's background (white, or the dark page), else normal text.
  function readableOn(hex, dark) {
    let m = /^#?([0-9a-f]{3,8})$/i.exec(String(hex).trim());
    if (!m) return false;
    if (m[1].length <= 4) m = [m[0], m[1].replace(/./g, '$&$&')]; // #abc -> #aabbcc (alpha ignored)
    if (m[1].length < 6) return false;
    const ch = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    const bg = dark ? 0.0080 : 1; // #161616 or white
    return (Math.max(L, bg) + 0.05) / (Math.min(L, bg) + 0.05) >= 4.5;
  }

  async function saveReminders(claim = null) {
    if (planner.state !== 'ok' || !on() || !s.remind) return;
    if (!IS_DASHBOARD) {
      const fresh = await browser.storage.sync.get('itemState').catch(() => null);
      if (!fresh) return;
      takeData(fresh);
    }
    const now = Date.now();
    const items = planner.items
      .filter((it) => WORK.has(it.type) && !it.complete && it.url && it.date > now && it.date <= now + 10 * DAY)
      .sort((a, b) => a.date - b.date)
      .slice(0, 25)
      .map((it) => {
        const st = itemState(it.key);
        const hidden = it.submitted || st.x || st.r ? -1 : 0;
        return { due: it.date, title: it.title.slice(0, 90), url: it.url, hidden };
      });
    await reminder('save', { items, claim });
  }

  // Away from the dashboard: refresh the reminders at most once an hour, a few seconds after the page loads.
  let reminderCheckStarted = false;
  function refreshRemindersLater() {
    if (reminderCheckStarted || location.pathname.startsWith('/login')) return;
    reminderCheckStarted = true;
    setTimeout(async () => {
      if (!on() || !s.remind) { reminderCheckStarted = false; return; }
      if (!isCanvasPage()) return;
      const claim = crypto.randomUUID();
      if (await reminder('claim', { claim }) && on() && s.remind) loadPlanner(claim);
    }, 4000);
  }

  // Turning reminders on in the popup shows an example card on the Canvas tab you're looking at.
  let exampleTimer = 0;
  function showExampleReminder() {
    if (document.visibilityState !== 'visible') return;
    mscReminderUI.show([{
      title: 'This is an example reminder',
      when: 'Due in 3 days',
      note: 'Shows up on other sites when something is due soon',
      url: null,
    }]);
    clearTimeout(exampleTimer);
    exampleTimer = setTimeout(() => mscReminderUI.clear(), 8000);
  }

  // ================= Start =================
  const pending = {};
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const wasRemind = on() && s.remind;
    const flat = {};
    for (const [k, { newValue }] of Object.entries(changes)) flat[k] = newValue;
    if (!loaded) { Object.assign(pending, flat); return; }
    // Missing values (removed keys) fall back to defaults.
    for (const k of Object.keys(flat)) if (flat[k] === undefined && k in MSC_DEFAULTS) flat[k] = MSC_DEFAULTS[k];
    takeData(flat);
    const mineChanged = IS_DASHBOARD && Object.keys(changes).some((k) => /^myTodos\d?$/.test(k));
    if (mineChanged) {
      browser.storage.sync.get(null).then((all) => { data.myTodos = readMyTodos(all); refreshTodo(); }).catch(() => {});
    }
    if (!wasRemind && on() && s.remind && 'remind' in changes) showExampleReminder();
    if (('on' in changes || 'remind' in changes) && !(on() && s.remind)) mscReminderUI.clear();
    // Don't overwrite the notes box while you're typing in it.
    if ('notesText' in changes && notes && !draft && document.activeElement !== notes.area) {
      notes.area.value = s.notesText;
      growNotes();
    }
    const onlyPassive = Object.keys(changes).every((k) => k === 'notesText' || k === 'reminders');
    if (!onlyPassive) {
      apply();
      if (IS_DASHBOARD && document.readyState !== 'loading') { refreshCards(); refreshTodo(); }
    }
    if ('remind' in changes || 'on' in changes) saveReminders();
  });

  // Other Canvas pages only need the switches. Read itemState later if this tab wins the refresh claim.
  const NON_DASHBOARD_KEYS = ['on', 'dark', 'compactCards', 'hideFeedback', 'remind'];
  Promise.all([
    browser.storage.sync.get(IS_DASHBOARD ? null : NON_DASHBOARD_KEYS).catch(() => ({})),
    IS_DASHBOARD ? browser.storage.local.get('notesDraft').catch(() => ({})) : {},
  ]).then(([all, { notesDraft }]) => {
    if (typeof notesDraft?.text === 'string') draft = { ...notesDraft, recovered: true };
    takeData(all);
    if (IS_DASHBOARD) data.myTodos = readMyTodos(all);
    takeData(pending);
    loaded = true;
    apply();
  }).catch(() => { loaded = true; apply(); });

  // The dashboard parts need the page's body, so they start at DOMContentLoaded (if settings are in by then).
  document.addEventListener('DOMContentLoaded', () => { if (loaded) apply(); }, { once: true });
})();
