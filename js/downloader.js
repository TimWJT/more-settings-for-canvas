const api = globalThis.browser || globalThis.chrome;
const BROWSER = api.runtime.getURL("").startsWith("moz-extension:") ? "Firefox" : "Chrome";
const $ = (id) => document.getElementById(id);
const VIDEO = /\.(mp4|mov|mkv|m4v|avi|webm|wmv)$/i;
const BIG = /\.(ova|ovf|zip|7z|rar|iso|vmdk|vdi|qcow2)$/i;

let course = null;      // { id, code, modules: [{ name, files: [...] }] }
let done = new Set();   // file ids downloaded before

// In the sidebar the page stays open while you browse, so it follows whichever course tab you're on.
const inSidebar = new URLSearchParams(location.search).has("sidebar");
let winId = null;
if (inSidebar) {
  document.body.classList.add("sidebar");
  $("back").hidden = true;
  api.windows.getCurrent().then((w) => { winId = w.id; }).catch(() => {});
  api.tabs.onActivated.addListener((info) => {
    if (winId == null || info.windowId === winId) refresh();
  });
  const onTabUpdated = (id, info, tab) => {
    if (tab.active && (winId == null || tab.windowId === winId) && (info.status === "complete" || info.url)) refresh();
  };
  // Firefox can leave out the updates this page ignores (title, favicon, sound...), so the open sidebar isn't woken
  // for every title change in every tab. Chrome has no such filter.
  if (BROWSER === "Firefox") api.tabs.onUpdated.addListener(onTabUpdated, { properties: ["status", "url"] });
  else api.tabs.onUpdated.addListener(onTabUpdated);
}
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && course && course.history in changes) {
    done = new Set(changes[course.history].newValue || []);
    for (const { cb, f } of boxes()) showTick(cb.closest(".file").querySelector(".tick"), f);
  }
  if (area === "sync" && ("on" in changes || "host" in changes)) refresh();
});
api.permissions?.onAdded?.addListener(refresh);
api.permissions?.onRemoved?.addListener(refresh);

let scanning; // origin + ":" + courseId being shown or scanned; undefined until the first check
let refreshSeq = 0; // incremented on every refresh() call so stale pre-scan awaits abort
let scanSeq = 0;    // incremented whenever a new scan or reset begins
refresh();

function resetUI() {
  $("title").textContent = "Download course files";
  $("toolbar").hidden = true;
  $("footer").hidden = true;
  $("list").textContent = "";
}

async function refresh() {
  const myRefresh = ++refreshSeq;
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (myRefresh !== refreshSeq) return;
  const { host, on } = await api.storage.sync.get({ host: "", on: true });
  if (myRefresh !== refreshSeq) return;
  if (on === false) {
    ++scanSeq;
    scanning = undefined;
    course = null;
    resetUI();
    return setStatus("Extension is turned off.");
  }
  const m = tab?.url?.match(/^https:\/\/([^/]+)\/courses\/(\d+)/);
  const onCanvas = m && (mscIsBuiltInHost(m[1]) || m[1] === host);
  const id = onCanvas ? m[2] : null;
  const key = onCanvas ? `https://${m[1]}:${m[2]}` : null;
  // Your own Canvas address only works once the browser has allowed access to it (asked when you saved it).
  // Without host permission, tab.url is omitted by the browser, so also check when !id && !tab.url.
  const needHostCheck = (id && m[1] === host) || (!id && host && !mscIsBuiltInHost(host) && tab && !tab.url);
  if (needHostCheck && !(await api.permissions.contains({ origins: [`https://${host}/*`] }))) {
    if (myRefresh !== refreshSeq) return;
    ++scanSeq;
    scanning = undefined;
    course = null;
    resetUI();
    return setStatus(`${BROWSER} access to ${host} wasn't allowed. Click the toolbar icon and click Save next to your Canvas address to ask again.`);
  }
  if (myRefresh !== refreshSeq || scanning === key) return;
  const seq = ++scanSeq;
  scanning = key;
  course = null;
  init(tab, id, seq).catch((e) => {
    if (scanSeq !== seq) return;
    scanning = undefined; // so reloading the page or coming back tries again
    setStatus("Error: " + e.message);
  });
}

