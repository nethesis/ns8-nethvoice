/**
 * Provides database functions.
 *
 * @module dbconn
 * @submodule plugins
 */

/**
 * The module identifier used by the logger.
 *
 * @property IDLOG
 * @type string
 * @private
 * @final
 * @readOnly
 * @default [plugins/dbconn_history]
 */
var IDLOG = '[plugins/dbconn_history]';

/**
 * The logger. It must have at least three methods: _info, warn and error._
 *
 * @property logger
 * @type object
 * @private
 * @default console
 */
var logger = console;

/**
 * The exported apis.
 *
 * @property apiList
 * @type object
 */
var apiList = {};

/**
 * The main architect dbconn component.
 *
 * @property compDbconnMain
 * @type object
 * @private
 */
var compDbconnMain;

/**
 * Set the main dbconn architect component.
 *
 * @method setCompDbconnMain
 * @param {object} comp The architect main dbconn component
 * @static
 */
function setCompDbconnMain(comp) {
  try {
    // check parameter
    if (typeof comp !== 'object') {
      throw new Error('wrong parameter');
    }

    compDbconnMain = comp;
    logger.log.info(IDLOG, 'main dbconn component has been set');

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

/**
 * Set the logger to be used.
 *
 * @method setLogger
 * @param {object} log The logger object. It must have at least
 * three methods: _info, warn and error_ as console object.
 * @static
 */
function setLogger(log) {
  try {
    if (typeof log === 'object' && typeof log.log.info === 'function' && typeof log.log.warn === 'function' && typeof log.log.error === 'function') {

      logger = log;
      logger.log.info(IDLOG, 'new logger has been set');

    } else {
      throw new Error('wrong logger object');
    }
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

function getHistoryRowValues(row) {
  if (row && row.dataValues) {
    return row.dataValues;
  }
  return row;
}

function extractVoicemailMailbox(lastdata, fallbackMailbox) {
  if (typeof lastdata === 'string' && lastdata !== '') {
    var mailboxMatch = lastdata.match(/([A-Za-z0-9*#+._-]+)@/);
    if (mailboxMatch && mailboxMatch[1]) {
      return mailboxMatch[1];
    }

    var firstToken = lastdata.split(',')[0];
    if (typeof firstToken === 'string' && firstToken !== '') {
      return firstToken.trim();
    }
  }

  if (typeof fallbackMailbox === 'string' && fallbackMailbox !== '') {
    return fallbackMailbox;
  }

  return '';
}

function normalizeMailboxValue(value) {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim().toLowerCase();
}

function isVoicemailMailboxAllowed(rowValues, allowedMailboxes) {
  if (!(allowedMailboxes instanceof Array) || allowedMailboxes.length === 0) {
    return true;
  }

  var mailbox = normalizeMailboxValue(extractVoicemailMailbox(rowValues.lastdata, rowValues.dst));
  if (mailbox === '') {
    return false;
  }

  return allowedMailboxes.some(function(allowedMailbox) {
    return normalizeMailboxValue(String(allowedMailbox || '')) === mailbox;
  });
}

function normalizeCallerValue(value) {
  if (typeof value !== 'string') {
    return '';
  }

  var trimmedValue = value.trim();
  if (trimmedValue === '') {
    return '';
  }

  var calleridMatch = trimmedValue.match(/<([^>]+)>/);
  if (calleridMatch && calleridMatch[1]) {
    trimmedValue = calleridMatch[1].trim();
  }

  return trimmedValue.replace(/[^0-9A-Za-z*#+]/g, '').toLowerCase();
}

function areCallerValuesCompatible(leftValue, rightValue) {
  var normalizedLeft = normalizeCallerValue(leftValue);
  var normalizedRight = normalizeCallerValue(rightValue);

  if (normalizedLeft === '' || normalizedRight === '') {
    return false;
  }

  var numericRegexp = /^[0-9]+$/;
  if (numericRegexp.test(normalizedLeft) && numericRegexp.test(normalizedRight)) {
    return normalizedLeft === normalizedRight ||
      normalizedLeft.slice(-normalizedRight.length) === normalizedRight ||
      normalizedRight.slice(-normalizedLeft.length) === normalizedLeft;
  }

  return normalizedLeft === normalizedRight;
}

function buildCallerCandidates(rowValues) {
  var candidates = [rowValues.src, rowValues.cnum, rowValues.clid];
  var uniqueCandidates = [];

  candidates.forEach(function(candidate) {
    var normalizedCandidate = normalizeCallerValue(candidate);
    if (normalizedCandidate !== '' && uniqueCandidates.indexOf(normalizedCandidate) === -1) {
      uniqueCandidates.push(normalizedCandidate);
    }
  });

  return uniqueCandidates;
}

function getCallAnchorTimestamp(rowValues) {
  var candidates = [rowValues.linkedid, rowValues.uniqueid, rowValues.time];

  for (var i = 0; i < candidates.length; i++) {
    var candidate = candidates[i];
    var timestamp = null;

    if (typeof candidate === 'string' && candidate !== '') {
      var match = candidate.match(/^(\d{10})/);
      if (match && match[1]) {
        timestamp = parseInt(match[1], 10);
      }
    } else if (typeof candidate === 'number') {
      timestamp = parseInt(candidate, 10);
    }

    if (!isNaN(timestamp) && timestamp > 0) {
      return timestamp;
    }
  }

  return null;
}

function getVoicemailTimeBounds(rowValues) {
  var callStart = getCallAnchorTimestamp(rowValues);
  var duration = parseInt(rowValues.duration, 10);

  if (callStart === null) {
    return null;
  }

  if (isNaN(duration) || duration < 0) {
    duration = 0;
  }

  return {
    from: Math.max(callStart - 300, 0),
    to: callStart + duration + 900
  };
}

function getCallEndTimestamp(rowValues) {
  var callStart = getCallAnchorTimestamp(rowValues);
  var duration = parseInt(rowValues.duration, 10);

  if (callStart === null) {
    return null;
  }

  if (isNaN(duration) || duration < 0) {
    duration = 0;
  }

  return callStart + duration;
}

function hasCloseVoicemailTimestamp(rowValues, matches, thresholdSeconds) {
  var callEndTimestamp = getCallEndTimestamp(rowValues);

  if (callEndTimestamp === null || !(matches instanceof Array) || matches.length === 0) {
    return false;
  }

  return matches.some(function(match) {
    var voicemailValues = getHistoryRowValues(match);
    var voicemailTimestamp = parseInt(voicemailValues.origtime, 10);

    if (isNaN(voicemailTimestamp)) {
      return false;
    }

    return Math.abs(voicemailTimestamp - callEndTimestamp) <= thresholdSeconds;
  });
}

function buildVoicemailMatchResult(hasMessage, messageId) {
  return {
    hasMessage: hasMessage === true,
    messageId: (hasMessage === true && messageId !== undefined && messageId !== null) ? String(messageId) : ''
  };
}

function findClosestVoicemailMatch(rowValues, matches, thresholdSeconds) {
  var callEndTimestamp = getCallEndTimestamp(rowValues);
  var closestMatch = null;
  var closestDistance = null;

  if (callEndTimestamp === null || !(matches instanceof Array) || matches.length === 0) {
    return null;
  }

  matches.forEach(function(match) {
    var voicemailValues = getHistoryRowValues(match);
    var voicemailTimestamp = parseInt(voicemailValues.origtime, 10);

    if (isNaN(voicemailTimestamp)) {
      return;
    }

    var distance = Math.abs(voicemailTimestamp - callEndTimestamp);
    if (distance > thresholdSeconds) {
      return;
    }

    if (closestDistance === null || distance < closestDistance) {
      closestDistance = distance;
      closestMatch = voicemailValues;
    }
  });

  return closestMatch;
}

/**
 * Runs a lookup of the voicemail enrichment. Without a deadline it is the
 * findAll it has always been. With one (a last legs request, see
 * getLastLegsPage) the same SELECT runs with the time left before the deadline
 * as its max_statement_time, and fails at once when there is none left (see
 * queryBeforeDeadline): it gives plain rows instead of instances.
 *
 * @param {object} model The model of the table.
 * @param {string} connKey The key of the connection of the table.
 * @param {object} options The options of findAll.
 * @param {object} [budget] The time budget of the request (see newTimeBudget).
 * @return {Promise} Resolved with the rows.
 * @private
 */
function findAllBeforeDeadline(model, connKey, options, budget) {
  if (budget === undefined) {
    compDbconnMain.incNumExecQueries();
    return model.findAll(options);
  }
  // the columns findAll reads when it is given none
  var sql = model.QueryInterface.QueryGenerator.selectQuery(model.getTableName(),
    Object.assign({ attributes: Object.keys(model.tableAttributes) }, options), model);
  return queryBeforeDeadline(compDbconnMain.dbConn[connKey], sql, {
    type: compDbconnMain.Sequelize.QueryTypes.SELECT
  }, budget);
}

function hasVoicemailMessage(rowValues, budget) {
  var voicemailModel = compDbconnMain.models[compDbconnMain.JSON_KEYS.VOICEMAIL];
  var mailbox = extractVoicemailMailbox(rowValues.lastdata, rowValues.dst);
  var timeBounds = getVoicemailTimeBounds(rowValues);
  var callerCandidates = buildCallerCandidates(rowValues);

  if (!voicemailModel || mailbox === '' || timeBounds === null) {
    return hasVoicemailMessageByCallerAndTime(voicemailModel, timeBounds, callerCandidates, budget);
  }

  return findAllBeforeDeadline(voicemailModel, compDbconnMain.JSON_KEYS.VOICEMAIL, {
    where: [
      'mailboxuser = ? AND origtime >= ? AND origtime <= ?',
      mailbox, String(timeBounds.from), String(timeBounds.to)
    ],
    attributes: ['callerid', 'origtime', 'id'],
    limit: 25
  }, budget).then(function(matches) {
    if (!matches || matches.length === 0) {
      return hasVoicemailMessageByCallerAndTime(voicemailModel, timeBounds, callerCandidates, budget);
    }

    var callerMatchedMatches = matches.filter(function(match) {
      var voicemailValues = getHistoryRowValues(match);

      if (callerCandidates.length === 0) {
        return false;
      }

      return callerCandidates.some(function(candidate) {
        return areCallerValuesCompatible(candidate, voicemailValues.callerid);
      });
    });

    if (callerMatchedMatches.length > 0) {
      var closestMailboxMatch = findClosestVoicemailMatch(rowValues, callerMatchedMatches, 10);
      if (closestMailboxMatch) {
        return buildVoicemailMatchResult(true, closestMailboxMatch.id);
      }
    }

    return buildVoicemailMatchResult(false, '');
  });
}

function hasVoicemailMessageByCallerAndTime(voicemailModel, timeBounds, callerCandidates, budget) {
  if (!voicemailModel || timeBounds === null || callerCandidates.length === 0) {
    return Promise.resolve(buildVoicemailMatchResult(false, ''));
  }

  return findAllBeforeDeadline(voicemailModel, compDbconnMain.JSON_KEYS.VOICEMAIL, {
    where: [
      'origtime >= ? AND origtime <= ?',
      String(timeBounds.from), String(timeBounds.to)
    ],
    attributes: ['callerid', 'origtime', 'id', 'mailboxuser'],
    limit: 50
  }, budget).then(function(matches) {
    if (!matches || matches.length === 0) {
      return buildVoicemailMatchResult(false, '');
    }

    var compatibleMatches = matches.filter(function(match) {
      var voicemailValues = getHistoryRowValues(match);

      return callerCandidates.some(function(candidate) {
        return areCallerValuesCompatible(candidate, voicemailValues.callerid);
      });
    });

    if (compatibleMatches.length !== 1) {
      return buildVoicemailMatchResult(false, '');
    }

    return buildVoicemailMatchResult(true, getHistoryRowValues(compatibleMatches[0]).id);
  });
}

// Linkedids per query when looking up the VoiceMail legs of a page of rows.
var VOICEMAIL_LOOKUP_CHUNK = 500;

// The columns of a VoiceMail leg that the enrichment reads: linkedid and
// uniqueid for the key of the leg, the others to check the mailbox and look up
// the message (see isVoicemailMailboxAllowed and hasVoicemailMessage). They
// are listed because linkedid and cnum are not columns of the cdr model: a
// findAll without them reads only the columns of the model, so the key of every
// leg had no linkedid and matched no row.
var VOICEMAIL_LEG_ATTRIBUTES = [
  'linkedid', 'uniqueid', 'lastapp', 'lastdata', 'dst', 'duration', 'src', 'cnum', 'clid'
];

function getLinkedVoicemailKey(linkedid, uniqueid) {
  return linkedid + '|' + uniqueid;
}

/**
 * Finds the VoiceMail leg of each row, the latest one when a leg reached the
 * mailbox more than once. One query per chunk of linkedids instead of one per
 * row: a history page used to cost as many queries as it had rows.
 *
 * @method findLinkedVoicemailRows
 * @param {array} rowsValues The plain history rows
 * @param {object} [budget] The time budget of the request (see newTimeBudget).
 * @return {Promise} Resolved with the VoiceMail legs keyed by linkedid and uniqueid
 * @private
 */
function findLinkedVoicemailRows(rowsValues, budget) {
  var historyModel = compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL];
  var linkedids = {};

  rowsValues.forEach(function(rowValues) {
    if (rowValues && rowValues.lastapp !== 'VoiceMail' && rowValues.linkedid && rowValues.uniqueid) {
      linkedids[rowValues.linkedid] = true;
    }
  });

  var ids = Object.keys(linkedids);
  if (!historyModel || ids.length === 0) {
    return Promise.resolve({});
  }

  var chunks = [];
  for (var i = 0; i < ids.length; i += VOICEMAIL_LOOKUP_CHUNK) {
    chunks.push(ids.slice(i, i + VOICEMAIL_LOOKUP_CHUNK));
  }

  return Promise.all(chunks.map(function(chunk) {
    return findAllBeforeDeadline(historyModel, compDbconnMain.JSON_KEYS.HISTORY_CALL, {
      where: ['linkedid IN (?) AND lastapp = "VoiceMail"', chunk],
      attributes: VOICEMAIL_LEG_ATTRIBUTES,
      order: 'calldate DESC'
    }, budget);
  })).then(function(chunkResults) {
    var voicemailRows = {};
    chunkResults.forEach(function(results) {
      results.forEach(function(result) {
        var values = getHistoryRowValues(result);
        var key = getLinkedVoicemailKey(values.linkedid, values.uniqueid);
        // Ordered by calldate DESC: the first one is the latest.
        if (!voicemailRows[key]) {
          voicemailRows[key] = values;
        }
      });
    });
    return voicemailRows;
  });
}

function enrichHistoryRowWithVoicemail(row, options, linkedVoicemailRows, budget) {
  var rowValues = getHistoryRowValues(row);
  var enrichOptions = options || {};

  if (!rowValues) {
    return Promise.resolve(row);
  }

  rowValues.reached_voicemail = rowValues.lastapp === 'VoiceMail';
  rowValues.has_voicemail_message = false;
  rowValues.voicemail_message_id = '';
  rowValues.normalized_disposition = rowValues.disposition;

  var linkedVoicemailRow = linkedVoicemailRows[getLinkedVoicemailKey(rowValues.linkedid, rowValues.uniqueid)];
  var voicemailCandidate = rowValues.reached_voicemail === true ? rowValues : linkedVoicemailRow;

  if (!voicemailCandidate || voicemailCandidate.lastapp !== 'VoiceMail') {
    return Promise.resolve(row);
  }

  // VoiceMail means the call reached a mailbox, not that a person answered it.
  rowValues.reached_voicemail = true;
  rowValues.normalized_disposition = 'NO ANSWER';

  if (!isVoicemailMailboxAllowed(voicemailCandidate, enrichOptions.allowedMailboxes)) {
    return Promise.resolve(row);
  }

  return hasVoicemailMessage(voicemailCandidate, budget).then(function(voicemailMatch) {
    rowValues.has_voicemail_message = voicemailMatch.hasMessage === true;
    rowValues.voicemail_message_id = voicemailMatch.messageId || '';
    return row;
  }, function(err) {
    logger.log.warn(IDLOG, 'checking voicemail message for history uniqueid "' + rowValues.uniqueid + '": ' + err.toString());
    return row;
  });
}

/**
 * Adds to each history row whether the call reached a mailbox and left a
 * message there. A lookup that fails leaves the row without the flags it would
 * have set (a warning is logged): the rows are answered anyway.
 *
 * With a deadline every lookup runs with the time left as its limit and none
 * starts after it: when the time runs out the rows go without the flags of the
 * lookups that did not complete, by the deadline.
 *
 * @param {array} results The history rows.
 * @param {object} [options] {allowedMailboxes}: the mailboxes whose messages are looked up.
 * @param {object} [budget] The time budget of the request (see newTimeBudget).
 * @return {Promise} Resolved with the same rows, once every lookup has settled.
 * @private
 */
function enrichHistoryResultsWithVoicemail(results, options, budget) {
  if (!(results instanceof Array) || results.length === 0) {
    return Promise.resolve(results);
  }

  return findLinkedVoicemailRows(results.map(getHistoryRowValues), budget).then(function(linkedVoicemailRows) {
    return linkedVoicemailRows;
  }, function(err) {
    logger.log.warn(IDLOG, 'searching linked voicemail CDR for history rows: ' + err.toString());
    return {};
  }).then(function(linkedVoicemailRows) {
    return Promise.all(results.map(function(row) {
      return enrichHistoryRowWithVoicemail(row, options, linkedVoicemailRows, budget);
    }));
  }).then(function() {
    return results;
  });
}

/**
 * Gets all the history sms of all the users into the interval time.
 * It can be possible to filter out the results specifying the filter. It search
 * the results into the _sms\_history_ database.
 *
 * @method getAllUserHistorySmsInterval
 * @param {object} data
 *   @param {string} data.from       The starting date of the interval in the YYYYMMDD format (e.g. 20130521)
 *   @param {string} data.to         The ending date of the interval in the YYYYMMDD format (e.g. 20130528)
 *   @param {string} [data.filter]   The filter to be used in the _recipient_ field. If it is
 *                                   omitted the function treats it as '%' string
 * @param {function} cb The callback function
 */
function getAllUserHistorySmsInterval(data, cb) {
  try {
    getHistorySmsInterval(data, cb);
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    cb(err);
  }
}

/**
 * Reads the queues whose "answered elsewhere" option is on: only the calls
 * through one of them are marked answered elsewhere, as the phones of their
 * members do. The option is in the FreePBX database, which the CDR connection
 * cannot read. On failure the CDR disposition is left as it is.
 *
 * @method getAnsweredElsewhereQueues
 * @param {function} cb Called with the queue numbers
 * @private
 */
// The option changes only when an administrator edits a queue: it is read again
// after this many milliseconds instead of on every history request.
var ANSWERED_ELSEWHERE_QUEUES_TTL = 60000;
var answeredElsewhereQueuesCache = null;

function getAnsweredElsewhereQueues(cb) {
  if (answeredElsewhereQueuesCache && Date.now() - answeredElsewhereQueuesCache.readAt < ANSWERED_ELSEWHERE_QUEUES_TTL) {
    cb(answeredElsewhereQueuesCache.queues);
    return;
  }
  var conn = compDbconnMain.dbConn && compDbconnMain.dbConn[compDbconnMain.JSON_KEYS.AMPUSERS];
  if (!conn) {
    logger.log.warn(IDLOG, 'no connection to read the queues that mark calls answered elsewhere');
    cb([]);
    return;
  }
  conn.query(
    'SELECT `id` FROM `queues_details` WHERE `keyword` = "answered_elsewhere" AND LOWER(`data`) IN ("1","yes")',
    function (err, results) {
      if (err) {
        logger.log.warn(IDLOG, 'reading the queues that mark calls answered elsewhere: ' + err.toString());
        cb([]);
        return;
      }
      var queues = results.map(function (row) {
        return String(row.id);
      }).filter(function (id) {
        return /^[0-9]+$/.test(id);
      });
      answeredElsewhereQueuesCache = { queues: queues, readAt: Date.now() };
      cb(queues);
    }
  );
}

/**
 * Runs a history query once the queues that mark calls answered elsewhere are
 * known. They are kept in data.answeredElsewhereQueues for the caller.
 *
 * @method withAnsweredElsewhereQueues
 * @param {function} query The history query
 * @return {function} The query, taking the same arguments
 * @private
 */
function withAnsweredElsewhereQueues(query) {
  return function (data, cb) {
    getAnsweredElsewhereQueues(function (queues) {
      if (data && typeof data === 'object') {
        data.answeredElsewhereQueues = queues;
      }
      query(data, cb);
    });
  };
}

// The call went through a queue whose "answered elsewhere" option is on.
function getAnsweredElsewhereQueueCondition(rowAlias, queues) {
  return 'EXISTS (' +
    'SELECT 1 FROM cdr AS queue_call ' +
    'WHERE queue_call.linkedid = ' + rowAlias + '.linkedid ' +
      'AND queue_call.lastapp = "Queue" ' +
      'AND queue_call.dst IN ("' + queues.join('","') + '")' +
  ')';
}

// A ring the member missed before answering a later one: he took the call himself.
function getOwnMissedRingCondition(rowAlias) {
  return '(' +
    rowAlias + '.disposition IN ("NO ANSWER","BUSY","FAILED") AND ' +
    rowAlias + '.channel LIKE "Local/%@from-queue-%;2" AND ' +
    'EXISTS (' +
      'SELECT 1 FROM cdr AS own_answer ' +
      'WHERE own_answer.linkedid = ' + rowAlias + '.linkedid ' +
        'AND own_answer.disposition = "ANSWERED" ' +
        'AND own_answer.channel LIKE "Local/%@from-queue-%;2" ' +
        'AND own_answer.dst = ' + rowAlias + '.dst ' +
        'AND own_answer.calldate >= ' + rowAlias + '.calldate' +
    ')' +
  ')';
}

function getAnsweredElsewhereCondition(rowAlias, queues) {
  if (!queues || queues.length === 0) {
    return 'FALSE';
  }
  return '(' +
    rowAlias + '.disposition IN ("NO ANSWER","BUSY","FAILED") AND ' +
    rowAlias + '.channel LIKE "Local/%@from-queue-%;2" AND ' +
    'EXISTS (' +
      'SELECT 1 FROM cdr AS answered ' +
      'WHERE answered.linkedid = ' + rowAlias + '.linkedid ' +
        'AND answered.uniqueid <> ' + rowAlias + '.uniqueid ' +
        'AND answered.disposition IN ("ANSWERED","ANSWERED_ELSEWHERE") ' +
        'AND (' +
          'answered.lastapp = "Queue" OR ' +
          'answered.channel LIKE "Local/%@from-queue-%;2"' +
        ')' +
    ') AND ' +
    getAnsweredElsewhereQueueCondition(rowAlias, queues) + ' AND ' +
    'NOT ' + getOwnMissedRingCondition(rowAlias) +
  ')';
}

function getEffectiveDisposition(rowAlias, queues) {
  return 'CASE WHEN ' + getAnsweredElsewhereCondition(rowAlias, queues) +
    ' THEN "ANSWERED_ELSEWHERE" ELSE ' + rowAlias + '.disposition END';
}

function getAnsweredByNumber(rowAlias) {
  return '(SELECT answered.dst FROM cdr AS answered ' +
    'WHERE answered.linkedid = ' + rowAlias + '.linkedid ' +
      'AND answered.uniqueid <> ' + rowAlias + '.uniqueid ' +
      'AND answered.disposition = "ANSWERED" ' +
      'AND answered.channel LIKE "Local/%@from-queue-%;2" ' +
    'ORDER BY answered.calldate DESC, answered.billsec DESC ' +
    'LIMIT 1)';
}

function getQueueNumber(rowAlias) {
  return '(SELECT queue_call.dst FROM cdr AS queue_call ' +
    'WHERE queue_call.linkedid = ' + rowAlias + '.linkedid ' +
      'AND queue_call.lastapp = "Queue" ' +
      'AND queue_call.dst <> ' + rowAlias + '.dst ' +
    'ORDER BY queue_call.calldate ASC ' +
    'LIMIT 1)';
}

var VOICEMAIL_DESTINATION_PREFIXES = ['*', 'vmb', 'vmu', 'vms', 'vmi'];

function getChannelExten(column) {
  return 'SUBSTRING_INDEX(SUBSTRING_INDEX(SUBSTRING_INDEX(' + column + ', "/", -1), "-", 1), "@", 1)';
}

function limitToCallsOfExtens(whereClause, extens, trunks) {
  if (extens.length === 0) {
    whereClause[0] += ' AND FALSE';
    return;
  }
  var destinations = extens.slice();
  VOICEMAIL_DESTINATION_PREFIXES.forEach(function(prefix) {
    extens.forEach(function(exten) {
      destinations.push(prefix + exten);
    });
  });
  whereClause[0] += ' AND EXISTS (' +
    'SELECT 1 FROM cdr AS group_leg ' +
    'WHERE group_leg.linkedid = cdr.linkedid ' +
      'AND (' + getChannelExten('group_leg.channel') + ' IN (?) ' +
        'OR ' + getChannelExten('group_leg.dstchannel') + ' IN (?) ' +
        'OR (group_leg.cnum IN (?) AND group_leg.channel NOT REGEXP ? AND group_leg.channel NOT LIKE "Local/%") ' +
        'OR (group_leg.dst IN (?) AND group_leg.dstchannel NOT REGEXP ? ' +
          'AND NOT (group_leg.channel REGEXP ? AND group_leg.dst = group_leg.did)) ' +
        'OR (group_leg.lastapp = "VoiceMail" AND group_leg.lastdata REGEXP ?))' +
  ')';
  whereClause.push(extens, extens, extens, trunks, destinations, trunks, trunks, '(^|&)(' + extens.join('|') + ')@');
}

/**
 * Get the history call of the specified endpoints into the interval time.
 * If the endpoints information is omitted, the results contains the
 * history call of all endpoints. Moreover, it can be possible to filter
 * the results specifying the filter and hide the phone numbers specifying
 * the privacy sequence to be used. It search the results into the
 * _asteriskcdrdb.cdr_ database.
 *
 * @method getHistoryCallInterval
 * @param {object} data
 *   @param {array}   data.endpoints    The endpoints involved in the research, e.g. the extesion
 *                                      identifiers. It is used to filter out the _cnum_ and _dst_ fields.
 *                                      If it is omitted the function treats it as ['%'] string. The '%'
 *                                      matches any number of characters, even zero character
 *   @param {string}  data.from         The starting date of the interval in the YYYYMMDD[HHmm[ss]] format (e.g. 20130521 or 201305210930)
 *   @param {string}  data.to           The ending date of the interval in the YYYYMMDD[HHmm[ss]] format (e.g. 20130528 or 201305280930)
 *   @param {boolean} data.recording    True if the data about recording audio file must be returned
 *   @param {string}  [data.filter]     The filter to be used in the _cnum, clid_ and _dst_ fields. If it is
 *                                      omitted the function treats it as '%' string
 *   @param {string}  [data.privacyStr] The sequence to be used to hide the numbers to respect the privacy
 *   @param {integer} [data.offset]     The results offset
 *   @param {integer} [data.limit]      The results limit
 *   @param {string}  [data.sort]       The sort field
 *   @param {string}  [data.direction]  The call direction
 *   @param {boolean} [removeLostCalls] True if you want to remove lost calls from the results
 * @param {function} cb The callback function
 */
/**
 * Returns the GROUP BY used by the history queries.
 *
 * Rows are normally aggregated per (uniqueid, linkedid, disposition). A ring
 * group dials all its members from the SAME channel, so their legs share one
 * uniqueid, and the ones that ended the same way collapse into a single row
 * before the caller ever sees them — the ringing members are lost, and the
 * columns of the survivor (dst, dstchannel, ...) are those of the first leg
 * of the group (see firstLeg). Adding the destination channel, which is the
 * member that was rung, keeps one row per leg for a caller that asked to
 * expand them.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @return {array} The columns to group by.
 * @private
 */
function historyGroupBy(data) {
  var group = ['uniqueid', 'linkedid', 'disposition'];
  if (data.expandLegs) {
    group.push('dstchannel');
  }
  return group;
}

/**
 * The legs of a group, the first one first: by calldate, then by the order in
 * which Asterisk wrote them (sequence), then by destination channel,
 * descending: for legs written at the same time without a sequence, the same
 * choice as MAX(dstchannel) for the unanswered legs of a ring group.
 *
 * @property FIRST_LEG_ORDER
 * @type string
 * @private
 */
var FIRST_LEG_ORDER = 'cdr.calldate ASC, cdr.sequence ASC, cdr.dstchannel DESC';

/**
 * Returns the value that an expression on the columns of a leg takes on the
 * first leg of the group.
 *
 * A group (see historyGroupBy) can hold several legs: the channel of a call
 * that was transferred has a leg for the answer and one for the transfer, with
 * different calldate and dstchannel. A column that is neither grouped nor
 * aggregated would take its value from whichever leg MariaDB reads first,
 * which changes with the access path: the same group could show the answer
 * leg in a query and the transfer leg in another. The row of a group is its
 * first leg instead, the start of the call, for every column that can differ
 * between its legs, so that they all come from the same leg: the time is the
 * one of the first calldate, the dstchannel, dst, lastapp... those of that leg.
 *
 * GROUP_CONCAT with LIMIT 1 returns one value, not a list: no separator to
 * escape and group_concat_max_len is far above the length of a column. It
 * skips NULL values: an expression that can be NULL goes through
 * firstLegOrNull.
 *
 * @param {string} expression An expression on the columns of the cdr table.
 * @return {string}
 * @private
 */
function firstLeg(expression) {
  return 'GROUP_CONCAT(' + expression + ' ORDER BY ' + FIRST_LEG_ORDER + ' LIMIT 1)';
}

/**
 * As firstLeg, for an expression that can be NULL (a subquery that finds
 * nothing): the NULL of the first leg stays NULL instead of letting the value
 * of a later leg through. An empty string is returned as NULL as well.
 *
 * @param {string} expression An expression on the columns of the cdr table.
 * @return {string}
 * @private
 */
function firstLegOrNull(expression) {
  return 'NULLIF(' + firstLeg('IFNULL(' + expression + ', "")') + ', "")';
}

/**
 * The time of a group: the calldate of its first leg (see firstLeg).
 *
 * @property GROUP_TIME
 * @type string
 * @private
 */
var GROUP_TIME = 'UNIX_TIMESTAMP(MIN(cdr.calldate))';

/**
 * Returns the ORDER BY of the history queries: the requested sort, then the
 * columns of the group, so that rows with the same time (or the same value of
 * the requested sort) come in the same order in every query, whatever the
 * access path.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @return {string}
 * @private
 */
function historyOrder(data) {
  var direction = getCallPageOrder(data) === 'ASC' ? ' ASC' : ' DESC';
  var keys = ['cdr.uniqueid', 'cdr.linkedid', 'cdr.disposition'];
  if (data.expandLegs) {
    keys.push('cdr.dstchannel');
  }
  return (data.sort ? data.sort : 'time desc') + ', ' + keys.map(function(key) {
    return key + direction;
  }).join(', ');
}

/**
 * Returns the order of the calls when a page is made of calls, not legs, or
 * null when the requested sort cannot be applied to whole calls.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @return {string|null} "ASC", "DESC" or null.
 * @private
 */
function getCallPageOrder(data) {
  var match = /^\s*time\s+(asc|desc)\s*$/i.exec(data.sort || 'time desc');
  return match ? match[1].toUpperCase() : null;
}

/**
 * Whether the caller asked for a page of calls (groupByCall): limit and offset
 * count calls, every leg of the calls in the page is returned, and count is the
 * number of calls. Without it a caller that groups the legs by linkedid has to
 * read the whole interval to build a single page.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @return {boolean}
 * @private
 */
function isCallPageRequest(data) {
  return (data.groupByCall === true || data.groupByCall === 'true') &&
    parseInt(data.limit, 10) > 0 &&
    getCallPageOrder(data) !== null;
}

/**
 * Appends to the where clause the condition that leaves out the audio test
 * (echo) legs, as the middleware does on the rows it receives. In SQL a call
 * made only of such legs is not counted and does not take a place in a page.
 *
 * @param {array} whereClause The where clause and its replacements, changed in place.
 * @param {string} [audioTest] The audio test feature code, e.g. "*41".
 * @private
 */
function excludeAudioTestLegs(whereClause, audioTest) {
  var code = typeof audioTest === 'string' ? audioTest.trim() : '';
  if (code === '') {
    return;
  }
  var pattern = '%' + code.replace(/[\\%_]/g, '\\$&') + '%';
  whereClause[0] += ' AND NOT (src LIKE ? OR dst LIKE ?)';
  whereClause.push(pattern, pattern);
}

// Legs read per call wanted in the first attempt to fill a page of calls: a
// call has about three legs, queue calls more.
var CALL_PAGE_LEGS_PER_CALL = 4;

/**
 * Returns the linkedids of a page of calls, in the order their first leg comes
 * when the legs are sorted by time: the order in which the middleware lists the
 * calls it groups. The legs are read along the calldate index and the reading
 * stops as soon as the page is full, instead of grouping every call of the
 * interval to sort them.
 *
 * @param {object} conn The CDR connection.
 * @param {array} whereClause The where clause selecting the legs that match the filters.
 * @param {string} order "ASC" or "DESC".
 * @param {number} offset The calls to skip.
 * @param {number} limit The calls of the page.
 * @return {Promise} Resolved with the linkedids of the page.
 * @private
 */
function readCallPage(conn, whereClause, order, offset, limit) {
  var wanted = offset + limit;

  function read(batch) {
    compDbconnMain.incNumExecQueries();
    return conn.query(
      'SELECT linkedid FROM cdr WHERE ' + whereClause[0] + ' ORDER BY calldate ' + order + ' LIMIT ' + batch,
      { replacements: whereClause.slice(1), type: compDbconnMain.Sequelize.QueryTypes.SELECT }
    ).then(function(legs) {
      var seen = {};
      var linkedids = [];
      legs.forEach(function(leg) {
        if (!seen[leg.linkedid]) {
          seen[leg.linkedid] = true;
          linkedids.push(leg.linkedid);
        }
      });
      // Calls with many legs: read further until the page is full or the legs end.
      if (linkedids.length < wanted && legs.length === batch) {
        return read(batch * CALL_PAGE_LEGS_PER_CALL);
      }
      return linkedids.slice(offset, wanted);
    });
  }

  return read(Math.max(wanted * CALL_PAGE_LEGS_PER_CALL, 100));
}

// On a long interval counting the calls takes longer than reading a page, and
// moving to another page asks for the same total again: it is kept for this
// many milliseconds, for the last searches only.
var CALL_COUNT_TTL = 60000;
var CALL_COUNT_CACHE_SIZE = 100;
var callCountCache = new Map();

/**
 * Returns the number of calls (distinct linkedids) of the legs that match the
 * where clause, reusing a count of the same search made in the last minute.
 *
 * @param {object} conn The CDR connection.
 * @param {array} whereClause The where clause selecting the legs that match the filters.
 * @return {Promise} Resolved with the number of calls.
 * @private
 */
function countCalls(conn, whereClause) {
  var key = JSON.stringify(whereClause);
  var cached = callCountCache.get(key);
  if (cached && Date.now() - cached.countedAt < CALL_COUNT_TTL) {
    return cached.count;
  }
  callCountCache.delete(key);
  if (callCountCache.size >= CALL_COUNT_CACHE_SIZE) {
    callCountCache.delete(callCountCache.keys().next().value);
  }

  compDbconnMain.incNumExecQueries();
  var count = conn.query(
    'SELECT COUNT(DISTINCT linkedid) AS count FROM cdr WHERE ' + whereClause[0],
    { replacements: whereClause.slice(1), type: compDbconnMain.Sequelize.QueryTypes.SELECT }
  ).then(function(results) {
    return results && results[0] ? parseInt(results[0].count, 10) : 0;
  });
  // Requests of the same search that arrive while counting wait for this count.
  callCountCache.set(key, { count: count, countedAt: Date.now() });
  count.catch(function() {
    if (callCountCache.get(key) && callCountCache.get(key).count === count) {
      callCountCache.delete(key);
    }
  });
  return count;
}

/**
 * Reads a page of calls: first the linkedids of the calls in the page (see
 * readCallPage) and their total, then the legs of those calls only. The cost
 * of a page depends on its size, not on the interval.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @param {array} whereClause The where clause selecting the legs that match the filters.
 * @param {boolean} wholeCalls True to return every leg of the calls in the page,
 *                             false to return only the legs that match.
 * @param {array} attributes The columns of a leg.
 * @param {object} [voicemailOptions] The options of the voicemail enrichment.
 * @param {function} cb Called with {count, rows}.
 * @private
 */
function getHistoryCallPage(data, whereClause, wholeCalls, attributes, voicemailOptions, cb) {
  var order = getCallPageOrder(data);
  var limit = parseInt(data.limit, 10);
  var offset = parseInt(data.offset, 10) > 0 ? parseInt(data.offset, 10) : 0;
  var conn = compDbconnMain.dbConn[compDbconnMain.JSON_KEYS.HISTORY_CALL];
  var done = false;
  var reply = function(err, res) {
    if (!done) {
      done = true;
      cb(err, res);
    }
  };

  var pageQuery = readCallPage(conn, whereClause, order, offset, limit);
  var countQuery = countCalls(conn, whereClause);

  Promise.all([pageQuery, countQuery]).then(function(results) {
    var linkedids = results[0];
    var count = results[1];
    if (linkedids.length === 0) {
      reply(null, { count: count, rows: [] });
      return;
    }

    var position = {};
    linkedids.forEach(function(linkedid, i) {
      position[linkedid] = i;
    });
    var legsWhere = wholeCalls ?
      ['linkedid IN (?)', linkedids] :
      ['(' + whereClause[0] + ') AND linkedid IN (?)'].concat(whereClause.slice(1), [linkedids]);

    compDbconnMain.incNumExecQueries();
    return compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL].findAll({
      where: legsWhere,
      attributes: attributes,
      group: historyGroupBy(data),
      // the order of the legs with the same time, kept by the sort below
      order: historyOrder(data)
    }).then(function(legs) {
      // The calls in page order, the legs of a call by time in the same direction.
      legs.sort(function(a, b) {
        var left = getHistoryRowValues(a);
        var right = getHistoryRowValues(b);
        var byCall = position[left.linkedid] - position[right.linkedid];
        if (byCall !== 0) {
          return byCall;
        }
        return order === 'ASC' ? left.time - right.time : right.time - left.time;
      });
      return enrichHistoryResultsWithVoicemail(legs, voicemailOptions);
    }).then(function(enrichedLegs) {
      reply(null, { count: count, rows: enrichedLegs });
    });
  }).catch(function(err) {
    logger.log.error(IDLOG, 'searching history call page between ' + data.from + ' to ' + data.to +
      ' with filter ' + data.filter + ': ' + err.toString());
    reply(err.toString());
  });
}

/**
 * Counts the rows of a history query. When the query was not paginated its
 * rows are all there is, and they are not read a second time to count them.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @param {array} rows The rows of the query.
 * @param {object} countOptions The options of the count query.
 * @return {Promise} Resolved with the number of rows.
 * @private
 */
function countHistoryRows(data, rows, countOptions) {
  if (!data.limit && !(parseInt(data.offset, 10) > 0)) {
    return Promise.resolve(rows.length);
  }
  compDbconnMain.incNumExecQueries();
  return compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL].count(countOptions).then(function(count) {
    return count.length;
  });
}

/**
 * Time, in milliseconds, that the statements of a last legs request may take
 * all together: the count, the windows, which can be read one after the
 * other, and the voicemail lookups of the page. It is below the 30 seconds after which the middleware gives up on the
 * request, so the database stops working for a client that is gone instead of
 * piling up the statements of the next requests.
 *
 * @property LAST_LEGS_TIME_BUDGET
 * @type number
 * @private
 */
var LAST_LEGS_TIME_BUDGET = 25000;

// The error of a statement stopped by max_statement_time.
var STATEMENT_TIMEOUT_MESSAGE = 'Query execution was interrupted (max_statement_time exceeded)';

/**
 * The time budget of a last legs request: its deadline, and the work of its
 * statements (see queryBeforeDeadline), which settles once each statement has
 * given its connection back to the pool.
 *
 * @param {number} ms The time, in milliseconds, the request may take.
 * @return {object} {deadline, work}
 * @private
 */
function newTimeBudget(ms) {
  return { deadline: Date.now() + ms, work: [] };
}

/**
 * Resolves once the work of every statement of the budget has settled, also
 * the work of the statements started meanwhile.
 *
 * @param {object} budget The time budget of the request (see newTimeBudget).
 * @return {Promise}
 * @private
 */
function settleTimeBudget(budget) {
  var count = budget.work.length;
  return Promise.all(budget.work).then(function() {
    return budget.work.length > count ? settleTimeBudget(budget) : undefined;
  });
}

function statementTimeout(reason) {
  return new Error(STATEMENT_TIMEOUT_MESSAGE + ': ' + reason);
}

/**
 * Runs a statement of a last legs request with the time left before the
 * deadline of the request as max_statement_time.
 *
 * The time a statement waits for a connection of the pool counts: the
 * connection is taken from the pool first (connectionManager.getConnection,
 * as a Sequelize transaction does) and the time left is computed once it is
 * there, right before the statement is sent on it (the "transaction" option
 * with only the connection, as Sequelize does to read the database version).
 * When the deadline comes while the statement still waits for its connection,
 * the caller gets the error of a statement stopped by the limit at once, and
 * the connection, when it comes, goes back to the pool without running the
 * statement. With no time left the statement fails at once. The connection is
 * given back once the statement has ended, whatever its result.
 *
 * @param {object} conn The Sequelize instance of the database.
 * @param {string} sql The statement.
 * @param {object} options The options of the query.
 * @param {object} budget The time budget of the request (see newTimeBudget).
 * @return {Promise} The query.
 * @private
 */
function queryBeforeDeadline(conn, sql, options, budget) {
  if (!(budget.deadline - Date.now() >= 1)) {
    // max_statement_time=0 would mean no limit at all
    return Promise.reject(statementTimeout('the request ran out of its time'));
  }
  var answered = false;
  var timer = null;
  return new Promise(function(resolve, reject) {
    var finish = function(fn, value) {
      if (!answered) {
        answered = true;
        clearTimeout(timer);
        fn(value);
      }
    };
    timer = setTimeout(function() {
      finish(reject, statementTimeout('the request ran out of its time waiting for a database connection'));
    }, budget.deadline - Date.now());

    var manager = conn.connectionManager;
    var work = Promise.resolve().then(function() {
      return manager.getConnection(options);
    }).then(function(connection) {
      var left = budget.deadline - Date.now();
      if (answered || !(left >= 1)) {
        finish(reject, statementTimeout('the request ran out of its time waiting for a database connection'));
        return manager.releaseConnection(connection);
      }
      clearTimeout(timer);
      compDbconnMain.incNumExecQueries();
      var query;
      try {
        query = conn.query('SET STATEMENT max_statement_time=' + (Math.floor(left) / 1000).toFixed(3) + ' FOR ' +
          sql.replace(/;\s*$/, ''), Object.assign({}, options, { transaction: { connection: connection } }));
      } catch (err) {
        query = Promise.reject(err);
      }
      return Promise.resolve(query).then(function(rows) {
        finish(resolve, rows);
      }, function(err) {
        finish(reject, err);
      }).then(function() {
        return manager.releaseConnection(connection);
      });
    }, function(err) {
      finish(reject, err);
    });
    budget.work.push(work.then(function() {}, function(err) {
      logger.log.error(IDLOG, 'giving a database connection back to the pool: ' + String(err));
    }));
  });
}

/**
 * Whether the caller asked for the last legs of the user in time order, with a
 * limit and without groupByCall: the request of the "Last calls" panel of the
 * CTI and of NethLink. Other sorts and unpaginated requests keep the plain query.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @return {boolean}
 * @private
 */
function isLastLegsRequest(data) {
  return !isCallPageRequest(data) &&
    parseInt(data.limit, 10) > 0 &&
    getCallPageOrder(data) !== null &&
    data.endpoints.length > 0;
}

/**
 * Whether the caller does not need the total (skipCount): counting reads every
 * leg of the interval, the page only the last ones.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @return {boolean}
 * @private
 */
function isCountSkipped(data) {
  return data.skipCount === true || data.skipCount === 'true';
}

/**
 * Reads, in calldate order, the first legs matched by the window clause and
 * returns their linkedids with the time of the last one read (the boundary).
 * It stops after "batch" legs: complete is true when there are no more.
 *
 * Every leg of the window has one of the extensions as cnum or as dst. Each of
 * them is read on its own along the (cnum, calldate) or (dst, calldate) index,
 * which gives the legs already in calldate order and stops after "batch" of
 * them: an OR of the two columns would read and sort every leg of the interval.
 * A leg found from both columns takes two places, which only shortens the window.
 *
 * @param {object} conn The CDR connection.
 * @param {array} windowClause The conditions on the leg itself, with their replacements.
 * @param {array} endpoints The extensions of the user.
 * @param {string} order "ASC" or "DESC".
 * @param {number} batch The legs to read.
 * @param {object} budget The time budget of the request (see newTimeBudget).
 * @return {Promise} Resolved with {linkedids, boundary, complete}.
 * @private
 */
function readLegWindow(conn, windowClause, endpoints, order, batch, budget) {
  var parts = [];
  var replacements = [];
  ['cnum', 'dst'].forEach(function(column) {
    endpoints.forEach(function(endpoint) {
      parts.push('(SELECT linkedid, calldate FROM cdr WHERE ' + column + ' = ? AND ' + windowClause[0] +
        ' ORDER BY calldate ' + order + ' LIMIT ' + batch + ')');
      replacements = replacements.concat([endpoint], windowClause.slice(1));
    });
  });
  return queryBeforeDeadline(conn,
    'SELECT linkedid, UNIX_TIMESTAMP(calldate) AS time FROM (' + parts.join(' UNION ALL ') +
      ') AS legs ORDER BY calldate ' + order + ' LIMIT ' + batch,
    { replacements: replacements, type: compDbconnMain.Sequelize.QueryTypes.SELECT },
    budget
  ).then(function(legs) {
    var seen = {};
    var linkedids = [];
    legs.forEach(function(leg) {
      if (!seen[leg.linkedid]) {
        seen[leg.linkedid] = true;
        linkedids.push(leg.linkedid);
      }
    });
    return {
      linkedids: linkedids,
      boundary: legs.length > 0 ? Number(legs[legs.length - 1].time) : null,
      complete: legs.length < batch
    };
  });
}

/**
 * Runs the history query (same columns, conditions, grouping and order as the
 * plain one) on the legs of the given calls only. The SQL is the one findAll
 * would run, with a time limit.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @param {array} whereClause The where clause of the history query.
 * @param {array} attributes The columns of a leg.
 * @param {array} linkedids The calls to read.
 * @param {object} budget The time budget of the request (see newTimeBudget).
 * @return {Promise} Resolved with the rows, as plain objects.
 * @private
 */
function readLegGroups(data, whereClause, attributes, linkedids, budget) {
  var model = compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL];
  var sql = model.QueryInterface.QueryGenerator.selectQuery(model.getTableName(), {
    where: ['(' + whereClause[0] + ') AND linkedid IN (?)'].concat(whereClause.slice(1), [linkedids]),
    attributes: attributes,
    group: historyGroupBy(data),
    order: historyOrder(data)
  }, model);
  return queryBeforeDeadline(compDbconnMain.dbConn[compDbconnMain.JSON_KEYS.HISTORY_CALL], sql, {
    type: compDbconnMain.Sequelize.QueryTypes.SELECT
  }, budget);
}

/**
 * Counts the rows of the history query, as countHistoryRows does, without
 * reading them back.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @param {array} whereClause The where clause of the history query.
 * @param {object} budget The time budget of the request (see newTimeBudget).
 * @return {Promise} Resolved with the number of rows.
 * @private
 */
function countHistoryLegs(data, whereClause, budget) {
  return queryBeforeDeadline(compDbconnMain.dbConn[compDbconnMain.JSON_KEYS.HISTORY_CALL],
    'SELECT COUNT(*) AS count FROM (SELECT 1 FROM cdr WHERE ' + whereClause[0] +
      ' GROUP BY ' + historyGroupBy(data).join(', ') + ') AS history_rows',
    { replacements: whereClause.slice(1), type: compDbconnMain.Sequelize.QueryTypes.SELECT },
    budget
  ).then(function(results) {
    return results && results[0] ? parseInt(results[0].count, 10) : 0;
  });
}

// Legs read in the first attempt to fill a page of last legs, per row wanted.
var LAST_LEGS_PER_ROW = 4;

/**
 * Last legs requests still running, by search. Each entry holds the callbacks
 * waiting for that search and, once it has failed, the error. An entry is kept
 * until its statements have settled, also after a failure, so that the same
 * search does not run a second copy beside the statements still in flight.
 *
 * @property pendingLastLegs
 * @type object
 * @private
 */
var pendingLastLegs = {};

/**
 * Calls a caller waiting for a last legs search. One that throws is logged and
 * does not keep the others from getting their answer.
 *
 * @param {function} cb The callback of the caller.
 * @param {string} [err] The error.
 * @param {object} [res] The result, already copied for this caller.
 * @private
 */
function answerLastLegsCaller(cb, err, res) {
  try {
    if (err) {
      cb(err);
    } else {
      cb(null, res);
    }
  } catch (cbErr) {
    logger.log.error(IDLOG, 'a caller of the last legs search failed on its answer: ' +
      (cbErr && cbErr.stack ? cbErr.stack : String(cbErr)));
  }
}

function copyHistoryResult(res) {
  return {
    count: res.count,
    rows: res.rows.map(function(row) {
      return Object.assign({}, getHistoryRowValues(row));
    })
  };
}

/**
 * Reads a page of the last legs of the user: the same rows, in the same order,
 * as the plain history query with its limit and offset, without running that
 * query on the whole interval.
 *
 * The legs of the user are read in calldate order along the indexes, with only
 * the conditions on the leg itself (windowClause), until the boundary: the
 * history query then runs on the calls of those legs only. Every row it returns
 * after the boundary (before it, in ascending order) is final, and every final
 * row is among them. When they are not enough to fill the page, a longer
 * window is read.
 *
 * Why, in descending order. The time of a row is the calldate of the first
 * leg of its group (see firstLeg), and that leg passes the where clause, so
 * the window clause too. Let b be the boundary, the calldate of the last leg
 * of the window:
 * - a row of the plain query with time t > b has its first leg F after b, and
 *   so every other leg of the group. Every read of the window that could find
 *   F (its cnum or dst column, one of the extensions) stops after F or after
 *   "batch" legs not earlier than F, and in the second case the boundary would
 *   not be earlier than F. So F, and the linkedid of F, is in the window, and
 *   the history query on the calls of the window reads every leg of that
 *   group: the row is there, with its values;
 * - a row of the history query on the calls of the window is the row of the
 *   plain query for its group, since a group never spans two calls and every
 *   leg of the call is read; with t > b it is one of the rows above. A group
 *   with a leg in the window and its first leg before the window has t <= b:
 *   it is left out and waits for a longer window, it never shows a later time.
 * In ascending order, with the inequalities reversed: t < b means that the
 * first leg is before b, so in the window (the same argument), and a group
 * whose first leg is in the window but whose time is not before b is left out.
 * The ORDER BY is the same as in the plain query and total (see historyOrder),
 * so the rows after the boundary come in the same order as there. Rows with
 * t = b can miss a leg read after the window, and wait for a longer one.
 *
 * The count is read only if the caller wants it (see isCountSkipped). Identical
 * requests that arrive while one is running wait for it instead of running the
 * same statements again.
 *
 * All the statements of the request share one deadline (LAST_LEGS_TIME_BUDGET):
 * each runs with the time left as its max_statement_time, and a longer window
 * that would start after the deadline fails as a statement stopped by the limit.
 * The voicemail lookups of the page get the time left too, but when they run
 * out of it the page is answered without the voicemail flags they would have
 * set, as after any other failed lookup (see enrichHistoryResultsWithVoicemail):
 * the rows are already read, the flags are a detail of a few of them.
 * Widening the window is not capped otherwise, nor does it fall back to the
 * plain query: that would read the whole interval, with no limit at all.
 *
 * The time a statement waits for a connection of the pool counts too (see
 * queryBeforeDeadline): the callers are answered by the deadline also when the
 * pool is busy.
 *
 * When a statement fails (the page read or the count), the callers are answered
 * at once and no further window is read, but the search stays registered until
 * the statement still in flight settles, or the one still waiting for its
 * connection gets it and gives it back: an identical request that comes in
 * meanwhile gets the same error instead of running the statements once more.
 * After a success the search goes at once, as every page and count statement
 * has ended: only a voicemail lookup can still wait for a connection then, and
 * it gives it back without running.
 *
 * @param {object} data The query parameters, as received by the caller.
 * @param {array} whereClause The where clause of the history query.
 * @param {array} windowClause The conditions on the leg itself, a superset of whereClause.
 * @param {array} attributes The columns of a leg.
 * @param {object} [voicemailOptions] The options of the voicemail enrichment.
 * @param {function} cb Called with {count, rows}; count is null when skipped.
 * @private
 */
function getLastLegsPage(data, whereClause, windowClause, attributes, voicemailOptions, cb) {
  var order = getCallPageOrder(data);
  var limit = parseInt(data.limit, 10);
  var offset = parseInt(data.offset, 10) > 0 ? parseInt(data.offset, 10) : 0;
  var wanted = offset + limit;
  var skipCount = isCountSkipped(data);
  var key = JSON.stringify([whereClause, windowClause, attributes, historyGroupBy(data), data.sort,
    offset, limit, skipCount, voicemailOptions]);

  var running = pendingLastLegs[key];
  if (running) {
    if (running.error !== null) {
      // The search has already failed and its last statement is still running:
      // the same error, without starting a copy of the search.
      logger.log.info(IDLOG, 'same last legs search failed and still settling: same error');
      Promise.resolve().then(function() {
        answerLastLegsCaller(cb, running.error);
      });
    } else {
      running.callbacks.push(cb);
      logger.log.info(IDLOG, 'same last legs search already running: waiting for it');
    }
    return;
  }
  var entry = { callbacks: [cb], error: null };
  pendingLastLegs[key] = entry;
  var budget = newTimeBudget(LAST_LEGS_TIME_BUDGET);

  var release = function() {
    if (pendingLastLegs[key] === entry) {
      delete pendingLastLegs[key];
    }
  };

  // Answers the callers waiting so far. After a success every statement has
  // ended and the entry goes; after a failure it stays with the error.
  var answer = function(err, res) {
    var waiting = entry.callbacks;
    entry.callbacks = [];
    if (err) {
      entry.error = err;
    } else {
      release();
    }
    waiting.forEach(function(fn) {
      answerLastLegsCaller(fn, err, err ? undefined : copyHistoryResult(res));
    });
  };

  // Each step checks that the search has not failed (the count, most likely)
  // before it starts the next statement.
  var readPage = function(batch) {
    if (entry.error !== null) {
      return Promise.resolve([]);
    }
    var conn = compDbconnMain.dbConn[compDbconnMain.JSON_KEYS.HISTORY_CALL];
    return readLegWindow(conn, windowClause, data.endpoints, order, batch, budget).then(function(win) {
      if (win.linkedids.length === 0 || entry.error !== null) {
        return [];
      }
      return readLegGroups(data, whereClause, attributes, win.linkedids, budget).then(function(rows) {
        var final = win.complete ? rows : rows.filter(function(row) {
          var time = Number(getHistoryRowValues(row).time);
          return order === 'DESC' ? time > win.boundary : time < win.boundary;
        });
        if (win.complete || final.length >= wanted) {
          return final.slice(offset, wanted);
        }
        return readPage(batch * LAST_LEGS_PER_ROW);
      });
    });
  };

  var settled = function(promise) {
    return promise.then(function() {}, function() {});
  };

  try {
    var countQuery = skipCount ? Promise.resolve(null) : countHistoryLegs(data, whereClause, budget);
    var pageQuery = readPage(Math.max(wanted * LAST_LEGS_PER_ROW, 100));
    // Promise.all rejects as soon as one of the two fails: the callers get the
    // error then, while the other statement may still be running.
    Promise.all([pageQuery, countQuery]).then(function(results) {
      // The voicemail lookups share the deadline: when it comes first, the rows
      // are answered without the voicemail flags they could not get.
      return enrichHistoryResultsWithVoicemail(results[0], voicemailOptions, budget).then(function(rows) {
        logger.log.info(IDLOG, rows.length + ' last legs' + (skipCount ? '' : ' of ' + results[1]) +
          ' searching history call interval between ' + data.from + ' to ' + data.to + ' and filter ' + data.filter);
        answer(null, { count: results[1], rows: rows });
      });
    }).catch(function(err) {
      logger.log.error(IDLOG, 'searching last legs between ' + data.from + ' to ' + data.to +
        ' with filter ' + data.filter + ': ' + err.toString());
      answer(err.toString());
    }).then(function() {
      // The page read and the count have settled, and every statement has
      // given its connection back, also one that was still waiting for it.
      return Promise.all([settled(pageQuery), settled(countQuery)]);
    }).then(function() {
      return settleTimeBudget(budget);
    }).then(release);
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    answer(err.toString());
    release();
  }
}

/**
 * Converts a bound of a history interval into a calldate. The bound is a day
 * in the YYYYMMDD format, optionally followed by the time in the HHmm or
 * HHmmss format (e.g. 20130521 or 201305210930). A day alone stands for all
 * of it, and an ending time without seconds includes its whole minute.
 * It throws an error if the bound is malformed or is not a real date and time.
 *
 * @param {string} value The bound of the interval
 * @param {boolean} isEnd True if it is the ending bound of the interval
 * @return {string} The calldate in the "YYYY-MM-DD HH:mm:ss" format.
 * @private
 */
function toCallDate(value, isEnd) {
  var bound = /^([0-9]{4})([0-9]{2})([0-9]{2})(?:([0-9]{2})([0-9]{2})([0-9]{2})?)?$/.exec(value);
  if (typeof value !== 'string' || bound === null) {
    throw new Error('wrong bound of the history interval: ' + value);
  }
  var year = parseInt(bound[1], 10);
  var month = parseInt(bound[2], 10);
  var day = parseInt(bound[3], 10);
  var date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error('wrong day in the history interval: ' + value);
  }
  var hours = bound[4] || (isEnd ? '23' : '00');
  var minutes = bound[5] || (isEnd ? '59' : '00');
  var seconds = bound[6] || (isEnd ? '59' : '00');
  if (parseInt(hours, 10) > 23 || parseInt(minutes, 10) > 59 || parseInt(seconds, 10) > 59) {
    throw new Error('wrong time in the history interval: ' + value);
  }
  return bound[1] + '-' + bound[2] + '-' + bound[3] + ' ' + hours + ':' + minutes + ':' + seconds;
}

function toCallDateInterval(from, to) {
  var interval = {
    from: from === undefined ? undefined : toCallDate(from, false),
    to: to === undefined ? undefined : toCallDate(to, true)
  };
  if (interval.from !== undefined && interval.to !== undefined && interval.from > interval.to) {
    throw new Error('the history interval starts after its end: ' + from + ' - ' + to);
  }
  return interval;
}

function getHistoryCallInterval(data, cb) {
  try {
    // check parameters
    if (typeof data !== 'object' ||
      typeof cb !== 'function' ||
      typeof data.recording !== 'boolean' ||
      typeof data.to !== 'string' ||
      typeof data.from !== 'string' ||
      !(data.endpoints instanceof Array) ||
      (typeof data.filter !== 'string' && data.filter !== undefined) ||
      (typeof data.privacyStr !== 'string' && data.privacyStr !== undefined) ||
      (typeof data.queue !== 'string' && data.queue !== undefined) ||
      (data.direction && data.direction !== 'in' && data.direction !== 'out' && data.direction !== 'lost')) {

      throw new Error('wrong parameters: ' + JSON.stringify(arguments));
    }

    // define the mysql field to be returned. The "recordingfile" field
    // is returned only if the "data.recording" argument is true
    var effectiveDisposition = getEffectiveDisposition('cdr', data.answeredElsewhereQueues);
    // Every column that can differ between the legs of a group is the one of
    // its first leg (see firstLeg); uniqueid and linkedid are grouped, the
    // durations aggregated.
    var attributes = [
      [GROUP_TIME, 'time'],
      [firstLeg('cdr.channel'), 'channel'], [firstLeg('cdr.dstchannel'), 'dstchannel'],
      'uniqueid', 'linkedid', [firstLeg('cdr.userfield'), 'userfield'],
      ['MAX(duration)','duration'], ['IF (MIN(disposition) = "ANSWERED", MAX(billsec), MIN(billsec))','billsec'],
      [compDbconnMain.Sequelize.literal(firstLeg(effectiveDisposition)), 'disposition'],
      [firstLeg('cdr.dcontext'), 'dcontext'], [firstLeg('cdr.lastapp'), 'lastapp'], [firstLeg('cdr.lastdata'), 'lastdata']
    ];
    if (data.recording === true) {
      attributes.push([firstLeg('cdr.recordingfile'), 'recordingfile']);
    }

    // if the privacy string is present, than hide the numbers
    if (data.privacyStr) {
      // the numbers are hidden
      attributes.push([firstLeg('CONCAT( SUBSTRING(cdr.cnum, 1, LENGTH(cdr.cnum) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")'), 'cnum']);
      attributes.push([firstLeg('CONCAT( SUBSTRING(cdr.src, 1, LENGTH(cdr.src) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")'), 'src']);
      attributes.push([firstLeg('CONCAT( SUBSTRING(cdr.dst, 1, LENGTH(cdr.dst) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")'), 'dst']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'cnam']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'clid']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'ccompany']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'dst_cnam']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'dst_ccompany']);

    } else {
      // the numbers are clear
      ['cnum', 'cnam', 'ccompany', 'src', 'dst', 'dst_cnam', 'dst_ccompany', 'clid'].forEach(function(column) {
        attributes.push([firstLeg('cdr.' + column), column]);
      });
    }

    // add "direction" ("in" | "out" | "lost" | "") based on data.endpoints presence on "src" and "dst"
    var extens = data.endpoints.map(function(el) {
      return '"' + el + '"';
    });
    attributes.push([compDbconnMain.Sequelize.literal(firstLeg(
        'IF ( (cdr.cnum IN (' + extens + ') AND cdr.dst NOT IN (' + extens + ')), "out", ' +
        '(IF ( (cdr.cnum NOT IN (' + extens + ') AND cdr.dst IN (' + extens + ')), "in", ""))' +
        ')')),
      'direction'
    ]);

    // add queue value if the call is through queue
    attributes.push([
      compDbconnMain.Sequelize.literal(firstLegOrNull(getQueueNumber('cdr'))),
      'queue'
    ]);
    // the same for every leg of the group: it looks at its linkedid and uniqueid only
    attributes.push([
      compDbconnMain.Sequelize.literal(getAnsweredByNumber('cdr')),
      'answered_by_num'
    ]);

    // check optional parameters
    if (data.filter === undefined) {
      data.filter = '%';
    }

    var interval = toCallDateInterval(data.from, data.to);
    data.from = interval.from;
    data.to = interval.to;
    // The where clause is made of the conditions on the leg itself (legsMatch:
    // the user extensions, the interval, the filter) and of the conditions that
    // look at the other legs of the call (legsConditions: correlated subqueries).
    // The first part alone selects a superset of the legs, cheap to read in
    // calldate order: see getLastLegsPage.
    var legsMatch;
    var legsConditions = '';
    var legsReplacements;
    var notSatellite = ' AND NOT (lastapp = "Stasis" AND lastdata = "satellite")';

    if (data.direction && data.direction === 'in') {

      legsMatch =
        '(cnum NOT IN (?) AND dst IN (?)) AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR ccompany LIKE ?)';
      legsConditions =
        (data.removeLostCalls ? ' AND ' + effectiveDisposition + ' NOT IN ("NO ANSWER","BUSY","FAILED")' : '');
      legsReplacements = [
        data.endpoints, data.endpoints,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    } else if (data.direction && data.direction === 'out') {

      legsMatch =
        '(cnum IN (?) AND dst NOT IN (?)) AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR dst_cnam LIKE ? OR dst_ccompany LIKE ?)';
      // Same opt-in as the "all directions" branch: this clause hides the
      // unanswered legs of a call that someone did answer, which for a queue or
      // ring group are the very legs the caller asked to expand. It stays on for
      // every other caller.
      legsConditions =
        (data.expandLegs ? '' :
          'AND (' + effectiveDisposition + ' NOT IN ("NO ANSWER","BUSY","FAILED")' +
          'OR (' + effectiveDisposition + ' IN ("NO ANSWER","BUSY","FAILED")' +
          'AND linkedid NOT IN (SELECT uniqueid FROM cdr AS b WHERE b.disposition IN ("ANSWERED","ANSWERED_ELSEWHERE") AND b.uniqueid = cdr.linkedid)))');
      legsReplacements = [
        data.endpoints, data.endpoints,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    } else if (data.direction && data.direction === 'lost') {

      legsMatch =
        '(cnum NOT IN (?) AND dst IN (?)) AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR ccompany LIKE ?)';
      legsConditions =
        ' AND ' + effectiveDisposition + ' IN ("NO ANSWER","BUSY","FAILED")' +
        'AND linkedid NOT IN (SELECT uniqueid FROM cdr AS b WHERE b.disposition IN ("ANSWERED","ANSWERED_ELSEWHERE") AND b.uniqueid = cdr.linkedid)';
      legsReplacements = [
        data.endpoints, data.endpoints,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    } else {

      legsMatch =
        '(cnum IN (?) OR dst IN (?)) AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR dst_cnam LIKE ? OR ccompany LIKE ? OR dst_ccompany LIKE ?)';
      // Unanswered legs are kept out unless the caller asks for them. They are
      // duplicates for anyone who lists calls as they come: a queue writes one
      // row per member it rang, and a ring group dials all its members from the
      // SAME channel, so all those legs share one uniqueid. Only a caller that
      // groups them back into one call per linkedid wants them, and it says so
      // with expandLegs.
      legsConditions =
        (data.expandLegs ? '' :
          ' AND (uniqueid,linkedid,disposition) NOT IN (SELECT uniqueid,linkedid,"NO ANSWER" disposition FROM cdr AS b WHERE b.disposition IN ("ANSWERED","ANSWERED_ELSEWHERE") AND b.uniqueid = cdr.uniqueid)' +
          ' AND ((uniqueid,linkedid,channel,dstchannel) IN (SELECT uniqueid,linkedid,MAX(channel),MAX(dstchannel) FROM cdr AS b WHERE b.uniqueid = cdr.uniqueid AND b.linkedid = cdr.linkedid AND disposition = "NO ANSWER" ) OR ' + effectiveDisposition + ' != "NO ANSWER")');
      legsReplacements = [
        data.endpoints, data.endpoints,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%",
        "%" + data.filter + "%", "%" + data.filter + "%"
      ];
    }

    var whereClause = [legsMatch + legsConditions + notSatellite].concat(legsReplacements);
    var windowClause = [legsMatch + notSatellite].concat(legsReplacements);

    // Without expandLegs the legs are listed as they come, not grouped into calls,
    // so the ring a member missed before answering a later one would read as a
    // call he lost (NethLink notifies it as one). Like the other unanswered legs
    // of an answered call, it is left out.
    if (!data.expandLegs && data.direction !== 'lost' &&
      data.answeredElsewhereQueues && data.answeredElsewhereQueues.length > 0) {
      whereClause[0] += ' AND NOT (' + getOwnMissedRingCondition('cdr') + ' AND ' +
        getAnsweredElsewhereQueueCondition('cdr', data.answeredElsewhereQueues) + ')';
    }

    if (data.queue) {
      whereClause[0] += ' AND ' + getQueueNumber('cdr') + ' = ?';
      whereClause.push(data.queue);
    }

    excludeAudioTestLegs(whereClause, data.audioTest);
    excludeAudioTestLegs(windowClause, data.audioTest);

    // NOTE: the personal history is deliberately NOT widened to whole calls the way
    // the switchboard one is (see getHistorySwitchCallInterval). Its clauses match
    // the legs the user is a party to, and selecting by linkedid instead would
    // return the legs between their colleagues as well — the detail the switchboard
    // view exists for, and which is gated there by the "switchboard cdr"
    // authorization that this endpoint does not require. For the same reason a
    // page of calls returns only the legs that match.
    if (isCallPageRequest(data)) {
      getHistoryCallPage(data, whereClause, false, attributes, { allowedMailboxes: data.endpoints }, cb);
      return;
    }

    // The last legs of the user (the "Last calls" panel of the CTI, NethLink).
    if (isLastLegsRequest(data)) {
      getLastLegsPage(data, whereClause, windowClause, attributes, { allowedMailboxes: data.endpoints }, cb);
      return;
    }

    // search
    compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL].findAll({
      where: whereClause,
      attributes: attributes,
      offset: (data.offset ? parseInt(data.offset) : 0),
      limit: (data.limit ? parseInt(data.limit) : null),
      group: historyGroupBy(data),
      order: historyOrder(data)

    }).then(function(results) {
      enrichHistoryResultsWithVoicemail(results, {
        allowedMailboxes: data.endpoints
      }).then(function(enrichedResults) {
        countHistoryRows(data, enrichedResults, {
            where: whereClause,
            group: historyGroupBy(data),
            attributes: attributes
            }).then(function(count) {
                const res = {
                  count: count,
                  rows: enrichedResults
                }
                logger.log.info(IDLOG, res.count + ' results searching switchboard history call interval between ' + 
                    data.from + ' to ' + data.to + ' and filter ' + data.filter);
                cb(null, res);
            }, function(err) { // manage the error
                logger.log.error(IDLOG, 'counting switchboard history call interval between ' + data.from + ' to ' + data.to +
                    ' with filter ' + data.filter + ': ' + err.toString());
                cb(err.toString());
            });
      }, function(err) {
        logger.log.error(IDLOG, 'enriching history call interval with voicemail data between ' + data.from + ' to ' + data.to +
          ' with filter ' + data.filter + ': ' + err.toString());
        cb(err.toString());
      });
      }, function(err) { // manage the error
      logger.log.error(IDLOG, 'searching switchboard history call interval between ' + data.from + ' to ' + data.to +
        ' with filter ' + data.filter + ': ' + err.toString());
      cb(err.toString());
    });

    compDbconnMain.incNumExecQueries();

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    cb(err.toString());
  }
}

/**
 * Get the all history calls into the interval time. It can be possible
 * to filter the results specifying the filter and hide the phone numbers
 * specifying the privacy sequence to be used. It search the results into
 * the _asteriskcdrdb.cdr_ database.
 *
 * @method getHistorySwitchCallInterval
 * @param {object} data
 *   @param {array}  [data.trunks]      The trunk identifiers list. It is used to filter out the _channel_
 *                                      and _dstchannel_ fields to get out the type "in" and "out".
 *                                      If it is omitted the function treats it as ['%'] string. The '%'
 *                                      matches any number of characters, even zero character
 *   @param {string}  data.from         The starting date of the interval in the YYYYMMDD[HHmm[ss]] format (e.g. 20130521 or 201305210930)
 *   @param {string}  data.to           The ending date of the interval in the YYYYMMDD[HHmm[ss]] format (e.g. 20130528 or 201305280930)
 *   @param {boolean} data.recording    True if the data about recording audio file must be returned
 *   @param {string}  [data.filter]     The filter to be used in the _cnum, clid_ and _dst_ fields. If it is
 *                                      omitted the function treats it as '%' string
 *   @param {string}  [data.privacyStr] The sequence to be used to hide the numbers to respect the privacy
 *   @param {integer} [data.offset]     The results offset
 *   @param {integer} [data.limit]      The results limit
 *   @param {string}  [data.sort]       The sort field
 *   @param {string}  [data.type]       The call type ("in" | "out" | "internal" | "lost")
 *   @param {boolean} [removeLostCalls] True if you want to remove lost calls from the results
 * @param {function} cb The callback function
 */
function getHistorySwitchCallInterval(data, cb) {
  try {
    // check parameters
    if (typeof data !== 'object' ||
      typeof cb !== 'function' ||
      typeof data.recording !== 'boolean' ||
      typeof data.to !== 'string' ||
      typeof data.from !== 'string' ||
      (data.trunks && !(data.trunks instanceof Array)) ||
      (data.memberExtens !== undefined && !(data.memberExtens instanceof Array)) ||
      (typeof data.filter !== 'string' && data.filter !== undefined) ||
      (typeof data.privacyStr !== 'string' && data.privacyStr !== undefined) ||
      (typeof data.queue !== 'string' && data.queue !== undefined) ||
      (data.type && data.type !== 'in' && data.type !== 'out' && data.type !== 'internal' && data.type !== 'lost')) {

      throw new Error('wrong parameters: ' + JSON.stringify(arguments));
    }

    // define the mysql field to be returned. The "recordingfile" field
    // is returned only if the "data.recording" argument is true
    // As in getHistoryCallInterval, the row of a group is its first leg.
    var attributes = [
      [GROUP_TIME, 'time'],
      [firstLeg('cdr.channel'), 'channel'], [firstLeg('cdr.dstchannel'), 'dstchannel'],
      'uniqueid', 'linkedid', [firstLeg('cdr.userfield'), 'userfield'],
      ['MAX(duration)','duration'], ['IF (MIN(disposition) = "ANSWERED", MAX(billsec), MIN(billsec))','billsec'], 'disposition',
      [firstLeg('cdr.dcontext'), 'dcontext'], [firstLeg('cdr.lastapp'), 'lastapp'], [firstLeg('cdr.lastdata'), 'lastdata']
    ];
    if (data.recording === true) {
      attributes.push([firstLeg('cdr.recordingfile'), 'recordingfile']);
    }

    attributes.push([compDbconnMain.Sequelize.literal('"cti"'), 'source']);

    // add "type" ("in" | "out" | "internal") based on trunks channel presence
    data.trunks = data.trunks.join('|');
    if (data.trunks.length === 0) {
      data.trunks = '%';
    }
    attributes.push([compDbconnMain.Sequelize.literal(firstLeg(
        'IF (cdr.dstchannel REGEXP "' + data.trunks + '", "out", ' +
        '(IF (cdr.channel REGEXP "' + data.trunks + '", "in", "internal"))' +
        ')')),
      'type'
    ]);

    // if the privacy string is present, than hide the numbers
    if (data.privacyStr) {
      // the numbers are hidden
      attributes.push([firstLeg('CONCAT( SUBSTRING(cdr.cnum, 1, LENGTH(cdr.cnum) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")'), 'cnum']);
      attributes.push([firstLeg('CONCAT( SUBSTRING(cdr.src, 1, LENGTH(cdr.src) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")'), 'src']);
      attributes.push([firstLeg('CONCAT( SUBSTRING(cdr.dst, 1, LENGTH(cdr.dst) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")'), 'dst']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'clid']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'cnam']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'ccompany']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'dst_cnam']);
      attributes.push(['CONCAT( "", "\\"' + data.privacyStr + '\\"")', 'dst_ccompany']);

    } else {
      // the numbers are clear
      ['cnum', 'cnam', 'ccompany', 'dst_cnam', 'dst_ccompany', 'src', 'dst', 'clid'].forEach(function(column) {
        attributes.push([firstLeg('cdr.' + column), column]);
      });
    }

    attributes.push([
      compDbconnMain.Sequelize.literal(firstLegOrNull(getQueueNumber('cdr'))),
      'queue'
    ]);

    // check optional parameters
    if (data.filter === undefined) {
      data.filter = '%';
    }

    data.extens = '("' + data.extens.join('","') + '")';
    var interval = toCallDateInterval(data.from, data.to);
    data.from = interval.from;
    data.to = interval.to;

    var whereClause;
    if (data.type === 'in') {

      whereClause = [
        '(' +
          'channel REGEXP ? OR ' +
          // include attended transfered calls
          '(' +
            'channel LIKE "Local/%;2" AND ' + // "Local/207@from-internal-000001f5;1"
            'cnum IN ' + data.extens + ' AND ' +
            'dst IN ' + data.extens + ' AND ' +
            'src NOT IN ' + data.extens +
          ')' +
          // end include attended transfered calls
        ') AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR ccompany LIKE ?)' +
        (data.removeLostCalls ? ' AND disposition NOT IN ("NO ANSWER","BUSY","FAILED")' : '') +
        ' AND NOT (lastapp = "Stasis" AND lastdata = "satellite")',
        data.trunks,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    } else if (data.type === 'out') {

      whereClause = [
        'dstchannel REGEXP ? AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR dst_cnam LIKE ? OR dst_ccompany LIKE ?)' +
        ' AND NOT (lastapp = "Stasis" AND lastdata = "satellite")',
        data.trunks,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    } else if (data.type === 'internal') {

      whereClause = [
        'channel NOT REGEXP ? AND ' +
        'channel NOT LIKE "%@from-queue-%" AND ' +
        'dstchannel NOT REGEXP ? AND ' +
        'src IN ' + data.extens + ' AND ' +
        'cnum IN ' + data.extens + ' AND ' +
        'dst IN ' + data.extens + ' AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR ccompany LIKE ? OR dst_cnam LIKE ? OR dst_ccompany LIKE ?) ' +
        // Same opt-in as the "all directions" branch: this clause hides the
        // unanswered legs of a call that someone did answer, which for a queue or
        // ring group are the very legs the caller asked to expand. It stays on for
        // every other caller.
        (data.expandLegs ? '' :
          'AND (disposition NOT IN ("NO ANSWER","BUSY","FAILED") OR (disposition IN ("NO ANSWER","BUSY","FAILED") AND linkedid NOT IN (SELECT uniqueid FROM cdr AS b WHERE disposition = "ANSWERED" AND b.uniqueid = cdr.linkedid)))') +
        ' AND NOT (lastapp = "Stasis" AND lastdata = "satellite")',
        data.trunks, data.trunks,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%",
        "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    }  else if (data.type === 'lost') {

      whereClause = [
        '(' +
          'channel REGEXP ? OR ' +
          // include attended transfered calls
          '(' +
            'channel LIKE "Local/%;2" AND ' + // "Local/207@from-internal-000001f5;1"
            'cnum IN ' + data.extens + ' AND ' +
            'dst IN ' + data.extens + ' AND ' +
            'src NOT IN ' + data.extens +
          ')' +
          // end include attended transfered calls
        ') AND ' +
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR ccompany LIKE ?) AND ' +
        'disposition IN ("NO ANSWER","BUSY","FAILED")' +
        'AND linkedid NOT IN (SELECT uniqueid FROM cdr AS b WHERE disposition = "ANSWERED" AND b.uniqueid = cdr.linkedid)' +
        ' AND NOT (lastapp = "Stasis" AND lastdata = "satellite")',
        data.trunks,
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%"
      ];

    } else {
      whereClause = [
        '(calldate>=? AND calldate<=?) AND ' +
        '(cnum LIKE ? OR clid LIKE ? OR dst LIKE ? OR cnam LIKE ? OR ccompany LIKE ? OR dst_cnam LIKE ? OR dst_ccompany LIKE ?)' +
        // Unanswered legs are kept out unless the caller asks for them. They are
        // duplicates for anyone who lists calls as they come: a queue writes one
        // row per member it rang, and a ring group dials all its members from the
        // SAME channel, so all those legs share one uniqueid. Only a caller that
        // groups them back into one call per linkedid wants them, and it says so
        // with expandLegs.
        (data.expandLegs ? '' :
          ' AND (uniqueid,linkedid,disposition) NOT IN (SELECT uniqueid,linkedid,"NO ANSWER" disposition FROM cdr AS b WHERE disposition = "ANSWERED" AND b.uniqueid = cdr.uniqueid)' +
          ' AND ((uniqueid,linkedid,channel,dstchannel) IN (SELECT uniqueid,linkedid,MAX(channel),MAX(dstchannel) FROM cdr AS b WHERE b.uniqueid = cdr.uniqueid AND b.linkedid = cdr.linkedid AND disposition = "NO ANSWER" ) OR disposition != "NO ANSWER")') +
        ' AND NOT (lastapp = "Stasis" AND lastdata = "satellite")',
        data.from, data.to,
        "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%", "%" + data.filter + "%",
        "%" + data.filter + "%", "%" + data.filter + "%"
      ];
    }

    if (data.queue) {
      whereClause[0] += ' AND ' + getQueueNumber('cdr') + ' = ?';
      whereClause.push(data.queue);
    }

    if (data.memberExtens) {
      limitToCallsOfExtens(whereClause, data.memberExtens, data.trunks);
    }

    excludeAudioTestLegs(whereClause, data.audioTest);

    // A page of calls is selected by the clauses above and returns every leg of
    // those calls when the caller asked for them, like the query below.
    if (isCallPageRequest(data)) {
      getHistoryCallPage(data, whereClause, !!data.expandLegs, attributes, undefined, cb);
      return;
    }

    // With expandLegs the caller groups a call's legs back into one row, so the
    // filter has to select CALLS, not legs. Every clause above matches leg by
    // leg — a direction filter keeps only the leg carrying the trunk — so a queue
    // or ring-group call came back as a single row with nothing left to expand.
    //
    // It wraps the clauses built above, the queue filter included, so a call is
    // returned whole whenever any of its legs matches.
    if (data.expandLegs && whereClause && whereClause.length) {
      whereClause = ['linkedid IN (SELECT linkedid FROM cdr WHERE ' + whereClause[0] + ')']
        .concat(whereClause.slice(1));
    }

    // search
    compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL].findAll({
      where: whereClause,
      attributes: attributes,
      offset: (data.offset ? parseInt(data.offset) : 0),
      limit: (data.limit ? parseInt(data.limit) : null),
      group: historyGroupBy(data),
      order: historyOrder(data)

    }).then(function(results) {
      enrichHistoryResultsWithVoicemail(results).then(function(enrichedResults) {
        countHistoryRows(data, enrichedResults, {
            where: whereClause,
            group: historyGroupBy(data),
            attributes: attributes
             }).then(function(count) {
                const res = {
                  count: count,
                  rows: enrichedResults
                }
                logger.log.info(IDLOG, res.count + ' results searching switchboard history call interval between ' +
                    data.from + ' to ' + data.to + ' and filter ' + data.filter);
                cb(null, res);
            }, function(err) { // manage the error
                logger.log.error(IDLOG, 'counting switchboard history call interval between ' + data.from + ' to ' + data.to +
                    ' with filter ' + data.filter + ': ' + err.toString());
                cb(err.toString());
            });
      }, function(err) {
        logger.log.error(IDLOG, 'enriching switchboard history call interval with voicemail data between ' + data.from + ' to ' + data.to +
          ' with filter ' + data.filter + ': ' + err.toString());
        cb(err.toString());
      });
      }, function(err) { // manage the error
      logger.log.error(IDLOG, 'searching switchboard history call interval between ' + data.from + ' to ' + data.to +
        ' with filter ' + data.filter + ': ' + err.toString());
      cb(err.toString());
    });

    compDbconnMain.incNumExecQueries();

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    cb(err.toString());
  }
}

