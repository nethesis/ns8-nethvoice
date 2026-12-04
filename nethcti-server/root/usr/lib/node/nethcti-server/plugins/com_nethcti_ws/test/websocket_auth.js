// Events from websockets that have not logged in, and the sender identity of
// the relayed "message" event. Starts the real websocket server with stubbed
// components and talks to it with raw engine.io/socket.io frames, as the
// middleware does. Run it where the server node_modules are available, e.g.
// in the nethvoice-cti-server image:
//   node plugins/com_nethcti_ws/test/websocket_auth.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const wsPlugin = require('../com_nethcti_ws.js');

const PORT = 30000 + Math.floor(Math.random() * 20000);
const tokens = { alice: 'alice-token', bob: 'bob-token' };
const warnings = [];
const errors = [];
const noop = () => {};

wsPlugin.setLogger({ log: { info: noop, warn: (...a) => warnings.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')) } });
wsPlugin.setAuthe({
  getTokenExpirationTimeout: () => 3600000,
  verifyToken: (user, token) => tokens[user] === token,
  isShibbolethUser: () => false,
  updateTokenExpires: noop,
  removeShibbolethMap: noop
});
wsPlugin.setCompUser({ on: noop, updateAllUsersMainPresence: noop, getUserUsingEndpointExtension: noop });
wsPlugin.setCompAuthorization({
  // only alice may share her screen
  authorizeScreenSharing: (user) => user === 'alice',
  authorizePresencePanelUser: () => false,
  authorizeQueuesUser: () => false,
  authorizeAdminQueuesUser: () => false,
  authorizeOpTrunksUser: () => false,
  authorizeOpParkingsUser: () => false,
  authorizeQManagerUser: () => false,
  isPrivacyEnabled: () => false
});
wsPlugin.setAstProxy({ on: noop, isExten: () => false });
wsPlugin.setCompVoicemail({ on: noop });
wsPlugin.setCompStreaming({ on: noop });

const confPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-auth-')), 'nethcti.json');
fs.writeFileSync(confPath, JSON.stringify({ websocket: { http_port: PORT } }));
wsPlugin.config(confPath);
wsPlugin.start();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// a socket.io client made of raw frames
function connect() {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket('ws://127.0.0.1:' + PORT + '/socket.io/?EIO=4&transport=websocket');
    const client = {
      frames: [],
      send: (frame) => sock.send(frame),
      close: () => sock.close(),
      closed: false,
      // events received, as [name, data]
      events: (name) => client.frames.filter((f) => f.startsWith('42[')).map((f) => JSON.parse(f.slice(2))).filter((e) => e[0] === name),
      waitFor: async (pred, ms) => {
        const end = Date.now() + (ms || 2000);
        while (Date.now() < end) {
          if (client.frames.some(pred)) { return true; }
          await sleep(20);
        }
        return false;
      }
    };
    sock.on('message', (data) => {
      const frame = data.toString();
      if (frame === '2') { sock.send('3'); return; }
      client.frames.push(frame);
    });
    sock.on('close', () => { client.closed = true; });
    sock.on('error', reject);
    sock.on('open', async () => {
      if (!await client.waitFor((f) => f.startsWith('0{'))) { reject(new Error('no engine.io open')); return; }
      sock.send('40');
      if (!await client.waitFor((f) => f.startsWith('40'))) { reject(new Error('no socket.io connect')); return; }
      resolve(client);
    });
  });
}

async function login(user) {
  const client = await connect();
  client.send('42' + JSON.stringify(['login', { accessKeyId: user, token: tokens[user], uaType: 'desktop' }]));
  assert.ok(await client.waitFor((f) => f.startsWith('42["authe_ok"')), user + ' did not log in');
  return client;
}

const message = (data) => '42' + JSON.stringify(['message', data]);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

let alice, bob;

test('a websocket that did not log in cannot relay a message', async () => {
  const anon = await connect();
  anon.send(message({ message: 'videoCallStart', destUser: 'alice', callUser: 'bob', test: 'unauth' }));
  anon.send(message({ message: 'screenSharingStart', roomId: '1', destUser: 'alice', callUser: 'bob' }));
  anon.send(message({ message: 'screenSharingStop', roomId: '1', destUser: 'alice', callUser: 'bob' }));
  anon.send('421' + JSON.stringify(['message', { message: 'videoCallStart', destUser: 'alice' }]));
  anon.send('42' + JSON.stringify(['takeOverAck']));
  anon.send('42' + JSON.stringify(['unknown', { test: 'unauth' }]));
  await sleep(300);
  assert.deepStrictEqual(alice.events('message'), []);
  assert.strictEqual(anon.closed, false);
  // the application ping is still answered
  anon.send('427["ping"]');
  assert.ok(await anon.waitFor((f) => f === '437[]'), 'ping not answered');
  anon.close();
});

test('the refused events are logged at most once a minute, without their data', async () => {
  const refused = warnings.filter((w) => w.includes('refused'));
  assert.strictEqual(refused.length, 1, JSON.stringify(refused));
  assert.ok(!refused[0].includes('videoCallStart'), refused[0]);
  assert.ok(!refused[0].includes('unauth'), refused[0]);
  assert.deepStrictEqual(errors, []);
});

test('a refused login does not unlock the websocket', async () => {
  const anon = await connect();
  anon.send('42' + JSON.stringify(['login', { accessKeyId: 'alice', token: 'wrong' }]));
  assert.ok(await anon.waitFor((f) => f.startsWith('42["401"')), 'no 401');
  anon.send(message({ message: 'videoCallStart', destUser: 'alice', callUser: 'bob' }));
  await sleep(300);
  assert.deepStrictEqual(alice.events('message'), []);
  anon.close();
});

test('a logged in user relays a video call start with its own identity', async () => {
  bob.send(message({ message: 'videoCallStart', destUser: 'alice', callUser: 'bob' }));
  assert.ok(await alice.waitFor((f) => f.includes('"videoCallStart"')), 'not relayed');
  assert.deepStrictEqual(alice.events('message').pop(), ['message', { message: 'videoCallStart', destUser: 'alice', callUser: 'bob' }]);
  assert.deepStrictEqual(bob.events('message'), []);
});

test('the sender cannot pretend to be another user', async () => {
  alice.frames.length = 0;
  bob.send(message({ message: 'videoCallStart', destUser: 'alice', callUser: 'mallory' }));
  bob.send(message({ message: 'screenSharingStop', roomId: '7', destUser: 'alice' }));
  assert.ok(await alice.waitFor((f) => f.includes('"screenSharingStop"')), 'not relayed');
  assert.deepStrictEqual(alice.events('message'), [
    ['message', { message: 'videoCallStart', destUser: 'alice', callUser: 'bob' }],
    ['message', { message: 'screenSharingStop', roomId: '7', destUser: 'alice', callUser: 'bob' }]
  ]);
});

test('screen sharing start needs the authorization of the sender', async () => {
  alice.frames.length = 0;
  bob.frames.length = 0;
  bob.send(message({ message: 'screenSharingStart', roomId: '8', destUser: 'alice', callUser: 'bob' }));
  alice.send(message({ message: 'screenSharingStart', roomId: '9', destUser: 'bob', callUser: 'alice' }));
  assert.ok(await bob.waitFor((f) => f.includes('"screenSharingStart"')), 'not relayed');
  await sleep(200);
  assert.deepStrictEqual(alice.events('message'), []);
  assert.deepStrictEqual(bob.events('message'), [['message', { message: 'screenSharingStart', roomId: '9', destUser: 'bob', callUser: 'alice' }]]);
});

test('a websocket that logs in after refused events works normally', async () => {
  const late = await connect();
  late.send(message({ message: 'videoCallStart', destUser: 'alice', callUser: 'bob' }));
  late.send('42' + JSON.stringify(['login', { accessKeyId: 'bob', token: tokens.bob }]));
  assert.ok(await late.waitFor((f) => f.startsWith('42["authe_ok"')), 'no login');
  alice.frames.length = 0;
  late.send(message({ message: 'screenSharingStop', roomId: '10', destUser: 'alice' }));
  assert.ok(await alice.waitFor((f) => f.includes('"screenSharingStop"')), 'not relayed');
  assert.deepStrictEqual(alice.events('message'), [['message', { message: 'screenSharingStop', roomId: '10', destUser: 'alice', callUser: 'bob' }]]);
  late.close();
});

test('malformed messages of a logged in user are ignored', async () => {
  alice.frames.length = 0;
  bob.send('42["message"]');
  bob.send('42["message",null]');
  bob.send('42["message","text"]');
  bob.send(message({ message: 'videoCallStart', destUser: 'alice' }));
  assert.ok(await alice.waitFor((f) => f.includes('"videoCallStart"')), 'not relayed');
  assert.strictEqual(alice.events('message').length, 1);
  assert.deepStrictEqual(errors, []);
});

(async () => {
  let failed = 0;
  try {
    await sleep(200);
    alice = await login('alice');
    bob = await login('bob');
    for (const t of tests) {
      try {
        await t.fn();
        console.log('ok - ' + t.name);
      } catch (err) {
        failed++;
        console.log('not ok - ' + t.name + '\n' + err.stack);
      }
    }
  } catch (err) {
    failed++;
    console.log('not ok - setup\n' + err.stack);
  }
  console.log(failed === 0 ? 'all ' + tests.length + ' tests passed' : failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
})();
