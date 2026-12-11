// Run with: node tests/unit/test_cti_last_calls_sort.cjs
// The "Last calls" panel of the CTI is mounted twice (side column and drawer).
// Both mounts must show in the menu and request the same sort: the one chosen
// in this session, kept in the lastCalls store model, else the saved preference.
// The panel itself is a React component with no test harness here: these tests
// drive the store model and lib/lastCallsSort the way the component does.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const root = path.resolve(__dirname, '../../nethvoice-cti');

function loadTs(file, exportsList, replacements = []) {
  let source = stripTypeScriptTypes(fs.readFileSync(path.join(root, file), 'utf8'))
    .replace(/^export (const|function) /mg, '$1 ');
  replacements.forEach(([from, to]) => { source = source.replace(from, to); });
  const context = { Object, JSON };
  vm.runInNewContext(source + '\n' + exportsList.map(n => `this.${n} = ${n};`).join('\n'), context);
  return context;
}

const sortLib = loadTs('lib/lastCallsSort.ts', ['getLastCallsSort', 'DEFAULT_LAST_CALLS_SORT']);
// createModel()(config) returns the config: the reducers are plain functions
const lastCallsModel = loadTs('models/lastCalls.ts', ['lastCalls'], [
  [/^import \{ createModel \} from '@rematch\/core'.*$/m, 'const createModel = () => (config) => config'],
]).lastCalls;

// The browser of one user: the store state, the saved preferences, and the
// panel as the component wires it (the menu, the first load and the reloads
// read the same sort; a change goes to the preference and to the store).
function browser(username) {
  let state = JSON.parse(JSON.stringify(lastCallsModel.state));
  const preferences = {};
  const dispatch = (reducer, payload) => { state = lastCallsModel.reducers[reducer](state, payload); };
  const sortOf = () => sortLib.getLastCallsSort(state.sortChoice, username,
    (preferences['preferences-' + username] || {}).lastUserCallsSort);
  const mount = () => ({
    menu: () => sortOf(),
    firstLoad: () => sortOf(),
    reload: () => sortOf(),
    choose(sort) {
      preferences['preferences-' + username] = Object.assign({}, preferences['preferences-' + username], { lastUserCallsSort: sort });
      dispatch('setSortChoice', { username, sort });
      return sortOf();
    }
  });
  return { mount, preferences, dispatch, state: () => state };
}

test('a sort chosen in the drawer is shown and requested by the desktop panel', () => {
  const b = browser('alice');
  const desktop = b.mount();
  const drawer = b.mount();
  assert.equal(desktop.firstLoad(), 'time_desc');
  assert.equal(drawer.choose('time_asc'), 'time_asc');
  // a call ends, the window is widened back to desktop
  b.dispatch('setReloadLastCalls', true);
  assert.equal(desktop.reload(), 'time_asc');
  assert.equal(desktop.menu(), desktop.reload(), 'the menu marks the sort the rows are in');
  assert.equal(drawer.menu(), desktop.menu());
  assert.equal(b.preferences['preferences-alice'].lastUserCallsSort, 'time_asc', 'still saved');
});

test('the saved preference is the first sort of both mounts', () => {
  const b = browser('alice');
  b.preferences['preferences-alice'] = { lastUserCallsSort: 'time_asc' };
  const desktop = b.mount();
  const drawer = b.mount();
  assert.equal(desktop.firstLoad(), 'time_asc');
  assert.equal(desktop.menu(), 'time_asc');
  assert.equal(drawer.menu(), 'time_asc');
  assert.equal(b.state().sortChoice, null, 'nothing chosen yet');
});

test('the choice of another user of the same browser is ignored', () => {
  assert.equal(sortLib.getLastCallsSort({ username: 'bob', sort: 'time_asc' }, 'alice', undefined), 'time_desc');
  assert.equal(sortLib.getLastCallsSort({ username: 'bob', sort: 'time_asc' }, 'alice', 'time_asc'), 'time_asc');
  assert.equal(sortLib.getLastCallsSort(null, 'alice', ''), sortLib.DEFAULT_LAST_CALLS_SORT);
});

test('a reset store falls back to the saved preference', () => {
  const b = browser('alice');
  const panel = b.mount();
  panel.choose('time_asc');
  b.dispatch('reset');
  assert.equal(panel.menu(), 'time_asc', 'the preference was saved with the choice');
});
