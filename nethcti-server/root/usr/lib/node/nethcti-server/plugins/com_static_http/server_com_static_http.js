/**
 * Provides the REST server for serving static files as images, css files and so on.
 *
 * @module com_static_http
 * @main arch_com_static_http
 */

/**
 * Provides the REST server.
 *
 * @class server_com_static_http
 */
var fs = require('fs');
var url = require('url');
var http = require('http');
var path = require('path');
var crypto = require('crypto');
var nodeStatic = require('node-static');

/**
 * Lifetime of a temporary file copied into the webroot to be downloaded.
 * After this time the file is deleted even if nobody fetched it.
 *
 * @property TMP_FILE_TTL
 * @type number
 * @private
 * @final
 * @readOnly
 * @default 300000
 */
var TMP_FILE_TTL = 5 * 60 * 1000;

/**
 * Maximum number of temporary files alive at the same time. When it is
 * reached, the oldest one is deleted to make room for the new one.
 *
 * @property MAX_TMP_FILES
 * @type number
 * @private
 * @final
 * @readOnly
 * @default 200
 */
var MAX_TMP_FILES = 200;

/**
 * The only file names served or written: a flat name made of safe characters.
 *
 * @property SAFE_NAME_RE
 * @type RegExp
 * @private
 * @final
 * @readOnly
 */
var SAFE_NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/**
 * The temporary files alive, in creation order: path -> delete timer.
 *
 * @property liveTmpFiles
 * @type object
 * @private
 */
var liveTmpFiles = new Map();

/**
 * The module identifier used by the logger.
 *
 * @property IDLOG
 * @type string
 * @private
 * @final
 * @readOnly
 * @default [server_com_static_http]
 */
var IDLOG = '[server_com_static_http]';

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
 * Listening port of the REST server. It can be customized by the
 * configuration file.
 *
 * @property port
 * @type string
 * @private
 */
var port;

/**
 * Listening address of the REST server. It can be customized by the
 * configuration file.
 *
 * @property address
 * @type string
 * @private
 * @default "localhost"
 */
var address = 'localhost';

/**
 * The root directory of the static files to serve.
 *
 * @property webroot
 * @type string
 * @private
 * @default "static"
 */
var webroot = 'static';

/**
 * The root directory of the custom static files created by the user.
 *
 * @property customWebroot
 * @type string
 * @private
 */
var customWebroot;

/**
 * The node-static server instance for default static files.
 *
 * @property fileStaticRoot
 * @type object
 * @private
 */
var fileStaticRoot;

/**
 * The node-static server instance for customized static files created by the user.
 *
 * @property customFileStaticRoot
 * @type object
 * @private
 */
var customFileStaticRoot;

/**
 * The utility architect component.
 *
 * @property compUtil
 * @type object
 * @private
 */
var compUtil;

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
    if (typeof log === 'object' &&
      typeof log.log.info === 'function' &&
      typeof log.log.warn === 'function' &&
      typeof log.log.error === 'function') {

      logger = log;
      logger.log.info(IDLOG, 'new logger has been set');

    } else {
      throw new Error('wrong logger object');
    }
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

/**
 * Sets the utility architect component.
 *
 * @method setCompUtil
 * @param {object} comp The utility architect component.
 */
