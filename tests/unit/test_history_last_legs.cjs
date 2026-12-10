// Run with: node tests/unit/test_history_last_legs.cjs
// The last legs of a user (the "Last calls" panel of the CTI, NethLink) are read
// along the calldate order instead of grouping every leg of the interval: the
// page must be the one the plain query returns, identical requests share the
// statements, and every statement has a time limit.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname,
  '../../nethcti-server/root/usr/lib/node/nethcti-server/plugins/dbconn/plugins/dbconn_history.js');
const source = fs.readFileSync(file, 'utf8');

// A fake CDR: each leg is { linkedid, time, kept }. "kept" says whether the leg
// passes the conditions that look at the other legs (the window clause ignores
// them). Every leg is a group of its own.
function load(legs, options = {}) {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, console, JSON, Promise, Object, Array, Number, Math, parseInt, Date });
  const db = { sql: [], findAll: 0, pending: [] };
  const answer = (sql, rows) => {
    db.sql.push(sql);
    if (options.manual) {
      return new Promise((resolve, reject) => db.pending.push({ sql, resolve: () => resolve(rows), reject }));
    }
    return options.fail && options.fail.test(sql) ? Promise.reject(options.error) : Promise.resolve(rows);
  };
  const conn = {
    query(sql, opts) {
      const window = /^SET STATEMENT max_statement_time=\d+ FOR SELECT linkedid, UNIX_TIMESTAMP\(calldate\) AS time FROM \((.*)\) AS legs ORDER BY calldate (ASC|DESC) LIMIT (\d+)$/.exec(sql);
      if (window) {
        // one ordered and limited read per extension and column, then the first legs of all of them
        const desc = window[2] === 'DESC';
        const limit = Number(window[3]);
        const parts = window[1].split(' UNION ALL ');
        const perPart = opts.replacements.length / parts.length;
        const byTime = (a, b) => (desc ? b.time - a.time : a.time - b.time);
        let union = [];
        parts.forEach((part, i) => {
          const m = /^\(SELECT linkedid, calldate FROM cdr WHERE (cnum|dst) = \? AND .* ORDER BY calldate (ASC|DESC) LIMIT (\d+)\)$/.exec(part);
          assert.ok(m, 'unexpected window part: ' + part);
          const endpoint = opts.replacements[i * perPart];
          union = union.concat(legs.filter(l => l[m[1]] === endpoint).sort(byTime).slice(0, Number(m[3])));
        });
        return answer(sql, union.sort(byTime).slice(0, limit).map(l => ({ linkedid: l.linkedid, time: l.time })));
      }
      const groups = /^SET STATEMENT max_statement_time=\d+ FOR GROUPS (.*)$/.exec(sql);
      if (groups) {
        const o = JSON.parse(groups[1]);
        const ids = o.where[o.where.length - 1];
        const desc = /desc/i.test(o.order);
        const rows = legs.filter(l => l.kept && ids.includes(l.linkedid))
          .sort((a, b) => desc ? b.time - a.time : a.time - b.time)
          .map(l => ({ linkedid: l.linkedid, uniqueid: l.uniqueid, time: l.time, lastapp: 'Dial' }));
        return answer(sql, rows);
      }
      if (/^SET STATEMENT max_statement_time=\d+ FOR SELECT COUNT\(\*\) AS count FROM \(SELECT 1 FROM cdr WHERE .* GROUP BY uniqueid, linkedid, disposition\) AS history_rows$/.test(sql)) {
        return answer(sql, [{ count: legs.filter(l => l.kept).length }]);
      }
      throw new Error('unexpected statement: ' + sql);
    }
  };
  const model = {
    QueryInterface: { QueryGenerator: { selectQuery: (table, o) => 'GROUPS ' + JSON.stringify(o) + ';' } },
    getTableName: () => 'cdr',
    // the plain query; the voicemail lookup of the page rows is not counted
    findAll(o) {
      if (!/VoiceMail/.test(o.where[0])) {
        db.findAll++;
      }
      return Promise.resolve([]);
    },
    count() { db.findAll++; return Promise.resolve([]); }
  };
  module.exports.setLogger({ log: { info() {}, warn() {}, error() {} } });
  module.exports.setCompDbconnMain({
    JSON_KEYS: { HISTORY_CALL: 'history_call', AMPUSERS: 'ampusers', VOICEMAIL: 'voicemail' },
    Sequelize: { literal: v => ({ val: v }), QueryTypes: { SELECT: 'SELECT' } },
    dbConn: { history_call: conn, ampusers: { query: (sql, cb) => cb(null, []) } },
    models: { history_call: model },
    incNumExecQueries() {}
  });
  return { api: module.exports.apiList, db };
}

