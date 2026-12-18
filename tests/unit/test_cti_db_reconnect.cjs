// Run with: node tests/unit/test_cti_db_reconnect.cjs
// The CTI server keeps the tables migrated to mysql2 (auth tokens, PIN,
// phonebook...) on one connection each. A connection that fails to open, or
// that a fatal error closes, must be opened again after a wait, so a database
// that answers late at startup does not leave the logins broken until the
// next restart.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname,
  '../../nethcti-server/root/usr/lib/node/nethcti-server/plugins/dbconn/dbconn_main.js');
const source = fs.readFileSync(file, 'utf8');

// A mysql2 connection driven by the test: open() and fail() answer the
// connect() call, emit() raises an 'error' event, ping answers with pingError.
function fakeMysql(created) {
  return {
    createConnection(options) {
      const handlers = {};
      const c = {
        options, destroyed: false, ended: false, pingError: null, pings: 0,
        connect(cb) { c.connectCb = cb; },
        on(ev, cb) { handlers[ev] = cb; },
        ping(cb) { c.pings++; cb(c.pingError); },
        destroy() { c.destroyed = true; },
        end() { c.ended = true; },
        query() {},
        execute() {},
        open() { c.connectCb(null); },
        fail(code) { c.connectCb({ code, fatal: true }); },
        emit(err) { handlers.error(err); }
      };
      created.push(c);
      return c;
    }
  };
}

// Timers driven by the test: run() fires the planned timeouts in order.
function fakeTimers() {
  const t = { timeouts: [], intervals: [], next: 1 };
  t.setTimeout = (fn, ms) => { const id = t.next++; t.timeouts.push({ id, fn, ms }); return id; };
  t.clearTimeout = id => { t.timeouts = t.timeouts.filter(x => x.id !== id); };
  t.setInterval = (fn, ms) => { t.intervals.push({ fn, ms }); return t.next++; };
  t.run = () => { const due = t.timeouts; t.timeouts = []; due.forEach(x => x.fn()); return due.map(x => x.ms); };
  t.tick = () => t.intervals.forEach(x => x.fn());
  return t;
}

function load(tables) {
  const created = [];
  const timers = fakeTimers();
  const log = { info() {}, warn() {}, error() {} };
  const stubs = {
    fs, path, pg: {}, async: {}, mssql: {}, events: require('node:events'),
    sequelize: function () { return { import() {}, close() {} }; },
    mysql2: fakeMysql(created)
  };
  const sandbox = {
    require: name => {
      if (!(name in stubs)) { throw new Error('unexpected require ' + name); }
      return stubs[name];
    },
    exports: {}, module: {}, console, JSON, Math, Object, Error,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: file });
  sandbox.logger = { log };
  sandbox.sequelize = { close() {} };
  tables.forEach(name => {
    sandbox.dbConfig[name] = {
      dbtype: 'mysql', dbhost: '127.0.0.1', dbport: '20040', dbuser: 'u', dbpassword: 'p', dbname: 'nethcti3'
    };
  });
  return { m: sandbox, created, timers };
}

test('a connection that fails to open is opened again', () => {
  const { m, created, timers } = load(['auth']);
  m.initConnections();
  assert.equal(created.length, 1);
  created[0].fail('ETIMEDOUT');
  assert.ok(created[0].destroyed, 'the failed connection is closed');
  assert.deepEqual(timers.run(), [1000], 'first new attempt after 1 s');
  assert.equal(created.length, 2);
  assert.equal(m.exports.dbConn.auth, created[1], 'the new connection is the one in use');
  created[1].open();
  assert.equal(m.mysqlRetryCount.auth, 0, 'the count starts again after a success');
});

