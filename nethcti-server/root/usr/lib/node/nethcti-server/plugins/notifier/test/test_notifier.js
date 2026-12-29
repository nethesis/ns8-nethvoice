var assert = require('assert');
var http = require('http');
var EventEmitter = require('events').EventEmitter;

var TOKEN = 'test-token-4f2a';

function loadNotifier() {
  delete require.cache[require.resolve('../notifier')];
  return require('../notifier');
}

function fakeLogger() {
  var lines = [];

  function add(level) {
    return function () {
      lines.push({ level: level, text: Array.prototype.slice.call(arguments).join(' ') });
    };
  }
  return {
    lines: lines,
    log: { info: add('info'), warn: add('warn'), error: add('error') },
    count: function (level) {
      return lines.filter(function (l) { return l.level === level; }).length;
    }
  };
}

function fakeServer(handler, cb) {
  var requests = [];
  var server = http.createServer(function (req, res) {
    var body = '';
    req.setEncoding('utf8');
    req.on('data', function (chunk) { body += chunk; });
    req.on('end', function () {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(body) });
      handler(res);
    });
  });
  var sockets = [];
  server.on('connection', function (socket) { sockets.push(socket); });
  server.listen(0, '127.0.0.1', function () {
    cb({
      port: server.address().port,
      requests: requests,
      close: function (done) {
        sockets.forEach(function (s) { s.destroy(); });
        server.close(done);
      }
    });
  });
}

function accept(res) {
  res.statusCode = 202;
  res.end('null');
}

function fail(res) {
  res.statusCode = 500;
  res.end('{"message":"error"}');
}

function hang() {}

function setup(env, messages) {
  delete process.env.NETHVOICE_MIDDLEWARE_PORT;
  delete process.env.NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN;
  delete process.env.NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS;
  Object.keys(env).forEach(function (k) { process.env[k] = env[k]; });

  var ctx = {
    logger: fakeLogger(),
    astProxy: new EventEmitter(),
    voicemail: new EventEmitter(),
    queries: []
  };
  ctx.astProxy.EVT_NEW_CDR = 'newCdr';
  ctx.voicemail.EVT_NEW_VOICE_MESSAGE = 'newVoiceMessage';
  ctx.voicemail.EVT_UPDATE_NEW_VOICE_MESSAGES = 'updateNewVoiceMessages';
  ctx.dbconn = {
    getVoicemailMsg: function (vm, type, offset, limit, cb) {
      ctx.queries.push([vm, type, offset, limit]);
      setImmediate(function () {
        cb(null, { count: messages.length, rows: messages });
      });
    }
  };
  var notifier = loadNotifier();
  notifier.setLogger(ctx.logger);
  notifier.setAstProxy(ctx.astProxy);
  notifier.setVoicemail(ctx.voicemail);
  notifier.setDbconn(ctx.dbconn);
  notifier.start();
  return ctx;
}

function envFor(port) {
  return {
    NETHVOICE_MIDDLEWARE_PORT: String(port),
    NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN: TOKEN,
    NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS: '127.0.0.1:' + port
  };
}

function noSecrets(logger) {
  logger.lines.forEach(function (l) {
    assert.strictEqual(l.text.indexOf(TOKEN), -1, l.text);
    assert.strictEqual(l.text.indexOf('Bearer'), -1, l.text);
    assert.strictEqual(l.text.indexOf('5550100'), -1, l.text);
    assert.strictEqual(l.text.indexOf('Mario Rossi'), -1, l.text);
  });
}

function waitFor(condition, cb) {
  var limit = Date.now() + 15000;
  (function poll() {
    if (condition()) {
      cb();
      return;
    }
    assert.ok(Date.now() < limit, 'timed out waiting for ' + condition);
    setTimeout(poll, 20);
  })();
}

var tests = [];

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

