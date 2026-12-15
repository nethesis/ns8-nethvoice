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

// A fake CDR: each leg is { linkedid, uniqueid, time, kept }. "kept" says
// whether the leg passes the conditions that look at the other legs (the window
// clause ignores them). The legs with the same uniqueid and linkedid are a group:
// one row, whose time is the one of its first kept leg.
function groupRows(legs, desc) {
  const groups = new Map();
  legs.filter(l => l.kept).forEach(l => {
    const key = l.uniqueid + '|' + l.linkedid;
    const row = groups.get(key);
    if (!row || l.time < row.time) {
      groups.set(key, { linkedid: l.linkedid, uniqueid: l.uniqueid, time: l.time, dstchannel: l.dstchannel });
    }
  });
  // the order of historyOrder: time, then the columns of the group
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.values()].sort((a, b) => {
    const r = cmp(a.time, b.time) || cmp(a.uniqueid, b.uniqueid) || cmp(a.linkedid, b.linkedid);
    return desc ? -r : r;
  });
}

// The connection pool of a Sequelize instance (connectionManager): "size"
// connections, the statements that find none wait in line for the next one
// given back. take() and give() hold connections for others.
function fakePool(size) {
  const pool = { inUse: new Set(), waiting: [], acquired: 0, given: 0, next: 1 };
  const hand = resolve => {
    const connection = { id: pool.next++ };
    pool.inUse.add(connection);
    pool.acquired++;
    resolve(connection);
  };
  pool.connectionManager = {
    getConnection() {
      return new Promise(resolve => (pool.inUse.size < size ? hand(resolve) : pool.waiting.push(resolve)));
    },
    releaseConnection(connection) {
      assert.ok(pool.inUse.delete(connection), 'a connection of the pool given back once');
      pool.given++;
      if (pool.waiting.length > 0) {
        hand(pool.waiting.shift());
      }
      return Promise.resolve();
    }
  };
  pool.take = () => pool.connectionManager.getConnection();
  pool.give = connection => pool.connectionManager.releaseConnection(connection);
  // a statement runs on a connection taken from the pool for it
  pool.check = opts => assert.ok(opts && opts.transaction && pool.inUse.has(opts.transaction.connection),
    'the statement runs on a connection of the pool');
  return pool;
}

// Timers that run only when the test says so (fire), at the fake time.
function fakeTimers(now) {
  const timers = new Map();
  let next = 1;
  return {
    timers,
    setTimeout(fn, ms) {
      timers.set(next, { at: now() + ms, fn });
      return next++;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    fire() {
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now()) {
          timers.delete(id);
          timer.fn();
        }
      }
    }
  };
}

