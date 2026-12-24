var http = require('http');

var IDLOG = '[notifier]';
var PATH = '/admin/notifications/events';
var TIMEOUT_MSEC = 2000;
var MAX_OPEN_REQUESTS = 20;
var NEW_MESSAGE_MAX_AGE_SEC = 300;
var LAST_MESSAGES_LIMIT = 5;
var CDR_MERGE_MSEC = 500;
var MAX_PENDING_CDRS = 1000;
var LOCAL_HOSTS = ['', '0.0.0.0', '127.0.0.1', 'localhost', '::'];

var logger = console;
var compAstProxy;
var compVoicemail;
var compDbconn;
var target;
var openRequests = { cdr: 0, voicemail: 0 };
var pendingCdrs = Object.create(null);
var pendingCdrCount = 0;
var dropping = false;
var failing = false;

function setLogger(log) {
  try {
    if (typeof log === 'object' &&
      typeof log.log.info === 'function' &&
      typeof log.log.warn === 'function' &&
      typeof log.log.error === 'function') {

      logger = log;

    } else {
      throw new Error('wrong logger object');
    }
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

function setAstProxy(comp) {
  compAstProxy = comp;
}

function setVoicemail(comp) {
  compVoicemail = comp;
}

function setDbconn(comp) {
  compDbconn = comp;
}

function getHost(listenAddress) {
  var host = String(listenAddress || '').replace(/:\d*$/, '').replace(/^\[|\]$/g, '');
  return LOCAL_HOSTS.indexOf(host) === -1 ? host : '127.0.0.1';
}

function requestFailed(reason) {
  if (!failing) {
    failing = true;
    logger.log.warn(IDLOG, 'sending events to the middleware is failing: ' + reason);
  }
}

function requestSucceeded() {
  if (failing) {
    failing = false;
    logger.log.info(IDLOG, 'sending events to the middleware works again');
  }
}

function eventDropped() {
  if (!dropping) {
    dropping = true;
    logger.log.warn(IDLOG, 'too many events for the middleware: dropping them');
  }
}

function errorName(err) {
  var name = err && (err.code || err.name);
  var prefix = /^[A-Za-z]*Error\b/.exec(String(err));
  return name || (prefix ? prefix[0] : 'unknown error');
}

function post(event) {
  var kind = event.event === 'cdr' ? 'cdr' : 'voicemail';
  if (openRequests[kind] >= MAX_OPEN_REQUESTS) {
    eventDropped();
    return;
  }

  var body = JSON.stringify(event);
  var finished = false;
  var timer;
  var req;

  function done(failure) {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(timer);
    openRequests[kind]--;
    if (openRequests.cdr + openRequests.voicemail === 0) {
      dropping = false;
    }
    if (failure) {
      requestFailed(failure);
    } else {
      requestSucceeded();
    }
  }

  openRequests[kind]++;
  try {
    req = http.request({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: PATH,
      headers: {
        'Authorization': 'Bearer ' + target.token,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, function (res) {
      var failure = res.statusCode >= 200 && res.statusCode < 300 ? null : 'status ' + res.statusCode;
      res.on('end', function () {
        done(failure);
      });
      res.resume();
    });
    req.on('error', function (err) {
      done(err.code || 'request error');
    });
    timer = setTimeout(function () {
      done('timeout');
      req.abort();
    }, TIMEOUT_MSEC);
    req.end(body);
  } catch (err) {
    done(err.code || 'request error');
  }
}

function postCdr(uniqueid) {
  try {
    delete pendingCdrs[uniqueid];
    pendingCdrCount--;
    post({ event: 'cdr', uniqueid: uniqueid });
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

function onNewCdr(data) {
  try {
    if (!data || !data.uniqueid) {
      return;
    }
    var uniqueid = String(data.uniqueid);
    if (pendingCdrs[uniqueid]) {
      return;
    }
    if (pendingCdrCount >= MAX_PENDING_CDRS) {
      eventDropped();
      return;
    }
    pendingCdrs[uniqueid] = true;
    pendingCdrCount++;
    setTimeout(postCdr, CDR_MERGE_MSEC, uniqueid);
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

function postRecentMessage(row, now) {
  var id = Number(row.id);
  var duration = Number(row.duration);
  var origtime = Number(row.origtime);

  if (id > 0 && now - (origtime + duration) <= NEW_MESSAGE_MAX_AGE_SEC) {
    post({
      event: 'voicemail_new',
      mailbox: String(row.mailboxuser),
      id: id,
      callerid: String(row.callerid || ''),
      duration: duration,
      origtime: origtime
    });
  }
}

function onNewVoiceMessage(data) {
  try {
    if (!data || !data.voicemail || !(Number(data.countNew) > 0)) {
      return;
    }
    compDbconn.getVoicemailMsg(String(data.voicemail), 'inbox', 0, LAST_MESSAGES_LIMIT, function (err, results) {
      try {
        if (err) {
          logger.log.warn(IDLOG, 'cannot read the new voice messages of a mailbox: ' + errorName(err));
          return;
        }
        var now = Math.floor(Date.now() / 1000);
        results.rows.forEach(function (row) {
          postRecentMessage(row, now);
        });
      } catch (err1) {
        logger.log.error(IDLOG, err1.stack);
      }
    });
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

function onUpdateNewVoiceMessages(data) {
  try {
    if (data && data.voicemail && Number(data.countNew) >= 0) {
      post({ event: 'voicemail_update', mailbox: String(data.voicemail), new_count: Number(data.countNew) });
    }
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

function start() {
  try {
    var port = parseInt(process.env.NETHVOICE_MIDDLEWARE_PORT, 10);
    var token = process.env.NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN;

    if (!port || !token) {
      logger.log.warn(IDLOG, 'middleware port or token not set: events are not sent');
      return;
    }
    target = {
      host: getHost(process.env.NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS),
      port: port,
      token: token
    };
    compAstProxy.on(compAstProxy.EVT_NEW_CDR, onNewCdr);
    compVoicemail.on(compVoicemail.EVT_NEW_VOICE_MESSAGE, onNewVoiceMessage);
    compVoicemail.on(compVoicemail.EVT_UPDATE_NEW_VOICE_MESSAGES, onUpdateNewVoiceMessages);
    logger.log.info(IDLOG, 'call and voicemail events are sent to the middleware');
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

exports.setLogger = setLogger;
exports.setAstProxy = setAstProxy;
exports.setVoicemail = setVoicemail;
exports.setDbconn = setDbconn;
exports.start = start;
