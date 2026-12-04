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
- Permissions: `storage` (settings), `scripting` (runs the Canvas scripts on the one extra Canvas address the user types, after Firefox asks them; and lets the downloader read the open course), `downloads` (course files, only https URLs on Canvas hosts, from the add-on's own downloader page). `optional_host_permissions` (`https://*/*`) is only requested for that one custom Canvas address, and is revoked if the user clears or replaces it.
- Separately, the static `content_scripts` entry on `https://*/*` (`content/reminders.js`) only reads the add-on's saved reminders and draws them in a closed shadow root; it reads nothing from the page and runs no timer when reminders are off or empty.
- Dark mode is a stylesheet (`canvas.css`, active while `<html>` has `data-mscv-dark`) plus `content/dark.js`, which sets an inline dark background or light text colour only on near-white/light-grey parts the stylesheet doesn't cover, and removes those again when dark mode is turned off. It runs in idle time and only looks at newly added elements after the first pass. `content/canvas.js` keeps a one-character flag (`mscv-dark`) in the Canvas page's localStorage so the page doesn't flash white before settings load.
- HTML from Canvas (item descriptions for the hover preview) is turned into plain text with DOMParser + textContent; no innerHTML is used anywhere.

# Chrome Web Store

Paste these into the Chrome Web Store developer dashboard (https://chrome.google.com/webstore/devconsole). Upload `dist/chrome.zip` (build it with `python tools/build.py`).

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

Works on instructure.com Canvas sites and canvas.sydney.edu.au, plus one other Canvas address you can add. No data is collected and nothing is sent anywhere except your own Canvas site.

Inspired by Better Canvas. A clean rewrite, not a copy of its code.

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

Saves the user's settings, dashboard notes, labels, their own to-dos and upcoming due dates (for reminders) in the browser's own storage. Nothing is sent to any server.

**Permission justification: scripting**

Two uses. 1) If the user types their school's own Canvas address (one not on instructure.com), the extension registers its Canvas scripts for that one address, after the user allows access. 2) The course file downloader reads the list of modules and files from the Canvas course tab the user has open.

**Permission justification: downloads**

The course file downloader saves the files the user ticks to Downloads/Canvas/<course>/. It only downloads https files from the user's Canvas site, and only when the user clicks Download.

**Permission justification: sidePanel**

The course file downloader opens in Chrome's side panel when the user clicks "Download course files" in the popup, so it can stay open while they move between courses.

**Permission justification: host permission (*.instructure.com, canvas.sydney.edu.au)**

These are Canvas sites. The extension adds its stylesheet and scripts there for dark mode, due work on course cards, the to-do list and notes, and reads the user's planner, courses and course colours from that same Canvas site using the user's existing login. Nothing is sent anywhere else.

**Permission justification: optional host permission (https://*/*)**

Only asked for when the user types their school's own Canvas address (like canvas.school.edu), and only for that one address. Chrome asks the user first. It's removed again when they clear or change the address.

**Permission justification: content script on all https sites**

Shows the user's own due-soon reminders as a small card in the corner of other websites. The script only reads the extension's saved reminders and draws them in a closed shadow root. It reads nothing from the page, sends nothing, and does nothing when reminders are off or there's nothing due.

**Are you using remote code?** No, I am not using remote code.

**Data usage:** tick nothing (it collects none of the listed kinds of data).

Tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://github.com/TimWJT/more-settings-for-canvas#privacy (only asked for if you tick a data type; leave empty otherwise)

## Distribution tab

**Visibility:** Public
**Distribution:** All regions

## Test instructions tab (optional, for the reviewer)

No login needed to see dark mode: open https://canvas.sydney.edu.au/search/all_courses (a public Canvas page). The page turns dark. Click the extension icon to change settings or use the power button to turn it all off. The due work, to-do list, notes and file downloader need a Canvas student login, which we can't share. No build step: the zip is plain, unminified source.
