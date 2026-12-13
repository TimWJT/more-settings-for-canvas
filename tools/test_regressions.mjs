// Run with node --test tools/test_regressions.mjs. No real accounts or downloads.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const event = { addListener() {} };
function storage() {
  const data = {};
  return {
    data, onChanged: event,
    async get(key) {
      if (key === null) return { ...data };
      if (typeof key === 'string') return { [key]: data[key] };
      return { ...key, ...data };
    },
    async set(update) { Object.assign(data, update); },
    async remove(key) { delete data[key]; },
  };
}

function background(local = storage()) {
  let id = 0;
  const transfers = new Map();
  const sync = storage();
  const browser = {
    runtime: { onStartup: event, onInstalled: event, onMessage: event, getURL: () => 'moz-extension://test/' },
    storage: { local, sync },
    permissions: { onAdded: event, onRemoved: event },
    downloads: {
      onChanged: event, onErased: event,
      async download() { transfers.set(++id, 'in_progress'); return id; },
      async search({ id }) { return transfers.has(id) ? [{ state: transfers.get(id) }] : []; },
    },
  };
  const context = vm.createContext({ browser, URL, TextEncoder });
  vm.runInContext(source('settings.js'), context);
  vm.runInContext(source('background.js'), context);
  return { context, local, sync, transfers };
}

test('only completed downloads survive restart, keyed by origin and course', async () => {
  const { context, local } = background();
  local.data.done_101 = [55];
  const a = 'https://a.instructure.com', b = 'https://b.instructure.com';
  const file = (site, id) => ({ url: site + '/files/' + id, id, filename: 'Canvas/' + id + '.pdf' });
  const batch = { courseId: 101, files: [file(a, 55), file(b, 55), file(a, 66)] };
  assert.equal((await context.handleDownload(batch)).queued, 3);
  const key = site => context.mscHistoryKey(site, 101);
  assert.equal(local.data[key(a)], undefined);
  await context.settleDownload(1, 'interrupted');
  await context.settleDownload(2, 'complete');
  const restarted = background(local);
  restarted.transfers.set(3, 'complete');
  await restarted.context.reconcileDownloads();
  assert.deepEqual([...local.data[key(a)]], ['66']);
  assert.deepEqual([...local.data[key(b)]], ['55']);
  assert.equal(Object.keys(local.data).some(k => k.startsWith('pendingDownload:')), false);
  await restarted.context.handleDownload({ courseId: 101, files: [file(a, 55)] });
  await restarted.context.settleDownload(1, 'complete');
  assert.deepEqual([...local.data[key(a)]], ['66', '55']);
});

test('opening the downloader never upgrades a legacy start into a completed transfer', async () => {
  const { context, local } = background();
  const a = 'https://a.instructure.com', b = 'https://b.instructure.com';
  local.data.done_101 = [501];
  local.data[context.mscHistoryKey(a, 101)] = ['502'];
  const before = structuredClone(local.data);
  const code = source('js/downloader.js');
  const init = code.slice(code.indexOf('async function init('), code.indexOf('async function scanCourse('));
  const read = vm.runInContext(`(async origin => {
    const scanSeq = 1, resetUI = () => {}, setStatus = () => {}, render = () => {}, scanCourse = () => {};
    const api = { storage: browser.storage, scripting: { executeScript: async () => [{result: {origin, id: 101}}] } };
    let course, done;
    ${init}
    await init({id:1}, 101, scanSeq);
    return done;
  })`, context);
  assert.deepEqual([...await read(b)], []);
  assert.deepEqual([...await read(a)], ['502']);
  assert.deepEqual(local.data, before);
});

test('failed power writes keep the confirmed state, report an error and allow retry', async () => {
  const popup = source('popup.js');
  const code = popup.slice(popup.indexOf('function showPower()'), popup.indexOf("$('reload').addEventListener"));
  for (const on of [true, false]) {
    const controls = {};
    const $ = key => controls[key] ??= {
      addEventListener(name, fn) { this[name] = fn; },
      setAttribute(name, value) { this[name] = value; },
    };
    let fail = true, syncs = 0;
    const current = { on };
    vm.runInNewContext(code + '\nshowPower();', {
      $, current, startedOn: on, canvasTab: null, document: {body: {classList: {toggle() {}}}},
      async save(update) {
        assert.equal(update.on, !on);
        if (fail) throw Error('write failed');
      },
      syncScripts() { syncs++; },
    });
    await $('power').click();
    assert.equal($('power')['aria-checked'], String(on));
    assert.equal($('rest').inert, !on);
    assert.equal($('power-error').hidden, false);
    assert.equal($('power').disabled, false);
    assert.equal(syncs, 0);
    fail = false;
    await $('power').click();
    assert.equal($('power')['aria-checked'], String(!on));
    assert.equal($('power-error').hidden, true);
    assert.equal(syncs, 1);
  }
});