function load(legs, options = {}) {
  const module = { exports: {} };
  const DateClass = options.Date || Date;
  const timers = fakeTimers(() => DateClass.now());
  vm.runInNewContext(source, { module, exports: module.exports, console, JSON, Promise, Object, Array, Number, Math, parseInt,
    Date: DateClass, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  const cdrPool = fakePool(options.poolSize || 5);
  const voicemailPool = fakePool(options.poolSize || 5);
  const db = { sql: [], findAll: 0, pending: [], groups: [], plain: [], linked: [], linkedPlain: [], voicemail: [],
    cdrPool, voicemailPool, timers };
  // the legs that reached a mailbox, and the messages the voicemail table holds;
  // legs: the VoiceMail legs of the cdr table, found by the linkedid of a row
  const voicemail = Object.assign({ uniqueids: [], messages: [], legs: [] }, options.voicemail);
  // the cdr columns of the model (sequelize_models/history_call.js): a SELECT
  // without a list of columns reads these, and linkedid and cnum are not among them
  const cdrColumns = ['calldate', 'clid', 'src', 'dst', 'dcontext', 'channel', 'dstchannel', 'lastapp',
    'lastdata', 'duration', 'billsec', 'disposition', 'amaflags', 'accountcode', 'uniqueid', 'userfield',
    'recordingfile'];
  // The VoiceMail legs of the linkedids of a lookup, with only the columns it reads.
  const linkedLegs = o => {
    const ids = o.where[o.where.length - 1];
    const columns = o.attributes || cdrColumns;
    return voicemail.legs.filter(l => ids.includes(l.linkedid))
      .map(l => Object.fromEntries(columns.filter(c => c in l).map(c => [c, l[c]])));
  };
  const answer = (sql, rows) => {
    db.sql.push(sql);
    if (options.manual) {
      return new Promise((resolve, reject) => db.pending.push({ sql, resolve: () => resolve(rows), reject }));
    }
    return options.fail && options.fail.test(sql) ? Promise.reject(options.error) : Promise.resolve(rows);
  };
  const conn = {
    connectionManager: cdrPool.connectionManager,
    query(sql, opts) {
      cdrPool.check(opts);
      const window = /^SET STATEMENT max_statement_time=\d+\.\d{3} FOR SELECT linkedid, UNIX_TIMESTAMP\(calldate\) AS time FROM \((.*)\) AS legs ORDER BY calldate (ASC|DESC) LIMIT (\d+)$/.exec(sql);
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
      const groups = /^SET STATEMENT max_statement_time=\d+\.\d{3} FOR GROUPS (.*)$/.exec(sql);
      if (groups && /VoiceMail/.test(JSON.parse(groups[1]).where[0])) {
        // the VoiceMail legs of the calls of the page (voicemail enrichment)
        db.linked.push(sql);
        return answer(sql, linkedLegs(JSON.parse(groups[1])));
      }
      if (groups) {
        const o = JSON.parse(groups[1]);
        db.groups.push(o);
        const ids = o.where[o.where.length - 1];
        const desc = /^time desc/i.test(o.order);
        assert.match(o.order, desc ? /^time desc, cdr\.uniqueid DESC, cdr\.linkedid DESC/ : /^time asc, cdr\.uniqueid ASC, cdr\.linkedid ASC/);
        const rows = groupRows(legs.filter(l => ids.includes(l.linkedid)), desc)
          .map(r => Object.assign(r, voicemail.uniqueids.includes(r.uniqueid) ?
            { lastapp: 'VoiceMail', lastdata: '207@default,u', dst: '207', src: '0612345678', duration: 20 } :
            { lastapp: 'Dial' }));
        return answer(sql, rows);
      }
      if (/^SET STATEMENT max_statement_time=\d+\.\d{3} FOR SELECT COUNT\(\*\) AS count FROM \(SELECT 1 FROM cdr WHERE .* GROUP BY uniqueid, linkedid, disposition\) AS history_rows$/.test(sql)) {
        return answer(sql, [{ count: legs.filter(l => l.kept).length }]);
      }
      throw new Error('unexpected statement: ' + sql);
    }
  };
  // the voicemail table, on its own connection
  const voicemailConn = {
    connectionManager: voicemailPool.connectionManager,
    query(sql, opts) {
      voicemailPool.check(opts);
      assert.match(sql, /^SET STATEMENT max_statement_time=\d+\.\d{3} FOR MESSAGES /);
      db.voicemail.push(sql);
      return answer(sql, voicemail.messages);
    }
  };
  const voicemailModel = {
    QueryInterface: { QueryGenerator: { selectQuery: (table, o) => 'MESSAGES ' + JSON.stringify(o) + ';' } },
    getTableName: () => 'voicemessages',
    tableAttributes: { id: {}, callerid: {}, origtime: {}, mailboxuser: {} },
    // the lookup without a time limit
    findAll(o) {
      db.voicemail.push('findAll ' + JSON.stringify(o));
      return answer('findAll ' + JSON.stringify(o), voicemail.messages);
    }
  };
  const model = {
    QueryInterface: { QueryGenerator: { selectQuery: (table, o) => 'GROUPS ' + JSON.stringify(o) + ';' } },
    getTableName: () => 'cdr',
    tableAttributes: Object.fromEntries(cdrColumns.map(c => [c, {}])),
    // the plain query (its rows are options.plainRows); the voicemail lookup of
    // the page rows is not counted
    findAll(o) {
      if (/VoiceMail/.test(o.where[0])) {
        db.linkedPlain.push(o);
        return Promise.resolve(linkedLegs(o));
      }
      db.findAll++;
      db.plain.push(o);
      return Promise.resolve((options.plainRows || []).map(r => Object.assign({}, r)));
    },
    count() { db.findAll++; return Promise.resolve([]); }
  };
  module.exports.setLogger(options.logger || { log: { info() {}, warn() {}, error() {} } });
  module.exports.setCompDbconnMain({
    JSON_KEYS: { HISTORY_CALL: 'history_call', AMPUSERS: 'ampusers', VOICEMAIL: 'voicemail' },
    Sequelize: { literal: v => ({ val: v }), QueryTypes: { SELECT: 'SELECT' } },
    dbConn: { history_call: conn, voicemail: voicemailConn, ampusers: { query: (sql, cb) => cb(null, []) } },
    models: { history_call: model, voicemail: voicemailModel },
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

// The rows the plain query returns: one per group, sorted, paginated.
function expected(legs, order, offset, limit) {
  return groupRows(legs, order === 'desc')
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
    // some channels have more than one leg (a transfer): they share a uniqueid
    const channels = 1 + rand(parts);
    for (let p = 0; p < parts; p++) {
      // legs of the same call are usually close, some come much later (rounds, transfers)
      const at = time + (rand(10) === 0 ? 200 + rand(400) : rand(30));
      // incoming, outgoing, or between two extensions of the user (found from both columns)
      const kind = rand(5);
      const own = ['207', '91207', '92207'][rand(3)];
      legs.push({
        linkedid, uniqueid: linkedid + '.' + (p % channels), time: at, kept: rand(4) !== 0,
        cnum: kind < 2 ? own : (kind === 4 ? '92207' : '0612345678'),
        dst: kind < 2 ? '0698765432' : own
      });
    }
    time += 1 + rand(60);
  }
  // equal times are kept: the order of their rows is the one of historyOrder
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
  assert.ok(db.sql.every(sql => /^SET STATEMENT max_statement_time=\d+\.\d{3} FOR /.test(sql)));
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
  // a statement is sent once it has its connection
  await tick();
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

test('a group is its first leg: the time of its first leg, wherever the boundary falls', async () => {
  // G has an early and a late leg (a transfer): its row has the early time.
  // In descending order the late leg is in the first window and the early one
  // is not: G must wait for a longer window instead of coming first with the
  // late time. In ascending order G is the first row.
  const legs = [
    { linkedid: 'G', uniqueid: 'G.0', time: 10, kept: true, cnum: '207', dst: '202' },
    { linkedid: 'H', uniqueid: 'H.0', time: 20, kept: true, cnum: '0612345678', dst: '207' },
    { linkedid: 'G', uniqueid: 'G.0', time: 5000, kept: true, cnum: '207', dst: '202' }
  ];
  for (let i = 0; i < 150; i++) {
    legs.push({ linkedid: 'F' + i, uniqueid: 'F' + i, time: 30 + i, kept: false, cnum: '0612345678', dst: '207' });
  }
  for (const [order, first, time] of [['desc', 'H.0', 20], ['asc', 'G.0', 10]]) {
    const { api, db } = load(legs);
    const res = await search(api, request({ sort: 'time ' + order, limit: '1', skipCount: 'true' }));
    assert.deepEqual(plain(res.rows).map(r => [r.uniqueid, r.time]), [[first, time]], order);
    if (order === 'desc') {
      // the first window had the late leg of G only: G was read and left out
      assert.ok(db.groups.length > 1, 'a longer window was read');
      assert.ok(db.groups[0].where[db.groups[0].where.length - 1].includes('G'));
    }
    const both = await search(load(legs).api, request({ sort: 'time ' + order, limit: '2', skipCount: 'true' }));
    assert.deepEqual(plain(both.rows).map(r => [r.uniqueid, r.time]),
      order === 'desc' ? [['H.0', 20], ['G.0', 10]] : [['G.0', 10], ['H.0', 20]], order);
  }
});

test('rows with the same time come in the order of the group columns', async () => {
  const legs = [];
  for (let i = 0; i < 40; i++) {
    legs.push({ linkedid: 'T' + (i % 7), uniqueid: 'T' + (i % 7) + '.' + i, time: 1000 + Math.floor(i / 10), kept: true, cnum: '0612345678', dst: '207' });
  }
  for (const order of ['desc', 'asc']) {
    for (const [offset, limit] of [[0, 5], [5, 10], [0, 40]]) {
      const { api } = load(legs);
      const res = await search(api, request({ sort: 'time ' + order, offset: String(offset), limit: String(limit), skipCount: 'true' }));
      assert.deepEqual(plain(res.rows).map(r => r.uniqueid), expected(legs, order, offset, limit), `${order} ${offset} ${limit}`);
    }
  }
});

test('the fast path and the plain query read the same columns, groups and order', async () => {
  for (const extra of [{}, { sort: 'time asc' }, { direction: 'in' }, { privacyStr: 'xxx', recording: true }, { expandLegs: 'true' }]) {
    const fast = load(randomLegs(23, 50));
    await search(fast.api, request(Object.assign({ skipCount: 'true' }, extra)));
    const slow = load(randomLegs(23, 50));
    await search(slow.api, request(Object.assign({ limit: undefined, offset: undefined }, extra)));
    const [g, p] = [fast.db.groups[0], slow.db.plain[0]];
    assert.deepEqual(plain(g.attributes), plain(p.attributes), JSON.stringify(extra));
    assert.deepEqual(plain(g.group), plain(p.group));
    assert.equal(g.order, p.order);
  }
});

// The column of every attribute, as the SQL of the query reads it.
function attributeSql(attributes) {
  const out = {};
  attributes.forEach(a => {
    if (typeof a === 'string') {
      out[a] = a;
    } else {
      out[a[1]] = typeof a[0] === 'string' ? a[0] : a[0].val;
    }
  });
  return out;
}

const FIRST = /^GROUP_CONCAT\(.* ORDER BY cdr\.calldate ASC, cdr\.sequence ASC, cdr\.dstchannel DESC LIMIT 1\)$/;

function assertFirstLegColumns(sql, extra) {
  assert.equal(sql.time, 'UNIX_TIMESTAMP(MIN(cdr.calldate))');
  assert.equal(sql.uniqueid, 'uniqueid');
  assert.equal(sql.linkedid, 'linkedid');
  assert.match(sql.duration, /^MAX\(duration\)$/);
  for (const column of ['channel', 'dstchannel', 'userfield', 'dcontext', 'lastapp', 'lastdata', 'recordingfile',
    'cnum', 'src', 'dst'].concat(extra)) {
    assert.match(sql[column], FIRST, column);
  }
  assert.match(sql.queue, /^NULLIF\(GROUP_CONCAT\(IFNULL\(.* ORDER BY cdr\.calldate ASC, cdr\.sequence ASC, cdr\.dstchannel DESC LIMIT 1\), ""\)$/);
}

test('every column that can differ between the legs of a group comes from the first one', async () => {
  const { api, db } = load([]);
  await search(api, request({ limit: undefined, offset: undefined, recording: true }));
  const sql = attributeSql(db.plain[0].attributes);
  assertFirstLegColumns(sql, ['disposition', 'direction', 'cnam', 'ccompany', 'dst_cnam', 'dst_ccompany', 'clid']);
  assert.match(db.plain[0].order, /^time desc, cdr\.uniqueid DESC, cdr\.linkedid DESC, cdr\.disposition DESC$/);

  const switchboard = load([]);
  await new Promise(resolve => switchboard.api.getHistorySwitchCallInterval({
    from: '20261010', to: '20261210', recording: true, trunks: ['trunk'], extens: ['207'], sort: 'time asc', expandLegs: 'true'
  }, resolve));
  const options = switchboard.db.plain[0];
  const switchSql = attributeSql(options.attributes);
  assertFirstLegColumns(switchSql, ['type', 'cnam', 'ccompany', 'dst_cnam', 'dst_ccompany', 'clid']);
  // the disposition is grouped: the same on every leg
  assert.equal(switchSql.disposition, 'disposition');
  assert.match(options.order, /^time asc, cdr\.uniqueid ASC, cdr\.linkedid ASC, cdr\.disposition ASC, cdr\.dstchannel ASC$/);
});

test('the statements of a request share one deadline', async () => {
  const clock = { now: 1000000 };
  class FakeDate extends Date {
    static now() { return clock.now; }
  }
  const { api, db } = load(sparseLegs(), { manual: true, Date: FakeDate });
  const page = track(search(api, request({ skipCount: 'true' })));
  await tick();
  const limits = [];
  for (let step = 0; step < 20 && db.pending.length > 0; step++) {
    // each statement takes 4.5 seconds
    const next = db.pending.shift();
    limits.push(Number(/max_statement_time=([\d.]+) FOR/.exec(next.sql)[1]));
    clock.now += 4500;
    next.resolve();
    await tick();
  }
  // windows of 100, 400 and 1600 legs, each followed by its groups: the next
  // window would start after the 25 seconds of the request
  assert.deepEqual(limits, [25, 20.5, 16, 11.5, 7, 2.5]);
  assert.equal(page.state, 'rejected');
  assert.match(String(page.reason), /max_statement_time exceeded/);
  assert.equal(db.pending.length, 0, 'no statement after the deadline');

  // a statement never runs without a limit: less than a millisecond left fails
  const late = load(sparseLegs(), { manual: true, Date: FakeDate });
  const count = track(search(late.api, request()));
  await tick();
  assert.equal(late.db.pending.length, 2);
  clock.now += 24999.5;
  const window = late.db.pending.findIndex(p => /UNIX_TIMESTAMP/.test(p.sql));
  late.db.pending.splice(window, 1)[0].resolve();
  await tick();
  await tick();
  assert.equal(count.state, 'rejected');
  assert.ok(late.db.sql.every(sql => !/max_statement_time=0\.000 /.test(sql)));
  await drain(late.db);
});

test('a caller that throws on its answer does not keep the others from theirs', async () => {
  const errors = [];
  for (const failing of [false, true]) {
    const error = new Error('Query execution was interrupted (max_statement_time exceeded)');
    const logger = { log: { info() {}, warn() {}, error: (...args) => errors.push(args.join(' ')) } };
    const { api, db } = load(randomLegs(29, 300), { manual: true, logger });
    const answers = [];
    // with the count, which stays in flight after the page read fails
    const data = () => request();
    api.getHistoryCallInterval(data(), (err, res) => { answers.push(['first', err, res]); throw new Error('broken caller'); });
    api.getHistoryCallInterval(data(), (err, res) => { answers.push(['second', err, res]); throw new Error('broken caller'); });
    api.getHistoryCallInterval(data(), (err, res) => answers.push(['third', err, res]));
    await tick();
    if (failing) {
      const window = db.pending.findIndex(p => /UNIX_TIMESTAMP/.test(p.sql));
      db.pending.splice(window, 1)[0].reject(error);
      await tick();
      // an identical request that joins the failed search while it settles
      api.getHistoryCallInterval(data(), (err) => { answers.push(['late', err]); throw new Error('broken caller'); });
      await tick();
      await tick();
    } else {
      await drain(db);
    }
    await drain(db);
    const names = answers.map(a => a[0]);
    assert.deepEqual(names, failing ? ['first', 'second', 'third', 'late'] : ['first', 'second', 'third'], String(failing));
    answers.forEach(a => {
      if (failing) {
        assert.match(String(a[1]), /max_statement_time/, JSON.stringify(a));
      } else {
        assert.equal(a[1], null);
        assert.equal(a[2].rows.length, 15);
      }
    });
  }
  assert.equal(errors.filter(m => /caller of the last legs search failed.*broken caller/s.test(m)).length, 5);
});

// A few calls with real uniqueids (the time of the call is in them), all in
// one window. The voicemail enrichment of the page looks them up.
function voicemailLegs() {
  const legs = [];
  for (let i = 0; i < 20; i++) {
    const id = String(1796000000 + i * 60) + '.' + i;
    legs.push({ linkedid: id, uniqueid: id, time: 1796000000 + i * 60, kept: true, cnum: '0612345678', dst: '207' });
  }
  return legs;
}

test('the voicemail lookups of a page share the deadline of the request', async () => {
  const clock = { now: 1000000 };
  class FakeDate extends Date {
    static now() { return clock.now; }
  }
  const timeout = new Error('Query execution was interrupted (max_statement_time exceeded)');
  // the second most recent call reached the mailbox of the user, who has a message
  const reached = voicemailLegs()[18].uniqueid;
  const voicemail = {
    uniqueids: [reached],
    messages: [{ id: 7, callerid: '0612345678', origtime: String(Number(reached.split('.')[0]) + 20), mailboxuser: '207' }]
  };
  const answered = async (promise, state) => {
    await tick();
    await tick();
    assert.equal(state.state, 'fulfilled', 'answered by the deadline');
    const res = plain(await promise);
    assert.deepEqual(res.rows.map(r => r.uniqueid), expected(voicemailLegs(), 'desc', 0, 15));
    return res.rows.find(r => r.uniqueid === reached);
  };

  // with time left, the lookups run with it as their limit and find the message
  {
    const { api, db } = load(voicemailLegs(), { manual: true, Date: FakeDate, voicemail });
    const promise = search(api, request({ skipCount: 'true' }));
    const state = track(promise);
    await drain(db);
    const row = await answered(promise, state);
    assert.equal(row.reached_voicemail, true);
    assert.equal(row.has_voicemail_message, true);
    assert.equal(row.voicemail_message_id, '7');
    assert.equal(db.linked.length, 1, 'the VoiceMail legs of the page, with a time limit');
    assert.ok(db.voicemail.length > 0);
    assert.ok(db.voicemail.every(sql => /^SET STATEMENT max_statement_time=25\.000 FOR /.test(sql)), db.voicemail.join('\n'));
  }

  // the page is read 24.9 seconds after the request: the lookups get the 0.1
  // seconds left, the database stops them at the deadline, none starts after
  // it, and the page is answered then, without its voicemail message
  {
    const { api, db } = load(voicemailLegs(), { manual: true, Date: FakeDate, voicemail });
    const start = clock.now;
    const promise = search(api, request({ skipCount: 'true' }));
    const state = track(promise);
    await tick();
    clock.now += 12000;
    db.pending.shift().resolve();
    await tick();
    clock.now += 12900;
    db.pending.shift().resolve();
    await tick();
    await tick();
    assert.ok(db.pending.length > 0, 'a lookup is running');
    db.pending.forEach(p => assert.match(p.sql, /^SET STATEMENT max_statement_time=0\.100 FOR /));
    clock.now += 100;
    while (db.pending.length > 0) {
      db.pending.shift().reject(timeout);
      await tick();
    }
    const row = await answered(promise, state);
    assert.ok(clock.now - start <= 25000);
    assert.equal(db.pending.length, 0, 'no statement after the deadline');
    assert.ok(db.voicemail.every(sql => /^SET STATEMENT max_statement_time=0\.100 FOR /.test(sql)), db.voicemail.join('\n'));
    // the leg itself says that the call reached the mailbox
    assert.equal(row.reached_voicemail, true);
    assert.equal(row.normalized_disposition, 'NO ANSWER');
    assert.equal(row.has_voicemail_message, false);
  }

  // no time left once the page is read: no lookup at all
  {
    const { api, db } = load(voicemailLegs(), { manual: true, Date: FakeDate, voicemail });
    const promise = search(api, request({ skipCount: 'true' }));
    const state = track(promise);
    await tick();
    clock.now += 12000;
    db.pending.shift().resolve();
    await tick();
    clock.now += 13000;
    db.pending.shift().resolve();
    const row = await answered(promise, state);
    assert.equal(db.linked.length + db.voicemail.length, 0, 'no statement after the deadline');
    assert.equal(row.reached_voicemail, true);
    assert.equal(row.has_voicemail_message, false);
  }
});

// The calls of voicemailLegs whose VoiceMail leg is not the row of the page:
// the row is the leg of the channel before it reached the mailbox (a ring, an
// announcement), with the same linkedid and uniqueid.
function linkedVoicemail() {
  const legs = voicemailLegs();
  const leg = (row, extra) => Object.assign({
    linkedid: row.linkedid, uniqueid: row.uniqueid, calldate: row.time, lastapp: 'VoiceMail',
    lastdata: '207@default,u', dst: '207', src: '0612345678', cnum: '0612345678',
    clid: '"Caller" <0612345678>', duration: 20, disposition: 'ANSWERED'
  }, extra);
  const anchor = row => Number(row.linkedid.split('.')[0]);
  return {
    // the mailbox of the user, with a message
    reached: legs[18].uniqueid,
    // the mailbox of someone else: reached, its message is not looked up
    other: legs[12].uniqueid,
    // a VoiceMail leg of another channel of the call: not the one of the row
    otherChannel: legs[16].uniqueid,
    voicemail: {
      uniqueids: [],
      legs: [
        leg(legs[18]),
        leg(legs[12], { lastdata: '208@default,u', dst: '208' }),
        leg(legs[16], { uniqueid: legs[16].uniqueid + '1' }),
        // a call that is not in the page
        leg(legs[0])
      ],
      messages: [{ id: 7, callerid: '0612345678', origtime: String(anchor(legs[18]) + 20), mailboxuser: '207' }]
    }
  };
}

function assertLinkedVoicemail(rows, fixture) {
  const byId = Object.fromEntries(rows.map(r => [r.uniqueid, r]));
  assert.equal(byId[fixture.reached].reached_voicemail, true);
  assert.equal(byId[fixture.reached].normalized_disposition, 'NO ANSWER');
  assert.equal(byId[fixture.reached].has_voicemail_message, true);
  assert.equal(byId[fixture.reached].voicemail_message_id, '7');
  assert.equal(byId[fixture.other].reached_voicemail, true);
  assert.equal(byId[fixture.other].normalized_disposition, 'NO ANSWER');
  assert.equal(byId[fixture.other].has_voicemail_message, false);
  rows.filter(r => r.uniqueid !== fixture.reached && r.uniqueid !== fixture.other).forEach(r => {
    assert.equal(r.reached_voicemail, false, r.uniqueid);
    assert.equal(r.has_voicemail_message, false, r.uniqueid);
    assert.equal(r.voicemail_message_id, '', r.uniqueid);
    assert.notEqual(r.normalized_disposition, 'NO ANSWER', r.uniqueid);
  });
  assert.ok(byId[fixture.otherChannel], 'the call with a VoiceMail leg on another channel is in the page');
}

test('a VoiceMail leg of the channel of a row is found by its linkedid on the fast path', async () => {
  const fixture = linkedVoicemail();
  const { api, db } = load(voicemailLegs(), { voicemail: fixture.voicemail });
  const res = plain(await search(api, request({ skipCount: 'true' })));
  assert.deepEqual(res.rows.map(r => r.uniqueid), expected(voicemailLegs(), 'desc', 0, 15));
  assert.equal(db.linked.length, 1, 'one lookup of the VoiceMail legs of the page, with a time limit');
  assert.match(db.linked[0], /^SET STATEMENT max_statement_time=\d+\.\d{3} FOR GROUPS /);
  assert.ok(db.voicemail.length > 0);
  assert.ok(db.voicemail.every(sql => /^SET STATEMENT max_statement_time=/.test(sql)), db.voicemail.join('\n'));
  assertLinkedVoicemail(res.rows, fixture);
});

test('a VoiceMail leg of the channel of a row is found by its linkedid on the plain path', async () => {
  const fixture = linkedVoicemail();
  const plainRows = expected(voicemailLegs(), 'desc', 0, 15).map(uniqueid => ({
    linkedid: uniqueid, uniqueid, lastapp: 'Dial', disposition: 'ANSWERED', cnum: '0612345678', dst: '207'
  }));
  const { api, db } = load(voicemailLegs(), { voicemail: fixture.voicemail, plainRows });
  const res = plain(await search(api, request({ sort: 'duration desc' })));
  assert.equal(db.linked.length, 0);
  assert.equal(db.linkedPlain.length, 1, 'one lookup of the VoiceMail legs of the page');
  assert.ok(db.voicemail.length > 0);
  assert.ok(db.voicemail.every(sql => /^findAll /.test(sql)));
  assertLinkedVoicemail(res.rows, fixture);
});

test('the lookup of the VoiceMail legs reads the same columns on both paths', async () => {
  const fixture = linkedVoicemail();
  const fast = load(voicemailLegs(), { voicemail: fixture.voicemail });
  await search(fast.api, request({ skipCount: 'true' }));
  const plainRows = [{ linkedid: fixture.reached, uniqueid: fixture.reached, lastapp: 'Dial' }];
  const slow = load(voicemailLegs(), { voicemail: fixture.voicemail, plainRows });
  await search(slow.api, request({ sort: 'duration desc' }));
  const fastOptions = JSON.parse(/ FOR GROUPS (.*)$/.exec(fast.db.linked[0])[1]);
  const plainOptions = plain(slow.db.linkedPlain[0]);
  assert.deepEqual(fastOptions.attributes, plainOptions.attributes);
  assert.equal(fastOptions.order, plainOptions.order);
  assert.ok(plainOptions.attributes.includes('linkedid'), 'the key of a leg is its linkedid and uniqueid');
});

test('the other callers of the voicemail enrichment keep their lookups', async () => {
  const reached = voicemailLegs()[18].uniqueid;
  const voicemail = {
    uniqueids: [reached],
    messages: [{ id: 7, callerid: '0612345678', origtime: String(Number(reached.split('.')[0]) + 20), mailboxuser: '207' }]
  };
  // the plain query (a sort without a fast path): no time limit on the lookups
  const { api, db } = load(voicemailLegs(), { voicemail });
  await search(api, request({ sort: 'duration desc' }));
  assert.equal(db.linked.length, 0);
  assert.ok(db.voicemail.every(sql => /^findAll /.test(sql)));
});

// A fake clock for the tests on the pool: Date.now() and the timers of the module.
function fakeClock() {
  const clock = { now: 1000000 };
  clock.Date = class extends Date {
    static now() { return clock.now; }
  };
  return clock;
}

test('a statement still waiting for a connection at the deadline is never sent', async () => {
  const clock = fakeClock();
  const { api, db } = load(sparseLegs(), { manual: true, Date: clock.Date, poolSize: 1 });
  // another request holds the only connection of the pool
  const held = await db.cdrPool.take();
  const start = clock.now;
  const page = track(search(api, request({ skipCount: 'true' })));
  await tick();
  assert.equal(db.sql.length, 0, 'the window waits for a connection');
  assert.equal(db.cdrPool.waiting.length, 1);
  clock.now = start + 24999;
  db.timers.fire();
  await tick();
  assert.equal(page.state, 'pending');
  // the deadline: the caller gets the error of a statement stopped by the limit
  clock.now = start + 25000;
  db.timers.fire();
  await tick();
  assert.equal(page.state, 'rejected');
  assert.match(String(page.reason), /max_statement_time exceeded/);
  // the window still waits: an identical request gets the same error, no copy
  const same = track(search(api, request({ skipCount: 'true' })));
  await tick();
  assert.equal(same.state, 'rejected');
  assert.equal(db.cdrPool.waiting.length, 1);
  // its connection comes at 32 seconds and goes back without the statement
  clock.now = start + 32000;
  await db.cdrPool.give(held);
  await tick();
  assert.equal(db.sql.length, 0, 'nothing sent after the deadline');
  assert.equal(db.cdrPool.inUse.size, 0, 'the connection is back in the pool');
  assert.equal(db.cdrPool.waiting.length, 0);
  assert.equal(db.timers.timers.size, 0, 'no timer left');
  // the search has settled: the same request runs again
  const again = search(api, request({ skipCount: 'true' }));
  await drain(db);
  assert.equal(plain(await again).rows.length, 15);
  assert.equal(db.cdrPool.inUse.size, 0);
  assert.equal(db.timers.timers.size, 0);
});

test('a statement that gets its connection in time has the time left then', async () => {
  const clock = fakeClock();
  const { api, db } = load(sparseLegs(), { manual: true, Date: clock.Date, poolSize: 1 });
  const held = await db.cdrPool.take();
  const start = clock.now;
  const page = search(api, request({ skipCount: 'true' }));
  await tick();
  clock.now = start + 10000;
  db.timers.fire();
  await db.cdrPool.give(held);
  await tick();
  assert.equal(db.pending.length, 1);
  assert.match(db.pending[0].sql, /^SET STATEMENT max_statement_time=15\.000 FOR SELECT linkedid/);
  await drain(db);
  assert.equal(plain(await page).rows.length, 15);
  assert.equal(db.cdrPool.inUse.size, 0);
  assert.equal(db.cdrPool.given, db.cdrPool.acquired);
  assert.equal(db.timers.timers.size, 0);
});

test('a failed statement gives its connection back', async () => {
  const error = new Error('Lost connection to server during query');
  const { api, db } = load(randomLegs(5, 300), { fail: /COUNT/, error });
  await assert.rejects(search(api, request()), /Lost connection/);
  await tick();
  assert.equal(db.cdrPool.inUse.size, 0);
  assert.equal(db.cdrPool.given, db.cdrPool.acquired);
  assert.equal(db.timers.timers.size, 0);
});

test('a voicemail lookup waiting for a connection does not hold the page', async () => {
  const clock = fakeClock();
  const reached = voicemailLegs()[18].uniqueid;
  const voicemail = {
    uniqueids: [reached],
    messages: [{ id: 7, callerid: '0612345678', origtime: String(Number(reached.split('.')[0]) + 20), mailboxuser: '207' }]
  };
  const { api, db } = load(voicemailLegs(), { manual: true, Date: clock.Date, voicemail, poolSize: 1 });
  // the voicemail table is busy
  const held = await db.voicemailPool.take();
  const start = clock.now;
  const promise = search(api, request({ skipCount: 'true' }));
  const page = track(promise);
  await tick();
  clock.now = start + 12000;
  db.pending.shift().resolve();
  await tick();
  clock.now = start + 24900;
  db.pending.shift().resolve();
  await tick();
  // the VoiceMail legs of the page
  assert.equal(db.linked.length, 1);
  db.pending.shift().resolve();
  await tick();
  assert.equal(db.voicemailPool.waiting.length, 1, 'the lookup of the message waits for a connection');
  assert.equal(page.state, 'pending');
  clock.now = start + 25000;
  db.timers.fire();
  await tick();
  await tick();
  assert.equal(page.state, 'fulfilled', 'answered at the deadline');
  const row = plain(await promise).rows.find(r => r.uniqueid === reached);
  assert.equal(row.reached_voicemail, true);
  assert.equal(row.has_voicemail_message, false);
  // the connection comes later and goes back without the lookup
  clock.now = start + 32000;
  await db.voicemailPool.give(held);
  await tick();
  assert.equal(db.voicemail.length, 0, 'no lookup sent after the deadline');
  assert.equal(db.voicemailPool.inUse.size, 0);
  assert.equal(db.cdrPool.inUse.size, 0);
  assert.equal(db.timers.timers.size, 0);
});
