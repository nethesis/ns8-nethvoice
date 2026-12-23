<?php
#
# Copyright (C) 2025 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

include_once '/etc/freepbx_db.conf';

// CDR 17 reads this setting on reload even when its installer was skipped.
$db->exec("INSERT INTO `asterisk`.`freepbx_settings`
    (`keyword`, `value`, `name`, `level`, `description`, `type`, `options`,
     `defaultval`, `readonly`, `hidden`, `category`, `module`, `emptyok`, `sortorder`)
    SELECT 'CANCELDISPOSITION', '0', 'Cancel disposition enabled', 0,
           'Record calls cancelled before answer as CANCEL instead of NO ANSWER. Requires Asterisk 20.16 or later.',
           'bool', '', '0', 0, 0, 'cdr', 'cdr', 0, 9
    FROM DUAL
    WHERE NOT EXISTS (
        SELECT 1 FROM `asterisk`.`freepbx_settings` WHERE `keyword` = 'CANCELDISPOSITION'
    )");

// The CDR installer and reload read every batch setting when CDR_BATCH_ENABLE
// exists. Leave the installer's legacy cdr.conf import available otherwise.
$db->exec("INSERT INTO `asterisk`.`freepbx_settings`
    (`keyword`, `value`, `name`, `level`, `description`, `type`, `options`,
     `defaultval`, `readonly`, `hidden`, `category`, `module`, `emptyok`, `sortorder`)
    SELECT settings.keyword, settings.defaultval, settings.name, settings.level,
           settings.description, settings.type, settings.options,
           settings.defaultval, 0, 0, 'cdr', 'cdr', 0, settings.sortorder
    FROM (
        SELECT 'CDR_BATCH' AS keyword, '0' AS defaultval, 'CDR Batch' AS name, 3 AS level,
               'Buffer call detail records before posting them to the backend.' AS description,
               'bool' AS type, '' AS options, 2 AS sortorder
        UNION ALL SELECT 'CDR_BATCH_SIZE', '200', 'CDR Batch Size', 1,
               'Maximum number of CDRs to buffer before posting a batch.', 'int', '0,300', 3
        UNION ALL SELECT 'CDR_BATCH_TIME', '300', 'CDR Batch Time', 1,
               'Maximum time in seconds to buffer CDRs before posting a batch.', 'int', '0,300', 4
        UNION ALL SELECT 'CDR_BATCH_SCHEDULE_ONLY', '0', 'CDR Schedule Only', 3,
               'Post CDR batches in the Asterisk scheduler thread.', 'bool', '', 5
        UNION ALL SELECT 'CDR_BATCH_SAFE_SHUT_DOWN', '1', 'CDR Batch Safe ShutDown', 3,
               'Wait for pending CDR batches to be posted before Asterisk shuts down.', 'bool', '', 6
    ) AS settings
    WHERE EXISTS (
        SELECT 1 FROM `asterisk`.`freepbx_settings`
        WHERE `keyword` = 'CDR_BATCH_ENABLE' AND `value` IS NOT NULL
    ) AND NOT EXISTS (
        SELECT 1 FROM `asterisk`.`freepbx_settings` WHERE `keyword` = settings.keyword
    )");

// FreePBX 17 requires this keyword on older queues too; '' means Always.
$db->exec("INSERT INTO `asterisk`.`queues_details` (`id`, `keyword`, `data`, `flags`)
    SELECT q.extension, 'skip_joinannounce', '', 0
    FROM `asterisk`.`queues_config` AS q
    WHERE NOT EXISTS (
        SELECT 1 FROM `asterisk`.`queues_details` AS d
        WHERE d.id = q.extension AND d.keyword = 'skip_joinannounce'
    )");

// The image supplies SLN sounds. Avoid downloading other formats when
// soundlang updates the installed languages.
$db->exec("UPDATE `asterisk`.`soundlang_settings` SET `value` = 'sln' WHERE `keyword` = 'formats'");

// Remove malformed prompt filenames before soundlang is installed/upgraded by
// freepbx_init.sh. Older sound manifests imported description/blank lines with
// their trailing newline instead of valid sound filenames.
$db->exec('DELETE FROM `asterisk`.`soundlang_prompts` WHERE LOCATE(CHAR(10), `filename`) > 0');

// Shared FIAS rooms display all guest names in this field. The original
// 32-character limit is too short even for two ordinary guest names.
$sql = "SELECT CHARACTER_MAXIMUM_LENGTH
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'roomsdb' AND TABLE_NAME = 'rooms' AND COLUMN_NAME = 'text'";
$stmt = $db->query($sql);
$roomTextLength = $stmt->fetchColumn();
if ($roomTextLength !== false && (int)$roomTextLength < 255) {
	$db->exec('ALTER TABLE `roomsdb`.`rooms` MODIFY `text` varchar(255) DEFAULT NULL');
}

// Keep a database-enforced identity for groups created from FIAS GG. The
// nullable key lets manually managed groups continue to use the same name.
$sql = "SELECT COUNT(*)
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'roomsdb' AND TABLE_NAME = 'room_groups'
          AND COLUMN_NAME = 'fias_guest_group_number'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec('ALTER TABLE `roomsdb`.`room_groups` ADD COLUMN `fias_guest_group_number` varchar(100) DEFAULT NULL AFTER `note`');
}

// Preserve the deterministic first group used by previous PR builds. Any
// additional duplicate definitions remain unkeyed and are no longer selected
// by FIAS; their room assignments are reconciled by the next GI/GO event.
$db->exec("UPDATE `roomsdb`.`room_groups` AS `rg`
           INNER JOIN (
             SELECT `name`, MIN(`id`) AS `canonical_id`
             FROM `roomsdb`.`room_groups`
             WHERE `note` LIKE 'Created from FIAS guest group %'
             GROUP BY `name`
           ) AS `legacy`
             ON `legacy`.`canonical_id` = `rg`.`id`
           LEFT JOIN `roomsdb`.`room_groups` AS `keyed`
             ON `keyed`.`fias_guest_group_number` = `legacy`.`name`
           SET `rg`.`fias_guest_group_number` = `legacy`.`name`
           WHERE `rg`.`fias_guest_group_number` IS NULL
             AND `keyed`.`id` IS NULL");

$sql = "SELECT COUNT(*)
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = 'roomsdb' AND TABLE_NAME = 'room_groups'
          AND INDEX_NAME = 'unique_fias_guest_group_number'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec('ALTER TABLE `roomsdb`.`room_groups` ADD UNIQUE KEY `unique_fias_guest_group_number` (`fias_guest_group_number`)');
}

$sql = "SELECT COUNT(*)
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'asterisk' AND TABLE_NAME = 'rest_cti_profiles_paramurl'
          AND COLUMN_NAME = 'name'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec("ALTER TABLE `asterisk`.`rest_cti_profiles_paramurl` ADD COLUMN `name` varchar(50) NOT NULL DEFAULT '' AFTER `only_queues`");
}
require_once '/var/www/html/freepbx/rest/lib/libParamUrls.php';
nethvoiceFillParamUrlNames($db);

$sql = "SELECT COUNT(*)
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'asterisk' AND TABLE_NAME = 'rest_cti_streaming'
          AND COLUMN_NAME = 'guard_addresses'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec("ALTER TABLE `asterisk`.`rest_cti_streaming` ADD COLUMN `guard_addresses` tinyint(1) NOT NULL DEFAULT '0' AFTER `open`");
}

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_phonebook_imports` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `created_at` int(10) unsigned NOT NULL,
  `owner` varchar(255) NOT NULL,
  `filename` varchar(255) DEFAULT NULL,
  `type` varchar(1024) NOT NULL,
  `total` int(10) unsigned NOT NULL DEFAULT '0',
  `imported` int(10) unsigned NOT NULL DEFAULT '0',
  `skipped` int(10) unsigned NOT NULL DEFAULT '0',
  `failed` int(10) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `created_at_key` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_domain_admins` (
  `username` varchar(190) NOT NULL,
  `domain` varchar(255) NOT NULL,
  `created_at` datetime NOT NULL,
  `synced_at` datetime DEFAULT NULL,
  `key_issued_at` datetime DEFAULT NULL,
  `key_used_at` datetime DEFAULT NULL,
  `two_factor_verified_at` datetime DEFAULT NULL,
  PRIMARY KEY (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$sql = "SELECT COUNT(*)
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'asterisk' AND TABLE_NAME = 'rest_domain_admins'
          AND COLUMN_NAME = 'key_issued_at'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec("ALTER TABLE `asterisk`.`rest_domain_admins` ADD COLUMN `key_issued_at` datetime DEFAULT NULL AFTER `synced_at`");
}

// When the current key of the session was issued with a verified second factor (NULL: password only)
$sql = "SELECT COUNT(*)
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'asterisk' AND TABLE_NAME = 'rest_domain_admins'
          AND COLUMN_NAME = 'two_factor_verified_at'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec("ALTER TABLE `asterisk`.`rest_domain_admins` ADD COLUMN `two_factor_verified_at` datetime DEFAULT NULL AFTER `key_issued_at`");
}

