"""Build the Firefox and Chrome packages from the same source.

    python tools/build.py

Writes (X.Y.Z = the version in manifest.json):
  releases/firefox/X.Y.Z.zip   the add-on as it is in the repo (the same files `web-ext build` packs), for AMO
  releases/chrome/X.Y.Z.zip    the Chrome Web Store package
  dist/chrome/                 the same Chrome files unpacked, for chrome://extensions > Load unpacked (and the tests)
Each version keeps its own folder, so older builds stay next to each other.

The code is shared. settings.js and background.js start with `globalThis.browser ??= chrome`,
so the same `browser.*` calls work in both. Only Chrome's manifest.json differs:
  - no browser_specific_settings (Firefox only)
  - PNG icons from icons/ (Chrome can't use SVG icons)
  - background "scripts" become a service worker (settings.js + background.js through a small importScripts loader)
  - a description within Chrome's 132-character limit
  - minimum_chrome_version (MIN_CHROME)
  - different default shortcuts where needed (CHROME_COMMAND_KEYS)
  - Firefox's sidebar_action becomes Chrome's side_panel (+ the sidePanel permission) for the file downloader
Standard library only, no npm packages. Files left out come from web-ext-config.mjs.
"""
import fnmatch
import json
import pathlib
import re
import shutil
import zipfile

# Chrome refuses a manifest description over 132 characters.
CHROME_DESCRIPTION = 'Dark mode for Canvas, work due on course cards, a better to-do list, notes, due-soon reminders and a file downloader. Unofficial.'

# Oldest Chrome the code works on: sidePanel.open() (the file downloader) needs 116.
MIN_CHROME = '116'

# Chrome-only default shortcuts, for keys Chrome keeps for itself (none here).
CHROME_COMMAND_KEYS = {}

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
PNG_ICONS = {s: f'icons/icon-{s}.png' for s in ('16', '32', '48', '128')}
# web-ext's own defaults, plus this script's output and the Chrome-only icons.
ALWAYS_SKIP = ['node_modules', 'web-ext-artifacts', 'releases', 'docs', 'dist', 'icons', '*.zip', '*.xpi']


def ignore_patterns():
    cfg = (ROOT / 'web-ext-config.mjs').read_text(encoding='utf-8')
    cfg = re.sub(r'//.*', '', cfg)
    block = re.search(r'ignoreFiles\s*:\s*\[(.*?)\]', cfg, re.S)
    return ALWAYS_SKIP + (re.findall(r"""['"]([^'"]+)['"]""", block.group(1)) if block else [])


def skipped(rel, patterns):
    parts = rel.parts
    if any(p.startswith('.') for p in parts):
        return True
    for pat in patterns:
        # A pattern matches the path itself or any folder it sits in (like web-ext).
        for i in range(1, len(parts) + 1):
            if fnmatch.fnmatch('/'.join(parts[:i]), pat):
                return True
    return False


def source_files():
    pats = ignore_patterns()
    return [p.relative_to(ROOT) for p in sorted(ROOT.rglob('*'))
            if p.is_file() and not skipped(p.relative_to(ROOT), pats)]


def chrome_manifest(m):
    m = json.loads(json.dumps(m))
    m.pop('browser_specific_settings', None)
    assert len(CHROME_DESCRIPTION) <= 132, len(CHROME_DESCRIPTION)
    m['description'] = CHROME_DESCRIPTION
    m['icons'] = PNG_ICONS
    m['minimum_chrome_version'] = MIN_CHROME
    for name, key in CHROME_COMMAND_KEYS.items():
        if name in m.get('commands', {}):
            m['commands'][name]['suggested_key'] = {'default': key}
    if 'action' in m:
        m['action']['default_icon'] = PNG_ICONS
    sidebar = m.pop('sidebar_action', None)
    if sidebar:
        # Chrome's side panel, opened from the popup with browser.sidePanel.open().
        m['side_panel'] = {'default_path': sidebar['default_panel']}
        m['permissions'] = m.get('permissions', []) + ['sidePanel']
    extra = {}
    scripts = (m.get('background') or {}).get('scripts')
    if scripts:
        if len(scripts) == 1:
            m['background'] = {'service_worker': scripts[0]}
        else:
            loader = 'background-sw.js'
            extra[loader] = ('importScripts(' + ', '.join(json.dumps(s) for s in scripts) + ');\n').encode()
            m['background'] = {'service_worker': loader}
    return m, extra


def write_zip(path, entries):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in entries:
            z.writestr(name, data)


def main():
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    v = manifest['version']
    out = ROOT / 'releases'
    (out / 'firefox').mkdir(parents=True, exist_ok=True)
    (out / 'chrome').mkdir(parents=True, exist_ok=True)

    ff = [(f.as_posix(), (ROOT / f).read_bytes()) for f in source_files()]
    write_zip(out / 'firefox' / f'{v}.zip', ff)

    cm, extra = chrome_manifest(manifest)
    cr = [(n, d) for n, d in ff if n != 'manifest.json']
    cr.append(('manifest.json', (json.dumps(cm, indent=2) + '\n').encode()))
    cr += [(rel, (ROOT / rel).read_bytes()) for rel in PNG_ICONS.values()]
    cr += list(extra.items())
    cr.sort()
    write_zip(out / 'chrome' / f'{v}.zip', cr)

    unpacked = DIST / 'chrome'
    shutil.rmtree(unpacked, ignore_errors=True)
    for name, data in cr:
        (unpacked / name).parent.mkdir(parents=True, exist_ok=True)
        (unpacked / name).write_bytes(data)

    v = manifest['version']
    print(f"version {v}: releases/firefox/{v}.zip ({len(ff)} files), releases/chrome/{v}.zip ({len(cr)} files), dist/chrome/")


if __name__ == '__main__':
    main()
