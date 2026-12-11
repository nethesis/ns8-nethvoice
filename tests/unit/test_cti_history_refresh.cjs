// Run with: node tests/unit/test_cti_history_refresh.cjs
// The history page of the CTI refreshes after the end of every call through
// createHistoryRefreshScheduler: on a busy queue the refreshes must still run
// while calls keep ending, and never overlap a running request.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const file = path.resolve(__dirname, '../../nethvoice-cti/lib/historyRefresh.ts');

function load() {
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'))
    .replace(/^export function /m, 'function ');
  const context = { Math };
  vm.runInNewContext(source + '\nthis.create = createHistoryRefreshScheduler;', context);
  return context.create;
}

// A fake clock: timers run only when the test moves the time forward.
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    timers: {
      setTimeout(fn, delayMs) {
        const id = nextId++;
        timers.set(id, { at: now + delayMs, fn });
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      }
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let due = null;
        for (const [id, t] of timers) {
          if (t.at <= end && (due === null || t.at < due[1].at)) {
            due = [id, t];
          }
        }
        if (due === null) {
          break;
        }
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    pending: () => timers.size
  };
}

// A page that loads instantly, as the history effect does when the token changes.
function instantPage(clock) {
  const refreshes = [];
  let scheduler;
  scheduler = load()(() => {
    refreshes.push(clock.now());
    scheduler.fetchStarted();
    scheduler.fetchEnded();
  }, clock.timers);
  return { scheduler, refreshes };
}

test('calls ending every second still refresh the page while they go on', () => {
  const clock = fakeClock();
  const { scheduler, refreshes } = instantPage(clock);
  for (let i = 0; i < 6; i++) {
    scheduler.reload();
    clock.advance(1000);
  }
  clock.advance(100);
  // at 6.1 s: the first refresh at 1.5 s, then one per ring coalesced into it
  assert.ok(refreshes.length >= 2, 'refreshes by 6.1 s: ' + JSON.stringify(refreshes));
  assert.equal(refreshes[0], 1500, 'the first refresh is not pushed back by later rings');
  for (let i = 1; i < refreshes.length; i++) {
    assert.ok(refreshes[i] - refreshes[i - 1] <= 2000, 'no gap longer than a ring plus the delay');
  }
});

test('a long run of rings never leaves the page without a refresh', () => {
  const clock = fakeClock();
  const { scheduler, refreshes } = instantPage(clock);
  for (let i = 0; i < 120; i++) {
    scheduler.reload();
    clock.advance(700);
  }
  // one early refresh per 1.5 s window at most, about one every two rings
  assert.ok(refreshes.length >= 40, String(refreshes.length));
  assert.ok(refreshes.length <= 120 / 2 + 1, String(refreshes.length));
});

test('the trailing refresh runs after the last ring', () => {
  const clock = fakeClock();
  const { scheduler, refreshes } = instantPage(clock);
  scheduler.reload();
  clock.advance(1000);
  scheduler.reload();
  clock.advance(10000);
  assert.deepEqual(refreshes, [1500, 6000]);
  assert.equal(clock.pending(), 0);
});

test('a refresh never overlaps a running request and runs once after it', () => {
  const clock = fakeClock();
  const refreshes = [];
  const scheduler = load()(() => refreshes.push(clock.now()), clock.timers);
  scheduler.fetchStarted();
  scheduler.reload();
  clock.advance(1000);
  scheduler.reload();
  clock.advance(5000);
  assert.deepEqual(refreshes, [], 'nothing while the request runs');
  scheduler.fetchEnded();
  assert.deepEqual(refreshes, [6000], 'one refresh for all the rings');
  scheduler.fetchEnded();
  assert.deepEqual(refreshes, [6000]);
});

test('dispose cancels the refreshes still waiting', () => {
  const clock = fakeClock();
  const { scheduler, refreshes } = instantPage(clock);
  scheduler.reload();
  scheduler.dispose();
  clock.advance(10000);
  assert.deepEqual(refreshes, []);
  assert.equal(clock.pending(), 0);
});
