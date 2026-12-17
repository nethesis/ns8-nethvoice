const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const logicPath = path.resolve(__dirname, '../lib/proxy_logic_13/proxy_logic_13.js');
const source = fs.readFileSync(logicPath, 'utf8');
const Extension = require('../lib/extension.js').Extension;

// Loads the proxy logic with a fake clock, fake timers and a fake asterisk.
function createProxy() {
  let clock = 1000000;
  let nextTimer = 1;
  const timers = new Map();
  const pending = [];
  const commands = [];
  const events = [];
  const errors = [];
  const warnings = [];

  class FakeDate extends Date {
    static now() {
      return clock;
    }
  }
  const context = {
    exports: {},
    Date: FakeDate,
    require: name => require(name[0] === '.' ? path.resolve(path.dirname(logicPath), name) : name),
    setTimeout: (callback, delay, ...args) => {
      const id = nextTimer++;
      timers.set(id, { at: clock + delay, callback: () => callback(...args) });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    setInterval: () => nextTimer++,
    clearInterval: () => {}
  };
  vm.runInNewContext(source, context, { filename: logicPath });
  const logic = context.exports;
  logic.setLogger({
    info: () => {},
    warn: (...args) => warnings.push(args.join(' ')),
    error: (...args) => errors.push(args)
  });
  const listeners = {};
  logic.visit({
    doCmd: (args, callback) => {
      commands.push(args.command);
      pending.push({ args, callback });
    },
    emit: (name, data) => {
      events.push({ name, data });
      (listeners[name] || []).forEach(listener => listener(data));
    },
    on: (name, listener) => {
      listeners[name] = (listeners[name] || []).concat(listener);
    }
  });

  function advance(ms) {
    const end = clock + ms;
    for (;;) {
      let next;
      for (const [id, timer] of timers) {
        if (timer.at <= end && (!next || timer.at < next.timer.at)) {
          next = { id, timer };
        }
      }
      if (!next) {
        break;
      }
      timers.delete(next.id);
      clock = Math.max(clock, next.timer.at);
      next.timer.callback();
    }
    clock = end;
  }

  // answers the pending listChannels requests with the given channels
  function answerChannels(channels) {
    const requests = pending.filter(p => p.args.command === 'listChannels');
    pending.splice(0, pending.length, ...pending.filter(p => p.args.command !== 'listChannels'));
    requests.forEach(p => p.callback(null, JSON.parse(JSON.stringify(channels))));
    return requests.length;
  }

  function addExten(id) {
    context.extensions[id] = new Extension(id, 'pjsip');
  }

  return {
    logic, context, commands, events, errors, warnings, pending, advance, answerChannels, addExten,
    count: command => commands.filter(value => value === command).length,
    changed: () => events.filter(e => e.name === 'extenChanged').map(e => e.data.getExten())
  };
}

function channel(name, exten, opts) {
  return Object.assign({
    status: 'up',
    channel: name,
    uniqueid: name + '.1',
    callerNum: exten,
    callerName: 'Name ' + exten,
    bridgedNum: '',
    bridgedName: '',
    inConference: false,
    channelExten: exten,
    linkedid: 'call1',
    bridgeid: 'bridge1'
  }, opts || {});
}

const callChannels = {
  'PJSIP/201-00000001': channel('PJSIP/201-00000001', '201', { uniqueid: 'call1' }),
  'PJSIP/202-00000002': channel('PJSIP/202-00000002', '202')
};

// The events of one call share one channel list and emit once per extension.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.addExten('202');
  proxy.logic.evtConversationDialing({
    chSource: 'PJSIP/201-00000001', chDest: 'PJSIP/202-00000002', callerNum: '201',
    callerName: 'Name 201', chSourceExten: '201', chDestExten: '202'
  });
  proxy.logic.evtExtenStatusChanged('201', 'busy');
  proxy.logic.evtDeviceStatusChanged('202');
  proxy.logic.evtConversationConnected('201', '202', 'call1', 'call1');
  // events emitted synchronously as before
  assert.deepStrictEqual(proxy.events.map(e => e.name), ['extenDialing', 'extenConnected']);
  assert.strictEqual(proxy.count('listChannels'), 0);
  proxy.advance(99);
  assert.strictEqual(proxy.count('listChannels'), 0);
  proxy.advance(1);
  assert.strictEqual(proxy.count('listChannels'), 1);
  assert.strictEqual(proxy.answerChannels(callChannels), 1);
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  assert.strictEqual(proxy.context.extensions['202'].conversationCount(), 1);
  assert.strictEqual(proxy.context.extensions['201'].getAllConversations()[Object.keys(proxy.context.extensions['201'].getAllConversations())[0]].isConnected(), true);
  proxy.advance(10000);
  assert.strictEqual(proxy.count('listChannels'), 1);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: events of one call share one channel list');

// A continuous stream of events never delays the update more than 300 msec.
{
  const proxy = createProxy();
  proxy.addExten('201');
  for (let i = 0; i < 10; i++) {
    proxy.logic.evtDeviceStatusChanged('201');
    proxy.advance(50);
    if (proxy.count('listChannels') > 0) {
      assert.ok((i + 1) * 50 <= 300, 'update delayed by ' + (i + 1) * 50 + ' msec');
      break;
    }
  }
  assert.strictEqual(proxy.count('listChannels'), 1);
}
console.log('PASS: updates are delayed 300 msec at most');

// Only one request at a time: the events received meanwhile wait for the response.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.addExten('202');
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.logic.evtDeviceStatusChanged('202');
  proxy.advance(1000);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201']);
  proxy.advance(0);
  assert.strictEqual(proxy.count('listChannels'), 2);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201', '202']);
}
console.log('PASS: one channel list request at a time');

