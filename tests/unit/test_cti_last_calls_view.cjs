// Run with: node tests/unit/test_cti_last_calls_view.cjs
// Each mount of the "Last calls" panel of the CTI makes its requests through
// createLastCallsView, on the shared serial loader: an answer for the current
// request key is shown even when newer reloads are running, the rows on screen
// stay during a reload, and the skeleton always goes when the requests settle.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const lib = path.resolve(__dirname, '../../nethvoice-cti/lib');

function load() {
  const source = ['serialLoader.ts', 'lastCallsView.ts']
    .map(name => stripTypeScriptTypes(fs.readFileSync(path.join(lib, name), 'utf8'))
      .replace(/^export function /m, 'function '))
    .join('\n');
  const context = { Promise, Math };
  vm.runInNewContext(source +
    '\nthis.createSerialLoader = createSerialLoader;\nthis.createLastCallsView = createLastCallsView;', context);
  return context;
}

// A fetch that answers when told to: the API of the panel.
function fakeFetch() {
  const calls = [];
  const fetch = args => new Promise((resolve, reject) => {
    calls.push({
      args,
      resolve: () => resolve({ rows: ['rows of ' + args] }),
      reject: () => reject(new Error('failed ' + args))
    });
  });
  return { fetch, calls };
}

// One mount of the panel: what it shows.
function mount(lib, loader) {
  const screen = { rows: null, loading: false, shown: 0 };
  const view = lib.createLastCallsView(loader, {
    show: data => { screen.rows = data.rows[0]; screen.shown++; },
    loading: loading => { screen.loading = loading; }
  });
  return { view, screen };
}

const tick = async () => {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
};

test('calls that end faster than the API answers do not keep the skeleton', async () => {
  const lib = load();
  const f = fakeFetch();
  const loader = lib.createSerialLoader(f.fetch);
  const { view, screen } = mount(lib, loader);
  let seq = 0;
  // a call ends: the panel reloads (see the reloadSeq effect)
  const callEnds = () => { seq++; view.request('alice|desc', 'desc#' + seq, seq); };
  callEnds();
  await tick();
  assert.equal(screen.loading, true, 'nothing to show yet');
  for (let i = 0; i < 4; i++) {
    // one more call ends before the API answers the running request
    callEnds();
    await tick();
    f.calls.shift().resolve();
    await tick();
    assert.equal(screen.shown, i + 1, 'every answer for the key is shown');
    assert.equal(screen.loading, false, 'rows on screen, no skeleton during the reloads');
  }
  assert.equal(screen.rows, 'rows of desc#4');
  // the last reload answers too: nothing runs, the newest rows are shown
  f.calls.shift().resolve();
  await tick();
  assert.equal(screen.rows, 'rows of desc#5');
  assert.equal(screen.loading, false);
  assert.equal(f.calls.length, 0);
});

test('a reload keeps the rows on screen, also when it fails', async () => {
  const lib = load();
  const f = fakeFetch();
  const { view, screen } = mount(lib, lib.createSerialLoader(f.fetch));
  view.request('alice|desc', 'first', 0);
  await tick();
  f.calls.shift().resolve();
  await tick();
  assert.equal(screen.rows, 'rows of first');
  view.request('alice|desc', 'reload', 1);
  await tick();
  assert.equal(screen.loading, false);
  f.calls.shift().reject();
  await tick();
  assert.equal(screen.rows, 'rows of first');
  assert.equal(screen.loading, false);
});

test('a sort change shows the skeleton and drops the answers for the old sort', async () => {
  const lib = load();
  const f = fakeFetch();
  const { view, screen } = mount(lib, lib.createSerialLoader(f.fetch));
  view.request('alice|desc', 'desc', 0);
  await tick();
  f.calls.shift().resolve();
  await tick();
  // a reload for the old sort is running when the sort changes
  view.request('alice|desc', 'desc again', 1);
  await tick();
  view.request('alice|asc', 'asc', 1);
  await tick();
  assert.equal(screen.loading, true, 'the rows on screen are in the old order');
  f.calls.shift().resolve();
  await tick();
  assert.equal(screen.rows, 'rows of desc', 'the answer for the old sort is not shown');
  assert.equal(screen.loading, true);
  f.calls.shift().resolve();
  await tick();
  assert.equal(screen.rows, 'rows of asc');
  assert.equal(screen.loading, false);
});

test('the skeleton goes when the last request settles, also on errors', async () => {
  const lib = load();
  const f = fakeFetch();
  const { view, screen } = mount(lib, lib.createSerialLoader(f.fetch));
  // the first load fails: no rows, no skeleton
  view.request('alice|desc', 'first', 0);
  await tick();
  f.calls.shift().reject();
  await tick();
  assert.equal(screen.loading, false);
  assert.equal(screen.shown, 0);
  // a failed load followed by one that answers
  view.request('alice|desc', 'second', 1);
  await tick();
  view.request('alice|desc', 'third', 2);
  await tick();
  f.calls.shift().reject();
  await tick();
  assert.equal(screen.loading, true, 'the next request is still running and nothing is shown');
  f.calls.shift().resolve();
  await tick();
  assert.equal(screen.rows, 'rows of third');
  assert.equal(screen.loading, false);
  // a sort change whose load fails: the skeleton goes, the rows stay
  view.request('alice|asc', 'asc', 2);
  await tick();
  assert.equal(screen.loading, true);
  f.calls.shift().reject();
  await tick();
  assert.equal(screen.loading, false);
  assert.equal(screen.rows, 'rows of third');
});

test('the two mounts share one request per reload and both show its rows', async () => {
  const lib = load();
  const f = fakeFetch();
  const loader = lib.createSerialLoader(f.fetch);
  const side = mount(lib, loader);
  const drawer = mount(lib, loader);
  side.view.request('alice|desc', 'desc', 0);
  drawer.view.request('alice|desc', 'desc', 0);
  await tick();
  assert.equal(f.calls.length, 1);
  f.calls.shift().resolve();
  await tick();
  // a call ends: both mounts see the same reloadSeq
  side.view.request('alice|desc', 'reload', 1);
  drawer.view.request('alice|desc', 'reload', 1);
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(side.screen.loading, false);
  assert.equal(drawer.screen.loading, false);
  // a third mount (the drawer opened again) joins the running load
  const late = mount(lib, loader);
  late.view.request('alice|desc', 'reload', 1);
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(late.screen.loading, true, 'nothing on its screen yet');
  f.calls.shift().resolve();
  await tick();
  for (const m of [side, drawer, late]) {
    assert.equal(m.screen.rows, 'rows of reload');
    assert.equal(m.screen.loading, false);
  }
});