test('a new cdr is posted with the token', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', { uniqueid: '1.1', source: '5550100' });
    waitFor(function () { return srv.requests.length === 1; }, function () {
      assert.strictEqual(srv.requests[0].method, 'POST');
      assert.strictEqual(srv.requests[0].url, '/admin/notifications/events');
      assert.strictEqual(srv.requests[0].headers.authorization, 'Bearer ' + TOKEN);
      assert.strictEqual(srv.requests[0].headers['content-type'], 'application/json');
      assert.deepStrictEqual(srv.requests[0].body, { event: 'cdr', uniqueid: '1.1' });
      noSecrets(ctx.logger);
      srv.close(done);
    });
  });
});

test('the rows of one call are posted once', function (done) {
  var ids = ['7.1', '7.2', '__proto__', 'constructor', '7.5'];
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    var i;
    for (i = 0; i < 60; i++) {
      ctx.astProxy.emit('newCdr', { uniqueid: ids[i % ids.length] });
    }
    ctx.voicemail.emit('updateNewVoiceMessages', { voicemail: '200', countNew: '1' });
    waitFor(function () { return srv.requests.length >= 6; }, function () {
      setTimeout(function () {
        var posted = srv.requests.filter(function (r) { return r.body.event === 'cdr'; });
        assert.deepStrictEqual(posted.map(function (r) { return r.body.uniqueid; }).sort(), ids.slice().sort());
        assert.strictEqual(srv.requests.length, 6);
        assert.strictEqual(ctx.logger.count('warn'), 0);
        ctx.astProxy.emit('newCdr', { uniqueid: '7.1' });
        waitFor(function () { return srv.requests.length === 7; }, function () {
          assert.deepStrictEqual(srv.requests[6].body, { event: 'cdr', uniqueid: '7.1' });
          srv.close(done);
        });
      }, 300);
    });
  });
});

test('calls waiting to be posted are limited', function (done) {
  var original = http.request;
  var sent = 0;
  var ctx = setup(envFor(20038), []);
  var i;
  http.request = function () {
    sent++;
    throw new Error('stop');
  };
  for (i = 0; i < 1500; i++) {
    ctx.astProxy.emit('newCdr', { uniqueid: '8.' + i });
  }
  waitFor(function () { return sent >= 1000; }, function () {
    setTimeout(function () {
      assert.strictEqual(sent, 1000);
      ctx.astProxy.emit('newCdr', { uniqueid: '8.1500' });
      waitFor(function () { return sent === 1001; }, function () {
        http.request = original;
        done();
      });
    }, 300);
  });
});

test('only recently finished voice messages are posted', function (done) {
  var now = Math.floor(Date.now() / 1000);
  var messages = [
    { id: 12, origtime: String(now - 300), duration: '300', callerid: '"Mario Rossi Nicol\u00f2" <5550100>', mailboxuser: '200' },
    { id: 11, origtime: String(now - 620), duration: '20', callerid: '5550101', mailboxuser: '200' }
  ];
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), messages);
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '2', countOld: '0' });
    waitFor(function () { return srv.requests.length >= 1; }, function () {
      setTimeout(function () {
        assert.deepStrictEqual(ctx.queries, [['200', 'inbox', 0, 5]]);
        assert.strictEqual(srv.requests.length, 1);
        assert.deepStrictEqual(srv.requests[0].body, {
          event: 'voicemail_new',
          mailbox: '200',
          id: 12,
          callerid: '"Mario Rossi Nicol\u00f2" <5550100>',
          duration: 300,
          origtime: now - 300
        });
        noSecrets(ctx.logger);
        srv.close(done);
      }, 200);
    });
  });
});

test('a mailbox without new messages posts no voicemail_new', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '0', countOld: '3' });
    setTimeout(function () {
      assert.strictEqual(ctx.queries.length, 0);
      assert.strictEqual(srv.requests.length, 0);
      srv.close(done);
    }, 200);
  });
});

test('an update posts a numeric new_count', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.voicemail.emit('updateNewVoiceMessages', { voicemail: '200', countNew: '0' });
    waitFor(function () { return srv.requests.length === 1; }, function () {
      assert.deepStrictEqual(srv.requests[0].body, { event: 'voicemail_update', mailbox: '200', new_count: 0 });
      srv.close(done);
    });
  });
});