// A lost response is requested again after a while.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  proxy.pending.length = 0; // response lost, e.g. on asterisk reconnection
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(4000);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.advance(1000);
  assert.strictEqual(proxy.count('listChannels'), 2);
  assert.strictEqual(proxy.warnings.filter(w => w.includes('no channel list received')).length, 1);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201']);
}
console.log('PASS: lost channel list requests are sent again');

// The hangup event is still emitted at once and the conversations are removed later.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.logic.evtConversationConnected('201', '202', 'call1', 'call1');
  proxy.advance(100);
  proxy.answerChannels(callChannels);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  proxy.events.length = 0;
  proxy.logic.evtHangupConversation({ channel: 'PJSIP/201-00000001', channelExten: '201', cause: '16' });
  assert.deepStrictEqual(proxy.events.map(e => e.name), ['extenHangup']);
  proxy.advance(100);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201']);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
}
console.log('PASS: hangup emitted at once, conversations removed by the next update');

// A spy start keeps its connected conversation even if an earlier event is pending.
{
  const proxy = createProxy();
  proxy.addExten('201');
  const spyChannels = {
    'PJSIP/201-00000003': channel('PJSIP/201-00000003', '201', { status: 'ring', bridgeid: '', linkedid: 'spy1' })
  };
  proxy.logic.evtExtenStatusChanged('201', 'busy');
  proxy.logic.evtSpyStartConversation({ spierId: '201', spierChannel: 'PJSIP/201-00000003' });
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.answerChannels(spyChannels);
  const convs = proxy.context.extensions['201'].getAllConversations();
  assert.strictEqual(Object.keys(convs).length, 1);
  assert.strictEqual(convs[Object.keys(convs)[0]].isConnected(), true);
  assert.deepStrictEqual(proxy.changed(), ['201']);
}
console.log('PASS: spy conversations stay connected');

