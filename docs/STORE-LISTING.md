# Store listing: More Settings for Canvas

Copy these into the fields on addons.mozilla.org when you submit.

## Name
More Settings for Canvas

## Summary (max 250 characters)
A calmer Canvas: fast dark mode, upcoming work on each course card, a better to-do list with your own items, dashboard notes, due-soon reminders on other sites and a course file downloader.

## Description
(AMO joins plain lines into one paragraph, so the list uses Markdown "- " bullets with blank lines around it.)

Canvas, with the settings it doesn't give you. Every feature is a switch, and one power button turns it all off.

- **Dark mode** that keeps Canvas's colours: only white and light-grey parts turn dark and text stays readable. Course colours, coloured buttons, photos and videos look exactly as before
- **Work due on each course card**: the next few assignments, quizzes and discussions, as "in 3d" or a date. Click one to cross it off
- **A better to-do list** in the dashboard sidebar: To do and Done views, announcements, labels, cross off, your own to-dos, and a details preview on hover
- **Dashboard notes** that save as you type
- **Compact course cards** and **hide recent feedback**
- **Due-soon reminders** in the corner of other websites, which those sites can't read
- **Download course files** by module from a sidebar, with "only new files" and skipping videos and zips

Works on instructure.com Canvas sites and canvas.sydney.edu.au, plus one other Canvas address you can add.

No data collected. Not affiliated with Instructure.

## Categories
Appearance, Other

## Tags
canvas, instructure, dark mode, students, to-do, university

## License
All Rights Reserved

## Support website
https://github.com/TimWJT/more-settings-for-canvas

## Privacy policy
Leave "This add-on has a Privacy Policy" unticked. It collects nothing.