test('malformed events do not escape', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', undefined);
    ctx.astProxy.emit('newCdr', {});
    ctx.voicemail.emit('newVoiceMessage', undefined);
    ctx.voicemail.emit('updateNewVoiceMessages', '200', []);
    ctx.dbconn.getVoicemailMsg = function () { throw new Error('not ready'); };
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '1' });
    setTimeout(function () {
      assert.strictEqual(srv.requests.length, 0);
      srv.close(done);
    }, 800);
  });
});

test('a database error is logged by name or code only', function (done) {
  var ctx = setup(envFor(20038), []);
  var refused = new Error('connect refused for 5550100');
  refused.code = 'ECONNREFUSED';
  [
    'SequelizeDatabaseError: bad value 5550100',
    refused,
    'Mario Rossi 5550100'
  ].forEach(function (failure) {
    ctx.dbconn.getVoicemailMsg = function (vm, type, offset, limit, cb) { cb(failure); };
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '1' });
  });
  var warnings = ctx.logger.lines.filter(function (l) { return l.level === 'warn'; });
  assert.strictEqual(warnings.length, 3);
  assert.ok(/: SequelizeDatabaseError$/.test(warnings[0].text), warnings[0].text);
  assert.ok(/: ECONNREFUSED$/.test(warnings[1].text), warnings[1].text);
  assert.ok(/: unknown error$/.test(warnings[2].text), warnings[2].text);
  noSecrets(ctx.logger);
  done();
});

test('middleware down logs one warning and one info on recovery', function (done) {
  fakeServer(accept, function (tmp) {
    var port = tmp.port;
    tmp.close(function () {
      var ctx = setup(envFor(port), []);
      var original = http.request;
      var refused = 0;
      http.request = function (options, onResponse) {
        var req = original.call(http, options, onResponse);
        req.on('error', function () { refused++; });
        return req;
      };
      ctx.astProxy.emit('newCdr', { uniqueid: '2.1' });
      ctx.astProxy.emit('newCdr', { uniqueid: '2.2' });
      waitFor(function () { return refused === 2; }, function () {
        http.request = original;
        assert.strictEqual(ctx.logger.count('warn'), 1);
        var infos = ctx.logger.count('info');
        var received = 0;
        var server = http.createServer(function (req, res) {
          received++;
          req.resume();
          res.writeHead(202, { Connection: 'close' });
          res.end();
        });
        server.listen(port, '127.0.0.1', function () {
          ctx.astProxy.emit('newCdr', { uniqueid: '2.3' });
          ctx.astProxy.emit('newCdr', { uniqueid: '2.4' });
          waitFor(function () { return received === 2 && ctx.logger.count('info') > infos; }, function () {
            setTimeout(function () {
              assert.strictEqual(ctx.logger.count('warn'), 1);
              assert.strictEqual(ctx.logger.count('info'), infos + 1);
              assert.strictEqual(ctx.logger.count('error'), 0);
              noSecrets(ctx.logger);
              server.close(done);
            }, 200);
          });
        });
      });
    });
  });
});

test('an error status logs one warning', function (done) {
  fakeServer(fail, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', { uniqueid: '3.1' });
    ctx.astProxy.emit('newCdr', { uniqueid: '3.2' });
    waitFor(function () { return srv.requests.length === 2 && ctx.logger.count('warn') >= 1; }, function () {
      setTimeout(function () {
        assert.strictEqual(ctx.logger.count('warn'), 1);
        noSecrets(ctx.logger);
        srv.close(done);
      }, 200);
    });
  });
});

test('a response that never arrives times out once', function (done) {
  fakeServer(hang, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', { uniqueid: '4.1' });
    waitFor(function () { return ctx.logger.count('warn') >= 1; }, function () {
      setTimeout(function () {
        assert.strictEqual(ctx.logger.count('warn'), 1);
        assert.strictEqual(ctx.logger.count('error'), 0);
        noSecrets(ctx.logger);
        srv.close(done);
      }, 200);
    });
  });
});

