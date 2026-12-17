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
// with the same status: a pause started after it does not start at the previous pause, and
// a login ended after it keeps the time counted until then.
function memberStatusSnapshot() {
  const t = createDb();
  const got = [];
  const status = (isInPause, isLoggedIn) => ({ 'LT 1': { '6000': { isInPause, isLoggedIn } } });
  const answerAll = (pauseRows, pauseStart) => {
    t.answer('`calls_taken`', null, []);
    t.answer('"PAUSE","UNPAUSE"', null, pauseRows);
    t.answer('"REMOVEMEMBER","ADDMEMBER"', null, [
      { last_time: 50000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' }
    ]);
    t.answer('RINGNOANSWER', null, []);
    const pauses = [{ agent: 'LT 1', queue: '6000', secs: 60, start: 100 }];
    if (pauseStart) {
      pauses.push({ agent: 'LT 1', queue: '6000', secs: null, start: pauseStart });
    }
    t.answer('b.event = "UNPAUSE"', null, pauses);
    t.answer('b.event = "REMOVEMEMBER"', null, [
      { agent: 'LT 1', queue: '6000', secs: 10, start: 30 },
      { agent: 'LT 1', queue: '6000', secs: null, start: 50 }
    ]);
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
    // logged out since: the login time counted until then stays
    t.db.getAgentsStatsByList(status(false, false), (err, res) => got.push({ err, res }), ['6000']);
    assert.strictEqual(at(2).time_in_logon, 960);
    // new data with the pause started at 990 s: its time is added
    t.advance(20000);
    t.db.getAgentsStatsByList(status(true, true), (err, res) => got.push({ err, res }), ['6000']);
    answerAll([
      { last_time: 990000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' },
      { last_time: 160000, queuename: '6000', agent: 'LT 1', event: 'UNPAUSE' }
    ], 990);
    setImmediate(() => {
      assert.strictEqual(at(3).time_in_pause, 60 + 30);
      assert.strictEqual(at(3).time_in_logon, 10 + 970);
      deq(t.errors, []);
      console.log('PASS: running pauses and logins are added only with the status of the shared data');

      snapshotTotals();
    });
  });
}

// Within the cache lifetime the totals are those of the snapshot time plus the time since then
// of the same running pause or login: unpause, re-pause, logout and re-login never make them
// drop or count a time twice, and the next data has the exact values.
function snapshotTotals() {
  const t = createDb();
  const got = [];
  const st = { isInPause: true, isLoggedIn: true, pauseVersion: 1, loginVersion: 2 };
  let version = 2;
  const members = () => ({ 'LT 1': { '6000': Object.assign({}, st) } });
  const read = () => {
    t.db.getAgentsStatsByList(members(), (err, res) => got.push({ err, res }), ['6000']);
    return got[got.length - 1] && got[got.length - 1].res && got[got.length - 1].res['LT 1']['6000'];
  };
  const answerAll = (pauseUnpause, loginLogout, pauseSecs, logonSecs) => {
    const rows = (o, a, b) => Object.keys(o).map(ev => ({ last_time: o[ev] * 1000, queuename: '6000', agent: 'LT 1', event: ev }));
    t.answer('`calls_taken`', null, []);
    t.answer('"PAUSE","UNPAUSE"', null, rows(pauseUnpause));
    t.answer('"REMOVEMEMBER","ADDMEMBER"', null, rows(loginLogout));
    t.answer('RINGNOANSWER', null, []);
    // the running interval (null) started with the last PAUSE or ADDMEMBER
    t.answer('b.event = "UNPAUSE"', null, pauseSecs.map(secs => ({ agent: 'LT 1', queue: '6000', secs, start: secs === null ? pauseUnpause.PAUSE : 1 })));
    t.answer('b.event = "REMOVEMEMBER"', null, logonSecs.map(secs => ({ agent: 'LT 1', queue: '6000', secs, start: secs === null ? loginLogout.ADDMEMBER : 1 })));
    t.answer('AS caller', null, []);
    t.findAll[t.findAll.length - 1].resolve([]);
  };
  const seen = [];
  const check = (r, pause, logon, what) => {
    assert.strictEqual(r.time_in_pause, pause, what + ': pause');
    assert.strictEqual(r.time_in_logon, logon, what + ': login');
    const prev = seen[seen.length - 1];
    if (prev) {
      assert.ok(r.time_in_pause >= prev.p && r.time_in_logon >= prev.l, what + ': totals never drop');
    }
    seen.push({ p: r.time_in_pause, l: r.time_in_logon });
  };
  // now 1000 s: in pause since 400 s (500 s of closed pauses before), logged in since 100 s
  // (200 s of a closed login before)
  read();
  answerAll({ PAUSE: 400, UNPAUSE: 300 }, { ADDMEMBER: 100, REMOVEMEMBER: 50 }, [500, null], [200, null]);
  setImmediate(() => {
    check(got[0].res['LT 1']['6000'], 1100, 1100, 'snapshot');
    assert.strictEqual(got[0].res['LT 1']['6000'].pause_percent, 100);
    t.advance(5000);
    check(read(), 1105, 1105, 'same pause and login');
    // unpause at 1006 s
    t.advance(1000);
    st.isInPause = false; st.pauseVersion = ++version;
    check(read(), 1105, 1106, 'unpause');
    // re-pause at 1007 s: neither the new pause nor the time out of pause is added
    t.advance(1000);
    st.isInPause = true; st.pauseVersion = ++version;
    check(read(), 1105, 1107, 're-pause');
    // logout at 1008 s (it ends the pause too)
    t.advance(1000);
    st.isInPause = false; st.pauseVersion = ++version;
    st.isLoggedIn = false; st.loginVersion = ++version;
    const out = read();
    check(out, 1105, 1107, 'logout');
    assert.strictEqual(out.pause_percent, 100, 'pause percentage of the same totals');
    // re-login at 1009 s
    t.advance(1000);
    st.isLoggedIn = true; st.loginVersion = ++version;
    check(read(), 1105, 1107, 're-login');
    assert.strictEqual(t.queries.length, 0, 'all from the shared data');
    // the next data (now 1029 s) has the exact values, not lower than the ones returned
    t.advance(20000);
    read();
    answerAll({ PAUSE: 1007, UNPAUSE: 1008 }, { ADDMEMBER: 1009, REMOVEMEMBER: 1008 }, [500, 606, 1], [200, 908, null]);
    setImmediate(() => {
      check(got[got.length - 1].res['LT 1']['6000'], 1107, 200 + 908 + 20, 'next data');

      // a pause ended and started again between two reads: the same flags, another pause
      const t2 = createDb();
      const got2 = [];
      const m = { isInPause: true, isLoggedIn: true, pauseVersion: 10, loginVersion: 11 };
      const read2 = () => {
        t2.db.getAgentsStatsByList({ 'LT 1': { '6000': Object.assign({}, m) } }, (err, res) => got2.push(res), ['6000']);
        return got2[got2.length - 1] && got2[got2.length - 1]['LT 1']['6000'];
      };
      read2();
      t2.answer('`calls_taken`', null, []);
      t2.answer('"PAUSE","UNPAUSE"', null, [{ last_time: 900000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' }]);
      t2.answer('"REMOVEMEMBER","ADDMEMBER"', null, [{ last_time: 800000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' }]);
      t2.answer('RINGNOANSWER', null, []);
      t2.answer('b.event = "UNPAUSE"', null, [{ agent: 'LT 1', queue: '6000', secs: null, start: 900 }]);
      t2.answer('b.event = "REMOVEMEMBER"', null, [{ agent: 'LT 1', queue: '6000', secs: null, start: 800 }]);
      t2.answer('AS caller', null, []);
      t2.findAll[0].resolve([]);
      setImmediate(() => {
        assert.strictEqual(got2[0]['LT 1']['6000'].time_in_pause, 100);
        t2.advance(2000);
        assert.strictEqual(read2().time_in_pause, 102);
        t2.advance(8000);
        m.pauseVersion = 12;
        assert.strictEqual(read2().time_in_pause, 102, 'the time out of pause is not counted');
        assert.strictEqual(read2().time_in_logon, 210, 'the same login goes on');
        deq(t.errors, []);
        deq(t2.errors, []);
        console.log('PASS: totals at the snapshot time never drop and never count twice');

        endBetweenReads();
      });
    });
  });
}

// A pause (or login) that ends between the statements is not counted twice: the last-event
// statement still sees it running while the durations statement already has its end.
function endBetweenReads() {
  ['pause', 'login'].forEach((kind) => {
    const t = createDb();
    const got = [];
    const m = { isInPause: kind === 'pause', isLoggedIn: true, pauseVersion: 1, loginVersion: 2 };
    const read = () => {
      t.db.getAgentsStatsByList({ 'LT 1': { '6000': Object.assign({}, m) } }, (err, res) => got.push(res), ['6000']);
      return got[got.length - 1] && got[got.length - 1]['LT 1']['6000'];
    };
    // now 1000 s: in pause (or logged in) since 199 s
    read();
    t.answer('`calls_taken`', null, []);
    t.answer('"PAUSE","UNPAUSE"', null, kind === 'pause' ? [{ last_time: 199000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' }] : []);
    t.answer('"REMOVEMEMBER","ADDMEMBER"', null, [{ last_time: kind === 'login' ? 199000 : 100000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' }]);
    t.answer('RINGNOANSWER', null, []);
    // unpause (or logout) at 1000 s, written before the durations statements read
    if (kind === 'pause') {
      m.isInPause = false; m.pauseVersion = 3;
    } else {
      m.isInPause = false; m.isLoggedIn = false; m.loginVersion = 3;
    }
    t.answer('b.event = "UNPAUSE"', null, kind === 'pause' ? [{ agent: 'LT 1', queue: '6000', secs: 801, start: 199 }] : []);
    t.answer('b.event = "REMOVEMEMBER"', null, [kind === 'login'
      ? { agent: 'LT 1', queue: '6000', secs: 801, start: 199 }
      : { agent: 'LT 1', queue: '6000', secs: null, start: 100 }]);
    t.answer('AS caller', null, []);
    t.findAll[0].resolve([]);
    setImmediate(() => {
      const prop = kind === 'pause' ? 'time_in_pause' : 'time_in_logon';
      assert.strictEqual(got[0]['LT 1']['6000'][prop], 801, kind + ': the first request');
      // a request after the end, from the shared data
      t.advance(5000);
      assert.strictEqual(read()[prop], 801, kind + ': a request after the end');
      t.advance(10000);
      assert.strictEqual(read()[prop], 801, kind + ': a later cache hit');
      if (kind === 'pause') {
        assert.ok(got[2]['LT 1']['6000'].pause_percent <= 100, 'pause percentage');
      }
      assert.strictEqual(t.queries.length, 0, kind + ': all from the shared data');
      deq(t.errors, []);
      console.log('PASS: a ' + kind + ' ended between the statements is counted once');
      if (kind === 'login') {
        slowQueryAfterEnd();
      }
    });
  });
}

// A slow query: the members status of a request proves the pause running when the request
// was made, not when the response arrives. Logged in at 998 s, in pause at 999 s, the pause
// statement reads it running at 1000 s; unpause at 1001 s, logout at 1002 s, the login
// statement reads 4 s closed and the last statement answers at 1012 s.
function slowQueryAfterEnd() {
  const t = createDb();
  const got = [];
  const m = { isInPause: true, isLoggedIn: true, pauseVersion: 1, loginVersion: 2 };
  const read = () => {
    t.db.getAgentsStatsByList({ 'LT 1': { '6000': Object.assign({}, m) } }, (err, res) => got.push(res), ['6000']);
    return got[got.length - 1] && got[got.length - 1]['LT 1']['6000'];
  };
  const seen = [];
  const check = (r, pause, logon, what) => {
    assert.strictEqual(r.time_in_pause, pause, what + ': pause');
    assert.strictEqual(r.time_in_logon, logon, what + ': login');
    assert.ok(r.time_in_pause <= r.time_in_logon, what + ': pause within the login');
    assert.ok(!(r.pause_percent > 100), what + ': pause percentage ' + r.pause_percent);
    const prev = seen[seen.length - 1];
    if (prev) {
      assert.ok(r.time_in_pause >= prev.p && r.time_in_logon >= prev.l, what + ': totals never drop');
    }
    seen.push({ p: r.time_in_pause, l: r.time_in_logon });
  };
  read();
  t.answer('`calls_taken`', null, []);
  t.answer('"PAUSE","UNPAUSE"', null, [{ last_time: 999000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' }]);
  t.answer('b.event = "UNPAUSE"', null, [{ agent: 'LT 1', queue: '6000', secs: null, start: 999 }]);
  t.advance(1000);
  m.isInPause = false; m.pauseVersion = 3;
  t.advance(1000);
  m.isLoggedIn = false; m.loginVersion = 4;
  t.answer('"REMOVEMEMBER","ADDMEMBER"', null, [
    { last_time: 998000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' },
    { last_time: 1002000, queuename: '6000', agent: 'LT 1', event: 'REMOVEMEMBER' }
  ]);
  t.answer('b.event = "REMOVEMEMBER"', null, [{ agent: 'LT 1', queue: '6000', secs: 4, start: 998 }]);
  t.answer('RINGNOANSWER', null, []);
  t.answer('AS caller', null, []);
  // a request after the logout, waiting for the same queries
  t.advance(1000);
  read();
  t.advance(9000);
  t.findAll[0].resolve([]);
  setImmediate(() => {
    assert.strictEqual(got.length, 2);
    check(got[0]['LT 1']['6000'], 1, 4, 'the first request');
    check(got[1]['LT 1']['6000'], 1, 4, 'the request after the logout');
    t.advance(5000);
    check(read(), 1, 4, 'a cache hit');
    // the next data has the exact values
    t.advance(20000);
    read();
    t.answer('`calls_taken`', null, []);
    t.answer('"PAUSE","UNPAUSE"', null, [
      { last_time: 999000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' },
      { last_time: 1001000, queuename: '6000', agent: 'LT 1', event: 'UNPAUSE' }
    ]);
    t.answer('b.event = "UNPAUSE"', null, [{ agent: 'LT 1', queue: '6000', secs: 2, start: 999 }]);
    t.answer('"REMOVEMEMBER","ADDMEMBER"', null, [
      { last_time: 998000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' },
      { last_time: 1002000, queuename: '6000', agent: 'LT 1', event: 'REMOVEMEMBER' }
    ]);
    t.answer('b.event = "REMOVEMEMBER"', null, [{ agent: 'LT 1', queue: '6000', secs: 4, start: 998 }]);
    t.answer('RINGNOANSWER', null, []);
    t.answer('AS caller', null, []);
    t.findAll[t.findAll.length - 1].resolve([]);
    setImmediate(() => {
      check(got[got.length - 1]['LT 1']['6000'], 2, 4, 'the next data');
      assert.strictEqual(got[got.length - 1]['LT 1']['6000'].pause_percent, 50);
      deq(t.errors, []);
      console.log('PASS: a slow query counts a running pause until the request only');

      pauseWithinLogin();
    });
  });
}

// The login statement reads before the end of a pause that the pause statement reads
// closed: the pause is never longer than the login.
function pauseWithinLogin() {
  const t = createDb();
  const got = [];
  const m = { isInPause: true, isLoggedIn: true, pauseVersion: 1, loginVersion: 2 };
  t.db.getAgentsStatsByList({ 'LT 1': { '6000': Object.assign({}, m) } }, (err, res) => got.push(res), ['6000']);
  t.answer('`calls_taken`', null, []);
  t.answer('"REMOVEMEMBER","ADDMEMBER"', null, [{ last_time: 998000, queuename: '6000', agent: 'LT 1', event: 'ADDMEMBER' }]);
  t.answer('b.event = "REMOVEMEMBER"', null, [{ agent: 'LT 1', queue: '6000', secs: null, start: 998 }]);
  t.advance(3000);
  t.answer('"PAUSE","UNPAUSE"', null, [
    { last_time: 999000, queuename: '6000', agent: 'LT 1', event: 'PAUSE' },
    { last_time: 1003000, queuename: '6000', agent: 'LT 1', event: 'UNPAUSE' }
  ]);
  t.answer('b.event = "UNPAUSE"', null, [{ agent: 'LT 1', queue: '6000', secs: 4, start: 999 }]);
  t.answer('RINGNOANSWER', null, []);
  t.answer('AS caller', null, []);
  t.findAll[0].resolve([]);
  setImmediate(() => {
    const r = got[0]['LT 1']['6000'];
    assert.strictEqual(r.time_in_logon, 2);
    assert.strictEqual(r.time_in_pause, 2);
    assert.strictEqual(r.pause_percent, 100);
    deq(t.errors, []);
    console.log('PASS: the pause is never longer than the login');
  });
}