test('the wait doubles at each failure and stops growing at 30 s', () => {
  const { m, created, timers } = load(['auth']);
  m.initConnections();
  const waits = [];
  for (let i = 0; i < 7; i++) {
    created[created.length - 1].fail('ETIMEDOUT');
    waits.push(...timers.run());
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  created[created.length - 1].open();
  created[created.length - 1].emit({ code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
  assert.deepEqual(timers.run(), [1000], 'a later failure starts from 1 s again');
});

test('a fatal error on an open connection reconnects once', () => {
  const { m, created, timers } = load(['auth']);
  m.initConnections();
  created[0].open();
  created[0].emit({ code: 'ECONNRESET', fatal: true });
  // the keep alive ping fails on the same closed connection
  created[0].pingError = new Error("Can't add new command when connection is in closed state");
  timers.tick();
  assert.equal(timers.timeouts.length, 1, 'one new attempt planned');
  timers.run();
  assert.equal(created.length, 2);
});

test('a non fatal error keeps the connection', () => {
  const { created, timers, m } = load(['auth']);
  m.initConnections();
  created[0].open();
  created[0].emit({ code: 'ER_DUP_ENTRY', fatal: false });
  assert.equal(timers.timeouts.length, 0);
  assert.equal(created[0].destroyed, false);
});

test('a failed ping reconnects a connection the server closed', () => {
  const { created, timers, m } = load(['auth', 'pin']);
  m.initConnections();
  created.forEach(c => c.open());
  created[0].pingError = new Error("Can't add new command when connection is in closed state");
  timers.tick();
  assert.equal(created[1].pings, 1, 'every connection is checked');
  timers.run();
  assert.equal(created.length, 3);
  assert.equal(m.exports.dbConn.auth, created[2]);
  assert.equal(m.exports.dbConn.pin, created[1], 'the other connection is kept');
});

test('a reset cancels the planned attempt', () => {
  const { created, timers, m } = load(['auth']);
  m.initConnections();
  created[0].fail('ETIMEDOUT');
  m.reset();
  assert.equal(timers.timeouts.length, 0, 'no attempt left after the reset');
  assert.equal(m.exports.dbConn.auth, undefined);
});

// The authentication component loads the saved tokens of the sessions opened
// before a restart. When the database does not answer, it must try again.
function loadAuth(answers) {
  const file = path.resolve(__dirname,
    '../../nethcti-server/root/usr/lib/node/nethcti-server/plugins/authentication/authentication.js');
  const timers = fakeTimers();
  const sandbox = {
    require: name => (name === 'netmask' ? { Netmask: function () {} } : require('node:' + name)),
    exports: {}, module: {}, console, JSON, Math, Object, Error, Map, Promise, process,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval, clearInterval() {}
  };
  vm.createContext(sandbox);
  // persistentTokens is a const of the module: expose it to the test
  vm.runInContext(fs.readFileSync(file, 'utf8') + '\nthis.persistentTokens = persistentTokens;\n',
    sandbox, { filename: file });
  sandbox.logger = { log: { info() {}, warn() {}, error() {} } };
  sandbox.compDbconn = {
    calls: 0,
    getAllTokens() {
      const answer = answers[this.calls++];
      return answer instanceof Error ? Promise.reject(answer.toString()) : Promise.resolve(answer);
    }
  };
  return { m: sandbox, timers };
}

test('the saved tokens are loaded again when the database answers late', async () => {
  const late = new Error('connect ETIMEDOUT');
  const { m, timers } = loadAuth([late, late, [{ user: 'alice', token: 'old-a' }, { user: 'bob', token: 'old-b' }]]);
  await m.exports.start();
  assert.equal(m.persistentTokens.size, 0);
  // bob logs in while the database is not answering
  m.persistentTokens.set('bob', { user: 'bob', token: 'new-b' });
  assert.deepEqual(timers.run(), [1000]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(timers.run(), [2000]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(m.persistentTokens.get('alice').token, 'old-a', 'the saved session works again');
  assert.equal(m.persistentTokens.get('bob').token, 'new-b', 'the newer login is kept');
  assert.equal(timers.timeouts.length, 0, 'no more attempts');
});

test('a reset stops the attempts to load the saved tokens', async () => {
  const { m, timers } = loadAuth([new Error('connect ETIMEDOUT')]);
  await m.exports.start();
  assert.equal(timers.timeouts.length, 1);
  m.reset(); // called by reload()
  assert.equal(timers.timeouts.length, 0);
});