// Last use of the session key, saved at most every few minutes (NULL: not used since the sign-in)
$sql = "SELECT COUNT(*)
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'asterisk' AND TABLE_NAME = 'rest_domain_admins'
          AND COLUMN_NAME = 'key_used_at'";
if ((int)$db->query($sql)->fetchColumn() === 0) {
	$db->exec("ALTER TABLE `asterisk`.`rest_domain_admins` ADD COLUMN `key_used_at` datetime DEFAULT NULL AFTER `key_issued_at`");
}

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_api_keys` (
  `id` char(36) NOT NULL,
  `username` varchar(190) NOT NULL,
  `name` varchar(255) NOT NULL,
  `key_public` varchar(64) NOT NULL,
  `key_secret_sha256` varchar(161) NOT NULL,
  `mode` enum('read','write') NOT NULL,
  `expires_at` datetime NOT NULL,
  `last_used_at` datetime DEFAULT NULL,
  `last_used_ip` varchar(64) DEFAULT NULL,
  `revoked_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `key_public` (`key_public`),
  KEY `username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_api_key_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `api_key_id` char(36) DEFAULT NULL,
  `username` varchar(190) DEFAULT NULL,
  `event` varchar(32) NOT NULL,
  `reason` varchar(32) DEFAULT NULL,
  `key_name` varchar(255) DEFAULT NULL,
  `key_mode` varchar(10) DEFAULT NULL,
  `ip` varchar(64) DEFAULT NULL,
  `method` varchar(10) DEFAULT NULL,
  `path` text,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `username_created` (`username`, `created_at`),
  KEY `key_created` (`api_key_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_admin_avatars` (
  `username` varchar(190) NOT NULL,
  `mime` varchar(16) NOT NULL,
  `image` mediumblob NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_cti_domain_groups` (
  `domain_id` varchar(190) NOT NULL,
  `domain_name` varchar(190) NOT NULL,
  `group_id` int(10) unsigned DEFAULT NULL,
  `state` varchar(16) NOT NULL,
  `members` mediumtext NOT NULL,
  `created_at` datetime NOT NULL,
  `synced_at` datetime NOT NULL,
  PRIMARY KEY (`domain_id`),
  KEY `group_id` (`group_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_setup_completion` (
  `id` tinyint(3) unsigned NOT NULL,
  `completed_by` varchar(16) NOT NULL,
  `completed_at` datetime NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_users_origin` (
  `username` varchar(190) NOT NULL,
  `origin` varchar(16) NOT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_freepbx_accounts` (
  `username` varchar(190) NOT NULL,
  `owner` varchar(190) NOT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`username`),
  UNIQUE KEY `owner` (`owner`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

$db->exec("CREATE TABLE IF NOT EXISTS `asterisk`.`rest_legacy_wizard_usage` (
  `username` varchar(190) NOT NULL,
  `used_at` datetime NOT NULL,
  PRIMARY KEY (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

# Create hotel cti context if not exist and NETHVOICE_HOTEL environment variable is set
# check if hotel profile exists
$sql = 'SELECT id FROM `asterisk`.`rest_cti_profiles` WHERE name = "Hotel"';
$stmt = $db->prepare($sql);
$stmt->execute();
$res = $stmt->fetchAll(\PDO::FETCH_ASSOC);
if (count($res) == 0 && !empty($_ENV['NETHVOICE_HOTEL']) && $_ENV['NETHVOICE_HOTEL'] == 'True') {
	# Install hotel context
	# create hotel profile
	$db->query('INSERT IGNORE INTO `asterisk`.`rest_cti_profiles` SET name = "Hotel"');
	# get hotel profile id;
	$stmt = $db->prepare('SELECT id FROM `asterisk`.`rest_cti_profiles` WHERE name = "Hotel"');
	$stmt->execute();
	$res = $stmt->fetchAll(\PDO::FETCH_ASSOC);
	$hotel_profile_id = $res[0]['id'];
	# add profile permissions and macro permissions to hotel profile
	$sql = 'INSERT IGNORE INTO `asterisk`.`rest_cti_profiles_permissions` (profile_id, permission_id) VALUES (?,?)';
	$stmt = $db->prepare($sql);
	$stmt->execute([$hotel_profile_id, 2]);
	$stmt->execute([$hotel_profile_id, 9]);
	$sql = 'INSERT IGNORE INTO `asterisk`.`rest_cti_profiles_macro_permissions` (profile_id, macro_permission_id) VALUES (?,?)';
	$stmt = $db->prepare($sql);
	foreach ([1, 2, 3, 4, 5, 6, 12] as $macro_permission_id) {
		$stmt->execute([$hotel_profile_id, $macro_permission_id]);
	}
	# assign users in hotel context to hotel profile
	#UPDATE rest_users SET profile_id = $PROFILE_ID WHERE user_id IN (SELECT DISTINCT user_id FROM rest_devices_phones WHERE extension IN ( SELECT \`id\` FROM sip WHERE \`keyword\`='context' AND \`data\` = 'hotel'))
	$sql = 'UPDATE `rest_users` SET profile_id = ? WHERE user_id IN (SELECT DISTINCT user_id FROM rest_devices_phones WHERE extension IN ( SELECT `id` FROM sip WHERE `keyword`="context" AND `data` = "hotel"))';
	$stmt = $db->prepare($sql);
	$stmt->execute([$hotel_profile_id]);
} elseif (count($res) > 0 && (empty($_ENV['NETHVOICE_HOTEL']) || $_ENV['NETHVOICE_HOTEL'] != 'True')) {
	# Remove hotel profile
	$hotel_profile_id = $res[0]['id'];
	# remove hotel profile permissions and macro permissions
	$sql = 'DELETE FROM `asterisk`.`rest_cti_profiles_permissions` WHERE profile_id = ?';
	$stmt = $db->prepare($sql);
	$stmt->execute([$hotel_profile_id]);
	$sql = 'DELETE FROM `asterisk`.`rest_cti_profiles_macro_permissions` WHERE profile_id = ?';
	$stmt = $db->prepare($sql);
	$stmt->execute([$hotel_profile_id]);
	# remove hotel profile
	$sql = 'DELETE FROM `asterisk`.`rest_cti_profiles` WHERE id = ?';
	$stmt = $db->prepare($sql);
	$stmt->execute([$hotel_profile_id]);
	# set 'Base' profile to all users with hotel profile
	$sql = 'UPDATE `asterisk`.`rest_users` SET profile_id = 1 WHERE profile_id = ?';
	$stmt = $db->prepare($sql);
	$stmt->execute([$hotel_profile_id]);
}

// Add Audio Test feature code
$stmt = $db->prepare("INSERT IGNORE INTO `featurecodes` (`modulename`,`featurename`,`description`,`helptext`,`defaultcode`,`customcode`,`enabled`,`providedest`) VALUES ('nethcti3','audio_test','Audio Test','NethVoice CTI Audio Test','*41',NULL,1,0)");
$stmt->execute();

// Prefer header matching before IP so proxied static PJSIP trunks are identified
// from X-Forwarded-* headers. Accept both the original comma-separated default
// and the JSON array saved by the interface.
$pjsip_identifiers_order = json_encode(['header', 'ip', 'username', 'auth_username', 'anonymous']);
$stmt = $db->prepare("UPDATE `asterisk`.`kvstore_Sipsettings` SET `val` = ? WHERE `key` = 'pjsip_identifers_order' AND `val` IN ('ip,username,anonymous,auth_username', '[\"ip\",\"username\",\"anonymous\",\"header\",\"auth_username\"]')");
$stmt->execute([$pjsip_identifiers_order]);

// Disable automatic module updates and keep security updates in email-only mode.
$stmt = $db->prepare(
	"INSERT INTO `asterisk`.`kvstore_FreePBX` (`key`, `val`, `type`, `id`) VALUES (?, ?, NULL, 'updates')
	ON DUPLICATE KEY UPDATE `val` = VALUES(`val`), `type` = VALUES(`type`)"
);
foreach ([
	['auto_module_updates', 'disabled'],
	['auto_module_security_updates', 'emailonly'],
	['unsigned_module_emails', 'disabled'],
] as [$key, $value]) {
	$stmt->execute([$key, $value]);
}

// Rename the Satellite CTI permission displayname/description on existing
// installations. The migration.php script exits early once it has already run,
// so its UPDATE branch never reaches already-migrated installs; doing it here
// (update.php runs on every start and is idempotent) ensures the rename is
// applied everywhere.
$stmt = $db->prepare("UPDATE `asterisk`.`rest_cti_permissions` SET `displayname` = 'Transcription and Summary', `description` = 'Calls transcription and summary' WHERE `id` = 5000 AND `displayname` = 'Speech-To-Text'");
$stmt->execute();

// Add the Text to Speech CTI permission to existing installations, linked to
// the NethVoice CTI macro permission. Matched by name: the id is assigned by
// the database because dynamic permissions (queues, groups) may already use
// the ids after 5000.
$stmt = $db->prepare("SELECT `id` FROM `asterisk`.`rest_cti_permissions` WHERE `name` = 'text_to_speech'");
$stmt->execute();
if ($stmt->fetchColumn() === false) {
	$stmt = $db->prepare("INSERT INTO `asterisk`.`rest_cti_permissions` (`name`, `displayname`, `description`) VALUES ('text_to_speech', 'Text to Speech', 'Generate announcements and voicemail messages from text')");
	$stmt->execute();
}
$stmt = $db->prepare("INSERT IGNORE INTO `asterisk`.`rest_cti_macro_permissions_permissions` (`macro_permission_id`, `permission_id`) SELECT 12, `id` FROM `asterisk`.`rest_cti_permissions` WHERE `name` = 'text_to_speech'");
$stmt->execute();

// Update outbound routes notification_on field
// If is set to "call" and there is an email address configured for that route,
// set it to "pattern", if no email is configured set it to empty.
// "call" option doesn't even works and breaks satellite real time transcription #7795
$sql = "SELECT COUNT(*) AS `required_tables`
	FROM `information_schema`.`TABLES`
	WHERE `TABLE_SCHEMA` = 'asterisk'
	AND `TABLE_NAME` IN ('outbound_routes', 'outbound_route_email')";
$stmt = $db->prepare($sql);
$stmt->execute();
$res = $stmt->fetch(\PDO::FETCH_ASSOC);
if ((int) ($res['required_tables'] ?? 0) === 2) {
	$sql = "UPDATE `asterisk`.`outbound_routes` 
			SET `notification_on` = 'pattern' 
			WHERE `notification_on` = 'call' AND `route_id` IN (
				SELECT `route_id` 
				FROM `asterisk`.`outbound_route_email` 
				WHERE `emailto` LIKE '%@%');
			UPDATE `asterisk`.`outbound_routes` 
			SET `notification_on` = ''
			WHERE `route_id` NOT IN (
				SELECT `route_id` 
				FROM `asterisk`.`outbound_route_email` 
				WHERE `emailto` LIKE '%@%')";
	$stmt = $db->prepare($sql);
	$stmt->execute();
	// Two statements: read every result set, or the next query fails
	while ($stmt->nextRowset()) {}
}

// Release any pending result sets from the core multi-statement update.
$stmt->closeCursor();
// The NS8 preview setup action owns the optional Agents schema and accounts.
