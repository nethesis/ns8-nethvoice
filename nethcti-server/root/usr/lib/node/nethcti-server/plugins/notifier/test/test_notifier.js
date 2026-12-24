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

var tests = [];

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

test('a new cdr is posted with the token', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', { uniqueid: '1.1', source: '5550100' });
    setTimeout(function () {
      assert.strictEqual(srv.requests.length, 1);
      assert.strictEqual(srv.requests[0].method, 'POST');
      assert.strictEqual(srv.requests[0].url, '/admin/notifications/events');
      assert.strictEqual(srv.requests[0].headers.authorization, 'Bearer ' + TOKEN);
      assert.strictEqual(srv.requests[0].headers['content-type'], 'application/json');
      assert.deepStrictEqual(srv.requests[0].body, { event: 'cdr', uniqueid: '1.1' });
      noSecrets(ctx.logger);
      srv.close(done);
    }, 200);
  });
});

test('only recently finished voice messages are posted', function (done) {
  var now = Math.floor(Date.now() / 1000);
  var messages = [
    { id: 12, origtime: String(now - 300), duration: '300', callerid: '"Mario Rossi Nicolò" <5550100>', mailboxuser: '200' },
    { id: 11, origtime: String(now - 620), duration: '20', callerid: '5550101', mailboxuser: '200' }
  ];
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), messages);
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '2', countOld: '0' });
    setTimeout(function () {
      assert.deepStrictEqual(ctx.queries, [['200', 'inbox', 0, 5]]);
      assert.strictEqual(srv.requests.length, 1);
      assert.deepStrictEqual(srv.requests[0].body, {
        event: 'voicemail_new',
        mailbox: '200',
        id: 12,
        callerid: '"Mario Rossi Nicolò" <5550100>',
        duration: 300,
        origtime: now - 300
      });
      noSecrets(ctx.logger);
      srv.close(done);
    }, 200);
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
    }, 100);
  });
});

test('an update posts a numeric new_count', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.voicemail.emit('updateNewVoiceMessages', { voicemail: '200', countNew: '0' });
    setTimeout(function () {
      assert.strictEqual(srv.requests.length, 1);
      assert.deepStrictEqual(srv.requests[0].body, { event: 'voicemail_update', mailbox: '200', new_count: 0 });
      srv.close(done);
    }, 200);
  });
});

test('malformed events and database errors do not escape', function (done) {
  fakeServer(accept, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', undefined);
    ctx.astProxy.emit('newCdr', {});
    ctx.voicemail.emit('newVoiceMessage', undefined);
    ctx.voicemail.emit('updateNewVoiceMessages', '200', []);
    ctx.dbconn.getVoicemailMsg = function (vm, type, offset, limit, cb) { cb('db down'); };
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '1' });
    ctx.dbconn.getVoicemailMsg = function () { throw new Error('not ready'); };
    ctx.voicemail.emit('newVoiceMessage', { voicemail: '200', countNew: '1' });
    setTimeout(function () {
      assert.strictEqual(srv.requests.length, 0);
      srv.close(done);
    }, 100);
  });
});

test('middleware down logs one warning and one info on recovery', function (done) {
  fakeServer(accept, function (tmp) {
    var port = tmp.port;
    tmp.close(function () {
      var ctx = setup(envFor(port), []);
      ctx.astProxy.emit('newCdr', { uniqueid: '2.1' });
      ctx.astProxy.emit('newCdr', { uniqueid: '2.2' });
      setTimeout(function () {
        assert.strictEqual(ctx.logger.count('warn'), 1);
        var infos = ctx.logger.count('info');
        var server = http.createServer(function (req, res) {
          req.resume();
          res.writeHead(202, { Connection: 'close' });
          res.end();
        });
        server.listen(port, '127.0.0.1', function () {
          ctx.astProxy.emit('newCdr', { uniqueid: '2.3' });
          ctx.astProxy.emit('newCdr', { uniqueid: '2.4' });
          setTimeout(function () {
            assert.strictEqual(ctx.logger.count('warn'), 1);
            assert.strictEqual(ctx.logger.count('info'), infos + 1);
            assert.strictEqual(ctx.logger.count('error'), 0);
            noSecrets(ctx.logger);
            server.close(done);
          }, 200);
        });
      }, 200);
    });
  });
});

test('an error status logs one warning', function (done) {
  fakeServer(fail, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', { uniqueid: '3.1' });
    ctx.astProxy.emit('newCdr', { uniqueid: '3.2' });
    setTimeout(function () {
      assert.strictEqual(srv.requests.length, 2);
      assert.strictEqual(ctx.logger.count('warn'), 1);
      noSecrets(ctx.logger);
      srv.close(done);
    }, 200);
  });
});

test('a response that never arrives times out once', function (done) {
  fakeServer(hang, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    ctx.astProxy.emit('newCdr', { uniqueid: '4.1' });
    setTimeout(function () {
      assert.strictEqual(ctx.logger.count('warn'), 1);
      assert.strictEqual(ctx.logger.count('error'), 0);
      noSecrets(ctx.logger);
      srv.close(done);
    }, 2400);
  });
});

test('at most 20 requests are open and drops are logged once', function (done) {
  fakeServer(hang, function (srv) {
    var ctx = setup(envFor(srv.port), []);
    var i;
    for (i = 0; i < 100; i++) {
      ctx.astProxy.emit('newCdr', { uniqueid: '5.' + i });
    }
    assert.strictEqual(ctx.logger.count('warn'), 1);
    setTimeout(function () {
      assert.strictEqual(srv.requests.length, 20);
      setTimeout(function () {
        assert.strictEqual(ctx.logger.count('warn'), 2);
        ctx.astProxy.emit('newCdr', { uniqueid: '5.100' });
        setTimeout(function () {
          assert.strictEqual(srv.requests.length, 21);
          srv.close(done);
        }, 200);
      }, 2000);
    }, 400);
  });
});

test('the listen address selects the host', function (done) {
  var seen = [];
  var original = http.request;
  var addresses = ['', '0.0.0.0:20038', 'localhost:20038', '127.0.0.1:20038', '[::]:20038', '192.0.2.10:20038'];
  addresses.forEach(function (address) {
    var env = envFor(20038);
    env.NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS = address;
    var ctx = setup(env, []);
    http.request = function (options) {
      seen.push(options.host + ':' + options.port);
      throw new Error('stop');
    };
    ctx.astProxy.emit('newCdr', { uniqueid: '6.1' });
    http.request = original;
  });
  assert.deepStrictEqual(seen, ['127.0.0.1:20038', '127.0.0.1:20038', '127.0.0.1:20038', '127.0.0.1:20038', '127.0.0.1:20038', '192.0.2.10:20038']);
  done();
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