test('ten stale tabs share one claim, other sites/accounts still refresh, failed sync stays stale', async () => {
  const { context, local, sync } = background();
  const site = 'https://a.instructure.com';
  const sender = { url: site + '/' };
  const scope = '1111111111111111', second = '2222222222222222';
  const request = (action, fields = {}, tab = sender) => context.reminderRequest({ action, scope, ...fields }, tab);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => request('claim', { claim: 'id' + i })));
  assert.equal(results.filter(Boolean).length, 1);
  await request('fail', { claim: 'id0', denied: true });
  assert.equal(await request('claim', { claim: 'next' }), false);
  assert.equal(await request('claim', { claim: 'other', scope: second }), true);
  assert.equal(await request('claim', { claim: 'elsewhere' }, { url: 'https://b.instructure.com/' }), true);
  const item = { title: 'test', due: Date.now() + 86400e3, url: site + '/a', hidden: 0 };
  const set = sync.set;
  sync.set = async () => { throw new Error('quota'); };
  await assert.rejects(request('save', { items: [item] }), /quota/);
  assert.equal(local.data['planner:' + site + ':' + scope].at, undefined);
  sync.set = set;
  await request('save', { items: [item] });
  await request('save', { items: [item], scope: second, claim: 'other' });
  await request('dismiss', { url: item.url });
  await request('save', { items: [{ ...item, title: 'renamed' }] });
  const items = sync.data.reminders.items;
  assert.equal(items.length, 2);
  assert.equal(items.find(r => r.scope === scope).hidden, 1);
  assert.equal(items.find(r => r.scope === scope).title, 'renamed');
  assert.equal(items.find(r => r.scope === second).hidden, 0);
  assert.equal(await request('claim', { claim: 'recent' }), false);
});

test('a rejected notes write keeps the original text and permits a retry', async () => {
  const { context, sync, local } = background();
  const canvas = source('content/canvas.js');
  const editor = canvas.slice(canvas.indexOf('let notes = null;'), canvas.indexOf("window.addEventListener('pagehide'"));
  const retry = vm.runInContext('(() => { const s = {notesText:"old"}, clearTimeout=()=>{};' + editor + `
    notes = { status: {}, retry: {} };
    draft = { text: "unsaved", id: "a" };
    return { flushNotes, notes, s };
  })()`, context);
  local.data.notesDraft = { text: 'unsaved', id: 'a' };
  const set = sync.set;
  sync.set = async () => { throw new Error('quota'); };
  await retry.flushNotes();
  assert.equal(retry.s.notesText, 'old');
  assert.equal(retry.notes.retry.hidden, false);
  assert.equal(local.data.notesDraft.text, 'unsaved');
  sync.set = set;
  await retry.flushNotes();
  assert.equal(sync.data.notesText, 'unsaved');
  assert.equal(local.data.notesDraft, undefined);
});

test('separate leaves and deferred writes both yield, then drain completely', () => {
  const dark = source('content/dark.js');
  const worker = dark.slice(dark.indexOf('function run()'), dark.indexOf('// Drops queued nodes'));
  let time = 0, reads = 0, writes = 0;
  const state = {
    active: true, idleId: 0, walker: null, bgCache: null, SLICE_MS: 5, OWN: '',
    roots: Array.from({ length: 399 }, () => ({ nodeType: 1, isConnected: true, closest: () => false })),
    stats: { firstDone: true, maxSliceMs: 0, ms: 0, slices: 0 }, pendingBg: [], pendingBorders: [],
    performance: { now: () => time }, accept: () => 1, NodeFilter: { FILTER_ACCEPT: 1 },
    document: { createTreeWalker: () => ({ nextNode: () => null }) }, schedule() {},
    check(el) { reads++; time += 0.1; state.pendingBg.push(el); },
    recolour() { writes++; time += 0.2; },
  };
  vm.runInNewContext(worker, state);
  state.run();
  assert.ok(reads < 399 && writes < reads);
  for (let i = 0; i < 100 && writes < 399; i++) state.run();
  assert.equal(reads, 399);
  assert.equal(writes, 399);
  assert.ok(state.stats.maxSliceMs < 7);
});
