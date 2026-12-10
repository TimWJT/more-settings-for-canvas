# Developer notes: More Settings for Canvas 1.1.7

Rewrite built fresh on 2026-11-12 from a feature list, Canvas's public API docs and Tim's sibling add-ons. The old AGPL
add-on was looked at only to compare behaviour (see "Dark mode vs the old add-on's" below); none of its code was copied.

## Verified (2026-11-12, headless Firefox 160)

- `node --check` passes on every JS file. `npx web-ext lint`: 0 errors, 0 notices, 2 warnings (the same
  `data_collection_permissions` vs `strict_min_version 128` warnings as the other add-ons).
- `tools/test_canvas.py`: **63/63 checks pass** (re-run 2026-11-12 after the audit fixes and dark-mode work below; needs
  `uv run --no-project --with selenium python tools/test_canvas.py ...`, Selenium isn't installed globally). It runs `tools/fake_canvas.py`, a fake Canvas at
  `https://127.0.0.1:8443` (self-signed certificate) with made-up planner/courses/colours data, and saves
  `127.0.0.1` as the extra Canvas address, so the whole dashboard runs against real API-shaped replies:
  - Popup: renders the 3 tabs, switches and slider save to `storage.sync`, power button off/on with the off bar.
  - Migration: old keys (`enabled`, `canvas_host`, `num_assignments` as text, `assignment_date_format` "mm/dd", ...)
    become the new keys and the old ones (incl. `dark_preset`, `custom_*`, old-shape `reminders`) are removed.
  - Extra address: content scripts get registered for it.
  - Dark mode: dark page and cards on the dashboard, card picture and course colour untouched, turns off
    live with no inline changes left, `mscv-dark` flag. On `/darktest` (fake course page): a white box with a hashed
    InstUI-like class, inline `background:#fff;color:#333` content, `.fc`, `.tox` toolbar, a grey button, a box
    added later and a same-origin iframe all turn dark; main text contrast >= 4.5 (measured 12.8-15.3); TinyMCE icons
    light; course card `#e66135`, red danger button, green label, calendar event and a pale-yellow note keep their
    exact computed colours; the image is untouched; turning dark off gives back exactly the original computed colours.
  - Course cards: due list skips Canvas-completed items, shows past-due unsubmitted, "in 3h"/"1d ago", d/m dates,
    count, cross-off saved in `itemState`. Planner pagination via `Link: rel="next"` and the `while(1);` prefix.
  - To-do: items sorted, red when due within 6 h, Canvas sidebar hidden but Recent feedback kept, announcements,
    menu (focus moves into it), Remove -> Done, Label, "+ Add" own to-do (saved in `myTodos`, course list from
    the API), hover preview as plain text (script tags dropped), 24-hour option live.
  - Notes save 1 s after typing. Compact cards and hide feedback apply live.
  - Power off removes everything live; on brings it back.
  - Reminders: saved from the planner (next 10 days, submitted = -1); example card when switching reminders on;
    on https://example.com the card shows, `shadowRoot` is null to the page, and the title is not in
    `document.body.innerText`, `documentElement.innerText` or the host's `outerHTML`. A real mouse click on the
    dismiss button counts `hidden` up and removes the card; storage changes add/remove cards live.
  - Downloads: refused from any page other than `html/downloader.html`; http, non-Canvas hosts, `..` filenames
    and non-digit course ids are refused.
  - No script errors from the add-on in the browser console during the run.
- Screenshots of the popup, dark/light dashboard and the reminder card were checked by eye.

Run it: `python tools/test_canvas.py OUT_DIR cert.pem key.pem` (make the cert with the openssl line in
`fake_canvas.py`). Needs Selenium and geckodriver (see DESIGN.md "Testing").

## Audit fixes (2026-11-12, from AUDIT-REPORT.md; the audit was checked against the code, not taken as given)

- H1 fixed: the downloader read Canvas replies with `response.json()`, which throws on the `while(1);` prefix, so it
  never worked on a real login. It now strips the prefix, follows `rel="next"` only on this Canvas site, stops at 50
  pages or a repeated link. Test: a course scan against the fake API (prefix, 2 pages, a module without `items`, a
  next link that loops).
- M1 done with a fallback: one paged `/courses/:id/files` list instead of one request per file. Students often get
  403 on that list (Files tab hidden), so then it looks each file up as before. Tests cover both paths.
- M2 partly: background writes are batched to the end of each idle slice; text-colour writes stay immediate (batching
  them would make every child element get its own inline colour instead of inheriting the parent's). On a queue
  overflow the queued nodes are merged into shared parents instead of throwing the walk away and restarting at
  `<body>`. `/big` first pass: 71 ms in 12 slices, 115 ms wall (was 80-91 ms, ~160 ms). Test: a 600-node burst.
  Not done: skipping elements canvas.css already covers (risk of missing inline white inside them).
- M3 fixed: after the cards and `#right-side` exist, the watcher stays on just those two for the life of the page
  (no 30 s cut-off any more), so the due boxes and to-do come back after a React redraw. Test: redraw after 31 s.
- L1 fixed: the all-sites reminder script leaves the card alone on Canvas hosts instead of clearing the example.
- L2 fixed: dark mode steps aside in high contrast mode (`forced-colors: active`), in CSS and in dark.js.
- L3 fixed: popup `--muted` is #c4c4c4 (4.5:1 on the reddest part of the header; #a8a8a8 was 3.4:1).
- N3: a failed course-list load now retries on the next settings change instead of never.

## Dark mode vs the old add-on's, on real Canvas (2026-11-12)

The old (AGPL) add-on darkens Canvas with Better Canvas's hand-made list: 968 selectors in 68 rules. It was only
read to learn *what kinds* of things need covering, none of it was copied: ~half paint backgrounds/text (our live
scan already does that anywhere), ~250 recolour light borders, ~70 fix hover/focus colours, a few icon fills.
Measured on USyd's public Canvas pages (`/search/all_courses`, 6 public course home pages, the login page; no login
needed) with a probe that counts light backgrounds, light borders, text under 4.5:1 and white-on-hover buttons:

- Ours before: 26 light borders on the course list, light-grey buttons (#e4e8e8, just under the old cut-off),
  white hover on buttons, course-tile titles in our link blue on the course colour (2.5:1).
- Old add-on: 0-1 light borders, no light patches, but 12 course-tile titles and the "Join this Course" button at
  2.5:1 (its link blue on colour / dark blue on dark).
- Ours now: 0 light backgrounds, 0 light borders, 0 unreadable text, 0 white hovers on every page (the login page's
  one leftover is USyd's own orange button and logo, same as with no add-on).

What changed in `content/dark.js` (our own way, general instead of a list):
- "Near white" now includes light greys down to luminance 0.7 (about #dadada); pale tints still keep their colour.
- Light grey border sides on a dark surface get `--msc-border`, side by side, so coloured accent borders stay.
- Grey text under 4.5:1 is fixed (was 3): unreadable becomes `--msc-text`, faint-but-readable becomes `--msc-muted`
  so secondary text still looks secondary.
- Text under 3:1 on a real colour (course colour, brand button) becomes white or near-black, whichever reads better.
- Hover/focus: on `mouseover`/`focusin` it looks at the element and 3 parents in that state; if one went light it
  gets `data-mscv-hover`, and canvas.css gives it a dark hover colour. Runs before the hover paints, once per element.

Tests for all four are on `/darktest`. Still unseen: logged-in pages (dashboard, modules, gradebook, inbox, RCE).

## Needs Tim to check on real Canvas (no login here)

- Canvas's real dashboard markup: that the "Due" boxes, notes box and to-do list survive Canvas's React redraws
  (after load the watcher stays on `#DashboardCard_Container` and `#right-side`; if Canvas replaces the
  container element itself rather than its children, this would miss it).
- That the real `#right-side` children hide nicely and the Recent feedback block is the one kept.
- That real API replies match the fields used (planner `submissions`, `planner_override`, quizzes `description`).
- Dark mode on real pages: InstUI parts (modals, popovers, trays), the gradebook, calendar, rich content editor and
  its iframe, LTI tools, course content with its own colours. Pale tints (light yellow/blue notes, gradebook state
  colours) are kept light on purpose; check they don't look out of place.
- The extra address flow in a normal (non-test) Firefox: Save -> Firefox asks -> "Saved. Reload your Canvas tab."
  The address is only saved once access is given (saying no keeps the old one). If the permission prompt closes the
  popup, the address waits in `storage.local.pendingHost` and the background saves it from `permissions.onAdded`.
- Course file downloader end to end (the course scan is now tested against the fake API; the real downloads aren't).
- Speed on a real Canvas page. On the fake pages dark.js's first pass took ~1 ms on the dashboard (9 elements
  checked, cards come later through the observer) and 80-91 ms of work in 14-16 idle slices (~160 ms wall time) on a
  6,000-element page with 4,000 changes. Set `localStorage['mscv-dark-timing'] = '1'` on a Canvas page and read
  `data-mscv-timing` on `<html>` after load to see the numbers there.

## Design choices

- Everything follows the popup live through `storage.onChanged`; the popup still offers "Reload page" when the
  power state changed on a Canvas tab (spec), though the page has already switched over.
- `settings.js` and `content/reminder-card.js` use `var` at top level: on the extra address both the Canvas scripts
  and the all-sites reminder script load them into the same page, and `const` would throw on the second load.
- Reminders refresh on the dashboard every visit and on other Canvas pages at most once an hour (`remindersAt`
  in `storage.local`), so ordinary Canvas pages don't call the planner API.
- `itemState` keys are a type letter + id (`a12`, `q12`) so an assignment and a quiz with the same id don't clash;
  entries expire 60 days after the item's date and the oldest are dropped near the 8 KB item limit.
- Own to-dos also have a "Delete" menu item (not in the spec) so mistakes can be removed before their date passes.
- The downloader's "Back to settings" link (to `../popup.html`) is hidden in the sidebar, which is the only way
  the page is opened.
- Dark mode (2026-11-12, replaces the old whole-page colour inversion, which shifted course and brand colours): `canvas.css` has
  the "Charcoal" palette (`--msc-page` #161616, `--msc-surface` #1e1e1e, `--msc-raised` #262626, `--msc-border`
  #3a3a3a, `--msc-text` #ececec, `--msc-muted` #a9a9a9, `--msc-link` #7cc4ff) and short rules for the page shell,
  plain elements, jQuery UI, FullCalendar, TinyMCE chrome and SlickGrid. `content/dark.js` only changes backgrounds
  that are near-white (luminance > 0.7, low chroma, alpha > 0.5), light grey borders on a dark surface, greyish text
  with contrast < 4.5 on a dark background, and (via the hover check) things that turn white only on hover or focus;
  the current numbers are in the code; it never touches media, svg, background images, our own parts or editable content (inline styles there
  would be saved into the user's work). Same-origin iframes with a light page get a small `<style id="mscv-dark-frame">`;
  the rich content editor's text is therefore dark-styled only through that sheet, not inline.

## AGPL-fork audit cross-check (2026-11-17)

The Hydrogen audit of the archived AGPL fork (`../more-settings-for-canvas-agpl/AUDIT-REPORT-2026-11-16.md`) was checked
against this rewrite. Most of its bugs don't exist here. Fixed:
- A file lookup that fails for a reason other than 401/403 (rate limit, server or network error) showed as "locked".
  It now retries a 429 once after 2 s, then shows "couldn't load".
- The downloader on your own Canvas address, when Firefox access was denied, failed with a raw script error. It now
  says access wasn't allowed and how to ask again.
Not changed: the access permission for an old address isn't removed when you change it (removing one site could
interfere with the all-sites access reminders use), and `done_<courseId>` isn't per-site (two Canvas sites would need
the same course id). The AGPL fork itself is archived and no longer shipped, so it wasn't patched.
63/63 tests pass.

## Chrome (2026-12-04)

One codebase, two packages: `python tools/build.py` writes `releases/firefox/<version>.zip` and `releases/chrome/<version>.zip` (+ unpacked
`dist/chrome/`). The Firefox package is unchanged: same 15 files as `releases/firefox/1.1.3.zip`,
`npx web-ext lint` still 0 errors, 0 notices, 2 warnings, `tools/test_canvas.py` still 63/63.

What changed for Chrome:
- `settings.js` and `background.js` set `globalThis.browser ??= chrome` (the downloader already had its own `api`).
- `background.js` replies to the downloader with `sendResponse` + `return true` instead of returning a promise
  (Chrome doesn't wait for a returned promise). An error comes back as `{ error }` and the downloader shows it.
- "Download course files" opens Firefox's sidebar (`sidebarAction.open`) or, in Chrome, the side panel
  (`sidePanel.open({ windowId })`, window id saved when the popup opens, because the call must happen in the click).
  The Chrome manifest gets `side_panel` + the `sidePanel` permission instead of `sidebar_action`.
- Messages that said "Firefox access" say "Chrome access" in Chrome (`MSC_BROWSER` from the extension URL scheme).
  The note under the download button says "side panel" in Chrome.
- `tools/fake_canvas.py` serves a small `/courses/101` page (Chrome shows an error page for a bare 404).

`tools/test_chrome.py` (Chrome 158, headless, installed Chrome): **44/44 pass**.
- Seen working against the fake Canvas (`https://127.0.0.1:8443`): service worker loads settings.js + background.js,
  migration, extra-address content script registration, dark dashboard, due lists ("in 3h"), cross off, to-do list,
  hover preview as plain text, notes save, reminders saved from the planner; every popup checkbox (15) saves, and the
  11 with a visible effect change the open dashboard live (to-do colours checked with dark off, since the red test course
  isn't readable on dark); both sliders; Canvas address status/refusals; power off/on; the side panel opens with the
  downloader and the popup closes; reminder card on example.com in a closed shadow root and its dismiss button; the
  downloader's background replies (bad URLs/filenames refused), course scan by module, and the Download button
  (2 started, `done_101` saved).
- Seen on a real Canvas page: dark mode on https://canvas.sydney.edu.au/search/all_courses (public, no login).
- Test-only shortcuts: Chrome's "allow access" prompt can't be clicked headless, so the test build has
  `https://127.0.0.1/*` in `host_permissions` (as if the user clicked Allow). The fake Canvas is on port 8443 and real
  Canvas addresses have no port, so the downloader is shown the course tab's address without `:8443`.

Not tested in Chrome: anything behind a real Canvas login (real dashboard, planner, files, downloads of real files);
Chrome's permission prompt for an extra Canvas address in a normal window; the toolbar popup itself (opened as a
tab instead); the downloaded files' contents (the fake server has no file bodies).

## Firefox audit fixes (v1.1.5, 2026-12-05)

- `content/dark.js`: reverted text `color` writes in `check(el)` to immediate `setInline` (removed `fgCache` and
  `pendingColor`, keeping `pendingBg` and `pendingBorders` batched) so `getComputedStyle(child).color` accurately sees
  whether a child inherited its parent's colour vs. having an explicit dark colour rule.
- `content/dark.js`: split `hoverChecked` into separate `hoverChecked` and `focusChecked` WeakSets (both cleared in
  `stop()`), tracked `mouseover` vs `focusin` targets separately, and only added an element to its WeakSet inside
  `flushHover()` when it still matches `:hover` or `:focus, :focus-within`.
- `js/downloader.js` & `background.js`: added `permissions.onAdded`/`onRemoved` listeners so the Firefox sidebar
  refreshes immediately on permission changes; pass `incognito: true` on Firefox Private Browsing downloads only
  (omitted on Chrome); remove old custom-host permissions in `background.js`'s `storage.onChanged` on Firefox so
  closing the popup during `permissions.request()` never orphans old host permissions.
- `popup.js`: chained `.then(() => window.close(), fail)` on `browser.sidebarAction.open()` with sidebar-specific error
  text instead of closing the popup synchronously.

## Audit fixes (2026-12-09, released as 1.1.6)

- Downloader: Canvas throttles with `403 Forbidden (Rate Limit Exceeded)` (or 429). `getJson` in `scanCourse` now
  retries those 3 times (1 s, 2 s, 4 s or `Retry-After`), spotting them by the body text or
  `X-Rate-Limit-Remaining` < 1; only a plain 401/403 means "locked". A module whose items still can't load shows as
  failed (row + status line), not as empty. Per-file lookups run 4 at a time (was 6).
- Non-Canvas Instructure hosts (www., status., community., support., learn., info., bare instructure.com) are in the
  manifest's `exclude_matches` and in `MSC_NOT_CANVAS`, so no dark mode, script or API call there. Before any API
  call `canvas.js` also checks the page has Canvas's `#application` / `.ic-app` (fake pages now have it too).
- Canvas address: saved only after `permissions.request()` resolves true; on no, the old address and its access stay.
- Due dates and times use the Canvas profile's time zone: `"TIMEZONE"` from the page's ENV script, else
  `/api/v1/users/self/profile` `time_zone` (cached a day per site in `storage.local`), else the browser's zone. "+ Add"
  to-do dates are read in the same zone.
- Planner looks back 21 days (was 7) for past-due work (`PAST_DAYS`).
- Reminder card styles: a constructed stylesheet via `adoptedStyleSheets` (strict page CSP can block `<style>`), with
  a `<style>` fallback. Not seen in Firefox yet (no Selenium here); Chrome test passes.
- Reminder script: hidden tabs do nothing until first shown; the minute timer stops while hidden.
- Course list + colours: fetched at most once an hour per site while a saved list exists (`coursesAt:<origin>`).
- Labels: "Turn on dark mode", "Shrink course cards". gecko `strict_min_version` 140.0.
- Verified: `node --check` all JS, `web-ext lint` 0 errors / 1 warning (Android 140 < 142 for
  `data_collection_permissions`; no `gecko_android` key added since that would mark it Android-compatible),
  `tools/test_chrome.py` 44/44. `tools/test_canvas.py` (Firefox) not run: Selenium isn't installed.


## Chrome audit fixes (2026-12-09, 1.1.7)

- Reminders on other sites are opt-in. No static `https://*/*` content script any more: `background.js` registers
  `reminders` (`scripting.registerContentScripts`, `https://*/*` minus Canvas hosts and the extra address) only while
  `remind` is on and `permissions.contains('https://*/*')`. The popup's Reminders switch asks for all-sites access from
  the click, saves `remind: true` first (Firefox may close the popup), and goes back off if refused. On but not allowed
  (an update from 1.1.6, or access removed later): the popup says so and shows "Allow other sites". A fresh install stores
  `remind: false`, so no warning shows there. Chrome now keeps `optional_host_permissions` (build.py no longer strips it).
- The background no longer listens to `storage.onChanged` (it woke Chrome's service worker on every notes keystroke).
  The popup sends `{type: 'sync', oldHost, newHost}` after saving the address or the Reminders switch; the Firefox
  old-address permission removal moved into that handler.
- Planner request has `end_date` (now + 60 days) and `per_page=100`.
- Side panel opens with `windows.WINDOW_ID_CURRENT` when the window id is unknown (stays inside the click).
- Address box focus ring uses `outline: 2px solid transparent` (visible in forced colours).
- `tools/test_chrome.py` has a fresh-install pass on the unmodified build (no all-sites access, nothing injected on
  example.com, plain off switch, "Allow other sites" when remind is on) and checks the switch registers/unregisters.
  49/49 pass in Chrome 158.