## Notes for the reviewer
- No build step and no minified code. The files you upload are the source.
- Network requests only go to the user's own Canvas site (same origin as the page), using their existing Canvas session, to read the planner, courses, course colours, item details and file lists. Nothing is sent anywhere else.
- Permissions: `storage` (settings), `scripting` (runs the Canvas scripts on the one extra Canvas address the user types, after Firefox asks them; and lets the downloader read the open course), `downloads` (course files, only https URLs on Canvas hosts, from the add-on's own downloader page). `optional_host_permissions` (`https://*/*`) is requested in two cases, each from a click: for the one custom Canvas address (only that origin), and for all sites when the user turns on "Show reminders".
- The reminder card (`content/reminders.js`) is not a static content script. `background.js` registers it with `scripting.registerContentScripts` on `https://*/*` only while reminders are on and all-sites access is granted, and unregisters it when either goes. It only reads the add-on's saved reminders and draws them in a closed shadow root; it reads nothing from the page. 2 s after load (or when a background tab is first shown) it reads the saved settings once from `storage.sync`; when nothing is due it stops there, with no timer and nothing drawn.
- Dark mode is a stylesheet (`canvas.css`, active while `<html>` has `data-mscv-dark`) plus `content/dark.js`, which sets an inline dark background or light text colour only on near-white/light-grey parts the stylesheet doesn't cover, and removes those again when dark mode is turned off. It runs in idle time and only looks at newly added elements after the first pass. `content/canvas.js` keeps a one-character flag (`mscv-dark`) in the Canvas page's localStorage so the page doesn't flash white before settings load.
- HTML from Canvas (item descriptions for the hover preview) is turned into plain text with DOMParser + textContent; no innerHTML is used anywhere.

# Chrome Web Store

Paste these into the Chrome Web Store developer dashboard (https://chrome.google.com/webstore/devconsole). Upload `releases/<version>/chrome.zip` (build it with `python tools/build.py`).

## Store listing tab

**Description** (plain text, no Markdown; paste as is)

Canvas, with the settings it doesn't give you. Every feature is a switch, and one power button turns it all off.

What it does:
• Dark mode that keeps Canvas's colours: only white and light-grey parts turn dark and text stays readable. Course colours, coloured buttons, photos and videos look exactly as before
• Work due on each course card: the next few assignments, quizzes and discussions, as "in 3d" or a date. Click one to cross it off
• A better to-do list in the dashboard sidebar: To do and Done views, announcements, labels, cross off, your own to-dos, and a details preview on hover
• Dashboard notes that save as you type
• Compact course cards and hide recent feedback
• Due-soon reminders in the corner of other websites, which those sites can't read
• Download course files by module from the side panel, with "only new files" and skipping videos and zips

Works on instructure.com Canvas sites and canvas.sydney.edu.au, plus one other Canvas address you can add. Reminders on other sites are optional: Chrome asks you to allow all websites only when you turn them on, and the card reads nothing from those sites. No data is collected and nothing is sent anywhere except your own Canvas site (and Chrome sync, if you have it on).

Unofficial. Not made by or affiliated with Instructure. Canvas is a trademark of Instructure, Inc.

Source code: https://github.com/TimWJT/more-settings-for-canvas

**Category:** Education
**Language:** English

**Store icon (128x128):** `icons/icon-128.png`
**Screenshots (1280x800):** `screenshots/chrome/1-dashboard.png`, `2-todo.png`, `3-more.png`, `4-reminders.png`
**Small promo tile (440x280):** `screenshots/chrome/promo-440x280.png`
**Marquee promo tile:** leave empty

**Official URL:** none
**Homepage URL:** https://github.com/TimWJT/more-settings-for-canvas
**Support URL:** https://github.com/TimWJT/more-settings-for-canvas/issues
**Mature content:** No

## Privacy practices tab

**Single purpose description**

Makes Canvas (the Instructure learning platform) easier to use: a dark mode, work due on course cards, a better to-do list, dashboard notes, due-soon reminders and a course file downloader.

**Permission justification: storage**

Saves the user's settings, dashboard notes, labels, their own to-dos and upcoming due dates (for reminders) in Chrome's storage.sync. If the user has Chrome sync on, Chrome copies them to their other computers through their Google account; otherwise they stay on this one. It also keeps small caches in local storage: which course files were already downloaded, the Canvas profile's time zone, and when reminders were last refreshed. The extension itself sends none of it to any server.

**Permission justification: scripting**

Three uses. 1) If the user types their school's own Canvas address (one not on instructure.com), the extension registers its Canvas scripts for that one address, after the user allows access. 2) The course file downloader reads the list of modules and files from the Canvas course tab the user has open. 3) When the user turns on "Show reminders" and allows all websites, the extension registers the small reminder card script on other https sites; turning reminders off unregisters it.

**Permission justification: downloads**

The course file downloader saves the files the user ticks to Downloads/Canvas/<course>/. It only downloads https files from the user's Canvas site, and only when the user clicks Download.

**Permission justification: sidePanel**

The course file downloader opens in Chrome's side panel when the user clicks "Download course files" in the popup, so it can stay open while they move between courses.

**Permission justification: host permission** (the dashboard has one box for all host access; paste this whole block)

1) Canvas sites (*.instructure.com, canvas.sydney.edu.au): the extension adds its stylesheet and scripts there for dark mode, due work on course cards, the to-do list and notes, and reads the user's planner, courses and course colours from that same Canvas site using the user's existing login. Nothing is sent anywhere else.

2) All https sites (optional, asked only when the user turns on "Show reminders" in the popup): needed for the due-soon reminder card, a small card in the corner of other websites showing the user's own upcoming Canvas work. Nothing runs on other sites until the user allows this, and turning reminders off stops it. The script only reads the extension's saved reminders and draws them in a closed shadow root, so the site can't read them. It reads nothing from the page and sends nothing. When nothing is due, its only work is one read of the extension's own saved settings a couple of seconds after the page loads; it draws nothing and sets no timer.

3) The user's own school Canvas address (optional): if their school's Canvas isn't on instructure.com, they can type its address (like canvas.school.edu) in the popup and the extension asks Chrome for access to that one address, then registers its Canvas scripts there.

**Are you using remote code?** No, I am not using remote code.

**Data usage:** tick **Website content**. Chrome counts data the extension handles even if it never leaves the browser: it reads the user's planner, courses, announcements and files from their Canvas site and keeps upcoming due dates, notes and to-dos in storage.sync. None of it goes to any server but the user's own Canvas site (and Chrome sync, if on).

Tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://github.com/TimWJT/more-settings-for-canvas#privacy (always paste it)

## Distribution tab

**Visibility:** Public
**Distribution:** All regions

## Test instructions tab (optional, for the reviewer)

No login needed to see dark mode: open https://canvas.sydney.edu.au/search/all_courses (a public Canvas page). The page turns dark. Click the extension icon to change settings or use the power button to turn it all off. The due work, to-do list, notes and file downloader need a Canvas student login, which we can't share. No build step: the zip is plain, unminified source.
