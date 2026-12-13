"""Load dist/chrome in Chrome (throwaway profile) and check the popup and the features against the fake Canvas.

    python tools/build.py && python tools/test_chrome.py CERT.pem KEY.pem [--headed]

Make the throwaway certificate with the openssl line in tools/fake_canvas.py. There's no Canvas login here, so it
runs tools/fake_canvas.py (https://127.0.0.1:8443) and saves 127.0.0.1 as the extra Canvas address. Chrome's "allow
access" prompt can't be clicked in headless Chrome, so the test loads a copy of dist/chrome whose manifest already has
https://127.0.0.1/* in host_permissions (the same state as a user who clicked Allow). Everything else is the real build.
Screenshots go to dist/test-*.png.
"""
import base64
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = ROOT / 'dist' / 'chrome'
FAKE = 'https://127.0.0.1:8443'
fails = []
passes = []


def check(name, ok, extra=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({extra})' if extra != '' and not ok else ''), flush=True)
    (passes if ok else fails).append(name)


# Popup setting -> JS run on the fake dashboard that gives a different answer when the setting flips.
PAGE_EFFECT = {
    'dark': "document.documentElement.hasAttribute('data-mscv-dark')",
    'compactCards': "getComputedStyle(document.querySelector('.ic-DashboardCard__header_hero')).height",
    'notes': "!!document.querySelector('.mscv-notes')",
    'cardDue': "document.querySelectorAll('.mscv-due').length",
    'cardRelative': "document.querySelector('.ic-DashboardCard .mscv-due-when')?.textContent",
    'cardPastDue': "[...document.querySelectorAll('.ic-DashboardCard .mscv-due-title')].map(e => e.textContent).join('|')",
    'hideFeedback': "getComputedStyle(document.getElementById('feedback')).display",
    'todo': "!!document.getElementById('mscv-todo')",
    'todo24h': "document.querySelector('#mscv-todo .mscv-date')?.textContent",
    'todoPastDue': "[...document.querySelectorAll('#mscv-todo .mscv-title')].map(e => e.textContent).join('|')",
    'todoColours': "[...document.querySelectorAll('#mscv-todo .mscv-title')].map(e => e.style.color).join('|')",
}


def main():
    global fixture_key
    cert, key = sys.argv[1], sys.argv[2]
    # Playwright's page-only HTTPS setting doesn't cover chrome.downloads. Trust only
    # the fake Canvas test certificate's public key in this temporary profile.
    der = subprocess.check_output(['openssl', 'pkey', '-in', key, '-pubout', '-outform', 'DER'])
    fixture_key = base64.b64encode(hashlib.sha256(der).digest()).decode('ascii')
    headed = '--headed' in sys.argv
    server = subprocess.Popen([sys.executable, str(ROOT / 'tools' / 'fake_canvas.py'), cert, key])
    tmp = tempfile.mkdtemp()
    try:
        ext = pathlib.Path(tmp) / 'ext'
        shutil.copytree(BUILD, ext)
        m = json.loads((ext / 'manifest.json').read_text(encoding='utf-8'))
        # ... and all websites, as for a user who turned on "Show reminders" and clicked Allow.
        m['host_permissions'] += ['https://127.0.0.1/*', 'https://*/*']
        (ext / 'manifest.json').write_text(json.dumps(m, indent=2), encoding='utf-8')
        with sync_playwright() as p:
            run_fresh(p, pathlib.Path(tmp) / 'fresh', headed)
            run(p, ext, pathlib.Path(tmp) / 'profile', headed)
    finally:
        server.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    print(f'\n{len(passes)}/{len(passes) + len(fails)} passed' + (f'; failed: {fails}' if fails else ''))
    sys.exit(1 if fails else 0)


def launch(p, prof, headed):
    return p.chromium.launch_persistent_context(
        str(prof), channel='chrome', headless=not headed, viewport={'width': 1300, 'height': 900},
        ignore_https_errors=True, accept_downloads=True,
        ignore_default_args=['--disable-extensions'], args=['--enable-unsafe-extension-debugging',
            '--ignore-certificate-errors-spki-list=' + fixture_key])


def run_fresh(p, prof, headed):
    """The unmodified build in a new profile: no all-sites access, so nothing may run outside Canvas."""
    ctx = launch(p, prof, headed)
    cdp = ctx.browser.new_browser_cdp_session()
    eid = cdp.send('Extensions.loadUnpacked', {'path': str(BUILD)})['id']
    sw = next((w for w in ctx.service_workers if eid in w.url), None) or ctx.wait_for_event('serviceworker', timeout=10000)
    time.sleep(1.5)
    st = sw.evaluate("""async () => ({
      all: await chrome.permissions.contains({ origins: ['https://*/*'] }),
      scripts: (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id),
      remind: (await chrome.storage.sync.get('remind')).remind })""")
    check('Fresh install: no all-sites access, no reminder script, reminders off', st == {'all': False, 'scripts': [], 'remind': False}, st)
    other = ctx.new_page()
    other.goto('https://localhost:8443/other', wait_until='domcontentloaded')
    other.wait_for_timeout(2600)
    check('Fresh install: nothing injected on localhost', other.evaluate("!document.querySelector('msc-reminders')"))
    pop = ctx.new_page()
    pop.goto(f'chrome-extension://{eid}/popup.html')
    pop.wait_for_selector('.tab')
    pop.click('#tab-more')
    pop.wait_for_timeout(300)
    ui = pop.evaluate("""() => { const b = document.querySelector('#panel-more .card input[role=switch]');
      return [b.checked, document.getElementById('remind-status').textContent] }""")
    check('Fresh install: Reminders switch off, no warning', ui == [False, ''], ui)
    pop.evaluate("chrome.storage.sync.set({ remind: true })")   # like an update from a version that had reminders on
    pop.wait_for_timeout(300)
    ui = pop.evaluate("""() => [document.getElementById('remind-status').textContent,
      !document.querySelector('#panel-more .btn.primary:not(.big)').hidden]""")
    check('Reminders on but not allowed: popup says so and offers Allow', "isn't allowing" in ui[0] and ui[1], ui)
    pop.screenshot(path=str(ROOT / 'dist' / 'test-popup-remind-allow.png'), full_page=True)
    ctx.close()


def run(p, ext, prof, headed):
    # Chrome no longer takes --load-extension, so the build is loaded over the DevTools protocol.
    ctx = launch(p, prof, headed)
    cdp = ctx.browser.new_browser_cdp_session()
    first = ctx.pages[0] if ctx.pages else ctx.new_page()
    eid = cdp.send('Extensions.loadUnpacked', {'path': str(ext)})['id']
    print('Chrome', ctx.browser.version, 'extension id', eid)
    sw = next((w for w in ctx.service_workers if eid in w.url), None) or ctx.wait_for_event('serviceworker', timeout=10000)
    check('Background service worker runs settings.js + background.js',
          sw.url.endswith('/background-sw.js') and sw.evaluate('typeof MSC_DEFAULTS + typeof syncScripts') == 'objectfunction', sw.url)
    errors = []
    sync = lambda keys=None: sw.evaluate('(k) => chrome.storage.sync.get(k)', keys)
    sync_set = lambda obj: sw.evaluate('(o) => chrome.storage.sync.set(o)', obj)

    # ---------- migration of the old add-on's settings (the function onInstalled runs) ----------
    sync_set({'enabled': False, 'canvas_host': 'https://Canvas.Old.edu/', 'dark_mode': False, 'num_assignments': '7',
              'assignment_date_format': 'mm/dd', 'todo_colors': True, 'dark_preset': {'x': 1}, 'reminders': [{'old': 1}]})
    sw.evaluate('migrate()')
    got = sync()
    want = {'on': False, 'host': 'canvas.old.edu', 'dark': False, 'cardCount': 7, 'cardDayFirst': False, 'todoColours': True}
    check('Migration copies old values', all(got.get(k) == v for k, v in want.items()), {k: got.get(k) for k in want})
    check('Migration removes old keys', not [k for k in ('enabled', 'canvas_host', 'dark_preset', 'reminders') if k in got], got)
    sw.evaluate('chrome.storage.sync.clear()')

    # ---------- extra Canvas address -> registered content scripts ----------
    sync_set({'host': '127.0.0.1'})
    sw.evaluate('syncScripts()')   # what the popup's 'sync' message does after saving an address
    reg = sw.evaluate('chrome.scripting.getRegisteredContentScripts()')
    check('Extra address: content scripts registered', any(r['matches'] == ['https://127.0.0.1/*'] for r in reg), reg)

    # ---------- dashboard on the fake Canvas ----------
    dash = first
    dash.on('pageerror', lambda e: errors.append('dashboard: ' + str(e)))
    dash.goto(FAKE + '/', wait_until='domcontentloaded')
    dash.wait_for_selector('#mscv-todo .mscv-title', timeout=15000)
    dash.wait_for_timeout(1500)
    st = dash.evaluate("""() => ({
      dark: [document.documentElement.hasAttribute('data-mscv-dark'), getComputedStyle(document.body).backgroundColor],
      hero: document.querySelector('.ic-DashboardCard__header_hero').style.backgroundColor,
      notesBeforeCards: document.querySelector('.mscv-notes')?.nextElementSibling?.id,
      due: [...document.querySelectorAll('.ic-DashboardCard')][0].querySelectorAll('.mscv-due li').length,
      when: document.querySelectorAll('.ic-DashboardCard .mscv-due-when')[1]?.textContent,
      todo: [...document.querySelectorAll('#mscv-todo .mscv-list')[0].querySelectorAll('.mscv-title')].map(e => e.textContent),
      canvasTodo: getComputedStyle(document.getElementById('canvas-own-todo')).display })""")
    check('Dark mode on the dashboard', st['dark'] == [True, 'rgb(22, 22, 22)'] and st['hero'] == 'rgb(228, 32, 46)', st)
    check('Notes box above the cards', st['notesBeforeCards'] == 'DashboardCard_Container', st)
    check('Work due on course cards ("in 3h")', st['due'] == 4 and st['when'] == 'in 3h', st)
    check('To-do list replaces the sidebar', st['todo'][:2] == ['Week 5 quiz', 'Essay draft'] and st['canvasTodo'] == 'none', st)
    rem = (sync('reminders').get('reminders') or {}).get('items', [])
    check('Reminders saved from the planner', sorted(r['title'] for r in rem) == ['Essay draft', 'Lab 1', 'Week 5 quiz'], rem)
    dash.screenshot(path=str(ROOT / 'dist' / 'test-dashboard.png'))

    dash.evaluate("document.querySelector('.ic-DashboardCard .mscv-due-when').click()")
    dash.wait_for_timeout(600)
    check('Cross off a due item saves itemState', (sync('itemState').get('itemState') or {}).get('d13', {}).get('x') is True)
    dash.evaluate("""() => { const li = [...document.querySelectorAll('#mscv-todo .mscv-item')].find(l => l.textContent.includes('Essay draft'));
                            li.dispatchEvent(new MouseEvent('mouseenter')); }""")
    dash.wait_for_timeout(1200)
    pv = dash.evaluate("() => { const p = document.getElementById('mscv-preview'); return [p.hidden, p.textContent]; }")
    check('Hover preview shows plain text', pv[0] is False and 'Write 500 words.' in pv[1] and 'alert' not in pv[1], pv)
    dash.locator('.mscv-notes textarea').type('Exam in week 9')
    dash.wait_for_timeout(1700)
    check('Notes save after typing', sync('notesText').get('notesText') == 'Exam in week 9')

    # ---------- popup (as a tab) ----------
    pop = ctx.new_page()
    pop.on('pageerror', lambda e: errors.append('popup: ' + str(e)))
    pop.on('console', lambda msg: msg.type == 'error' and errors.append('popup: ' + msg.text))
    pop.set_viewport_size({'width': 540, 'height': 800})
    pop.goto(f'chrome-extension://{eid}/popup.html')
    pop.wait_for_selector('.tab')
    tabs = pop.evaluate("[...document.querySelectorAll('.tab')].map(t => t.textContent)")
    check('Popup: 3 tabs and title', tabs == ['Dashboard', 'To-do', 'More'] and pop.inner_text('h1') == 'Canvas Settings', tabs)
    pop.screenshot(path=str(ROOT / 'dist' / 'test-popup.png'), full_page=True)

    n = 0
    for tab in ('dashboard', 'todo', 'more'):
        # Course-coloured to-do titles are only used when readable, and the red test course isn't on dark.
        sync_set({'dark': tab != 'todo'})
        pop.click('#tab-' + tab)
        boxes = pop.locator(f'#panel-{tab} input[type=checkbox]')
        for i in range(boxes.count()):
            box = boxes.nth(i)
            before = sync()
            # Which key is this? Flip it, see what changed in storage.
            box.click(force=True)
            pop.wait_for_timeout(400)
            after = sync()
            changed = [k for k in set(after) | set(before) if after.get(k) != before.get(k) and k not in ('reminders', 'itemState')]
            key = changed[0] if len(changed) == 1 else None
            ok = key is not None
            info = changed
            if key in PAGE_EFFECT:
                flipped = dash.evaluate(PAGE_EFFECT[key])
                box.click(force=True)
                pop.wait_for_timeout(500)
                back = dash.evaluate(PAGE_EFFECT[key])
                ok = ok and flipped != back
                info = (key, flipped, back)
                check(f'Popup {tab}: {key} saves and the dashboard reacts', ok, info)
            else:
                box.click(force=True)
                pop.wait_for_timeout(300)
                check(f'Popup {tab}: {key or changed} saves (and flips back)', ok and sync().get(key) == (not after[key]), info)
            n += 1
    print('checkboxes clicked:', n)

    pop.click('#tab-dashboard')
    pop.evaluate("const r = document.getElementById('range-cardCount'); r.value = 2; r.dispatchEvent(new Event('change'))")
    pop.wait_for_timeout(600)
    cnt = dash.evaluate("document.querySelector('.ic-DashboardCard .mscv-due').querySelectorAll('li').length")
    check('Items per card slider saves and the cards show 2', sync('cardCount').get('cardCount') == 2 and cnt == 2, cnt)
    pop.evaluate("const r = document.getElementById('range-cardCount'); r.value = 4; r.dispatchEvent(new Event('change'))")
    pop.click('#tab-todo')
    pop.evaluate("const r = document.getElementById('range-todoCount'); r.value = 3; r.dispatchEvent(new Event('change'))")
    pop.wait_for_timeout(400)
    check('To-do items slider saves', sync('todoCount').get('todoCount') == 3)
    pop.evaluate("const r = document.getElementById('range-todoCount'); r.value = 4; r.dispatchEvent(new Event('change'))")

    # Canvas address: permission check on open, a built-in address, a bad one.
    pop.click('#tab-more')
    check('Canvas address: shows it works (permissions.contains)', pop.inner_text('#host-status') == 'Works on 127.0.0.1.', pop.inner_text('#host-status'))
    pop.fill('#host-input', 'uni.instructure.com')
    pop.click('.host-row .btn')
    check('Canvas address: built-in address needs nothing', 'already works' in pop.inner_text('#host-status'))
    pop.fill('#host-input', 'http://x:8080')
    pop.press('#host-input', 'Enter')
    check('Canvas address: bad address refused', 'Type just the address' in pop.inner_text('#host-status')
          and sync('host').get('host') == '127.0.0.1')
    pop.screenshot(path=str(ROOT / 'dist' / 'test-popup-more.png'), full_page=True)

    # Download course files: opens Chrome's side panel (the popup tab closes itself afterwards).
    pop.click('.files .btn')
    time.sleep(1.5)
    targets = cdp.send('Target.getTargets')['targetInfos']
    panel = [t for t in targets if 'downloader.html?sidebar=1' in t['url']]
    check('Download course files opens the side panel', bool(panel), [t['url'] for t in targets])
    check('Popup closes after opening the side panel', pop.is_closed())

    # Power button (new popup tab)
    pop = ctx.new_page()
    pop.on('pageerror', lambda e: errors.append('popup: ' + str(e)))
    pop.set_viewport_size({'width': 540, 'height': 800})
    pop.goto(f'chrome-extension://{eid}/popup.html')
    pop.wait_for_selector('.tab')
    pop.click('#power')
    pop.wait_for_timeout(700)
    off = pop.evaluate("[document.getElementById('power').getAttribute('aria-checked'), document.getElementById('off-msg').textContent, document.getElementById('rest').inert]")
    gone = dash.evaluate("[document.documentElement.hasAttribute('data-mscv-dark'), !!document.querySelector('.mscv-due, #mscv-todo, .mscv-notes')]")
    check('Power off: popup off card and Canvas page back to normal', off == ['false', 'Off. Nothing is changed on Canvas.', True]
          and gone == [False, False], (off, gone))
    pop.screenshot(path=str(ROOT / 'dist' / 'test-popup-off.png'))
    pop.click('#power')
    pop.wait_for_timeout(900)
    back = dash.evaluate("[document.documentElement.hasAttribute('data-mscv-dark'), !!document.querySelector('#mscv-todo'), document.querySelectorAll('.mscv-due').length]")
    check('Power on: everything back', sync('on').get('on') is True and back == [True, True, 2], back)
    pop.close()

    # ---------- reminders on another site ----------
    now = int(time.time() * 1000)
    reg = "async () => (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id).sort().join()"
    sync_set({'remind': True})
    pop = ctx.new_page()
    pop.goto(f'chrome-extension://{eid}/popup.html')
    pop.wait_for_selector('.tab')
    pop.click('#tab-more')
    sw_ids = lambda: sw.evaluate(reg)
    pop.wait_for_timeout(300)
    rs = pop.locator('#panel-more .card').first.locator('input[role=switch]')
    rs.click(force=True)   # off
    pop.wait_for_timeout(600)
    off_ids = sw_ids()
    rs.click(force=True)   # on (access already given, so no prompt)
    pop.wait_for_timeout(800)
    on_ids = sw_ids()
    check('Reminders switch: off unregisters, on registers the all-sites script',
          off_ids == 'extra-canvas' and on_ids == 'extra-canvas,reminders' and sync('remind').get('remind') is True,
          (off_ids, on_ids, pop.inner_text('#remind-status')))
    pop.close()
    sync_set({'remind': True, 'reminders': {'v': 2, 'items': [
        {'due': now + 2 * 86400000, 'title': 'SECRET essay title', 'url': FAKE + '/courses/101/assignments/11', 'hidden': 0}]}})
    other = ctx.new_page()
    other.goto('https://localhost:8443/other', wait_until='domcontentloaded')
    other.wait_for_selector('msc-reminders', state='attached', timeout=8000)
    other.wait_for_timeout(800)
    pv = other.evaluate("""() => { const h = document.querySelector('msc-reminders');
      return { shadow: h.shadowRoot, text: document.documentElement.innerText + h.outerHTML, w: h.getBoundingClientRect().width,
               r: (({x, y, width, height}) => ({x, y, width, height}))(h.getBoundingClientRect()) }; }""")
    check('Reminder card on localhost, closed shadow root, title hidden from the page',
          pv['shadow'] is None and 'SECRET' not in pv['text'] and pv['w'] > 0, pv)
    other.screenshot(path=str(ROOT / 'dist' / 'test-reminder.png'))
    r = pv['r']
    other.mouse.click(r['x'] + r['width'] - 24, r['y'] + 26)  # the card's dismiss button (top right)
    other.wait_for_timeout(900)
    items = sync('reminders')['reminders']['items']
    check('Dismiss button counts up hidden and removes the card',
          items[0]['hidden'] == 1 and other.evaluate("!document.querySelector('msc-reminders')"), items)
    sync_set({'remind': False})

    # ---------- course file downloader ----------
    dl = ctx.new_page()
    dl.on('pageerror', lambda e: errors.append('downloader: ' + str(e)))
    dl.goto(f'chrome-extension://{eid}/html/downloader.html?sidebar=1')
    send = "(m) => chrome.runtime.sendMessage(m).then(x => JSON.stringify(x), e => 'ERR ' + e.message)"
    r = dl.evaluate(send, {'type': 'download', 'courseId': '12', 'files': [
        {'id': 1, 'url': 'http://x.instructure.com/files/1', 'filename': 'Canvas/A/f.pdf'},
        {'id': 2, 'url': 'https://evil.example/files/2', 'filename': 'Canvas/A/g.pdf'},
        {'id': 3, 'url': 'https://x.instructure.com/files/3', 'filename': 'Canvas/../h.pdf'}]})
    check('Downloader: background replies, bad urls/filenames refused',
          r != 'ERR' and json.loads(r) == {'queued': 0, 'failed': ['Canvas/A/f.pdf', 'Canvas/A/g.pdf', 'Canvas/../h.pdf'], 'done': []}, r)
    course = ctx.new_page()
    course.goto(FAKE + '/courses/101', wait_until='domcontentloaded')
    course.bring_to_front()
    # Test-only: real Canvas addresses have no port, the fake one is on :8443, so the downloader is shown the tab's
    # address without the port (the scan itself still runs in the real tab).
    dl.evaluate("""() => { const q = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = (o) => q(o).then(ts => ts.map(t => ({ ...t, url: t.url && t.url.replace(':8443/', '/') })));
      refresh(); }""")
    for _ in range(30):
        if dl.evaluate("!document.getElementById('toolbar').hidden"):
            break
        time.sleep(0.5)
    listing = dl.evaluate("[document.getElementById('title').textContent, document.getElementById('list').innerText]")
    check('Downloader follows the active course tab and lists its files by module',
          'COMP1001' in listing[0] and all(s in listing[1] for s in ('Week 1', 'Lecture 1.pdf', 'Week 2', 'Tutorial 2.docx', 'Locked file.pdf')), listing)
    dl.evaluate("document.getElementById('go').click()")
    for _ in range(20):
        if dl.inner_text('#status').startswith('Started'):
            break
        time.sleep(0.5)
    status = dl.inner_text('#status')
    for _ in range(30):
        done = sw.evaluate("chrome.storage.local.get('completed:https://127.0.0.1:8443:101')").get('completed:https://127.0.0.1:8443:101')
        if len(done or []) == 2:
            break
        time.sleep(0.2)
    check('Download ticks reflect completed transfers', status.startswith('Started 2 downloads to Downloads/Canvas/')
          and sorted(done or []) == ['501', '502'], (status, done))
    dl.set_viewport_size({'width': 400, 'height': 700})
    dl.screenshot(path=str(ROOT / 'dist' / 'test-downloader.png'))

    # ---------- a real Canvas page (public, no login): USyd's course search ----------
    sync_set({'dark': True})
    real = ctx.new_page()
    try:
        real.goto('https://canvas.sydney.edu.au/search/all_courses', wait_until='load', timeout=30000)
        real.wait_for_timeout(3000)
        rd = real.evaluate("""() => [document.documentElement.hasAttribute('data-mscv-dark'), getComputedStyle(document.body).backgroundColor,
                                     localStorage.getItem('mscv-dark')]""")
        check('Real Canvas (canvas.sydney.edu.au, public page): dark mode applied', rd[0] is True and rd[1] == 'rgb(22, 22, 22)', rd)
        real.screenshot(path=str(ROOT / 'dist' / 'test-real-canvas.png'))
    except Exception as e:  # offline: say so, don't fail the run
        print('SKIP real Canvas page:', e)

    check('No errors from the popup, downloader or Canvas page', not errors, errors)
    ctx.close()


if __name__ == '__main__':
    main()
