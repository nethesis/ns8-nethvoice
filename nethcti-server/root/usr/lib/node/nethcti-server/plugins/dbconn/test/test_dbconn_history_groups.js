var assert = require('assert');
var plugin = require('../plugins/dbconn_history');
var history = require('../../history/history');

var quiet = { log: { info: function() {}, warn: function() {}, error: function() {} } };
var searches = [];
plugin.setLogger(quiet);
plugin.setCompDbconnMain({
  JSON_KEYS: { HISTORY_CALL: 'history_call', VOICEMAIL: 'voicemail' },
  Sequelize: { literal: function(sql) { return sql; } },
  models: {
    history_call: {
      findAll: function(options) {
        searches.push(options.where);
        return Promise.resolve([]);
      }
    }
  },
  incNumExecQueries: function() {}
});

history.setLogger(quiet);
history.setDbconn(plugin.apiList);
history.setCompAstProxy({
  getTrunksList: function() { return ['PJSIP/provider']; },
  getExtensList: function() { return ['201', '202', '203']; },
  getJSONQueues: function() { return {}; },
  proxyLogic: {}
});

function search(run, type) {
  searches = [];
  return new Promise(function(resolve, reject) {
    var data = { from: '20260101', to: '20260131', recording: false };
    if (type) {
      data.type = type;
    }
    run(data, function(err) {
      if (err) {
        reject(new Error(err));
        return;
      }
      resolve(searches[0]);
    });
  });
}

function group(members) {
  return function(data, cb) {
    history.getHistoryGroupsCallInterval(data, members, cb);
  };
}

function placeholders(where) {
  return where[0].split('?').length - 1;
}

var types = [undefined, 'in', 'out', 'lost', 'internal'];

types.reduce(function(done, type) {
  return done.then(function() {
    return search(history.getHistorySwitchCallInterval, type);
  }).then(function(all) {
    assert.strictEqual(all[0].indexOf('group_leg'), -1, 'the switchboard history is not limited: ' + type);
    return search(group(['201', '91201']), type).then(function(members) {
      assert.strictEqual(members[0].indexOf(all[0]), 0, 'same calls as the switchboard: ' + type);
      assert.notStrictEqual(members[0].indexOf('group_leg'), -1, 'limited to the group members: ' + type);
      assert.deepStrictEqual(members.slice(all.length), [
        ['201', '91201'], ['201', '91201'],
        ['201', '91201'], 'PJSIP/provider',
        ['201', '91201', '*201', '*91201', 'vmb201', 'vmb91201', 'vmu201', 'vmu91201', 'vms201', 'vms91201', 'vmi201', 'vmi91201'],
        'PJSIP/provider', 'PJSIP/provider',
        '(^|&)(201|91201)@'
      ]);
      assert.strictEqual(placeholders(members), members.length - 1, 'one replacement for each placeholder: ' + type);
    });
  }).then(function() {
    return search(group([]), type);
  }).then(function(none) {
    assert.ok(/ AND FALSE$/.test(none[0]), 'no calls without group members: ' + type);
    assert.strictEqual(placeholders(none), none.length - 1);
  });
}, Promise.resolve()).then(function() {
  console.log('group history tests passed');
}).catch(function(err) {
  console.error(err);
  process.exit(1);
});