// The connected spy is the spy channel only: when the spy request is lost and sent again,
// another call of the spier that starts meanwhile is not connected, and the spy channel is
// forgotten after it ends.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.logic.evtSpyStartConversation({ spierId: '201', spierChannel: 'PJSIP/201-00000003' });
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.pending.length = 0; // response lost
  // the spy ends and a new call rings on the same extension before the request is sent again
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(5000);
  assert.strictEqual(proxy.count('listChannels'), 2);
  const ringing = {
    'PJSIP/201-00000004': channel('PJSIP/201-00000004', '201', { status: 'ring', bridgeid: '', linkedid: 'call2' })
  };
  proxy.answerChannels(ringing);
  let convs = proxy.context.extensions['201'].getAllConversations();
  assert.strictEqual(Object.keys(convs).length, 1);
  assert.strictEqual(convs[Object.keys(convs)[0]].isConnected(), false);
  assert.deepStrictEqual(Object.keys(proxy.context.spyChannels), []);
  // the same spy channel name is not connected afterwards (all extensions update too)
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  proxy.answerChannels({
    'PJSIP/201-00000003': channel('PJSIP/201-00000003', '201', { status: 'ring', bridgeid: '', linkedid: 'spy1' })
  });
  convs = proxy.context.extensions['201'].getAllConversations();
  assert.strictEqual(convs[Object.keys(convs)[0]].isConnected(), false);
  // a response to a request sent before the spy start does not forget the spy channel
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  proxy.logic.evtSpyStartConversation({ spierId: '201', spierChannel: 'PJSIP/201-00000005' });
  proxy.answerChannels({});
  assert.deepStrictEqual(Object.keys(proxy.context.spyChannels), ['PJSIP/201-00000005']);
  proxy.advance(100);
  proxy.answerChannels({
    'PJSIP/201-00000005': channel('PJSIP/201-00000005', '201', { status: 'ring', bridgeid: '', linkedid: 'spy2' })
  });
  convs = proxy.context.extensions['201'].getAllConversations();
  assert.strictEqual(convs[Object.keys(convs)[0]].isConnected(), true);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: the connected spy is limited to the spy channel');

// All the conversations: one event for each extension, not for each channel.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.addExten('202');
  const channels = Object.assign({}, callChannels, {
    'PJSIP/201-00000005': channel('PJSIP/201-00000005', '201', { linkedid: 'call2', bridgeid: 'bridge2', uniqueid: 'call2' }),
    'PJSIP/203-00000006': channel('PJSIP/203-00000006', '203', { linkedid: 'call2', bridgeid: 'bridge2' })
  });
  proxy.logic.evtRename();
  proxy.logic.evtExtenStatusChanged('202', 'busy');
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.answerChannels(channels);
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 2);
  // the extensions whose conversations all ended are notified too
  proxy.events.length = 0;
  proxy.logic.evtRename();
  proxy.advance(100);
  proxy.answerChannels({ 'PJSIP/201-00000005': channels['PJSIP/201-00000005'] });
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  assert.strictEqual(proxy.context.extensions['202'].conversationCount(), 0);
  proxy.events.length = 0;
  proxy.logic.evtRename();
  proxy.advance(100);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201']);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: all extensions update emits once per extension, also when the conversations end');

// Answers the commands of an extension initialization (start) with the given asterisk state:
// status of each extension (also in the extension list) and channel list. The commands are
// answered in order, like asterisk. With stopAt, it stops before answering that command.
function answerInit(proxy, status, channels, stopAt) {
  const exts = Object.keys(status).map(ext => ({ ext, status: status[ext] }));
  while (proxy.pending.length) {
    if (stopAt && proxy.pending[0].args.command === stopAt) {
      return;
    }
    const { args, callback } = proxy.pending.shift();
    if (args.command === 'listPjsipPeers') {
      callback(null, JSON.parse(JSON.stringify(exts)));
    } else if (['listQueues', 'listSipPeers', 'listIaxPeers'].includes(args.command)) {
      callback(null, []);
    } else if (/^(dnd|cf|cfb|cfu|cfVm|cfbVm|cfuVm)Get$/.test(args.command)) {
      callback(null, { exten: args.exten, status: 'off', dnd: 'off' });
    } else if (args.command === 'pjsipDetails') {
      callback(null, { exten: args.exten, ip: '192.0.2.1', port: '5060', codecs: [], status: status[args.exten] });
    } else if (args.command === 'listChannels') {
      callback(null, JSON.parse(JSON.stringify(channels)));
    } else {
      callback(null, {});
    }
  }
}

