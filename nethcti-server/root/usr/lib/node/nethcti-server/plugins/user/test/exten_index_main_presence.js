const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const controllerPath = path.resolve(__dirname, '../controller_user.js');
const source = fs.readFileSync(controllerPath, 'utf8');
const EXTEN_STATUS_ENUM = require('../../../packages/astproxy/lib/extension.js').EXTEN_STATUS_ENUM;

// "999" is an integer-like key: it is iterated before the other usernames
const usersJson = {
  alice: {
    name: 'Alice',
    endpoints: {
      mainextension: { '200': {} },
      extension: {
        '200': { type: 'physical' },
        '91200': { type: 'webrtc' },
        '92200': { type: 'mobile' }
      },
      cellphone: { '3330000000': {} }
    }
  },
  bob: {
    name: 'Bob',
    endpoints: {
      mainextension: { '201': {} },
      extension: {
        '201': { type: 'physical' },
        // also owned by carol: the first user wins
        '500': { type: 'physical' },
        '91201': { type: 'nethlink' }
      }
    }
  },
  carol: {
    name: 'Carol',
    endpoints: {
      mainextension: { '202': {} },
      extension: {
        '202': { type: 'physical' },
        '500': { type: 'physical' },
        // not valid type: never added
        '93202': { type: 'unknown' }
      }
    }
  },
  '999': {
    name: 'Numeric',
    endpoints: {
      mainextension: { '203': {} },
      extension: { '203': { type: 'physical' } }
    }
  },
  dave: {
    name: 'Dave',
    endpoints: {
      // main extension only, without extension endpoints
      mainextension: { '204': {} }
    }
  }
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cti-user-test-'));
const usersPath = path.join(tmpDir, 'users.json');
const robPath = path.join(tmpDir, 'rob.json');
fs.writeFileSync(usersPath, JSON.stringify(usersJson));
fs.writeFileSync(robPath, '{}');

// Loads the controller with a fake asterisk proxy and a recording logger
function createController() {
  const errors = [];
  const events = [];
  const extenStatus = {};
  const cf = {};
  const context = {
    exports: {},
    console: console,
    require: name => {
      if (name === 'async') {
        return {};
      }
      return require(name[0] === '.' ? path.resolve(path.dirname(controllerPath), name) : name);
    }
  };
  vm.runInNewContext(source, context, { filename: controllerPath });
  const ctrl = context.exports;
  ctrl.setLogger({
    log: {
      info: () => {},
      warn: () => {},
      error: (...args) => errors.push(args.join(' '))
    }
  });
  const known = {
    EXTEN_STATUS_ENUM: EXTEN_STATUS_ENUM,
    getExtenStatus: exten => extenStatus[exten],
    getExtenCfValue: exten => cf[exten],
    isExtenCf: exten => cf[exten] !== undefined,
    on: () => {}
  };
  ctrl.setCompAstProxy(new Proxy(known, {
    get: (target, prop) => (prop in target ? target[prop] : () => undefined)
  }));
  ctrl.on(ctrl.EVT_USER_MAIN_PRESENCE_CHANGED, evt => events.push(Object.assign({}, evt.mainPresence)));
  // the copy is an object of this realm, for deepStrictEqual
  return { ctrl, context, errors, events, extenStatus, cf };
}

// The previous implementation of getUserFromExten: scan of all the users
function oldScan(context, extenId) {
  for (const u in context.users) {
    const allext = context.getAllUserExtensions(u);
    for (let i = 0; i < allext.length; i++) {
      if (allext[i] === extenId) {
        return u;
      }
    }
  }
}

const probes = ['200', '91200', '92200', '201', '500', '91201', '202', '93202', '203', '204',
  '3330000000', '999', 'alice', '', 'unknown', '__proto__', 'constructor', 'toString',
  200, undefined, null, {}];

function assertSameAsScan(context, label) {
  for (const p of probes) {
    assert.strictEqual(context.getUserFromExten(p), oldScan(context, p),
      label + ': exten ' + String(p));
  }
}

const t = createController();
t.ctrl.config(usersPath, robPath);

// (a) index result equals the old scan
assertSameAsScan(t.context, 'after config');
assert.strictEqual(t.context.getUserFromExten('91200'), 'alice');
assert.strictEqual(t.context.getUserFromExten('500'), 'bob');
assert.strictEqual(t.context.getUserFromExten('203'), '999');
assert.strictEqual(t.context.getUserFromExten('204'), 'dave');
assert.strictEqual(t.context.getUserFromExten('93202'), undefined);
assert.strictEqual(t.context.getUserFromExten('3330000000'), undefined);
assert.strictEqual(t.context.getUserFromExten('nope'), undefined);

// adding endpoints at runtime invalidates the index
t.context.addEndpointsToUser('carol', 'extension', { '91202': { type: 'webrtc' } });
assert.strictEqual(t.context.getUserFromExten('91202'), 'carol');
t.context.addEndpointsToUser('dave', 'mainextension', { '205': {} });
assert.strictEqual(t.context.getUserFromExten('205'), 'dave');
assertSameAsScan(t.context, 'after addEndpointsToUser');

// the reset empties the index
t.context.reset();
assert.strictEqual(t.context.getUserFromExten('200'), undefined);
assertSameAsScan(t.context, 'after reset');

// the reload builds it again from the file, without the runtime endpoints
t.ctrl.reload();
assertSameAsScan(t.context, 'after reload');
assert.strictEqual(t.context.getUserFromExten('200'), 'alice');
assert.strictEqual(t.context.getUserFromExten('91202'), undefined);

// a changed file is seen after the reload
const changed = JSON.parse(JSON.stringify(usersJson));
delete changed.bob;
changed.carol.endpoints.extension['91202'] = { type: 'webrtc' };
fs.writeFileSync(usersPath, JSON.stringify(changed));
t.ctrl.reload();
assertSameAsScan(t.context, 'after reload with changed file');
assert.strictEqual(t.context.getUserFromExten('500'), 'carol');
assert.strictEqual(t.context.getUserFromExten('201'), undefined);
assert.strictEqual(t.context.getUserFromExten('91202'), 'carol');
fs.writeFileSync(usersPath, JSON.stringify(usersJson));
t.ctrl.reload();
assertSameAsScan(t.context, 'after reload with original file');

// (b) main presence event: emitted on change only
const p = createController();
p.extenStatus['200'] = EXTEN_STATUS_ENUM.ONLINE;
p.ctrl.config(usersPath, robPath);
// first emit for each user at startup
const startup = p.events.splice(0);
assert.deepStrictEqual(startup.find(e => e.username === 'alice'),
  { username: 'alice', status: 'online', to: undefined });

function update(exten) {
  p.ctrl.updateUserMainPresence(exten);
  return p.events.splice(0);
}

// repetition: nothing emitted, the main presence is still set
assert.strictEqual(update('200').length, 0);
assert.strictEqual(update('91200').length, 0);
assert.strictEqual(p.context.users.alice.getMainPresence(), 'online');

// change: emitted once
p.extenStatus['91200'] = EXTEN_STATUS_ENUM.BUSY;
let ev = update('91200');
assert.deepStrictEqual(ev, [{ username: 'alice', status: 'busy', to: undefined }]);
assert.strictEqual(update('200').length, 0);
assert.strictEqual(p.context.users.alice.getMainPresence(), 'busy');

// back to online: emitted
p.extenStatus['91200'] = EXTEN_STATUS_ENUM.ONLINE;
ev = update('200');
assert.deepStrictEqual(ev, [{ username: 'alice', status: 'online', to: undefined }]);

// other users are independent
p.extenStatus['201'] = EXTEN_STATUS_ENUM.RINGING;
ev = update('201');
assert.deepStrictEqual(ev, [{ username: 'bob', status: 'ringing', to: undefined }]);
assert.strictEqual(update('201').length, 0);

// call forward: the destination is part of the payload
p.context.users.alice.setPresence('callforward');
p.cf['200'] = '333';
ev = update('200');
assert.deepStrictEqual(ev, [{ username: 'alice', status: 'callforward', to: '333' }]);
assert.strictEqual(update('200').length, 0);
p.cf['200'] = '444';
ev = update('200');
assert.deepStrictEqual(ev, [{ username: 'alice', status: 'callforward', to: '444' }]);
p.context.users.alice.setPresence('online');
delete p.cf['200'];
ev = update('200');
assert.deepStrictEqual(ev, [{ username: 'alice', status: 'online', to: undefined }]);

// extension of no user: nothing emitted and no error logged
const errorsBefore = p.errors.length;
assert.strictEqual(update('7777').length, 0);
assert.strictEqual(p.errors.length, errorsBefore);

// reload without changes: nothing emitted, the last emitted ones are kept
p.ctrl.reload();
assert.strictEqual(p.events.splice(0).length, 0, 'no events on a reload without changes');
assert.strictEqual(update('200').length, 0);
assert.strictEqual(update('201').length, 0);

// reload after state changes that were never notified (e.g. the extensions initialized
// again on a new asterisk connection: a call hung up during the resync, a call started):
// the users whose main presence changed are emitted once at the end of the reload
p.extenStatus['201'] = EXTEN_STATUS_ENUM.ONLINE;
p.extenStatus['202'] = EXTEN_STATUS_ENUM.BUSY;
p.ctrl.reload();
ev = p.events.splice(0).sort((a, b) => (a.username < b.username ? -1 : 1));
assert.deepStrictEqual(ev, [
  { username: 'bob', status: 'online', to: undefined },
  { username: 'carol', status: 'busy', to: undefined }
]);
assert.strictEqual(update('201').length, 0);
assert.strictEqual(update('202').length, 0);
// a user removed by the reload is forgotten, and emitted again when it comes back
const noBob = JSON.parse(JSON.stringify(usersJson));
delete noBob.bob;
fs.writeFileSync(usersPath, JSON.stringify(noBob));
p.ctrl.reload();
assert.strictEqual(p.events.splice(0).length, 0);
assert.strictEqual(p.context.lastEmittedMainPresence.has('bob'), false);
fs.writeFileSync(usersPath, JSON.stringify(usersJson));
p.ctrl.reload();
assert.deepStrictEqual(p.events.splice(0), [{ username: 'bob', status: 'online', to: undefined }]);

// changes not yet reflected in the main presence (e.g. received at startup before the websocket
// component listens): the users that changed are emitted once, the others not
p.extenStatus['203'] = EXTEN_STATUS_ENUM.BUSY;
p.ctrl.updateAllUsersMainPresence();
assert.deepStrictEqual(p.events.splice(0), [{ username: '999', status: 'busy', to: undefined }]);
p.ctrl.updateAllUsersMainPresence();
assert.strictEqual(p.events.splice(0).length, 0);

assert.deepStrictEqual(t.errors, []);
assert.deepStrictEqual(p.errors, []);

fs.rmSync ? fs.rmSync(tmpDir, { recursive: true }) : fs.rmdirSync(tmpDir, { recursive: true });
console.log('exten index and main presence tests passed');
