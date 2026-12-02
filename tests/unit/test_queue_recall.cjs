// Run with: node tests/unit/test_queue_recall.cjs
// getRecall of nethcti-server runs one database query per search: identical
// requests wait for it, also when it lasts longer than the client timeout.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname,
  '../../nethcti-server/root/usr/lib/node/nethcti-server/plugins/dbconn/plugins/dbconn_ast_proxy.js');
const source = fs.readFileSync(file, 'utf8');

function load() {
  const clock = { now: 1e12 };
  const FakeDate = class extends Date { static now() { return clock.now; } };
  const moment = () => ({ tz: () => ({ format: () => 'now', subtract: () => ({ format: () => 'start' }) }) });
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, console, JSON, Date: FakeDate,
    process: { env: { TIMEZONE: 'UTC' } },
    require: name => (name === 'moment-timezone' ? moment : {})
  });
  const db = { sql: [], callbacks: [] };
  module.exports.setLogger({ log: { info() {}, warn() {}, error() {} } });
  module.exports.setCompDbconnMain({
    dbConn: { queue_log: { query(sql, cb) { db.sql.push(sql); db.callbacks.push(cb); } } },
    incNumExecQueries() {}
  });
  return { api: module.exports.apiList, db, clock };
}

// results come from another vm realm: compare plain copies
const plain = value => JSON.parse(JSON.stringify(value));

const search = { hours: '12', queues: ['800'], agents: ['200'], nullCallPeriod: 5 };
const rows = [{ action: 'DONE', cid: '1' }, { action: 'TIMEOUT', cid: '2' }, { action: 'DONE', cid: '3' }];

test('identical searches share one query and get their own page', () => {
  const { api, db } = load();
  const got = {};
  api.getRecall({ ...search, type: 'all' }, (err, res) => { got.all = res; });
  api.getRecall({ ...search, type: 'lost' }, (err, res) => { got.lost = res; });
  api.getRecall({ ...search, type: 'done', offset: '1', limit: '1' }, (err, res) => { got.done = res; });
  api.getRecall({ ...search, queues: ['840'], type: 'all' }, (err, res) => { got.other = res; });
  assert.equal(db.sql.length, 2);
  db.callbacks.forEach(cb => cb(null, rows));
  assert.equal(got.all.count, 3);
  assert.deepEqual(plain(got.lost.rows), [rows[1]]);
  assert.deepEqual(plain(got.done), { count: 2, rows: [rows[2]] });
  assert.equal(got.other.count, 3);
});

test('a query blocked for 20 minutes is never submitted twice', () => {
  const { api, db, clock } = load();
  const errors = [];
  for (let i = 0; i < 3; i++) {
    api.getRecall({ ...search, type: 'all' }, err => errors.push(err && err.errno));
    clock.now += 10 * 60 * 1000;
  }
  assert.equal(db.sql.length, 1);
  assert.match(db.sql[0], /^\s*SET STATEMENT max_statement_time=\d+ FOR\s+SELECT/);
  db.callbacks[0](Object.assign(new Error('max_statement_time exceeded'), { errno: 1969 }));
  assert.deepEqual(errors, [1969, 1969, 1969]);
  api.getRecall({ ...search, type: 'all' }, () => {});
  assert.equal(db.sql.length, 2);
});
