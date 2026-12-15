'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const api = require('../plugins_rest/astproxy');
const state = require('../../../packages/astproxy/lib/plugins_command_13/setState');
const logicPath = require.resolve('../../../packages/astproxy/lib/proxy_logic_13/proxy_logic_13');
const context = {exports: {}, require: require('module').createRequire(logicPath)};
vm.runInNewContext(fs.readFileSync(logicPath, 'utf8'), context, {filename: logicPath});
const logic = context.exports;

const calls = [];
api.setLogger({log: {info() {}, warn() {}, error() {}}});
api.setCompAuthorization({
  authorizeDndUser: user => user === 'alice',
  verifyUserEndpointExten: (_, ext) => ext === '203'
});
api.setCompUtil({net: {
  sendHttp200: () => calls.push(200),
  sendHttp403: () => calls.push(403),
  sendHttp500: () => calls.push(500)
}});
let failedWrite = false;
let failedHint = false;
let enabled = false;
let delayWrite = false;
let complete;
context.extensions['203'] = {getDnd: () => enabled, setDnd: value => { enabled = value; }};
logic.setLogger({info() {}, warn() {}, error() {}});
logic.visit({
  doCmd(args, done) {
    if (args.command === 'setState') {
      state.execute({send(action) {
        calls.push(action.Command);
        state.data({actionid: action.ActionID, response: failedHint ? 'Error' : 'Success'});
      }}, args, done);
    } else if (args.command === 'dndSet') {
      calls.push([args.exten, args.activate]);
      if (delayWrite) {
        complete = () => { enabled = args.activate; done(null); };
        return;
      }
      if (failedWrite) return done(new Error('DND write failed'));
      enabled = args.activate;
      done(null);
    } else {
      assert.strictEqual(args.command, 'dndGet');
      done(null, {exten: args.exten, dnd: enabled ? 'on' : 'off'});
    }
  },
  emit() {}
});
logic.resumeDndUpdates();
api.setCompAstProxy(logic);

function request(status, endpoint = '203', user = 'alice') {
  api.dnd({method: 'POST', headers: {authorization_user: user}, params: {endpoint, status}}, {});
  return calls.splice(0);
}

assert.deepStrictEqual(request('on', '204'), [403]);
assert.deepStrictEqual(request('on', '203', 'bob'), [403]);
const busy = 'devstate change Custom:DND203 BUSY';
const available = 'devstate change Custom:DND203 UNAVAILABLE';
assert.deepStrictEqual(request('on'), [busy, ['203', true], 200]);
failedHint = true;
assert.deepStrictEqual(request('off'), [available, 500]);
assert.strictEqual(enabled, true);
failedHint = false;
assert.deepStrictEqual(request('off'), [available, ['203', false], 200]);
failedWrite = true;
assert.deepStrictEqual(request('on'), [busy, ['203', true], available, 500]);
assert.strictEqual(enabled, false);

failedWrite = false;
assert.deepStrictEqual(request('on'), [busy, ['203', true], 200]);
delayWrite = true;
assert.deepStrictEqual(request('off'), [available, ['203', false]]);
assert.deepStrictEqual(request('on'), []);
delayWrite = false;
failedWrite = true;
complete();
assert.deepStrictEqual(calls, [200, busy, ['203', true], available, 500]);
assert.strictEqual(enabled, false);