// Days of history searched for the queues of a user when no interval is given.
var HISTORY_QUEUES_DEFAULT_DAYS = 30;

function formatHistoryDay(date) {
  return date.getFullYear() +
    ('0' + (date.getMonth() + 1)).slice(-2) +
    ('0' + date.getDate()).slice(-2);
}

/**
 * Returns the queues the calls of the endpoints went through in the interval.
 * Without an interval it searched the whole history of the user, which took
 * tens of seconds on a large CDR.
 *
 * @method getHistoryQueues
 * @param {object} data
 *   @param {array}  data.endpoints The endpoints of the user
 *   @param {string} [data.from]    The starting date of the interval in the YYYYMMDD[HHmm[ss]] format,
 *                                  by default HISTORY_QUEUES_DEFAULT_DAYS days ago
 *   @param {string} [data.to]      The ending date of the interval in the YYYYMMDD[HHmm[ss]] format, by default today
 * @param {function} cb The callback function
 */
function getHistoryQueues(data, cb) {
  try {
    if (typeof data !== 'object' ||
      typeof cb !== 'function' ||
      !(data.endpoints instanceof Array) ||
      (data.from !== undefined && typeof data.from !== 'string') ||
      (data.to !== undefined && typeof data.to !== 'string')) {

      throw new Error('wrong parameters: ' + JSON.stringify(arguments));
    }

    var to = toCallDate(data.to || formatHistoryDay(new Date()), true);
    var from = toCallDate(data.from || formatHistoryDay(new Date(Date.now() - HISTORY_QUEUES_DEFAULT_DAYS * 86400000)), false);

    compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL].findAll({
      where: [
        'linkedid IN (' +
          'SELECT linkedid FROM cdr AS history_filter ' +
          'WHERE (history_filter.cnum IN (?) OR history_filter.dst IN (?)) ' +
            'AND history_filter.calldate >= ? AND history_filter.calldate <= ?' +
        ') AND ' +
        'calldate >= ? AND calldate <= ? AND ' +
        'lastapp = "Queue" AND dst <> ""',
        data.endpoints, data.endpoints, from, to, from, to
      ],
      attributes: [
        ['DISTINCT(dst)', 'queue']
      ],
      raw: true
    }).then(function(results) {
      cb(null, results);
    }, function(err) {
      logger.log.error(IDLOG, 'searching history queues for endpoints ' + data.endpoints +
        ': ' + err.toString());
      cb(err.toString());
    });

    compDbconnMain.incNumExecQueries();

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    cb(err.toString());
  }
}