const request = extra => Object.assign({
  from: '20261010', to: '20261210', endpoints: ['207', '91207', '92207'], recording: false,
  offset: '0', limit: '15', sort: 'time desc', removeLostCalls: 'false'
}, extra);

const search = (api, data) => new Promise((resolve, reject) => {
  api.getHistoryCallInterval(data, (err, res) => (err ? reject(err) : resolve(res)));
});

// results come from another vm realm: compare plain copies
const plain = value => JSON.parse(JSON.stringify(value));

// The rows the plain query returns: the kept legs, sorted by time, paginated.
function expected(legs, order, offset, limit) {
  return legs.filter(l => l.kept)
    .sort((a, b) => order === 'desc' ? b.time - a.time : a.time - b.time)
    .slice(offset, offset + limit)
    .map(l => l.uniqueid);
}

function randomLegs(seed, calls) {
  let x = seed;
  const rand = n => { x = (x * 1103515245 + 12345) % 2147483648; return (x >>> 16) % n; };
  const legs = [];
  let time = 1796000000;
  for (let c = 0; c < calls; c++) {
    const linkedid = 'call' + c;
    const parts = 1 + rand(6);
    for (let p = 0; p < parts; p++) {
      // legs of the same call are usually close, some come much later (rounds, transfers)
      const at = time + (rand(10) === 0 ? 200 + rand(400) : rand(30));
      // incoming, outgoing, or between two extensions of the user (found from both columns)
      const kind = rand(5);
      const own = ['207', '91207', '92207'][rand(3)];
      legs.push({
        linkedid, uniqueid: linkedid + '.' + p, time: at, kept: rand(4) !== 0,
        cnum: kind < 2 ? own : (kind === 4 ? '92207' : '0612345678'),
        dst: kind < 2 ? '0698765432' : own
      });
    }
    time += 1 + rand(60);
  }
  // distinct times: equal ones have no defined order in the plain query either
  const used = new Set();
  legs.forEach(l => { while (used.has(l.time)) { l.time++; } used.add(l.time); });
  return legs;
}

test('the page is the one of the plain query, in both orders and at any offset', async () => {
  for (const seed of [1, 7, 42, 2026]) {
    const legs = randomLegs(seed, 400);
    for (const order of ['desc', 'asc']) {
      for (const [offset, limit] of [[0, 15], [0, 1], [15, 15], [40, 25], [0, 5000]]) {
        const { api, db } = load(legs);
        const res = await search(api, request({ sort: 'time ' + order, offset: String(offset), limit: String(limit), skipCount: 'true' }));
        assert.deepEqual(plain(res.rows).map(r => r.uniqueid), expected(legs, order, offset, limit),
          `seed ${seed} ${order} offset ${offset} limit ${limit}`);
        assert.equal(res.count, null);
        assert.equal(db.findAll, 0, 'the plain query never runs');
      }
    }
  }
});