async function init(tab, courseId, seq) {
  resetUI();
  if (!courseId) return setStatus(inSidebar ? "Open a Canvas course page and its files will show here." : "Open a Canvas course page first, then click this again.");

  setStatus("Reading modules…");
  const [res] = await api.scripting.executeScript({
    target: { tabId: tab.id },
    world: "ISOLATED", // not the page's own world, so Canvas page scripts can't change the file list or links
    func: scanCourse,
    args: [courseId],
  });
  if (seq !== scanSeq) return; // you switched tabs while it was scanning
  if (!res?.result) throw new Error("the page closed or changed while reading it");
  if (res.result.error) throw new Error(res.result.error);

  const key = mscHistoryKey(res.result.origin, res.result.id);
  // Carry over ticks saved by older versions (done_<course>, no site in the key) the first time this course is opened.
  const legacy = "done_" + res.result.id;
  const stored = await api.storage.local.get([key, legacy]);
  let savedDone = (stored[key] || []).map(String);
  if (Array.isArray(stored[legacy])) {
    savedDone = [...new Set([...savedDone, ...stored[legacy].map(String)])];
    await api.storage.local.set({ [key]: savedDone }).then(() => api.storage.local.remove(legacy)).catch(() => {});
  }
  if (seq !== scanSeq) return;
  course = { ...res.result, history: key, incognito: !!tab?.incognito };
  done = new Set(savedDone);
  render();
}

// Runs inside the Canvas tab (as a content script), so the requests use your Canvas login.
async function scanCourse(courseId) {
  const origin = location.origin;
  const base = origin + "/api/v1";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Canvas throttles with "403 Forbidden (Rate Limit Exceeded)" (or 429) once its per-user request budget
  // (X-Rate-Limit-Remaining) runs out. That isn't a locked file: wait and try again (1 s, 2 s, 4 s, or Retry-After).
  function isThrottled(status, text, headers) {
    if (status === 429) return true;
    if (status !== 403) return false;
    const left = parseFloat(headers.get("X-Rate-Limit-Remaining"));
    return /rate limit exceeded/i.test(text) || (Number.isFinite(left) && left < 1);
  }
  // Canvas starts JSON with "while(1);" when you're logged in with a cookie; strip it before parsing.
  // Errors carry .status and .throttled (still rate-limited after the retries).
  async function getJson(url) {
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } });
      const text = await r.text();
      if (r.ok) return { body: JSON.parse(text.replace(/^while\(1\);/, "")), link: r.headers.get("Link") };
      const throttled = isThrottled(r.status, text, r.headers);
      if (throttled && attempt < 3) {
        const after = Number(r.headers.get("Retry-After"));
        await wait(after > 0 && after <= 30 ? after * 1000 : 1000 * 2 ** attempt + Math.random() * 500);
        continue;
      }
      const e = new Error(r.status + (throttled ? " (rate limited)" : "") + " on " + new URL(url).pathname);
      e.status = r.status;
      e.throttled = throttled;
      throw e;
    }
  }
  // Next page from the Link header, only if it stays on this Canvas site.
  function nextLink(header) {
    for (const part of (header || "").split(",")) {
      const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
      if (!m) continue;
      try { const u = new URL(m[1], origin); if (u.origin === origin) return u.href; } catch { /* bad link */ }
    }
    return null;
  }
  async function getAll(url) {
    const out = [];
    const seen = new Set();
    for (let page = 0; url && page < 50 && !seen.has(url); page++) {
      seen.add(url);
      const { body, link } = await getJson(url);
      if (!Array.isArray(body)) throw new Error("Unexpected reply from Canvas");
      out.push(...body);
      url = nextLink(link);
    }
    return out;
  }
  try {
    const info = (await getJson(`${base}/courses/${courseId}`)).body || {};
    const code = (info.course_code || info.name || "Course " + courseId).match(/[A-Z]{2,5}\d{3,5}/)?.[0]
      || info.course_code || "Course " + courseId;

    const mods = await getAll(`${base}/courses/${courseId}/modules?include[]=items&per_page=100`);
    for (const mod of mods) {
      if (Array.isArray(mod.items)) continue;
      const url = `${base}/courses/${courseId}/modules/${mod.id}/items?per_page=100`;
      try {
        mod.items = await getAll(url);
      } catch {
        // Still failing after the rate-limit retries (or another error): show the module as failed, not as empty.
        mod.items = [];
        mod.failed = true;
      }
    }

    const jobs = [];
    for (const mod of mods) for (const it of mod.items) if (it.type === "File") jobs.push(it);

    // One paged list of the course's files (link, size, lock state) instead of one request per file.
    // Students often can't list a course's files (Files tab hidden), so that may fail; then look each one up.
    const byId = new Map();
    if (jobs.length) {
      try {
        for (const f of await getAll(`${base}/courses/${courseId}/files?per_page=100`)) byId.set(String(f.id), f);
      } catch { /* not allowed: fall back below */ }
    }
    const fileInfo = {};
    const missing = [];
    for (const it of jobs) {
      const f = byId.get(String(it.content_id));
      if (f) fileInfo[it.id] = f; else missing.push(it);
    }
    // 4 at a time: Canvas charges extra for requests running in parallel, so more would just hit its rate limit.
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < missing.length) {
        const it = missing[i++];
        const url = `${base}/courses/${courseId}/files/${it.content_id}`;
        try {
          fileInfo[it.id] = (await getJson(url)).body;
        } catch (e) {
          // A plain 401/403 means the file is locked to you. Rate limits (already retried by getJson), server or
          // network errors aren't a lock: show those as "couldn't load".
          const locked = (e.status === 401 || e.status === 403) && !e.throttled;
          fileInfo[it.id] = locked ? { locked_for_user: true } : { failed: true };
        }
      }
    }));

    // Canvas display names can drop the extension ("Tutorial 02 Solution"), so take it from the real filename or type.
    function withExtension(name, f) {
      if (/\.[a-z0-9]{2,5}$/i.test(name)) return name;
      // A stray % in the name (100%_notes.pdf) can't be decoded: use the name as it is then.
      let raw = f.filename || "";
      try { raw = decodeURIComponent(raw); } catch { /* keep raw */ }
      const fromFile = raw.match(/\.[a-z0-9]{2,5}$/i)?.[0];
      const types = { "application/pdf": ".pdf", "application/zip": ".zip", "video/mp4": ".mp4",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx" };
      return name + (fromFile || types[f["content-type"]] || "");
    }

    return {
      origin, id: courseId,
      code,
      modules: mods.map((mod) => ({
        name: mod.name,
        position: mod.position,
        failed: !!mod.failed,
        files: mod.items.filter((it) => it.type === "File").map((it) => {
          const f = fileInfo[it.id] || {};
          return {
            id: it.content_id,
            name: withExtension(f.display_name || it.title, f),
            size: f.size || 0,
            url: f.url || "",
            locked: !!f.locked_for_user || !f.url,
            failed: !!f.failed,
          };
        }),
      })).filter((mod) => mod.files.length || mod.failed),
    };
  } catch (e) {
    return { error: e.message };
  }
}

