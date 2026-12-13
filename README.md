# More Settings for Canvas

A Firefox add-on that makes Canvas (the Instructure learning platform) easier to live with: a fast dark mode,
upcoming work on each course card, a better to-do list, dashboard notes, due-soon reminders on other sites and a
course file downloader.

**[Install from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/more-settings-for-canvas/)** (Firefox 128 or later)
<!-- TODO: add "or Chrome" + the Chrome Web Store link here once it's live there (releases/chrome/<version>.zip, see docs/STORE-LISTING.md). -->

![Dark mode and due dates on your dashboard](screenshots/1-dashboard.png)

![A to-do list that shows what's next](screenshots/2-todo.png)

![Reminders before things are due](screenshots/4-reminders.png)

## Features

Every feature is a switch in the toolbar popup ("Canvas Settings"). The round power button turns everything off.

- **Dark mode**: only the white and light-grey parts of Canvas turn dark and the text is made readable. Course
  colours, coloured buttons and labels, photos and videos keep their exact colours.
- **Work due on course cards**: under each dashboard card, the next few assignments, quizzes and discussions, as
  "in 3d" or a date. Click a due date to cross it off. Past-due work (if switched on) goes back 21 days. Dates and
  times use the time zone set in your Canvas profile.
- **To-do list**: replaces the dashboard's right sidebar. To do / Done views, announcements, a menu on each item
  (remove, cross off, add a label), your own to-dos with "+ Add", and a details preview when you hover.
- **Dashboard notes**: a notes box above your courses that saves as you type. If a note exceeds
  the sync limit, the full draft stays on this device until you shorten it. Check the message below the box.
- **Shrink course cards** (shorter card tops) and **hide recent feedback**.
- **Reminders**: when something is due soon, a small card shows in the corner of other websites.
- **Download course files**: a sidebar lists a course's files by module and downloads the ones you tick to
  `Downloads/Canvas/<course>/`. A tick means the browser confirmed completion for that file and Canvas site.
  Older versions tracked only download starts, so those old ticks are ignored.

It works on `*.instructure.com` and `canvas.sydney.edu.au`. For another school's address (like
`canvas.school.edu`), type it under **More > Canvas address** and allow Firefox access when asked.

## Install

- From [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/more-settings-for-canvas/), or
- From source: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...** and pick `manifest.json`.

## Privacy

- Collects no data and sends nothing anywhere. There are no servers, analytics or remote code.
- The only network requests go to your own Canvas site, with your normal Canvas login, to read your planner,
  courses, course colours, profile information if the page omits your time zone or Canvas account ID, and
  item details and files for previews and downloads.
- A local draft protects unsynced notes. Completed file IDs and pending transfer IDs are stored locally.
  Reminder records include a short hash of your Canvas origin and account ID to separate different accounts.
- Settings, notes, labels, your own to-dos and upcoming due dates are kept in the browser's `storage.sync`. If you use
  Firefox Sync they're synced (encrypted) to your other Firefox computers; in Chrome, if Chrome sync is on, they're
  synced through your Google account. Otherwise they stay on this computer.
- Access to all websites is only asked for when you turn on "Show reminders" (Chrome shows it as "read and change all
  your data on all websites"). That's only so the reminder card can appear on other sites; it reads nothing from those
  pages. With reminders off, nothing runs outside Canvas.
- Reminders on other sites are drawn inside a closed shadow root, so the site you're on can't read the titles or links.
- On Canvas pages a one-character dark mode flag (`mscv-dark`) is kept in the page's localStorage so the page
  doesn't flash white before settings load.

## Report a problem

Open an issue at https://github.com/TimWJT/more-settings-for-canvas/issues and say which Canvas address you use.

## For developers

### Files

- `manifest.json`, `settings.js` (defaults and helpers shared by everything), `background.js` (settings migration,
  the extra Canvas address, downloads)
- `content/canvas.js` + `canvas.css`: everything on Canvas pages; `content/dark.js`: the live part of dark mode
- `content/reminders.js` + `content/reminder-card.js`: reminders on other sites
- `popup.html`, `popup.css`, `popup.js`: the settings popup
- `html/downloader.html`, `js/downloader.js`, `css/downloader.css`: the course file downloader (sidebar)
- `tools/`: build and test scripts (not packaged). See [docs/NOTES.md](docs/NOTES.md).
- `icons/`: PNG icons for the Chrome build only (Chrome can't use `icon.svg` as an extension icon).

Build the upload zip: `npx web-ext build --overwrite-dest` (`web-ext-config.mjs` leaves out docs and tools).

The command `node --test tools/test_regressions.mjs` checks transfer history, reminder coordination, note
retries and dark mode scheduling with simulated browser APIs.

### Firefox and Chrome from one codebase

- `python tools/build.py` writes `releases/firefox/<version>.zip` (the same files as `web-ext build`), `releases/chrome/<version>.zip` (for the
  Chrome Web Store) and `dist/chrome/` (unpacked, for chrome://extensions > Load unpacked). Standard library only.
  Only Chrome's `manifest.json` differs: PNG icons, a service worker instead of background scripts, the side panel
  instead of Firefox's sidebar, a shorter description, no `browser_specific_settings`.
- `python tools/test_chrome.py CERT.pem KEY.pem` loads `dist/chrome` in installed Chrome (Playwright, headless) and
  checks the popup, dashboard, reminders and downloader against `tools/fake_canvas.py`, plus dark mode on one public
  Canvas page. Make the certificate with the openssl line in `fake_canvas.py`. Screenshots go to `dist/test-*.png`.
- `settings.js` and `background.js` start with `globalThis.browser ??= chrome;`, so the same `browser.*` calls work in both.

## Licence

All Rights Reserved. The source is public so it can be read and reviewed. See [LICENSE](LICENSE).

Not affiliated with Instructure.