test('an old leg of a call in the window does not take the place of a later call', async () => {
  // The last 100 legs are hidden by the conditions on the other legs, one of them
  // belongs to a call that also has a much older leg: the first row is a call
  // outside the window, between the two.
  const legs = [{ linkedid: 'A', uniqueid: 'A.new', time: 1000, kept: false, cnum: '0612345678', dst: '207' },
    { linkedid: 'A', uniqueid: 'A.old', time: 10, kept: true, cnum: '0612345678', dst: '207' },
    { linkedid: 'C', uniqueid: 'C.0', time: 500, kept: true, cnum: '207', dst: '0698765432' }];
  for (let i = 0; i < 99; i++) {
    legs.push({ linkedid: 'B' + i, uniqueid: 'B' + i, time: 999 - i, kept: false, cnum: '0612345678', dst: '91207' });
  }
  for (const [order, first] of [['desc', 'C.0'], ['asc', 'A.old']]) {
    const { api } = load(legs);
    const res = await search(api, request({ sort: 'time ' + order, limit: '1', skipCount: 'true' }));
    assert.deepEqual(plain(res.rows).map(r => r.uniqueid), [first], order);
  }
});

test('the panel reads a short window and only the calls in it', async () => {
  const legs = randomLegs(3, 3000);
  const { api, db } = load(legs);
  await search(api, request({ skipCount: 'true' }));
  assert.match(db.sql[0], /ORDER BY calldate DESC LIMIT 100$/);
  assert.equal(db.sql[0].split(' UNION ALL ').length, 6, 'one ordered read per extension and column');
  assert.doesNotMatch(db.sql[0], /SELECT uniqueid,linkedid/, 'no correlated subquery in the window');
  assert.ok(db.sql.length <= 4, 'a few statements, not one per leg: ' + db.sql.length);
  assert.ok(db.sql.every(sql => /^SET STATEMENT max_statement_time=\d+ FOR /.test(sql)));
  assert.ok(!db.sql.some(sql => /COUNT\(\*\)/.test(sql)), 'no count when it is skipped');
});

test('without skipCount the count comes from one limited statement', async () => {
  const legs = randomLegs(5, 300);
  const { api, db } = load(legs);
  const res = await search(api, request());
  assert.equal(res.count, legs.filter(l => l.kept).length);
  assert.equal(db.sql.filter(sql => /COUNT\(\*\)/.test(sql)).length, 1);
  assert.equal(db.findAll, 0);
});