/**
 * Get the history sms sent by the specified user into the interval time.
 * If the username information is omitted, the results contains the
 * history sms of all users. Moreover, it can be possible to filter
 * the results specifying the filter. It search the results into the
 * _sms_history_ database.
 *
 * @method getHistorySmsInterval
 * @param {object} data
 *   @param {string} [data.username] The user involved in the research. It is used to filter
 *                                   out the _sender_. If it is omitted the function treats it as '%' string. The '%'
 *                                   matches any number of characters, even zero character.
 *   @param {string} data.from       The starting date of the interval in the YYYYMMDD format (e.g. 20130521)
 *   @param {string} data.to         The ending date of the interval in the YYYYMMDD format (e.g. 20130528)
 *   @param {string} [data.filter]   The filter to be used in the _destination_ field. If it is
 *                                   omitted the function treats it as '%' string
 * @param {function} cb              The callback function
 */
function getHistorySmsInterval(data, cb) {
  try {
    // check parameters
    if (typeof data !== 'object' || typeof cb !== 'function' || typeof data.to !== 'string' || typeof data.from !== 'string' || (typeof data.username !== 'string' && data.username !== undefined) || (typeof data.filter !== 'string' && data.filter !== undefined)) {

      throw new Error('wrong parameters: ' + JSON.stringify(arguments));
    }

    // the mysql operator for the sender field
    var operator = '=';

    // check optional parameters
    if (data.filter === undefined) {
      data.filter = '%';
    }
    if (data.username === undefined) {
      data.username = '%';
      operator = ' LIKE ';
    }

    // define the mysql fields to be returned
    var attributes = [
      ['DATE_FORMAT(date, "%d/%m/%Y")', 'datesent'],
      ['DATE_FORMAT(date, "%H:%i:%S")', 'timesent'],
      'id', 'status'
    ];

    // if the privacy string is present, than hide the numbers and names
    if (data.privacyStr) {
      // the numbers and names are hidden
      attributes.push(['CONCAT( SUBSTRING(destination, 1, LENGTH(destination) - ' + data.privacyStr.length + '), "' + data.privacyStr + '")', 'destination']);
      attributes.push(['CONCAT( "", "' + data.privacyStr + '")', 'sender']);
      attributes.push(['CONCAT( "", "' + data.privacyStr + '")', 'text']);

    } else {
      // the numbers and names are clear
      attributes.push('destination');
      attributes.push('sender');
      attributes.push('text');
    }

    // search
    compDbconnMain.models[compDbconnMain.JSON_KEYS.SMS_HISTORY].findAll({
      where: [
        'sender' + operator + '? AND ' +
        '(DATE(date)>=? AND DATE(date)<=?) AND ' +
        '(destination LIKE ?)',
        data.username,
        data.from, data.to,
        data.filter
      ],
      attributes: attributes

    }).then(function(results) {

      // extract results to return in the callback function
      var i;
      for (i = 0; i < results.length; i++) {
        results[i] = results[i].selectedValues;
      }

      logger.log.info(IDLOG, results.length + ' results searching history sms interval between ' +
        data.from + ' to ' + data.to + ' sent by username "' + data.username + '" and filter ' + data.filter);
      cb(null, results);

    }, function(err) { // manage the error

      logger.log.error(IDLOG, 'searching history sms interval between ' + data.from + ' to ' + data.to +
        ' sent by username "' + data.username + '" and filter ' + data.filter + ': ' + err.toString());
      cb(err.toString());
    });

    compDbconnMain.incNumExecQueries();

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    cb(err);
  }
}