function setCompUtil(comp) {
  try {
    compUtil = comp;
    logger.log.info(IDLOG, 'set util architect component');
  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

/**
 * Configurates the REST server properties by a configuration file.
 * The file must use the JSON syntax.
 *
 * **The method can throw an Exception.**
 *
 * @method config
 * @param {string} path The path of the configuration file
 */
function config(path) {
  // check parameter
  if (typeof path !== 'string') {
    throw new TypeError('wrong parameter: ' + path);
  }

  // check file presence
  if (!fs.existsSync(path)) {
    throw new Error(path + ' does not exist');
  }

  // read configuration file
  var json = (JSON.parse(fs.readFileSync(path, 'utf8'))).rest;

  // initialize the port of the REST server
  if (json.static && json.static.port) {
    port = json.static.port;

  } else {
    logger.log.warn(IDLOG, 'wrong ' + path + ': no "port" key in rest static');
  }

  // initialize the address of the REST server
  if (json.static && json.static.address) {
    address = json.static.address;

  } else {
    logger.log.warn(IDLOG, 'wrong ' + path + ': no "address" key in rest static');
  }

  // initialize webroot
  if (json.static.webroot) {
    webroot = json.static.webroot;
  } else {
    webroot = path.join(__dirname, webroot);
    logger.log.warn(IDLOG, 'wrong ' + path + ': no "webroot" key in rest static');
  }

  // initialize webroot for custom files created by the user
  if (json.static.customWebroot) {
    customWebroot = json.static.customWebroot;
  } else {
    logger.log.warn(IDLOG, 'wrong ' + path + ': no "customWebroot" key in rest static');
  }
  logger.log.info(IDLOG, 'configuration done by ' + path);
}

/**
 * Start the REST server.
 *
 * @method start
 * @static
 */
function start() {
  try {
    // initialize node-static server instances
    fileStaticRoot = new(nodeStatic.Server)(webroot, {
      cache: false,
      headers: {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET',
        'Access-Control-Allow-Headers': 'Content-Type'
      }
    });
    customFileStaticRoot = new(nodeStatic.Server)(customWebroot, {
      cache: 3600,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET',
        'Access-Control-Allow-Headers': 'Content-Type'
      }
    });

    // remove the temporary files left by a previous run
    removeLeftoverTmpFiles();

    // create http server
    var server = http.createServer(httpServerCb).listen(port, address);
    logger.log.info(IDLOG, 'listening at ' + address + ':' + port);

  } catch (err) {
    logger.log.error(IDLOG, err.stack);
  }
}

/**
 * The callback function of the create http server invocation.
 * First it looks the static resource into the webroot and then into the
 * customWebroot.
 *
 * @method httpServerCb
 * @param {object} req The http request
 * @param {object} res The http response
 * @static
 */
function httpServerCb(req, res) {
  try {
    req.addListener('end', function() {
      try {
        // remove the leading "/static" from the request, if any (the http
        // proxy already removes it). For example "/static/a.wav" becomes "/a.wav"
        req.url = req.url.replace(/^\/static(?=\/|\?|$)/, '');

        // serve only GET/HEAD of a flat file name made of safe characters:
        // anything else (encoded NUL, dirs, traversal) never reaches node-static
        var reqName;
        try {
          reqName = decodeURI(url.parse(req.url).pathname || '').replace(/^\/+/, '');
        } catch (e) {
          reqName = null;
        }
        if ((req.method !== 'GET' && req.method !== 'HEAD') || !reqName || !SAFE_NAME_RE.test(reqName)) {
          res.writeHead(req.method !== 'GET' && req.method !== 'HEAD' ? 405 : 404);
          res.end();
          return;
        }

        customFileStaticRoot.serve(req, res, function(err1, result) {
          if (err1) {
            fileStaticRoot.serve(req, res, function(err3, result3) {
              if (err3 && err3.status && err3.message) {
                logger.log.error(IDLOG, 'serving "' + req.url + '": code ' + err3.status + ' "' + err3.message + '"');
              } else if (err3) {
                logger.log.error(IDLOG, 'serving "' + req.url + '": ' + err3);
              }
              if (err3) {
                // node-static may have already written the headers of a 200 if
                // the file disappeared before streaming: close the connection
                // instead of leaving the client waiting for the body
                if (res.headersSent) {
                  res.destroy();
                  return;
                }
                res.writeHead(err3.status);
                res.end();
                return;
              }
              // Handle temp files: delete after serving the whole file (a GET
              // with 200, not a range, a HEAD or a 304). Resolve the file as
              // node-static does, so that a query string or an encoded character
              // in the url cannot skip the delete
              var tmpPath = (req.method === 'GET' && result3 && result3.status === 200) ? getServedTmpFilePath(req.url) : null;
              if (tmpPath) {
                deleteTmpFile(tmpPath);
              }
            });
          }
        });
      } catch (err1) {
        logger.log.error(IDLOG, 'serving static file ' + req.url + ': ' + err1.stack);
        compUtil.net.sendHttp500(IDLOG, res, err1.toString());
      }
    }).resume();

  } catch (err) {
    logger.log.error(IDLOG, 'serving static file ' + req.url + ': ' + err.stack);
    compUtil.net.sendHttp500(IDLOG, res, err.toString());
  }
}

/**
 * Return a name for a temporary file to be served by this component. The name
 * contains a long random part, so it cannot be guessed.
 *
 * @method tmpName
 * @param {string} prefix The beginning of the name
 * @param {string} suffix The end of the name (e.g. "tmpaudio.wav")
 * @return {string} The name of the temporary file.
 */
function tmpName(prefix, suffix) {
  // keep only safe characters: the prefix may contain a username with any character
  return String(prefix).replace(/[^A-Za-z0-9._-]/g, '') + crypto.randomBytes(16).toString('hex') + suffix;
}

/**
 * Check if a file name is the one of a temporary file to delete.
 *
 * @method isTmpFile
 * @param {string} name The file name
 * @return {boolean} True if it is a temporary file.
 * @private
 */
function isTmpFile(name) {
  return name.indexOf('tmpaudio') !== -1 || name.indexOf('custom_msg_vm_') === 0;
}

/**
 * Return the path inside the webroot of a temporary file name, or null if the
 * name is not a flat name made of safe characters.
 *
 * @method getTmpFilePath
 * @param {string} name The file name
 * @return {string} The path of the file or null.
 * @private
 */
function getTmpFilePath(name) {
  if (typeof name !== 'string' || !SAFE_NAME_RE.test(name)) {
    return null;
  }
  return path.join(webroot, name);
}

/**
 * Return the path of the temporary file served for the given request url, as
 * node-static resolves it, or null if the url does not refer to a temporary
 * file inside the webroot.
 *
 * @method getServedTmpFilePath
 * @param {string} reqUrl The request url
 * @return {string} The path of the temporary file or null.
 * @private
 */
function getServedTmpFilePath(reqUrl) {
  try {
    var root = path.resolve(webroot);
    var filePath = path.resolve(path.join(root, decodeURI(url.parse(reqUrl).pathname)));
    if (path.dirname(filePath) === root && isTmpFile(path.basename(filePath))) {
      return filePath;
    }
  } catch (err) {
    logger.log.warn(IDLOG, 'resolving temp file of url ' + reqUrl + ': ' + err);
  }
  return null;
}

/**
 * Delete a temporary file.
 *
 * @method deleteTmpFile
 * @param {string} filePath The path of the file
 * @private
 */
function deleteTmpFile(filePath) {
  try {
    if (liveTmpFiles.has(filePath)) {
      clearTimeout(liveTmpFiles.get(filePath));
      liveTmpFiles.delete(filePath);
    }
    fs.unlink(filePath, function(err) {
      if (err && err.code === 'ENOENT') {
        return;
      }
      if (err) {
        logger.log.error(IDLOG, 'deleting temp file ' + filePath + ': ' + err);
      } else {
        logger.log.info(IDLOG, 'temp file ' + filePath + ' has been deleted');
      }
    });
  } catch (err) {
    logger.log.error(IDLOG, 'deleting temp file ' + filePath + ': ' + err);
  }
}

/**
 * Delete a temporary file after TMP_FILE_TTL, even if nobody fetched it.
 *
 * @method scheduleTmpFileDelete
 * @param {string} filePath The path of the file
 * @private
 */
function scheduleTmpFileDelete(filePath) {
  if (liveTmpFiles.has(filePath)) {
    clearTimeout(liveTmpFiles.get(filePath));
    liveTmpFiles.delete(filePath);
  }
  // make room: delete the oldest temporary files
  while (liveTmpFiles.size >= MAX_TMP_FILES) {
    var oldest = liveTmpFiles.keys().next().value;
    logger.log.warn(IDLOG, 'too many temp files: deleting the oldest ' + oldest);
    deleteTmpFile(oldest);
  }
  var timer = setTimeout(function() {
    deleteTmpFile(filePath);
  }, TMP_FILE_TTL);
  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  liveTmpFiles.set(filePath, timer);
}

/**
 * Delete the temporary files left inside the webroot.
 *
 * @method removeLeftoverTmpFiles
 * @private
 */
function removeLeftoverTmpFiles() {
  fs.readdir(webroot, function(err, files) {
    if (err) {
      logger.log.warn(IDLOG, 'reading webroot ' + webroot + ' to remove temp files: ' + err);
      return;
    }
    files.forEach(function(name) {
      if (isTmpFile(name)) {
        deleteTmpFile(path.join(webroot, name));
      }
    });
  });
}

/**
 * Save given data to a temporary file inside the webroot directory. The file
 * is deleted after it has been served or after TMP_FILE_TTL.
 * If the file exists it will be overwritten.
 *
 * @method saveFile
 * @param {string}   dstpath The name of destination file, from tmpName
 * @param {object}   data    Raw data to save inside the file
 * @param {function} [cb]    The callback function, called when the file has been written
 */
function saveFile(dstpath, data, cb) {
  var destPath;
  try {
    destPath = getTmpFilePath(dstpath);
    if (!destPath) {
      throw new Error('wrong file name ' + JSON.stringify(dstpath));
    }
    logger.log.info(IDLOG, 'saving file ' + destPath);
    // count it for the cap while it is written
    scheduleTmpFileDelete(destPath);
    fs.writeFile(destPath, data, function(err) {
      if (!err && !liveTmpFiles.has(destPath)) {
        // deleted while it was written, to make room for newer files
        err = 'removed while it was written';
      }
      if (err) {
        logger.log.error(IDLOG, 'saving static file ' + destPath + ': ' + err);
        deleteTmpFile(destPath);
      } else {
        scheduleTmpFileDelete(destPath);
      }
      if (typeof cb === 'function') {
        cb(err ? err.toString() : undefined);
      }
    });
  } catch (err) {
    logger.log.error(IDLOG, 'saving static file ' + destPath + ': ' + err.stack);
    if (destPath) {
      deleteTmpFile(destPath);
    }
    if (typeof cb === 'function') {
      cb(err.toString());
    }
  }
}

/**
 * Copy given file path to a temporary file inside the webroot directory. The
 * file is deleted after it has been served or after TMP_FILE_TTL.
 *
 * @method copyFile
 * @param {string}   srcpath Original file path
 * @param {string}   dstpath Name of the destination file, from tmpName
 * @param {function} cb      The callback function
 */
function copyFile(srcpath, dstpath, cb) {

  var destPath, src, dest;

  // call cb only once: a write stream emits "close" also after an "error"
  var done = false;
  var finish = function(err) {
    if (done) {
      return;
    }
    done = true;
    if (!err && !liveTmpFiles.has(destPath)) {
      // deleted while it was copied, to make room for newer files
      err = 'copying "' + srcpath + '" into "' + destPath + '": removed while it was copied';
      logger.log.error(IDLOG, err);
    }
    if (err && destPath) {
      deleteTmpFile(destPath);
    } else if (!err) {
      scheduleTmpFileDelete(destPath);
    }
    if (typeof cb === 'function') {
      cb(err);
    }
  };

  try {
    // check parameters
    if (typeof srcpath !== 'string' || typeof dstpath !== 'string' || typeof cb !== 'function') {
      throw new Error('wrong parameters: ' + JSON.stringify(arguments));
    }

    destPath = getTmpFilePath(dstpath);
    if (!destPath) {
      throw new Error('wrong file name ' + JSON.stringify(dstpath));
    }

    // create destination stream, counted for the cap while it is written
    dest = fs.createWriteStream(destPath);
    scheduleTmpFileDelete(destPath);

    // create source stream
    src = fs.createReadStream(srcpath);

    src.on('error', function(err1) {
      var str = 'creating readable stream from "' + srcpath + '": ' + err1.toString();
      logger.log.error(IDLOG, str);
      dest.destroy();
      finish(str);
    });
    dest.on('close', function() {
      if (!done) {
        logger.log.info(IDLOG, '"' + srcpath + '" has been copied into "' + destPath + '"');
      }
      finish();
    });
    dest.on('error', function(err2) {
      var str = 'copying "' + srcpath + '" into "' + destPath + '": ' + err2.toString();
      logger.log.error(IDLOG, str);
      src.destroy();
      finish(str);
    });

    // copy file
    src.pipe(dest);

  } catch (err) {
    logger.log.error(IDLOG, 'copying static file ' + srcpath + ' -> ' + destPath + ': ' + err.stack);
    if (src) {
      src.destroy();
    }
    if (dest) {
      dest.destroy();
    }
    finish(err.toString());
  }
}

// public interface
exports.start = start;
exports.config = config;
exports.tmpName = tmpName;
exports.copyFile = copyFile;
exports.saveFile = saveFile;
exports.setLogger = setLogger;
exports.setCompUtil = setCompUtil;
