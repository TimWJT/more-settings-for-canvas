// Dark mode for Canvas pages (top frame). canvas.css does most of it through the data-mscv-dark attribute on <html>.
// This file recolours what the stylesheet can't know about: InstUI parts with hashed class names and course content
// with inline white backgrounds or dark text. Only near-white/light-grey backgrounds and dark grey text are changed;
// saturated colours (course colours, brand buttons, labels), pictures and anything with a background image are left
// exactly as they are. A change is a word in the element's data-mscv-rc attribute (bg, tx, bt...) that canvas.css
// turns into a colour, so the page's own inline styles are never touched and turning dark mode off is just removing
// the attribute. Only where the page's own inline colour is !important (which no stylesheet beats) is the colour
// written inline instead, and given back on off.
// Speed (see Browser Extensions/DESIGN.md): one first pass in idle-time slices of ~5 ms, then a MutationObserver that
// only queues added nodes (merged into shared parents when there are too many) and runs ~200 ms later. Background
// changes are written at the end of each slice, not between reads. Our own style changes don't trigger it (it only watches
// added nodes). Same-origin iframes with a light page get a small dark stylesheet; cross-origin ones are left alone.
// "var" + reuse: this file can be loaded twice on the extra Canvas address (see settings.js).
var mscDark = globalThis.mscDark || (() => {
  'use strict';
  const root = document.documentElement;
  const ATTR = 'data-mscv-dark';
  const MARK = 'data-mscv-rc';
  const HOVER = 'data-mscv-hover';
  const FRAME_STYLE = 'mscv-dark-frame';
  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const SKIP = new Set(['IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'SCRIPT',
    'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BR', 'MSC-REMINDERS']);
  // Our own dashboard parts are styled by canvas.css already.
  const OWN = '.mscv-due, .mscv-todo, .mscv-notes, msc-reminders';
  const SLICE_MS = 5;
  const QUEUE_CAP = 400;

  let active = false;
  let observer = null;
  let roots = [];          // subtrees waiting to be checked
  let walker = null;       // the subtree being checked now
  let bgCache = new Map(); // element -> effective background [r,g,b] (or null = unknown), for one run
  let idleId = 0;
  let timer = 0;
  let hoverRaf = 0;
  let hoverTarget = null;
  let focusTarget = null;
  let hoverChecked = new WeakSet(); // elements already checked on hover while dark mode is active
  let focusChecked = new WeakSet(); // elements already checked on focus while dark mode is active
  let pendingBg = [];      // elements found this slice that get a dark background
  let pendingBorders = []; // [element, property] border colours to darken, written with the backgrounds
  const afterHover = new Set(); // hovered when the pass reached them: checked again once the pointer leaves
  const saved = new WeakMap();   // element -> original inline values we replaced (only the rare inline !important case)
  const frames = new WeakSet();  // iframes we listen to for (re)loads
  let pal = null;
  const stats = { ms: 0, maxSliceMs: 0, slices: 0, seen: 0, changed: 0, wall: 0, firstDone: 0 };
  let startedAt = 0;
  let timing = false;
  try { timing = localStorage.getItem('mscv-dark-timing') === '1'; } catch { /* storage blocked */ }

  // ---------- Colour maths ----------
  function parse(text) {
    const m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(text);
    return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
  }
  function hex(text) {
    const m = /^#([0-9a-f]{6})$/i.exec(text.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255, 1];
  }
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const chroma = (c) => (Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])) / 255;
  function contrast(a, b) {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  // White or a light grey, not a pale tint (pale yellow/blue state colours keep their meaning).
  // lum 0.7 is about #dadada: Canvas's light-grey buttons and panels (e.g. #e4e8e8) count, mid greys don't.
  const nearWhite = (c) => c[3] > 0.5 && chroma(c) <= 0.06 && lum(c) > 0.7;
  // Text we may lighten: greyish (incl. Canvas's dark blue-grey) or almost black. Coloured text keeps its colour.
  const greyText = (c) => chroma(c) <= 0.25 || lum(c) < 0.03;
  // A light grey line (Canvas's #c7cdd1, #e8eaec dividers and input outlines); coloured lines keep their colour.
  const lightLine = (c) => c && c[3] > 0.3 && chroma(c) <= 0.08 && lum(c) > 0.4;
  // A real colour (course colour, brand button, label) that text sits on.
  const coloured = (c) => chroma(c) > 0.15 && lum(c) < 0.6;
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const PROPS = ['background-color', 'color', ...SIDES.map((s) => `border-${s}-color`)];

  function readPalette() {
    const cs = getComputedStyle(root);
    const get = (name, fallback) => hex(cs.getPropertyValue(name)) || hex(fallback);
    return { page: get('--msc-page', '#161616'), surface: get('--msc-surface', '#1e1e1e'),
      text: get('--msc-text', '#ececec'), link: get('--msc-link', '#7cc4ff'), muted: get('--msc-muted', '#a9a9a9') };
  }

  // ---------- Recolouring one element ----------
  // Each property gets one word in data-mscv-rc; canvas.css has the colour for each word.
  const WORD = { 'background-color': 'bg', 'border-top-color': 'bt', 'border-right-color': 'br',
    'border-bottom-color': 'bb', 'border-left-color': 'bl' };
  const COLOUR_WORD = { text: 'tx', link: 'ln', muted: 'mu', white: 'wh', page: 'pg' };
  const COLOUR_WORDS = /(^| )(tx|ln|mu|wh|pg)(?= |$)/g;
  const hasWord = (el, w) => ` ${el.getAttribute(MARK) || ''} `.includes(` ${w} `);
  function remember(el, prop) {
    let s = saved.get(el);
    if (!s) saved.set(el, (s = {}));
    if (prop in s) return;
    // A copy of an element we already recoloured (the page cloned it, e.g. a jQuery template) carries our value;
    // that isn't the page's own, so there is nothing to give back.
    const value = el.style.getPropertyValue(prop);
    s[prop] = value.startsWith('var(--msc-') ? ['', ''] : [value, el.style.getPropertyPriority(prop)];
  }
  // prop + the word for it (colours: tx, ln, mu, wh, pg). value is only used for the inline !important case.
  function recolour(el, prop, word, value) {
    let mark = el.getAttribute(MARK) || '';
    if (prop === 'color') mark = mark.replace(COLOUR_WORDS, '');
    else if (` ${mark} `.includes(` ${word} `)) return;
    const words = mark.split(' ').filter(Boolean);
    words.push(word);
    // The page's own inline !important colour beats any stylesheet, so only then is ours written inline (marked "in").
    if (el.hasAttribute('style') && el.style.getPropertyPriority(prop) === 'important') {
      remember(el, prop);
      el.style.setProperty(prop, value, 'important');
      if (!words.includes('in')) words.push('in');
    }
    el.setAttribute(MARK, words.join(' '));
    stats.changed++;
  }

  // The background an element's text is drawn on: its own if solid, else its parent's. null = a picture (unknown).
  function backgroundOf(el) {
    if (!el || el === root || el.nodeType !== 1) return pal.page;
    if (bgCache.has(el)) return bgCache.get(el);
    const cs = getComputedStyle(el);
    let bg;
    if (cs.backgroundImage !== 'none') bg = null;
    else {
      const c = parse(cs.backgroundColor);
      bg = c && c[3] > 0.5 ? c : backgroundOf(el.parentElement);
    }
    bgCache.set(el, bg);
    return bg;
  }

  function check(el) {
    stats.seen++;
    // Hovered and already given our dark hover colour: what we'd read now is that, not its normal colour.
    // Look at it again once the pointer or focus has left.
    if ((el.getAttribute(HOVER) || '').includes('b') && el.matches(':hover, :focus-within, :active')) {
      afterHover.add(el);
      return;
    }
    const cs = getComputedStyle(el);
    let bg;
    if (cs.backgroundImage !== 'none') {
      bg = null;   // never touch pictures; text on them is left alone too
    } else {
      const c = parse(cs.backgroundColor);
      if (c && nearWhite(c)) {
        pendingBg.push(el);   // written at the end of the slice, so the next reads don't each pay for a restyle
        bg = pal.surface;
      } else {
        bg = c && c[3] > 0.5 ? c : backgroundOf(el.parentElement);
      }
    }
    bgCache.set(el, bg);
    if (!bg) return;
    const dark = lum(bg) < 0.2;
    // Light grey borders on a dark surface glare; give them the dark border colour, side by side.
    if (dark) {
      for (const side of SIDES) {
        const style = cs.getPropertyValue(`border-${side}-style`);
        if (style === 'none' || style === 'hidden' || !parseFloat(cs.getPropertyValue(`border-${side}-width`))) continue;
        if (lightLine(parse(cs.getPropertyValue(`border-${side}-color`)))) pendingBorders.push([el, `border-${side}-color`]);
      }
    }
    const fg = parse(cs.color);
    if (!fg || fg[3] <= 0.3) return;
    const ratio = contrast(fg, bg);
    if (dark && greyText(fg) && ratio < 4.5) {
      // Unreadable text gets the main text colour; faint-but-readable grey keeps its "secondary" look, just lighter.
      const link = el.localName === 'a';
      const want = link ? 'link' : ratio < 3 ? 'text' : 'muted';
      const use = contrast(pal[want], bg) >= 4.5 ? want : 'text';
      recolour(el, 'color', COLOUR_WORD[use], `var(--msc-${use})`);
    } else if (ratio < 3 && coloured(bg)) {
      // Text on a course colour or brand colour that our link/text colour made hard to read: white or near-black,
      // whichever reads better on that colour.
      const white = contrast([255, 255, 255], bg) >= contrast(pal.page, bg);
      recolour(el, 'color', white ? 'wh' : 'pg', white ? 'var(--msc-white, #fff)' : 'var(--msc-page)');
    }
  }

  // Skips media, svg, our own parts and anything editable (inline styles there would be saved into the content).
  function accept(node) {
    if (node.namespaceURI !== HTML_NS) return NodeFilter.FILTER_REJECT;
    const tag = node.tagName;
    if (SKIP.has(tag)) {
      if (tag === 'IFRAME' || tag === 'FRAME') frame(node);
      return NodeFilter.FILTER_REJECT;
    }
    if (node.isContentEditable || node.matches(OWN)) return NodeFilter.FILTER_REJECT;
    return NodeFilter.FILTER_ACCEPT;
  }

  // ---------- Same-origin iframes ----------
  function frameCss() {
    return `:root { color-scheme: dark; }
html, body { background-color: var(--msc-page, #161616) !important; color: var(--msc-text, #ececec) !important; }
:root { --msc-page: ${css(pal.page)}; --msc-surface: ${css(pal.surface)}; --msc-text: ${css(pal.text)}; --msc-link: ${css(pal.link)}; }
a:not(.btn, .Button, [role="button"]) { color: var(--msc-link) !important; }`;
  }
  const css = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

  function frameDoc(iframe) {
    try { return iframe.contentDocument; } catch { return null; }   // cross-origin: leave it alone
  }

  function frame(iframe) {
    if (!frames.has(iframe)) {
      frames.add(iframe);
      iframe.addEventListener('load', () => { if (active) styleFrame(iframe); });
    }
    styleFrame(iframe);
  }

  function styleFrame(iframe) {
    const doc = frameDoc(iframe);
    if (!doc || !doc.documentElement || doc.getElementById(FRAME_STYLE)) return;
    const body = doc.body;
    if (!body) return;   // not loaded yet; the load listener comes back
    // Only light pages: a frame with its own dark or coloured page keeps it.
    const win = doc.defaultView;
    const own = [body, doc.documentElement].map((n) => parse(win.getComputedStyle(n).backgroundColor));
    const solid = own.find((c) => c && c[3] > 0.5);
    if (solid && !nearWhite(solid)) return;
    const style = doc.createElement('style');
    style.id = FRAME_STYLE;
    style.textContent = frameCss();
    (doc.head || doc.documentElement).append(style);
  }

  function unstyleFrames() {
    for (const iframe of document.querySelectorAll('iframe, frame')) frameDoc(iframe)?.getElementById(FRAME_STYLE)?.remove();
  }

  // ---------- Running in idle slices ----------
  function schedule() {
    if (idleId || !active) return;
    idleId = requestIdleCallback(run, { timeout: 1000 });
  }

  function run() {
    idleId = 0;
    if (!active) return;
    const start = performance.now();
    const end = start + SLICE_MS;
    let n = 0;
    // Finish any deferred writes first. Reserve the last millisecond for this batch's writes.
    const writing = pendingBg.length || pendingBorders.length;
    while (!writing) {
      // A detached root or a leaf can finish without a single walker result.
      if (n++ && (n & 3) === 0 && performance.now() >= end - 1) break;
      if (!walker) {
        const next = roots.shift();
        if (!next) break;
        if (!next.isConnected || next.nodeType !== 1) continue;
        if (next.closest(OWN) || next.isContentEditable) continue; // any editor, also contenteditable="plaintext-only"
        if (accept(next) !== NodeFilter.FILTER_ACCEPT) continue;
        walker = document.createTreeWalker(next, NodeFilter.SHOW_ELEMENT, accept);
        check(next);
      }
      const el = walker.nextNode();
      if (!el) { walker = null; continue; }
      check(el);
    }
    let writes = 0;
    while (pendingBg.length || pendingBorders.length) {
      if (writes++ && (writes & 7) === 0 && performance.now() >= end) break;
      if (pendingBg.length) recolour(pendingBg.pop(), 'background-color', 'bg', 'var(--msc-surface)');
      else {
        const [el, prop] = pendingBorders.pop();
        recolour(el, prop, WORD[prop], 'var(--msc-border)');
      }
    }
    const took = performance.now() - start;
    stats.maxSliceMs = Math.max(stats.maxSliceMs, took);
    stats.ms += took;
    stats.slices++;
    if (walker || roots.length || pendingBg.length || pendingBorders.length) { schedule(); return; }
    bgCache = new Map();   // colours can change between runs
    if (!stats.firstDone) {
      stats.firstDone = 1;
      stats.wall = Math.round(performance.now() - startedAt);
      if (timing) root.setAttribute('data-mscv-timing', JSON.stringify(stats));
    }
  }

  // Drops queued nodes that are gone or inside another queued node (walking that one covers them).
  function compact() {
    const set = new Set(roots);
    roots = roots.filter((node) => {
      if (!node.isConnected) return false;
      for (let p = node.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  }

  function onMutations(records) {
    for (const r of records) {
      for (const node of r.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (roots.length >= QUEUE_CAP) {
          compact();
          // Still too many separate places: merge them into their closest shared parents, a level at a time.
          // The walk already in progress is kept; nothing already checked is thrown away.
          while (roots.length >= QUEUE_CAP / 2) {
            roots = [...new Set(roots.map((x) => x.parentElement || x))];
            compact();
          }
        }
        roots.push(node);
      }
    }
    if (!timer && roots.length) timer = setTimeout(() => { timer = 0; schedule(); }, 200);
  }

  function start() {
    if (!active || observer || !document.body) return;
    pal = readPalette();
    startedAt = performance.now();
    roots = [document.body];
    walker = null;
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    schedule();
  }

  function stop() {
    observer?.disconnect();
    observer = null;
    if (idleId) cancelIdleCallback(idleId);
    if (hoverRaf) cancelAnimationFrame(hoverRaf);
    clearTimeout(timer);
    idleId = timer = hoverRaf = 0;
    hoverTarget = null;
    focusTarget = null;
    hoverChecked = new WeakSet();
    focusChecked = new WeakSet();
    roots = [];
    walker = null;
    pendingBg = [];
    pendingBorders = [];
    afterHover.clear();
    bgCache = new Map();
    for (const el of document.querySelectorAll(`[${MARK}]`)) {
      // Colours we wrote inline (the page's were !important) are given back. No saved entry: a copy the page made of
      // such an element; our values on it are simply removed.
      if (hasWord(el, 'in')) {
        const s = saved.get(el) || {};
        for (const prop of PROPS) {
          // Only if the page hasn't replaced our value since.
          if (el.style.getPropertyValue(prop).startsWith('var(--msc-')) {
            const [value, priority] = s[prop] || ['', ''];
            if (value) el.style.setProperty(prop, value, priority);
            else el.style.removeProperty(prop);
          }
        }
        if (el.getAttribute('style') === '') el.removeAttribute('style');
        saved.delete(el);
      }
      el.removeAttribute(MARK);
    }
    for (const el of document.querySelectorAll(`[${HOVER}]`)) el.removeAttribute(HOVER);
    unstyleFrames();
  }

  // ---------- Hover and focus ----------
  // A pass can't see :hover/:focus colours, and Canvas has many buttons, menu items and rows that turn white or
  // light grey only then. So when the pointer or focus reaches something, look at it (and a few parents) in that
  // state, and if it went light, tag it; canvas.css gives tagged elements a dark hover/focus colour instead.
  // Runs before the browser paints the hover, so there's no white flash, and each element is only tagged once.
  function hoverCheck(el, isFocus) {
    const seen = isFocus ? focusChecked : hoverChecked;
    if (seen.has(el)) return;
    if (!el.matches(isFocus ? ':focus, :focus-within' : ':hover')) return;
    seen.add(el);
    if (el.namespaceURI !== HTML_NS || SKIP.has(el.tagName)) return;
    if (el.hasAttribute(HOVER) || hasWord(el, 'bg')) return;   // our !important background already wins over :hover
    const cs = getComputedStyle(el);
    if (cs.backgroundImage !== 'none') return;
    const c = parse(cs.backgroundColor);
    if (!c || !nearWhite(c)) return;
    const fg = parse(cs.color);
    el.setAttribute(HOVER, fg && greyText(fg) && lum(fg) < 0.3 ? 'b c' : 'b');
  }
  function checkTarget(target, isFocus) {
    if (!target || target.nodeType !== 1 || !target.isConnected) return;
    if (target.isContentEditable || target.closest(OWN)) return;
    for (let i = 0, el = target; i < 4 && el && el.nodeType === 1 && el !== root && el !== document.body; i++, el = el.parentElement) {
      hoverCheck(el, isFocus);
    }
  }
  function flushHover() {
    hoverRaf = 0;
    const hTarget = hoverTarget;
    const fTarget = focusTarget;
    hoverTarget = null;
    focusTarget = null;
    if (!active) return;
    checkTarget(hTarget, false);
    checkTarget(fTarget, true);
  }
  function onPointer(e) {
    if (!active) return;
    if (e.type === 'focusin') focusTarget = e.target;
    else hoverTarget = e.target;
    if (!hoverRaf) hoverRaf = requestAnimationFrame(flushHover);
  }
  document.addEventListener('mouseover', onPointer, { capture: true, passive: true });
  function releaseHover() {
    if (!afterHover.size) return;
    for (const el of afterHover) {
      if (el.isConnected && el.matches(':hover, :focus-within, :active')) continue;
      afterHover.delete(el);
      if (active && el.isConnected) roots.push(el);
    }
    if (active && !timer && roots.length) timer = setTimeout(() => { timer = 0; schedule(); }, 200);
  }
  document.addEventListener('mouseout', releaseHover, { capture: true, passive: true });
  document.addEventListener('focusout', releaseHover, { capture: true, passive: true });
  document.addEventListener('focusin', onPointer, { capture: true, passive: true });

  // Turns dark mode on or off, live. Safe to call any number of times, also before <body> exists.
  // High contrast mode (forced colours) picks its own colours; inline !important colours would fight it.
  const forced = matchMedia('(forced-colors: active)');
  let wanted = false;
  forced.addEventListener?.('change', () => set(wanted));

  function set(want) {
    wanted = want;
    const on = want && !forced.matches;
    root.toggleAttribute(ATTR, on);
    if (on === active) return;
    active = on;
    if (!on) { stop(); return; }
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  }

  return { set };
})();
