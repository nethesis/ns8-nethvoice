var assert = require('assert');
var EventEmitter = require('events').EventEmitter;

var archConfigManager = require('../arch_config_manager');

var quiet = { info: function() {}, warn: function() {}, error: function() {} };

function fakeUser(usernames) {
  var user = new EventEmitter();
  user.EVT_USERS_READY = 'usersReady';
  user.EVT_RELOADED = 'reloaded';
  user.usernames = usernames;
  user.getUsernames = function() { return user.usernames.slice(); };
  user.hasExtensionEndpoint = function() { return true; };
  user.getAllEndpointsExtension = function() { return {}; };
  return user;
}

function fakeDbconn(rows) {
  var dbconn = new EventEmitter();
  dbconn.EVT_READY = 'ready';
  dbconn.rows = rows;
  dbconn.saved = [];
  dbconn.getAllUsersDefaultExtension = function(cb) { setImmediate(cb, null, []); };
  dbconn.getUserSettings = function(username, cb) {
    setImmediate(cb, null, Object.assign({}, dbconn.rows[username] || {}));
  };
  dbconn.saveUserSettings = function(username, settings, cb) {
    dbconn.saved.push(username);
    dbconn.rows[username] = Object.assign({}, dbconn.rows[username] || {}, settings);
    setImmediate(cb, null);
  };
  return dbconn;
}

function settle(cb) {
  setTimeout(cb, 50);
}

var user = fakeUser(['qa_alice', 'qa_bob']);
var dbconn = fakeDbconn({ qa_alice: { call_summary_notifications: true } });
var wsComp = new EventEmitter();
wsComp.EVT_WS_CLIENT_LOGGEDIN = 'wsClientLoggedIn';
wsComp.EVT_ALL_WS_CLIENT_DISCONNECTION = 'allWsClientDisonnection';

archConfigManager({}, {
  logger: { ctilog: { log: quiet } },
  user: user,
  dbconn: dbconn,
  astProxy: {},
  authorization: {},
  com_nethcti_ws: wsComp
}, function(err, services) {
  assert.ifError(err);
  var configManager = services.configManager;

  setImmediate(function() {
    dbconn.emit(dbconn.EVT_READY);
    user.emit(user.EVT_USERS_READY);
  });

  settle(function() {
    assert.deepStrictEqual(dbconn.saved, ['qa_bob'], 'missing settings were not initialized at startup');

    delete dbconn.rows.qa_bob;
    dbconn.saved = [];
    configManager.reload();

    settle(function() {
      assert.deepStrictEqual(dbconn.saved, [], 'the reload recreated the settings of a user before the users were reloaded');

      user.usernames = ['qa_alice', 'qa_carol'];
      user.emit(user.EVT_RELOADED);

      settle(function() {
        assert.deepStrictEqual(dbconn.saved, ['qa_carol'], 'the settings were not initialized for the reloaded users only');
        assert.strictEqual(dbconn.rows.qa_bob, undefined, 'the settings of the removed user were recreated');
        console.log('PASS: user settings are initialized only for the users of the reloaded configuration');
      });
    });
  });
});