function showTick(tick, file) {
  const completed = done.has(String(file.id));
  tick.textContent = completed ? "✓" : "";
  tick.title = completed ? "Downloaded before" : "";
  if (completed) tick.setAttribute("aria-label", tick.title);
  else tick.removeAttribute("aria-label");
}

function render() {
  const total = course.modules.reduce((n, m) => n + m.files.length, 0);
  const failedMods = course.modules.filter((m) => m.failed).length;
  $("title").textContent = course.code;
  setStatus(`${total} files in ${course.modules.length - failedMods} modules. Saves to Downloads/Canvas/${course.code}/` +
    (failedMods ? ` · ${failedMods} module${failedMods === 1 ? "" : "s"} couldn't load (Canvas busy?). Reload the course page to try again.` : ""));
  $("toolbar").hidden = false;
  $("footer").hidden = false;

  const list = $("list");
  list.textContent = "";
  course.modules.forEach((mod, mi) => {
    const box = el("section", "module");
    const head = el("label");
    const modCb = el("input");
    modCb.type = "checkbox";
    head.append(modCb, text(mod.name));
    box.append(head);
    if (mod.failed) {
      const row = el("p", "file locked");
      row.textContent = "Couldn't load this module's files.";
      box.append(row);
    }

    mod.files.forEach((f, fi) => {
      const row = el("label", "file" + (f.locked ? " locked" : ""));
      const cb = el("input");
      cb.type = "checkbox";
      cb.disabled = f.locked;
      cb.dataset.m = mi;
      cb.dataset.f = fi;
      const tick = el("span", "tick");
      showTick(tick, f);
      const name = el("span", "name");
      name.textContent = f.name;
      name.title = f.name;
      const size = el("span", "size");
      size.textContent = f.failed ? "couldn't load" : f.locked ? "locked" : fmtSize(f.size);
      size.dataset.size = size.textContent;
      row.append(cb, tick, name, size);
      box.append(row);
    });

    modCb.addEventListener("change", () => {
      box.querySelectorAll(".file input:not(:disabled)").forEach((c) => (c.checked = modCb.checked));
    });
    list.append(box);
  });

  list.onchange = update;
  $("all").onclick = () => select(() => true);
  $("none").onclick = () => select(() => false);
  $("new").onclick = () => select((f) => !done.has(String(f.id)));
  $("skipBig").onchange = update;
  $("skipVideo").onchange = update;
  $("go").onclick = download;
  select((f) => !done.has(String(f.id)));
}

