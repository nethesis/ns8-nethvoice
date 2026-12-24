var notifier = require('./notifier');

var IDLOG = '[arch_notifier]';

module.exports = function (options, imports, register) {
  var logger = console;
  if (imports.logger) {
    logger = imports.logger;
  }
  register(null, {});
  try {
    notifier.setLogger(logger.ctilog);
    notifier.setAstProxy(imports.astProxy);
    notifier.setVoicemail(imports.voicemail);
    notifier.setDbconn(imports.dbconn);
    notifier.start();
  } catch (err) {
    logger.ctilog.log.error(IDLOG, err.stack);
  }
};
