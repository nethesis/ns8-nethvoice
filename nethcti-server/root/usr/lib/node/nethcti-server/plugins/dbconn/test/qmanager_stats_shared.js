const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// values created in the vm context have other prototypes: compare their JSON form
const deq = (actual, expected) => assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));

const modulePath = path.resolve(__dirname, '../plugins/dbconn_ast_proxy.js');
const source = fs.readFileSync(modulePath, 'utf8');

// minimal async.parallel (object of tasks), as the "async" package does it
const fakeAsync = {
  parallel: (tasks, cb) => {
    const keys = Object.keys(tasks);
    const results = {};
    let pending = keys.length;
    let failed = false;
    keys.forEach(k => tasks[k]((err, res) => {
      if (failed) { return; }
      if (err) { failed = true; cb(err); return; }
      results[k] = res;
      if (--pending === 0) { cb(null, results); }
    }));
  }
};
const fakeMoment = () => ({
  tz: () => ({ format: (f) => (f === 'YYYY-MM-DD' ? '2026-12-02' : '02-December-26'), subtract: () => ({ format: () => '2026-12-02 00:00:00' }), minutes: () => 0, hours: () => 10 })
});

// Loads the module with a fake clock, fake timers and a fake database.
function createDb() {
  let clock = 1000000;
  let nextTimer = 1;
  const timers = new Map();
  const queries = [];
  const errors = [];
  const warnings = [];
  const findAll = [];
  class FakeDate extends Date {
    constructor(...args) { if (args.length) { super(...args); } else { super(clock); } }
    static now() { return clock; }
  }
  const context = {
    exports: {},
    Date: FakeDate,
    process: { env: { TIMEZONE: 'Europe/Rome' } },
    require: name => ({ async: fakeAsync, 'moment-timezone': fakeMoment })[name],
    setTimeout: (callback, delay) => {
      const id = nextTimer++;
      timers.set(id, { at: clock + delay, callback });
      return id;
    },
    clearTimeout: id => timers.delete(id)
  };
  vm.runInNewContext(source, context, { filename: modulePath });
  const db = context.exports;
  db.setLogger({ log: { info: () => {}, warn: (...a) => warnings.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')) } });
  db.setCompDbconnMain({
    dbConn: {
      queue_log: {
        query: (sql, values, cb) => {
          if (typeof values === 'function') { cb = values; values = undefined; }
          queries.push({ sql, values, cb });
        }
      }
    },
    models: {
      history_call: {
        findAll: () => new Promise((resolve, reject) => findAll.push({ resolve, reject }))
      }
    },
    JSON_KEYS: { HISTORY_CALL: 'history_call' },
    incNumExecQueries: () => {}
  });
  function advance(ms) {
    const end = clock + ms;
    for (;;) {
      let next;
      for (const [id, timer] of timers) {
        if (timer.at <= end && (!next || timer.at < next.timer.at)) { next = { id, timer }; }
      }
      if (!next) { break; }
      clock = next.timer.at;
      timers.delete(next.id);
      next.timer.callback();
    }
    clock = end;
  }
  // answers the first pending query whose text contains "match"
  function answer(match, err, rows) {
    const i = queries.findIndex(q => q.sql.indexOf(match) !== -1);
    assert.notStrictEqual(i, -1, 'no pending query with ' + match);
    const q = queries.splice(i, 1)[0];
    q.cb(err, rows);
    return q;
  }
  return { db: db.apiList, queries, findAll, errors, warnings, advance, answer, timers };
}

const QSTATS = 'AS `queueman`';

// Concurrent requests of the stats of the same queue share one query and
// every caller gets its own copy of the result.
{
  const t = createDb();
  const got = [];
  for (let i = 0; i < 3; i++) {
    t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  }
  assert.strictEqual(t.queries.length, 1);
  deq(t.queries[0].values, ['6000']);
  t.answer(QSTATS, null, [{ queueman: '6000', tot: 10 }]);
  assert.strictEqual(got.length, 3);
  got.forEach(g => deq(g.res, { queueman: '6000', tot: 10, sla: 60, nullCallPeriod: 5 }));
  got[0].res.tot = 99;
  assert.strictEqual(got[1].res.tot, 10);
  // served from the cache while valid, then queried again
  t.advance(9999);
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  assert.strictEqual(t.queries.length, 0);
  assert.strictEqual(got[3].res.tot, 10);
  t.advance(1);
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  assert.strictEqual(t.queries.length, 1);
  // other queue or other SLA: other queries
  t.db.getQueueStats('6001', 5, '60', () => {});
  t.db.getQueueStats('6000', 5, '30', () => {});
  assert.strictEqual(t.queries.length, 3);
  deq(t.errors, []);
}
console.log('PASS: queue stats are shared by concurrent and recent requests');

// A failed query is not cached and the queue stats keep their "{}" answer.
{
  const t = createDb();
  const got = [];
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  t.answer(QSTATS, new Error('lost connection'));
  deq(got[0], { err: null, res: {} });
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  assert.strictEqual(t.queries.length, 1);
}
console.log('PASS: errors are not cached');

// A request waiting for a slow query is answered after 25 s; the late
// result is then cached for the next request.
{
  const t = createDb();
  const got = [];
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  t.advance(24999);
  assert.strictEqual(got.length, 0);
  t.advance(1);
  assert.strictEqual(got.length, 1);
  deq(got[0], { err: null, res: {} });
  assert.ok(t.warnings.some(w => /still running/.test(String(w))));
  assert.strictEqual(t.timers.size, 0);
  // a new request while the query still runs does not start another one
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  assert.strictEqual(t.queries.length, 1);
  t.answer(QSTATS, null, [{ queueman: '6000', tot: 3 }]);
  assert.strictEqual(got.length, 2);
  assert.strictEqual(got[1].res.tot, 3);
  assert.strictEqual(t.timers.size, 0);
  // cached
  t.db.getQueueStats('6000', 5, '60', (err, res) => got.push({ err, res }));
  assert.strictEqual(t.queries.length, 0);
  assert.strictEqual(got[2].res.tot, 3);
}
console.log('PASS: slow queries answer after the wait timeout, late results are cached');

// Agents stats: one run of the queries for concurrent requests, a result
// for each request with its own queues, the shared data is never modified.
{
  const t = createDb();
  const members = { 'LT 1': { '6000': { isInPause: false, isLoggedIn: false } }, 'LT 2': { '6001': { isInPause: false, isLoggedIn: false } } };
  const got = [];
  t.db.getAgentsStatsByList(members, (err, res) => got.push({ err, res }), ['6000', '6001']);
  t.db.getAgentsStatsByList(members, (err, res) => got.push({ err, res }), ['6000']);
  // 6 queue_log statements and the first recall statement, the outgoing calls on cdr
  assert.strictEqual(t.queries.length, 7);
  assert.strictEqual(t.findAll.length, 1);
  t.answer('`calls_taken`', null, [
    { last_call_time: '2026-12-02 10:00:00', calls_taken: 2, duration_incoming: 30, max_duration_incoming: '20', min_duration_incoming: '10', avg_duration_incoming: 15, queuename: '6000', agent: 'LT 1' },
    { last_call_time: '2026-12-02 10:00:00', calls_taken: 1, duration_incoming: 5, max_duration_incoming: '5', min_duration_incoming: '5', avg_duration_incoming: 5, queuename: '6001', agent: 'LT 2' }
  ]);
  t.answer('"PAUSE","UNPAUSE"', null, []);
  t.answer('"REMOVEMEMBER","ADDMEMBER"', null, []);
  t.answer('RINGNOANSWER', null, []);
  t.answer('b.event = "UNPAUSE"', null, []);
  t.answer('b.event = "REMOVEMEMBER"', null, []);
  t.answer('AS caller', null, [
    { callid: 'c1', caller: '333', time1: '2026-12-02 09:00:00', queue: '6000' },
    { callid: 'c2', caller: '444', time1: '2026-12-02 09:00:00', queue: '6001' }
  ]);
  assert.strictEqual(t.queries.length, 1);
  deq(t.queries[0].values, ['2026-12-02 09:00:00']);
  t.answer('FROM daily_cdr', null, [
    { dst: '0333', cnam: 'LT 1', calldate: '2026-12-02 09:01:40' },
    { dst: '444', cnam: 'LT 1', calldate: '2026-12-02 09:02:00' }
  ]);
  assert.strictEqual(got.length, 0);
  t.findAll[0].resolve([]);
  setImmediate(() => {
    assert.strictEqual(got.length, 2);
    assert.strictEqual(got[0].err, null);
    // all queues: recall stats of both queues
    deq(got[0].res['LT 1'].allQueues, { min_recall_time: 100, max_recall_time: 120, avg_recall_time: 110 });
    deq(got[0].res['LT 1']['6001'], { min_recall_time: 120, max_recall_time: 120, avg_recall_time: 120 });
    // only 6000: the recall of the queue 6001 is not counted
    deq(got[1].res['LT 1'].allQueues, { min_recall_time: 100, max_recall_time: 100, avg_recall_time: 100 });
    assert.strictEqual(got[1].res['LT 1']['6001'], undefined);
    assert.notStrictEqual(got[0].res, got[1].res);
    // the caller removes the not permitted agents from its result: the cache is unchanged
    delete got[1].res['LT 2'];
    t.db.getAgentsStatsByList(members, (err, res) => got.push({ err, res }), ['6000', '6001']);
    assert.strictEqual(t.queries.length, 0);
    deq(got[2].res, got[0].res);
    // after 20 s the queries run again
    t.advance(20000);
    t.db.getAgentsStatsByList(members, () => {}, ['6000']);
    assert.strictEqual(t.queries.length, 7);
    deq(t.errors, []);
    console.log('PASS: agents stats are shared and built for each request');

    recallMatching();
  });
}

// The recall of a lost call is the first answered call after it whose dst
// contains the caller number (as "dst LIKE CONCAT('%', caller, '%')").
function recallMatching() {
  const t = createDb();
  const got = [];
  const members = { 'LT 1': {} };
  t.db.getAgentsStatsByList(members, (err, res) => got.push({ err, res }), ['6000', '6001', '6002', '6003', '6004']);
  // recall times are added to the agents that have other stats
  t.answer('`calls_taken`', null, [
    { last_call_time: '2026-12-02 10:00:00', calls_taken: 1, duration_incoming: 5, max_duration_incoming: '5', min_duration_incoming: '5', avg_duration_incoming: 5, queuename: '6009', agent: 'LT 1' }
  ]);
  ['"PAUSE","UNPAUSE"', '"REMOVEMEMBER","ADDMEMBER"', 'RINGNOANSWER', 'b.event = "UNPAUSE"', 'b.event = "REMOVEMEMBER"']
    .forEach(m => t.answer(m, null, []));
  t.findAll[0].resolve([]);
  t.answer('AS caller', null, [
    // the same call lost twice in 6000: one recall
    { callid: 'a', caller: '123', time1: '2026-12-02 10:00:00', queue: '6000' },
    { callid: 'a', caller: '123', time1: '2026-12-02 10:00:00', queue: '6000' },
    // recall before the lost call: ignored; upper case caller matches lower case dst
    { callid: 'b', caller: 'ABC', time1: '2026-12-02 10:30:00', queue: '6001' },
    // LIKE wildcard in the caller
    { callid: 'c', caller: '9_9', time1: '2026-12-02 09:00:00', queue: '6002' },
    // no match
    { callid: 'd', caller: '555', time1: '2026-12-02 09:00:00', queue: '6003' },
    // empty caller: any dst
    { callid: 'e', caller: '', time1: '2026-12-02 10:59:59', queue: '6004' }
  ]);
  t.answer('FROM daily_cdr', null, [
    { dst: 'abc', cnam: 'LT 9', calldate: '2026-12-02 10:10:00' },
    { dst: '0123', cnam: 'LT 1', calldate: '2026-12-02 10:20:00' },
    { dst: '1123', cnam: 'LT 2', calldate: '2026-12-02 10:25:00' },
    { dst: '9x9', cnam: 'LT 1', calldate: '2026-12-02 10:40:00' },
    { dst: 'xabcx', cnam: 'LT 1', calldate: '2026-12-02 11:00:00' }
  ]);
  setImmediate(() => {
    assert.strictEqual(got.length, 1);
    const r = got[0].res['LT 1'];
    deq(r['6000'], { min_recall_time: 1200, max_recall_time: 1200, avg_recall_time: 1200 });
    deq(r['6001'], { min_recall_time: 1800, max_recall_time: 1800, avg_recall_time: 1800 });
    deq(r['6002'], { min_recall_time: 6000, max_recall_time: 6000, avg_recall_time: 6000 });
    assert.strictEqual(r['6003'], undefined);
    deq(r['6004'], { min_recall_time: 1, max_recall_time: 1, avg_recall_time: 1 });
    deq(t.errors, []);
    console.log('PASS: recalls are matched like the former statement');

    noLostCalls();
  });
}

// No lost calls: no daily_cdr query, no recall stats.
function noLostCalls() {
  const t = createDb();
  const got = [];
  t.db.getAgentsStatsByList({ 'LT 1': {} }, (err, res) => got.push({ err, res }), ['6000']);
  ['`calls_taken`', '"PAUSE","UNPAUSE"', '"REMOVEMEMBER","ADDMEMBER"', 'RINGNOANSWER', 'b.event = "UNPAUSE"', 'b.event = "REMOVEMEMBER"']
    .forEach(m => t.answer(m, null, []));
  t.findAll[0].resolve([]);
  t.answer('AS caller', null, []);
  assert.strictEqual(t.queries.length, 0);
  setImmediate(() => {
    deq(got, [{ err: null, res: {} }]);
    console.log('PASS: no lost calls, no recall query');

    objectKeyCallers();
  });
}

// Caller numbers and destinations come from the trunks: names of the object
// prototype ("constructor", "__proto__", "toString") are matched as any other
// number and never break the agents stats.
function objectKeyCallers() {
  const t = createDb();
  const got = [];
  t.db.getAgentsStatsByList({ 'LT 1': {} }, (err, res) => got.push({ err, res }), ['6000', '6001', '6002', '6003']);
  t.answer('`calls_taken`', null, [
    { last_call_time: '2026-12-02 10:00:00', calls_taken: 1, duration_incoming: 5, max_duration_incoming: '5', min_duration_incoming: '5', avg_duration_incoming: 5, queuename: '6009', agent: 'LT 1' }
  ]);
  ['"PAUSE","UNPAUSE"', '"REMOVEMEMBER","ADDMEMBER"', 'RINGNOANSWER', 'b.event = "UNPAUSE"', 'b.event = "REMOVEMEMBER"']
    .forEach(m => t.answer(m, null, []));
  t.findAll[0].resolve([]);
  t.answer('AS caller', null, [
    { callid: 'a', caller: 'constructor', time1: '2026-12-02 10:00:00', queue: '6000' },
    { callid: 'b', caller: '__proto__', time1: '2026-12-02 10:00:00', queue: '6001' },
    { callid: 'c', caller: 'toString', time1: '2026-12-02 10:00:00', queue: '6002' },
    // same length as "constructor", matched against a dst that contains it
    { callid: 'd', caller: '39012345678', time1: '2026-12-02 10:00:00', queue: '6003' }
  ]);
  t.answer('FROM daily_cdr', null, [
    { dst: 'constructor', cnam: 'LT 1', calldate: '2026-12-02 10:01:00' },
    { dst: 'x__proto__x', cnam: 'LT 1', calldate: '2026-12-02 10:02:00' },
    { dst: 'tostring', cnam: 'LT 1', calldate: '2026-12-02 10:03:00' },
    { dst: '039012345678', cnam: 'LT 1', calldate: '2026-12-02 10:04:00' }
  ]);
  setImmediate(() => {
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].err, null);
    const r = got[0].res['LT 1'];
    deq(r['6000'], { min_recall_time: 60, max_recall_time: 60, avg_recall_time: 60 });
    deq(r['6001'], { min_recall_time: 120, max_recall_time: 120, avg_recall_time: 120 });
    deq(r['6002'], { min_recall_time: 180, max_recall_time: 180, avg_recall_time: 180 });
    deq(r['6003'], { min_recall_time: 240, max_recall_time: 240, avg_recall_time: 240 });
    deq(t.errors, []);
    console.log('PASS: callers named like object keys are matched');

    memberStatusSnapshot();
  });
}

// The running pause and login are added to the durations only if the shared data was read
// with the same status: a pause started after it does not start at the previous pause.
function memberStatusSnapshot() {
  const t = createDb();
  const got = [];
  const status = (isInPause, isLoggedIn) => ({ 'LT 1': { '6000': { isInPause, isLoggedIn } } });
  const answerAll = (pauseRows) => {
    t.answer('`calls_taken`', null, []);
    t.answer('"PAUSE","UNPAUSE"', null, pauseRows);
    t.answer('"REMOVEMEMBER","ADDMEMBER"', null, [
      { last_time: 50000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' }
    ]);
    t.answer('RINGNOANSWER', null, []);
    t.answer('b.event = "UNPAUSE"', null, [{ agent: 'LT 1', queue: '6000', secs: 60 }]);
    t.answer('b.event = "REMOVEMEMBER"', null, [{ agent: 'LT 1', queue: '6000', secs: 10 }]);
    t.answer('AS caller', null, []);
    t.findAll[t.findAll.length - 1].resolve([]);
  };
  // read while logged in and not in pause (the 60 s pause ended at 160 s); now is 1000 s
  t.db.getAgentsStatsByList(status(false, true), (err, res) => got.push({ err, res }), ['6000']);
  answerAll([
    { last_time: 100000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' },
    { last_time: 160000, queuename: '6000', agent: 'LT 1', event: 'UNPAUSE' }
  ]);
  setImmediate(() => {
    const at = (i) => got[i].res['LT 1']['6000'];
    assert.strictEqual(at(0).time_in_pause, 60);
    assert.strictEqual(at(0).time_in_logon, 10 + 950);
    // a new pause within the cache lifetime: the shared data has not its start
    t.db.getAgentsStatsByList(status(true, true), (err, res) => got.push({ err, res }), ['6000']);
    assert.strictEqual(t.queries.length, 0);
    assert.strictEqual(at(1).time_in_pause, 60);
    assert.strictEqual(at(1).time_in_logon, 960);
    // logged out since: the running login is not added
    t.db.getAgentsStatsByList(status(false, false), (err, res) => got.push({ err, res }), ['6000']);
    assert.strictEqual(at(2).time_in_logon, 10);
    // new data with the pause started at 990 s: its time is added
    t.advance(20000);
    t.db.getAgentsStatsByList(status(true, true), (err, res) => got.push({ err, res }), ['6000']);
    answerAll([
      { last_time: 990000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' },
      { last_time: 160000, queuename: '6000', agent: 'LT 1', event: 'UNPAUSE' }
    ]);
    setImmediate(() => {
      assert.strictEqual(at(3).time_in_pause, 60 + 30);
      assert.strictEqual(at(3).time_in_logon, 10 + 970);
      deq(t.errors, []);
      console.log('PASS: running pauses and logins are added only with the status of the shared data');
    });
  });
}