function select(pick) {
  boxes().forEach(({ cb, f }) => (cb.checked = !cb.disabled && pick(f)));
  update();
}

function boxes() {
  return [...document.querySelectorAll(".file input")].map((cb) => ({
    cb, mod: course.modules[cb.dataset.m], f: course.modules[cb.dataset.m].files[cb.dataset.f],
  }));
}

function skipped(f) {
  return ($("skipVideo").checked && VIDEO.test(f.name)) || ($("skipBig").checked && BIG.test(f.name));
}

function chosen() {
  return boxes().filter(({ cb, f }) => cb.checked && !cb.disabled);
}

function update() {
  // skipped files are unticked, greyed out and labelled, so what you see is what downloads
  boxes().forEach(({ cb, f }) => {
    if (f.locked) return;
    const skip = skipped(f);
    const row = cb.closest(".file");
    if (skip) cb.checked = false;
    cb.disabled = skip;
    row.classList.toggle("locked", skip);
    const size = row.querySelector(".size");
    size.textContent = skip ? "skipped · " + size.dataset.size : size.dataset.size;
  });
  document.querySelectorAll(".module").forEach((box) => {
    const all = [...box.querySelectorAll(".file input:not(:disabled)")];
    const head = box.querySelector(":scope > label input");
    head.disabled = all.length === 0;
    head.checked = all.length > 0 && all.every((c) => c.checked);
    head.indeterminate = !head.checked && all.some((c) => c.checked);
  });
  const sel = chosen();
  const bytes = sel.reduce((n, s) => n + s.f.size, 0);
  $("summary").textContent = `${sel.length} selected · ${fmtSize(bytes)}`;
  $("go").disabled = sel.length === 0;
}

async function download() {
  const target = course;
  if (!target) return;
  const sel = chosen();
  $("go").disabled = true;
  setStatus(`Starting ${sel.length} downloads…`);
  const files = sel.map(({ mod, f }) => ({
    id: f.id,
    url: f.url,
    filename: ["Canvas", clean(target.code, 40), pad(mod.position) + " " + clean(mod.name, 56), clean(f.name, 100)].join("/"),
  }));
  let res;
  try {
    res = await api.runtime.sendMessage({ type: "download", courseId: target.id, files, incognito: !!target.incognito });
    if (!res) throw new Error("no reply");
    if (res.error) throw new Error(res.error);
  } catch (e) {
    if (course !== target) return;
    setStatus("Couldn't start the downloads: " + e.message);
    $("go").disabled = chosen().length === 0;
    return;
  }
  if (course !== target) return;
  $("go").disabled = chosen().length === 0;
  setStatus(`Started ${res.queued} downloads to Downloads/Canvas/${target.code}/` +
    (res.failed.length ? ` · ${res.failed.length} failed` : ""));
}

// Windows-safe file and folder names.
// Long names are shortened before the extension, so "….pdf" stays a PDF.
function clean(s, maxLen = 100) {
  const safe = String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  const ext = safe.match(/\.[a-z0-9]{1,5}$/i)?.[0] || "";
  let stem = safe.slice(0, safe.length - ext.length).slice(0, Math.max(1, maxLen - ext.length)).replace(/^[. ]+|[. ]+$/g, "");
  if (!stem) stem = "file";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) stem = "_" + stem;
  const out = (stem + ext).replace(/[. ]+$/, "").trim();
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(out) ? "_" + out : out || "file";
}
function pad(n) { return String(n ?? 0).padStart(2, "0"); }
function fmtSize(b) {
  if (!b) return "0 KB";
  if (b < 1e6) return Math.max(1, Math.round(b / 1e3)) + " KB";
  if (b < 1e9) return (b / 1e6).toFixed(1) + " MB";
  return (b / 1e9).toFixed(2) + " GB";
}
function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }
function text(s) { return document.createTextNode(s); }
function setStatus(s) { $("status").textContent = s; }