// Asterisk reconnection: the extensions are initialized again. A call that hangs up during
// the resync (its events are lost with the old connection, or arrive when the new extension
// already has the new status) must be notified at the end of the initialization; the
// extensions without changes are not notified.
{
  const proxy = createProxy();
  proxy.logic.setStaticDataExtens({ names: { '201': 'A', '202': 'B', '203': 'C' } });
  const before = { '201': 'online', '202': 'online', '203': 'online' };
  proxy.logic.start();
  answerInit(proxy, before, {});
  assert.strictEqual(proxy.events.filter(e => e.name === 'ready').length, 1);
  assert.strictEqual(proxy.context.ready, true);
  proxy.logic.setAllExtensionsUsername({ '201': 'a', '202': 'b', '203': 'c' });
  // a call between 201 and 202: the clients get busy and the conversations
  proxy.logic.evtExtenStatusChanged('201', 'busy');
  proxy.logic.evtExtenStatusChanged('202', 'busy');
  answerInit(proxy, { '201': 'busy', '202': 'busy', '203': 'online' }, callChannels);
  proxy.advance(100);
  answerInit(proxy, { '201': 'busy', '202': 'busy', '203': 'online' }, callChannels);
  assert.strictEqual(proxy.context.extensions['201'].getStatus(), 'busy');
  assert.strictEqual(proxy.context.extensions['202'].conversationCount(), 1);
  proxy.events.length = 0;
  // new asterisk connection, the call hangs up while the connection is down: its events are lost
  const before201 = proxy.context.extensions['201'];
  proxy.logic.resetRefreshRequests();
  proxy.logic.resumeRefreshRequests();
  proxy.logic.start();
  // the status of the list and the conversations are notified before the details of the extensions
  answerInit(proxy, { '201': 'online', '202': 'online', '203': 'online' }, {}, 'dndGet');
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  assert.strictEqual(proxy.events.filter(e => e.name === 'extenChanged')[0].data.getStatus(), 'online');
  answerInit(proxy, { '201': 'online', '202': 'online', '203': 'online' }, {});
  // a late status event of the hangup changes nothing: the extension is already online
  proxy.logic.evtExtenStatusChanged('201', 'online');
  assert.strictEqual(proxy.context.extensions['201'].getStatus(), 'online');
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  // notified once each, not again at the end of the details
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  assert.strictEqual(proxy.warnings.filter(w => w.includes('details read on the new asterisk connection: 0 of 3')).length, 1);
  // the extensions are updated in place: the notified ones keep their user
  assert.strictEqual(proxy.context.extensions['201'], before201);
  assert.deepStrictEqual(proxy.events.filter(e => e.name === 'extenChanged').map(e => e.data.getUsername()).sort(), ['a', 'b']);
  // a change of the details only (dnd set while the connection was down) is notified at the end
  proxy.events.length = 0;
  proxy.logic.start();
  const pend = () => proxy.pending.length;
  answerInit(proxy, { '201': 'online', '202': 'online', '203': 'online' }, {}, 'dndGet');
  assert.deepStrictEqual(proxy.changed(), []);
  while (pend()) {
    const { args, callback } = proxy.pending.shift();
    if (args.command === 'dndGet') {
      callback(null, { exten: args.exten, dnd: args.exten === '203' ? 'on' : 'off' });
    } else {
      proxy.pending.unshift({ args, callback });
      answerInit(proxy, { '201': 'online', '202': 'online', '203': 'online' }, {}, 'dndGet');
    }
  }
  assert.deepStrictEqual(proxy.changed(), ['203']);
  assert.strictEqual(proxy.context.extensions['203'].getDnd(), true);
  proxy.events.length = 0;
  proxy.logic.start();
  answerInit(proxy, { '201': 'online', '202': 'online', '203': 'online' }, {});
  assert.deepStrictEqual(proxy.changed(), ['203']);
  // a resync without changes notifies nothing
  proxy.events.length = 0;
  proxy.logic.start();
  answerInit(proxy, { '201': 'online', '202': 'online', '203': 'online' }, {});
  assert.deepStrictEqual(proxy.changed(), []);
  // a call started during the resync is notified too (no event received for it)
  proxy.logic.start();
  answerInit(proxy, { '201': 'busy', '202': 'busy', '203': 'online' }, callChannels);
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  assert.strictEqual(proxy.context.extensions['201'].getStatus(), 'busy');
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: asterisk reconnection notifies the extensions changed during the resync');

// Two reconnections in a row: the first initialization never ends (its responses are lost),
// the second one notifies the differences from the state known before the first one.
{
  const proxy = createProxy();
  proxy.logic.setStaticDataExtens({ names: { '201': 'A', '202': 'B' } });
  proxy.logic.start();
  answerInit(proxy, { '201': 'busy', '202': 'online' }, {});
  proxy.context.ready = true;
  proxy.events.length = 0;
  proxy.logic.start();
  // only the extension list is answered, then the connection is lost again
  const list = proxy.pending.find(p => p.args.command === 'listPjsipPeers');
  proxy.pending.splice(0, proxy.pending.length);
  list.callback(null, [{ ext: '201' }, { ext: '202' }]);
  proxy.pending.splice(0, proxy.pending.length);
  // the new connection discards the requests of the previous one
  proxy.logic.resetRefreshRequests();
  proxy.logic.resumeRefreshRequests();
  proxy.logic.start();
  answerInit(proxy, { '201': 'online', '202': 'online' }, {});
  assert.deepStrictEqual(proxy.changed(), ['201']);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: overlapping reconnections notify the differences once');

// Reload: the reloaded extensions replace the old ones; the differences are notified at the
// switch and the conversations are requested again.
{
  const proxy = createProxy();
  proxy.logic.setStaticDataExtens({ names: { '201': 'A', '202': 'B' } });
  proxy.logic.start();
  answerInit(proxy, { '201': 'busy', '202': 'online' }, {});
  proxy.context.ready = true;
  proxy.events.length = 0;
  proxy.logic.setReloading(true);
  proxy.logic.reset();
  proxy.logic.start();
  answerInit(proxy, { '201': 'online', '202': 'online' }, {});
  assert.deepStrictEqual(proxy.changed(), []);
  proxy.logic.setAllExtensionsUsername({ '201': 'a', '202': 'b' });
  assert.deepStrictEqual(proxy.changed(), ['201']);
  const n = proxy.count('listChannels');
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), n + 1);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: reload notifies the extensions changed');

// A new asterisk connection starts the proxy again without adding queue initializations.
{
  const proxy = createProxy();
  for (let i = 0; i < 3; i++) {
    proxy.logic.start();
    while (proxy.pending.length) {
      const { args, callback } = proxy.pending.shift();
      callback(null, ['listPjsipPeers', 'listQueues', 'listSipPeers', 'listIaxPeers'].includes(args.command) ? [] : {});
    }
  }
  assert.strictEqual(proxy.count('listQueues'), 3);
}
console.log('PASS: asterisk reconnections initialize queues once each');

// Starts with a call between 201 and 202, then a new asterisk connection while the call
// hangs up: returns the proxy with the extension list of the new connection answered.
function reconnectAfterHangup() {
  const proxy = createProxy();
  proxy.logic.setStaticDataExtens({ names: { '201': 'A', '202': 'B' } });
  proxy.logic.start();
  answerInit(proxy, { '201': 'busy', '202': 'busy' }, callChannels);
  proxy.logic.setAllExtensionsUsername({ '201': 'a', '202': 'b' });
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  assert.strictEqual(proxy.count('listQueues'), 1);
  proxy.events.length = 0;
  proxy.logic.resetRefreshRequests();
  proxy.logic.resumeRefreshRequests();
  proxy.logic.start();
  answerInit(proxy, { '201': 'online', '202': 'online' }, {}, 'listChannels');
  assert.strictEqual(proxy.pending[0].args.command, 'listChannels');
  return proxy;
}

// The answer to the details and channel list commands of a resync, with no call.
function answerResync(proxy) {
  answerInit(proxy, { '201': 'online', '202': 'online' }, {});
}

// An error response to the channel list of a new asterisk connection: the list is requested
// again, the ended call is removed and the queues are initialized.
{
  const proxy = reconnectAfterHangup();
  proxy.pending.shift().callback(new Error('Permission denied'));
  answerResync(proxy);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  proxy.advance(5000);
  answerResync(proxy);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.strictEqual(proxy.context.extensions['202'].conversationCount(), 0);
  const last201 = proxy.events.filter(e => e.name === 'extenChanged' && e.data.getExten() === '201').pop();
  assert.strictEqual(last201.data.getStatus(), 'online');
  assert.strictEqual(last201.data.conversationCount(), 0);
  assert.strictEqual(proxy.count('listQueues'), 2);
  proxy.advance(65000);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: an error on the channel list of a new connection is requested again');

// A lost response to the channel list of a new asterisk connection: the list is requested
// again and the initialization, queues included, completes.
{
  const proxy = reconnectAfterHangup();
  proxy.pending.shift();
  answerResync(proxy);
  assert.strictEqual(proxy.count('listQueues'), 1);
  proxy.advance(5000);
  answerResync(proxy);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.strictEqual(proxy.count('listQueues'), 2);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: a lost channel list of a new connection is requested again');

// Asterisk never answers the channel list of a new connection: the initialization goes on
// after a while and the list keeps being requested.
{
  const proxy = reconnectAfterHangup();
  for (let t = 0; t < 60000; t += 1000) {
    proxy.pending.splice(0, proxy.pending.length, ...proxy.pending.filter(p => p.args.command !== 'listChannels'));
    proxy.advance(1000);
  }
  answerInit(proxy, { '201': 'online', '202': 'online' }, {}, 'listChannels');
  proxy.pending.splice(0, proxy.pending.length, ...proxy.pending.filter(p => p.args.command !== 'listChannels'));
  answerResync(proxy);
  assert.strictEqual(proxy.count('listQueues'), 2);
  proxy.advance(60000);
  answerResync(proxy);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: the initialization goes on when the channel list never arrives');

// The late channel list of an older initialization is ignored by the newer one.
{
  const proxy = reconnectAfterHangup();
  // the connection is lost again before the answer: the request of the first initialization is late
  const late = proxy.pending.shift();
  proxy.pending.length = 0;
  proxy.logic.resetRefreshRequests();
  proxy.logic.resumeRefreshRequests();
  proxy.logic.start();
  answerResync(proxy);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.strictEqual(proxy.count('listQueues'), 2);
  const queues = proxy.count('listQueues');
  const changed = proxy.changed().length;
  late.callback(null, JSON.parse(JSON.stringify(callChannels)));
  answerResync(proxy);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.strictEqual(proxy.changed().length, changed);
  assert.strictEqual(proxy.count('listQueues'), queues);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: the late channel list of an older initialization is ignored');

// A lost response is sent again with its updates and the late response is discarded.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.addExten('202');
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 1);
  const lost = proxy.pending.splice(0, proxy.pending.length).filter(p => p.args.command === 'listChannels');
  proxy.logic.evtDeviceStatusChanged('202');
  proxy.advance(5000);
  assert.strictEqual(proxy.count('listChannels'), 2);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  // the late response of the lost request changes nothing
  proxy.events.length = 0;
  lost.forEach(p => p.callback(null, JSON.parse(JSON.stringify(callChannels))));
  assert.deepStrictEqual(proxy.changed(), []);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  proxy.advance(10000);
  assert.strictEqual(proxy.count('listChannels'), 2);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: lost updates are sent again and late responses discarded');

// A new asterisk connection sends the lost updates again after the login, without waiting.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.addExten('202');
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  proxy.pending.length = 0; // discarded by the new connection
  proxy.logic.resetRefreshRequests();
  // nothing is sent before the login, also for the new events
  proxy.logic.evtDeviceStatusChanged('202');
  proxy.advance(10000);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.logic.resumeRefreshRequests();
  proxy.advance(0);
  assert.strictEqual(proxy.count('listChannels'), 2);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  // nothing to do without pending requests
  proxy.logic.resetRefreshRequests();
  proxy.logic.resumeRefreshRequests();
  proxy.advance(10000);
  assert.strictEqual(proxy.count('listChannels'), 2);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: asterisk reconnection sends the lost updates again after the login');

// The last update of a quiet PBX: a lost response is sent again without other events.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.logic.evtDeviceStatusChanged('201');
  proxy.advance(100);
  proxy.pending.length = 0;
  proxy.advance(4999);
  assert.strictEqual(proxy.count('listChannels'), 1);
  proxy.advance(1);
  assert.strictEqual(proxy.count('listChannels'), 2);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201']);
  // no timer is left once the response is applied
  proxy.advance(60000);
  assert.strictEqual(proxy.count('listChannels'), 2);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: a lost response is sent again without other events');

// An error response is handled as a lost one: the updates are sent again later.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.logic.evtConversationConnected('201', '202', 'call1', 'call1');
  proxy.advance(100);
  proxy.answerChannels(callChannels);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  proxy.events.length = 0;
  proxy.logic.evtHangupConversation({ channel: 'PJSIP/201-00000001', channelExten: '201', cause: '16' });
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 2);
  proxy.pending.shift().callback(new Error('Permission denied'));
  assert.deepStrictEqual(proxy.changed(), []);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  assert.strictEqual(proxy.warnings.filter(w => w.includes('channel list request failed: Permission denied')).length, 1);
  proxy.advance(5000);
  assert.strictEqual(proxy.count('listChannels'), 3);
  proxy.answerChannels({});
  assert.deepStrictEqual(proxy.changed(), ['201']);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  proxy.advance(60000);
  assert.strictEqual(proxy.count('listChannels'), 3);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: error responses are sent again');

// A slow asterisk: every response arrives after the request has been sent again. The late
// responses are applied while nothing newer has been, so the conversations keep updating.
{
  const proxy = createProxy();
  proxy.addExten('201');
  proxy.addExten('202');
  const LATENCY = 6000;
  const sent = [];
  const answerSentBefore = (time, channels) => {
    for (let i = 0; i < proxy.pending.length;) {
      const p = proxy.pending[i];
      if (p.args.command === 'listChannels' && sent[p.n] <= time) {
        proxy.pending.splice(i, 1);
        p.callback(null, JSON.parse(JSON.stringify(channels)));
      } else {
        i++;
      }
    }
  };
  let now = 0;
  const step = (ms, channels) => {
    for (let t = 0; t < ms; t += 100) {
      proxy.advance(100);
      now += 100;
      proxy.pending.forEach(p => {
        if (p.n === undefined) {
          p.n = sent.length;
          sent.push(now);
        }
      });
      answerSentBefore(now - LATENCY, channels);
    }
  };
  proxy.logic.evtConversationConnected('201', '202', 'call1', 'call1');
  step(7000, callChannels);
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 1);
  assert.deepStrictEqual(proxy.changed().sort(), ['201', '202']);
  proxy.events.length = 0;
  proxy.logic.evtHangupConversation({ channel: 'PJSIP/201-00000001', channelExten: '201', cause: '16' });
  step(7000, {});
  assert.strictEqual(proxy.context.extensions['201'].conversationCount(), 0);
  assert.ok(proxy.changed().includes('201'));
  assert.ok(proxy.warnings.some(w => w.includes('applied a late channel list response')));
  // the wait grows with the latency: the request is sent again only once
  assert.strictEqual(proxy.warnings.filter(w => w.includes('no channel list received')).length, 1);
  // the responses of the requests sent again are applied too, then everything stops
  step(20000, {});
  const n = proxy.count('listChannels');
  step(20000, {});
  assert.strictEqual(proxy.count('listChannels'), n);
  assert.strictEqual(proxy.pending.length, 0);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: conversations keep updating when every response is late');

// The renames of a transfer share one queue details request for each queue.
{
  const proxy = createProxy();
  const Queue = require('../lib/queue.js').Queue;
  proxy.context.queues['401'] = new Queue('401');
  proxy.context.queues['402'] = new Queue('402');
  for (let i = 0; i < 5; i++) {
    proxy.logic.evtRename();
    proxy.advance(20);
  }
  assert.strictEqual(proxy.count('queueDetails'), 0);
  proxy.advance(100);
  assert.strictEqual(proxy.count('queueDetails'), 2);
  assert.strictEqual(proxy.count('listChannels'), 1);
  // renames while the requests are pending wait for their responses
  proxy.logic.evtRename();
  proxy.advance(1000);
  assert.strictEqual(proxy.count('queueDetails'), 2);
  const answerQueues = () => {
    const requests = proxy.pending.filter(p => p.args.command === 'queueDetails');
    proxy.pending.splice(0, proxy.pending.length, ...proxy.pending.filter(p => p.args.command !== 'queueDetails'));
    requests.forEach(p => p.callback(null, {
      queue: p.args.queue,
      waitingCallers: {
        ['PJSIP/trunk-0000000' + p.args.queue]: {
          queue: p.args.queue, channel: 'PJSIP/trunk-0000000' + p.args.queue, position: '1',
          callerNum: '0123456', callerName: 'Caller', wait: 3
        }
      }
    }));
    return requests.length;
  };
  assert.strictEqual(answerQueues(), 2);
  assert.strictEqual(proxy.events.filter(e => e.name === 'queueChanged').length, 2);
  assert.strictEqual(Object.keys(proxy.context.queues['401'].getAllWaitingCallers()).length, 1);
  proxy.advance(0);
  assert.strictEqual(proxy.count('queueDetails'), 4);
  assert.strictEqual(answerQueues(), 2);
  proxy.advance(10000);
  assert.strictEqual(proxy.count('queueDetails'), 4);
  // lost responses are requested again after a while
  proxy.logic.evtRename();
  proxy.advance(100);
  assert.strictEqual(proxy.count('queueDetails'), 6);
  proxy.pending.length = 0;
  proxy.logic.evtRename();
  proxy.advance(4900);
  assert.strictEqual(proxy.count('queueDetails'), 6);
  proxy.advance(100);
  assert.strictEqual(proxy.count('queueDetails'), 8);
  // the late responses are applied while nothing newer has been, the newer requests stay pending
  proxy.pending.length = 0;
  proxy.advance(5000);
  assert.strictEqual(proxy.count('queueDetails'), 10);
  const late = proxy.pending.splice(0, proxy.pending.length).filter(p => p.args.command === 'queueDetails');
  proxy.advance(5000);
  assert.strictEqual(proxy.count('queueDetails'), 12);
  proxy.events.length = 0;
  late.forEach(p => p.callback(null, { queue: p.args.queue, waitingCallers: {} }));
  assert.strictEqual(proxy.events.filter(e => e.name === 'queueChanged').length, 2);
  assert.strictEqual(Object.keys(proxy.context.queues['401'].getAllWaitingCallers()).length, 0);
  assert.strictEqual(answerQueues(), 2);
  assert.strictEqual(proxy.events.filter(e => e.name === 'queueChanged').length, 4);
  // an older response arriving after a newer one changes nothing
  proxy.logic.evtRename();
  proxy.advance(100);
  const older = proxy.pending.splice(0, proxy.pending.length).filter(p => p.args.command === 'queueDetails');
  proxy.advance(5000);
  assert.strictEqual(answerQueues(), 2);
  proxy.events.length = 0;
  older.forEach(p => p.callback(null, { queue: p.args.queue, waitingCallers: {} }));
  assert.strictEqual(proxy.events.filter(e => e.name === 'queueChanged').length, 0);
  assert.strictEqual(Object.keys(proxy.context.queues['401'].getAllWaitingCallers()).length, 1);
  // error responses count as received
  proxy.pending.length = 0;
  proxy.logic.evtRename();
  proxy.advance(100);
  const before = proxy.count('queueDetails');
  proxy.pending.splice(0, proxy.pending.length).filter(p => p.args.command === 'queueDetails')
    .forEach(p => p.callback(new Error('No such queue')));
  proxy.advance(60000);
  assert.strictEqual(proxy.count('queueDetails'), before);
  assert.strictEqual(proxy.errors.length, 2);
}
console.log('PASS: renames share the queue waiting callers update');

// An iax extension device state requests its details and conversations.
{
  const proxy = createProxy();
  proxy.context.extensions['301'] = new Extension('301', 'iax');
  proxy.logic.evtDeviceStatusChanged('301');
  assert.strictEqual(proxy.count('iaxDetails'), 1);
  proxy.advance(100);
  assert.strictEqual(proxy.count('listChannels'), 1);
  assert.deepStrictEqual(proxy.errors, []);
}
console.log('PASS: iax device state updates the extension');