/**
 * Checks if at least one of the specified extension of the list is involved in the recorded call.
 *
 * @method isAtLeastExtenInCall
 * @param {string}   uniqueid   The call identifier: is the _uniqueid_ field of the _asteriskcdrdb.cdr_ database table
 * @param {array}    extensions The list of the extensions to check
 * @param {function} cb         The callback function. If none of the extensions is involved in the call, the callback
 *                              is called with a false boolean value. Otherwise it is called with the entry of the database
 */
function isAtLeastExtenInCall(uniqueid, extensions, cb) {
  try {
    // check parameters
    if (typeof cb !== 'function' || typeof uniqueid !== 'string' || !(extensions instanceof Array)) {
      throw new Error('wrong parameters: ' + JSON.stringify(arguments));
    }

    compDbconnMain.models[compDbconnMain.JSON_KEYS.HISTORY_CALL].find({
      where: [
        'uniqueid=? AND ' +
        '(cnum IN (?) OR dst IN (?))',
        uniqueid, extensions, extensions
      ],
      attributes: [
        ['DATE_FORMAT(calldate, "%Y")', 'year'],
        ['DATE_FORMAT(calldate, "%m")', 'month'],
        ['DATE_FORMAT(calldate, "%d")', 'day'],
        ['recordingfile', 'filename']
      ]

    }).then(function(result) {

      // extract result to return in the callback function
      if (result && result.dataValues) {
        logger.log.info(IDLOG, 'at least one extensions ' + extensions.toString() + ' is involved in the call with uniqueid ' + uniqueid);
        cb(null, result.dataValues);

      } else {
        logger.log.info(IDLOG, 'none of the extensions ' + extensions.toString() + ' is involved in the call with uniqueid ' + uniqueid);
        cb(null, false);
      }

    }, function(err) { // manage the error

      logger.log.error(IDLOG, 'checking if at least one extension of ' + extensions.toString() + ' is involved in the call with uniqueid ' + uniqueid);
      cb(err.toString());
    });

    compDbconnMain.incNumExecQueries();

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
    cb(err.toString());
  }
}

apiList.isAtLeastExtenInCall = isAtLeastExtenInCall;
apiList.getHistorySmsInterval = getHistorySmsInterval;
apiList.getHistoryCallInterval = withAnsweredElsewhereQueues(getHistoryCallInterval);
apiList.getHistorySwitchCallInterval = getHistorySwitchCallInterval;
apiList.getHistoryQueues = getHistoryQueues;
apiList.toCallDateInterval = toCallDateInterval;
apiList.getAllUserHistorySmsInterval = getAllUserHistorySmsInterval;

// public interface
exports.apiList = apiList;
exports.setLogger = setLogger;
exports.setCompDbconnMain = setCompDbconnMain;