test('at most 20 requests are open and drops are logged once', function (done) {
  fakeServer(hang, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    var i;
    for (i = 0; i < 100; i++) {
      ctx.astProxy.emit('newCdr', { uniqueid: '5.' + i });
    }
    waitFor(function () { return srv.requests.length >= 20; }, function () {
      assert.strictEqual(ctx.logger.count('warn'), 1);
      setTimeout(function () {
        assert.strictEqual(srv.requests.length, 20);
        waitFor(function () { return ctx.logger.count('warn') === 2; }, function () {
          ctx.astProxy.emit('newCdr', { uniqueid: '5.100' });
          waitFor(function () { return srv.requests.length === 21; }, function () {
            srv.close(done);
          });
        });
      }, 300);
    });
  });
});

test('a burst of calls does not hold back voicemail events', function (done) {
  var now = Math.floor(Date.now() / 1000);
  fakeServer(hang, function (srv) {
    var ctx = setup(envFor(srv.port), [
      { id: 31, mailboxuser: '200', callerid: '"Mario Rossi" <5550100>', duration: '8', origtime: String(now - 10) }
    ]);
    var i;

    function posted(event) {
      return srv.requests.filter(function (r) { return r.body.event === event; }).length;
    }

    for (i = 0; i < 40; i++) {
      ctx.astProxy.emit('newCdr', { uniqueid: '8.' + i });
    }
    waitFor(function () { return posted('cdr') === 20; }, function () {
      ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '1' });
      ctx.voicemail.emit('updateNewVoiceMessages', { voicemail: '200', countNew: '1' });
      setTimeout(function () {
        assert.strictEqual(posted('voicemail_new'), 1);
        assert.strictEqual(posted('voicemail_update'), 1);
        assert.strictEqual(ctx.logger.count('warn'), 1);
        for (i = 0; i < 30; i++) {
          ctx.voicemail.emit('updateNewVoiceMessages', { voicemail: '200', countNew: '1' });
        }
        setTimeout(function () {
          assert.strictEqual(posted('cdr'), 20);
          assert.strictEqual(posted('voicemail_new') + posted('voicemail_update'), 20);
          assert.strictEqual(ctx.logger.count('warn'), 1);
          noSecrets(ctx.logger);
          srv.close(done);
        }, 300);
      }, 300);
    });
  });
});

test('the listen address selects the host', function (done) {
  var seen = [];
  var original = http.request;
  var addresses = ['', '0.0.0.0:20038', 'localhost:20038', '127.0.0.1:20038', '[::]:20038', '192.0.2.10:20038'];
  http.request = function (options) {
    seen.push(options.host + ':' + options.port);
    throw new Error('stop');
  };
  addresses.forEach(function (address) {
    var env = envFor(20038);
    env.NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS = address;
    setup(env, []).astProxy.emit('newCdr', { uniqueid: '6.1' });
  });
  waitFor(function () { return seen.length === addresses.length; }, function () {
    http.request = original;
    assert.deepStrictEqual(seen, ['127.0.0.1:20038', '127.0.0.1:20038', '127.0.0.1:20038', '127.0.0.1:20038', '127.0.0.1:20038', '192.0.2.10:20038']);
    done();
  });
});

test('without port or token the plugin stays inactive', function (done) {
  [{ NETHVOICE_MIDDLEWARE_PORT: '20038' }, { NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN: TOKEN }].forEach(function (env) {
    var ctx = setup(env, []);
    assert.strictEqual(ctx.astProxy.listeners('newCdr').length, 0);
    assert.strictEqual(ctx.voicemail.listeners('newVoiceMessage').length, 0);
    assert.strictEqual(ctx.voicemail.listeners('updateNewVoiceMessages').length, 0);
    assert.strictEqual(ctx.logger.count('warn'), 1);
    noSecrets(ctx.logger);
  });
  done();
});

function run(i) {
  if (i === tests.length) {
    console.log('PASS');
    return;
  }
  tests[i].fn(function () {
    console.log('ok - ' + tests[i].name);
    run(i + 1);
  });
}

run(0);