test('identical requests share the statements and get their own rows', async () => {
  const legs = randomLegs(11, 500);
  const { api, db } = load(legs, { manual: true });
  const results = [];
  for (let i = 0; i < 10; i++) {
    results.push(search(api, request({ skipCount: 'true' })));
  }
  const other = search(api, request({ skipCount: 'true', sort: 'time asc' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(db.pending.length, 2, 'one window per distinct search');
  while (db.pending.length > 0) {
    db.pending.shift().resolve();
    await new Promise(resolve => setImmediate(resolve));
  }
  const pages = await Promise.all(results);
  await other;
  const statements = db.sql.length;
  pages.forEach(page => assert.deepEqual(plain(page.rows).map(r => r.uniqueid), expected(legs, 'desc', 0, 15)));
  pages[0].rows[0].disposition = 'CHANGED';
  assert.notEqual(pages[1].rows[0].disposition, 'CHANGED');
  // once answered, the same search runs again
  const again = search(api, request({ skipCount: 'true' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(db.sql.length > statements);
  while (db.pending.length > 0) {
    db.pending.shift().resolve();
    await new Promise(resolve => setImmediate(resolve));
  }
  await again;
});

test('a statement stopped by its time limit fails every waiting request once', async () => {
  const error = Object.assign(new Error('Query execution was interrupted (max_statement_time exceeded)'), { errno: 1969 });
  const { api, db } = load(randomLegs(13, 200), { fail: /UNIX_TIMESTAMP/, error });
  const outcomes = await Promise.allSettled([1, 2, 3].map(() => search(api, request({ skipCount: 'true' }))));
  assert.equal(db.sql.length, 1);
  outcomes.forEach(o => {
    assert.equal(o.status, 'rejected');
    assert.match(String(o.reason), /max_statement_time/);
  });
});

test('other sorts, unpaginated and call page requests keep their path', async () => {
  for (const extra of [{ sort: 'duration desc' }, { limit: undefined, offset: undefined }]) {
    const { api, db } = load(randomLegs(17, 50));
    api.getHistoryCallInterval(request(extra), () => {});
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(db.findAll >= 1, JSON.stringify(extra));
    assert.equal(db.sql.length, 0);
  }
  const { api, db } = load(randomLegs(19, 50));
  api.getHistoryCallInterval(request({ groupByCall: 'true', expandLegs: 'true' }), () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(db.sql.length === 0 || !/^SET STATEMENT/.test(db.sql[0]));
});

const tick = () => new Promise(resolve => setImmediate(resolve));

// Tracks a request without awaiting it: state is "pending" until it is answered.
function track(promise) {
  const out = { state: 'pending', reason: null };
  promise.then(() => { out.state = 'fulfilled'; }, reason => { out.state = 'rejected'; out.reason = reason; });
  return out;
}

async function drain(db) {
  while (db.pending.length > 0) {
    db.pending.shift().resolve();
    await tick();
  }
}

// Old legs that pass the conditions on the other legs, then many recent ones
// that do not: the page needs several wider windows to fill.
function sparseLegs() {
  const legs = [];
  for (let i = 0; i < 2000; i++) {
    legs.push({ linkedid: 'L' + i, uniqueid: 'L' + i, time: 1000 + i, kept: i < 20, cnum: '0612345678', dst: '207' });
  }
  return legs;
}

test('a failed count stops the page read and keeps the search registered until it settles', async () => {
  const error = new Error('Query execution was interrupted (max_statement_time exceeded)');
  const { api, db } = load(sparseLegs(), { manual: true });
  const first = track(search(api, request()));
  await tick();
  assert.equal(db.pending.length, 2, 'the first window and the count');
  const count = db.pending.findIndex(p => /COUNT\(\*\)/.test(p.sql));
  db.pending.splice(count, 1)[0].reject(error);
  await tick();
  assert.equal(first.state, 'rejected', 'the caller is answered as soon as the count fails');
  assert.match(String(first.reason), /max_statement_time/);
  const started = db.sql.length;

  // the same search while the window read is still in flight: it gets the same error
  const joined = track(search(api, request()));
  await tick();
  assert.equal(db.sql.length, started, 'no copy of the search starts');
  assert.equal(joined.state, 'rejected');
  assert.match(String(joined.reason), /max_statement_time/);

  await drain(db);
  assert.equal(db.sql.length, started, 'no further statement after the failure');

  // once the statements in flight have settled, the search runs again
  const again = track(search(api, request()));
  await tick();
  assert.ok(db.sql.length > started);
  await drain(db);
  assert.equal(again.state, 'fulfilled');
});

test('a failed page read while the count runs is handled the same way', async () => {
  const error = new Error('Query execution was interrupted (max_statement_time exceeded)');
  const { api, db } = load(sparseLegs(), { manual: true });
  const first = track(search(api, request()));
  await tick();
  const window = db.pending.findIndex(p => /UNIX_TIMESTAMP/.test(p.sql));
  db.pending.splice(window, 1)[0].reject(error);
  await tick();
  assert.equal(first.state, 'rejected', 'answered without waiting for the count');
  const started = db.sql.length;

  const joined = track(search(api, request()));
  await tick();
  assert.equal(db.sql.length, started, 'no copy of the search while the count runs');
  assert.equal(joined.state, 'rejected');

  await drain(db);
  assert.equal(db.sql.length, started);
  const again = track(search(api, request()));
  await tick();
  assert.ok(db.sql.length > started, 'the search runs again once the count has settled');
  await drain(db);
  assert.equal(again.state, 'fulfilled');
});
