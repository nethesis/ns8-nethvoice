<?php
#
# Copyright (C) 2022 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

// A user domain change deletes the extensions from the database below, while
// Asterisk is not running yet. What lives outside the database (Asterisk
// database keys, voicemail boxes) is removed after the start by
// `php /configure_users.php --after-start` (entrypoint.sh), from the list of
// extensions written here.
// (a test on a copy of the database points it elsewhere with the variable)
define('USER_DOMAIN_CLEANUP_FILE', getenv('USER_DOMAIN_CLEANUP_FILE') ?: '/var/lib/asterisk/db/nethvoice-user-domain-cleanup.json');

// Extensions (digits only) still to clean after the start
function user_domain_cleanup_pending(): array
{
	$data = json_decode((string) @file_get_contents(USER_DOMAIN_CLEANUP_FILE), true);
	$extensions = is_array($data) && isset($data['extensions']) && is_array($data['extensions']) ? $data['extensions'] : [];
	return array_values(array_unique(array_filter(array_map('strval', $extensions), fn($e) => preg_match('/^[0-9]+$/D', $e) === 1)));
}

// Write the list before the database rows go: a failure in between leaves a
// list longer than needed, never a key or a mailbox nobody removes
function user_domain_cleanup_add(array $extensions): void
{
	$all = array_values(array_unique(array_merge(user_domain_cleanup_pending(), array_map('strval', $extensions))));
	$temporary = USER_DOMAIN_CLEANUP_FILE . '.tmp';
	if (file_put_contents($temporary, json_encode(['extensions' => $all]) . "\n") === false || !rename($temporary, USER_DOMAIN_CLEANUP_FILE)) {
		throw new RuntimeException('Cannot write ' . USER_DOMAIN_CLEANUP_FILE);
	}
	@chown(USER_DOMAIN_CLEANUP_FILE, 'asterisk');
	@chgrp(USER_DOMAIN_CLEANUP_FILE, 'asterisk');
}

function user_domain_cleanup_extensions($db): array
{
	$extensions = $db->query('SELECT `extension` FROM `users`')->fetchAll(\PDO::FETCH_COLUMN);
	$devices = $db->query('SELECT `id` FROM `devices` WHERE `tech` IN ("sip", "pjsip")')->fetchAll(\PDO::FETCH_COLUMN);
	$orphan_devices = array_filter(array_map('strval', $devices), fn($id) => preg_match('/^[0-9]+$/D', $id) === 1 && !in_array($id, array_map('strval', $extensions), true));
	return array_values(array_unique(array_map('strval', array_merge($extensions, $orphan_devices, user_domain_cleanup_pending()))));
}

// The destinations (`context,exten,priority`) that reach an extension or its
// voicemail box, as FreePBX core 17 lists them (core_destinations() and
// core_getdest() in core/functions.inc.php): the extension, and the busy (vmb),
// unavailable (vmu), no message (vms) and instructions only (vmi) voicemail.
function user_domain_destinations(string $extension): array
{
	$destinations = ["from-did-direct,$extension,1", "ext-local,$extension,1"];
	foreach (['vmb', 'vmu', 'vms', 'vmi'] as $prefix) {
		$destinations[] = "ext-local,$prefix$extension,1";
	}
	return $destinations;
}

// The value of /Queue/PersistentMembers/<queue> (app_queue: members separated
// by "|", fields by ";", the interface first) without the members that are a
// Local channel of one of $extensions (Local/<extension>@<context>[/n])
function user_domain_queue_members_without(string $value, array $extensions): string
{
	$deleted = array_flip(array_map('strval', $extensions));
	$kept = array_filter(explode('|', $value), function ($member) use ($deleted) {
		$interface = explode(';', $member, 2)[0];
		return !(preg_match('#^Local/([0-9]+)@#', $interface, $match) === 1 && isset($deleted[$match[1]]));
	});
	return implode('|', array_filter($kept, fn($member) => $member !== ''));
}

// The Asterisk database keys of the deleted extensions, as the deletion of an
// extension removes them, plus what the running Asterisk keeps of them:
// dynamic and persistent queue members and the custom presence (also of the
// devices, like 91201: each one is in $extensions). Idempotent.
function user_domain_cleanup_astdb($astman, array $extensions, array $queues): void
{
	if ($extensions === []) {
		return;
	}
	foreach ($extensions as $extension) {
		// the keys of the extension, its device, call waiting, call forward,
		// do not disturb and presence (deltree removes the key itself too)
		foreach (['AMPUSER', 'DEVICE', 'CW', 'CF', 'CFB', 'CFU', 'DND', 'CustomPresence'] as $family) {
			$astman->database_deltree("$family/$extension");
		}
		// dynamic queue member penalties
		foreach ($queues as $queue) {
			$astman->database_deltree("QPENALTY/$queue/agents/$extension");
		}
	}
	// the trunk calls of the test phones of the administrators (deleted with the extensions)
	$astman->database_deltree('NETHVOICE_ADMINPHONE');
	// Asterisk loaded the persistent members at its start: remove them from the
	// running queues (app_queue rewrites the key), then from the key itself
	$members = fn() => (array) $astman->database_show('Queue/PersistentMembers');
	foreach ($members() as $key => $value) {
		$queue = substr((string) $key, strrpos((string) $key, '/') + 1);
		foreach (explode('|', (string) $value) as $member) {
			$interface = explode(';', $member, 2)[0];
			if ($interface !== '' && user_domain_queue_members_without($member, $extensions) === '') {
				$astman->send_request('QueueRemove', ['Queue' => $queue, 'Interface' => $interface]);
			}
		}
	}
	foreach ($members() as $key => $value) {
		$queue = substr((string) $key, strrpos((string) $key, '/') + 1);
		$kept = user_domain_queue_members_without((string) $value, $extensions);
		if ($kept === (string) $value) {
			continue;
		}
		if ($kept === '') {
			$astman->database_del('Queue/PersistentMembers', $queue);
		} else {
			$astman->database_put('Queue/PersistentMembers', $queue, $kept);
		}
	}
}

// The phones left without an extension keep the SIP account of the deleted one
// in Tancredi until a FreePBX reload releases it (nethcti3), but the reloads of
// the start run before Tancredi is up: release them once it answers, with the
// credentials nethcti3 uses. Best effort: any later reload releases them too.
function user_domain_release_phones($db, ?callable $available = null, int $attempts = 60, string $configFile = '/var/www/html/freepbx/rest/config.inc.php'): bool
{
	if (!function_exists('nethcti3_release_unassigned_phones')) {
		return false;
	}
	$url = 'http://127.0.0.1:' . getenv('TANCREDIPORT') . '/tancredi/api/v1/';
	$available = $available ?? function () use ($url) {
		$ch = curl_init($url . 'phones');
		curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_NOBODY => true, CURLOPT_CONNECTTIMEOUT => 2, CURLOPT_TIMEOUT => 5]);
		curl_exec($ch);
		$code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
		curl_close($ch);
		// an unauthenticated request returns 403 once Tancredi is available
		return in_array($code, [200, 403], true);
	};
	for ($attempt = 1; !$available(); $attempt++) {
		if ($attempt >= $attempts) {
			fwrite(STDERR, "user domain cleanup: Tancredi is not available, the phones keep their old account until the next FreePBX reload\n");
			return false;
		}
		sleep(2);
	}
	$config = [];
	include $configFile;
	$stmt = $db->prepare("SELECT `username`, `password_sha1` FROM `ampusers` WHERE `sections` LIKE '%*%' AND `username` = 'admin'");
	$stmt->execute();
	$admin = $stmt->fetch(\PDO::FETCH_ASSOC);
	if (empty($admin) || empty($config['settings']['secretkey'])) {
		fwrite(STDERR, "user domain cleanup: no Tancredi credentials, the phones keep their old account until the next FreePBX reload\n");
		return false;
	}
	nethcti3_release_unassigned_phones($db, $url, $admin['username'], sha1($admin['username'] . $admin['password_sha1'] . $config['settings']['secretkey']));
	return true;
}

// After the start, as the asterisk user, with Asterisk running: remove the
// Asterisk database keys and the voicemail boxes of the deleted extensions,
// as the deletion of an extension does, and release their phones in Tancredi.
// An extension created again in the meantime is left alone. Idempotent: the
// list is removed only at the end.
function user_domain_cleanup_after_start(): int
{
	global $astman;
	$pending = user_domain_cleanup_pending();
	if (empty($astman) || !$astman->connected()) {
		fwrite(STDERR, "user domain cleanup: Asterisk is not reachable\n");
		return 1;
	}
	$db = FreePBX::Database();
	$tables = $db->query('SHOW TABLES')->fetchAll(\PDO::FETCH_COLUMN);
	$existing = array_map('strval', $db->query('SELECT `extension` FROM `users`')->fetchAll(\PDO::FETCH_COLUMN));
	$queues = in_array('queues_config', $tables, true) ? $db->query('SELECT `extension` FROM `queues_config`')->fetchAll(\PDO::FETCH_COLUMN) : [];
	$voicemail = null;
	try {
		$voicemail = FreePBX::Modules()->checkStatus('voicemail') ? FreePBX::create()->Voicemail : null;
	} catch (\Throwable $e) {
		fwrite(STDERR, 'user domain cleanup: the voicemail module is not available: ' . $e->getMessage() . "\n");
		return 1;
	}
	$deleted = array_values(array_filter($pending, fn($extension) => !in_array($extension, $existing, true)));
	user_domain_cleanup_astdb($astman, $deleted, $queues);
	if ($voicemail !== null) {
		foreach ($deleted as $extension) {
			// the spool directory with the messages and the box in voicemail.conf
			$voicemail->delUser($extension);
		}
		if ($deleted !== []) {
			$astman->send_request('Command', ['Command' => 'voicemail reload']);
		}
	}
	$cleaned = count($deleted);
	if (in_array('rest_devices_phones', $tables, true)) {
		user_domain_release_phones($db);
	}
	if (!@unlink(USER_DOMAIN_CLEANUP_FILE) && file_exists(USER_DOMAIN_CLEANUP_FILE)) {
		fwrite(STDERR, 'user domain cleanup: cannot remove ' . USER_DOMAIN_CLEANUP_FILE . "\n");
		return 1;
	}
	echo "user domain cleanup: Asterisk database keys and voicemail boxes of $cleaned extension(s) removed\n";
	return 0;
}

// The test loads the functions above without running anything.
if (defined('CONFIGURE_USERS_TEST')) {
	return;
}

if (($argv[1] ?? '') === '--after-start') {
	if (empty(user_domain_cleanup_pending())) {
		@unlink(USER_DOMAIN_CLEANUP_FILE);
		exit(0);
	}
	try {
		// FreePBX bootstraps in the global scope
		$bootstrap_settings['freepbx_error_handler'] = false;
		include_once '/etc/freepbx.conf';
		exit(user_domain_cleanup_after_start());
	} catch (\Throwable $e) {
		fwrite(STDERR, 'user domain cleanup: ' . $e->getMessage() . "\n");
		exit(1);
	}
}

include_once '/etc/freepbx_db.conf';

if (!isset($_ENV['NETHVOICE_LDAP_HOST'])
	|| !isset($_ENV['NETHVOICE_LDAP_PORT'])
	|| !isset($_ENV['NETHVOICE_LDAP_USER'])
	|| !isset($_ENV['NETHVOICE_LDAP_PASS'])
	|| !isset($_ENV['NETHVOICE_LDAP_SCHEMA'])
	|| !isset($_ENV['NETHVOICE_LDAP_BASE'])
) {
	// Disable NethServer userbase except for custom that are always ignored
	$sql = "UPDATE userman_directories SET `active` = 0 WHERE `name` LIKE 'NethServer%' AND `name` != 'NethServer8 [custom]'";
	$stmt = $db->prepare($sql);
	$stmt->execute();
	echo "NethServer8 LDAP configuration environment not setted. Any not-custom userbase disabled\n";
	exit(0);
}

// Get list of directories
$sql = "SELECT * FROM userman_directories WHERE `name` LIKE 'NethServer%'";
$stmt = $db->prepare($sql);
$stmt->execute();
$results = $stmt->fetchAll(\PDO::FETCH_ASSOC);

if ($_ENV['NETHVOICE_LDAP_SCHEMA'] === 'ad') {
	# extract username from LDAP user
	if (preg_match('/^([^@]*)@([^@]*)$/', $_ENV['NETHVOICE_LDAP_USER'],$tmp)) {
		# user: username@domain
		$username = $tmp[1];
	} elseif (preg_match('/^([^\\\\]*)\\\\([^\\\\]*)$/', $_ENV['NETHVOICE_LDAP_USER'],$tmp)) {
		# user: domain\username
		$username = $tmp[2];
	} else {
		# user: username
		$username = $_ENV['NETHVOICE_LDAP_USER'];
	}
	$ldap_settings = array(
		"host" => $_ENV['NETHVOICE_LDAP_HOST'],
		"port" => $_ENV['NETHVOICE_LDAP_PORT'],
		"dn" => $_ENV['NETHVOICE_LDAP_BASE'],
		"username" => $username,
		"password" => $_ENV['NETHVOICE_LDAP_PASS'],
		"domain" => preg_replace(['/OU=[^,]*,/i', '/CN=[^,]*,/i', '/DC=/i', '/,/i'], ['', '', '', '.'],$_ENV['NETHVOICE_LDAP_BASE']),
		"connection" => '',
		"localgroups" => '0',
		"createextensions" => '',
		"externalidattr" => 'objectGUID',
		"descriptionattr" => 'description',
		"commonnameattr" => 'cn',
		"userdn" => '',
		"userobjectclass" => 'user',
		"userobjectfilter" => '(&(objectClass=user)(objectCategory=person))',
		"usernameattr" => 'sAMAccountName',
		"userfirstnameattr" => 'givenName',
		"userlastnameattr" => 'sn',
		"userdisplaynameattr" => 'displayName',
		"usertitleattr" => 'personaltitle',
		"usercompanyattr" => 'company',
		"usercellphoneattr" => 'mobile',
		"userworkphoneattr" => 'telephoneNumber',
		"userhomephoneattr" => 'homephone',
		"userfaxphoneattr" => 'facsimileTelephoneNumber',
		"usermailattr" => 'mail',
		"usergroupmemberattr" => 'memberOf',
		"la" => '',
		"groupdnaddition" => '',
		"groupobjectclass" => 'group',
		"groupobjectfilter" => '(objectCategory=Group)',
		"groupmemberattr" => 'member',
		"sync" => '0 * * * *'
	);
	$driver = 'Msad2';
} else {
	$ldap_settings = array(
		"host" => $_ENV['NETHVOICE_LDAP_HOST'],
		"port" => $_ENV['NETHVOICE_LDAP_PORT'],
		"basedn" => $_ENV['NETHVOICE_LDAP_BASE'],
		"username" => $_ENV['NETHVOICE_LDAP_USER'],
		"password" => $_ENV['NETHVOICE_LDAP_PASS'],
		"displayname" => 'displayName',
		"userdn" => 'ou=People',
		"connection" => '',
		"localgroups" => '0',
		"createextensions" => '',
		"externalidattr" => 'entryUUID',
		"descriptionattr" => 'description',
		"commonnameattr" => 'uid',
		"userobjectclass" => 'posixAccount',
		"userobjectfilter" => '(&(objectclass=posixAccount)(!(uid=domguests))(!(uid=domcomputers))(!(uid=nsstest))(!(uid=locals))(!(uid=domadmins)))',
		"usernameattr" => 'uid',
		"userfirstnameattr" => 'givenName',
		"userlastnameattr" => 'sn',
		"userdisplaynameattr" => 'displayName',
		"usertitleattr" => '',
		"usercompanyattr" => '',
		"usercellphoneattr" => '',
		"userworkphoneattr" => 'telephoneNumber',
		"userhomephoneattr" => 'homephone',
		"userfaxphoneattr" => 'facsimileTelephoneNumber',
		"usermailattr" => 'mail',
		"usergroupmemberattr" => 'memberOf',
		"la" => '',
		"groupnameattr" => 'cn',
		"groupdnaddition" => 'ou=Groups',
		"groupobjectclass" => 'posixGroup',
		"groupobjectfilter" => '(objectclass=posixGroup)',
		"groupmemberattr" => 'memberUid',
		"sync" => '0 * * * *',
		"driver" => 'Openldap2',
	);
	$driver = 'Openldap2';
}

if (empty($results)) {
	// Not configured
	echo "Userbase not configured. Creating a new one...\n";
	$sql = "INSERT INTO `userman_directories` (`name`, `driver`, `active`, `order`, `default`, `locked`) VALUES ('NethServer8',?,1,5,1,0)";
	$stmt = $db->prepare($sql);
	$stmt->execute([$driver]);
	$id = $db->lastInsertId();
	$ldap_settings['name'] = 'NethServer8';
} else {
	// If userbase is "custom" exit without changes
	if ($results[0]['name'] === 'NethServer8 [custom]') {
		echo "Custom NethServer 8 userbase already configured. Exit\n";
		exit (0);
	}

	$id = $results[0]['id'];
	$sql = "UPDATE IGNORE `userman_directories` SET `name`= ?, `driver` = ?, `active` = 1, `order` = 5, `default` = 1, `locked` = 0 WHERE `id` = ?";
	$update_directory_stmt = $db->prepare($sql);

	if ($results[0]['name'] === 'NethServer AD' || $results[0]['name'] === 'NethServer LDAP') {
		// Default NethServer7
		$ldap_settings['name'] = 'NethServer8';
		echo "Default NethServer 7 userbase found. Migrating it to NethServer 8...\n";
	} elseif (strpos($results[0]['name'],'NethServer ') === 0) {
		echo "Custom NethServer 7 userbase found. Migrating it to NethServer 8...\n";
		// Custom NethServer7
		$ldap_settings['name'] = 'NethServer8 [custom]';
		// get old User Object Filter
		$sql = "SELECT `val` FROM `kvstore_FreePBX_modules_Userman` WHERE `id` = ?";
		$settings_stmt = $db->prepare($sql);
		$settings_stmt->execute([$id]);
		$old_settings = $settings_stmt->fetchColumn();
		if ($old_settings !== false) {
			$old_data = json_decode($old_settings, true);
			if (is_array($old_data) && isset($old_data['userobjectfilter'])) {
				$ldap_settings['userobjectfilter'] = $old_data['userobjectfilter'];
			}
		}
	} else {
		// NethServer8 default,
		echo "Default NethServer 8 userbase found...\n";
		$ldap_settings['name'] = 'NethServer8';
	}
	$update_directory_stmt->execute([$ldap_settings['name'], $driver, $id]);
}

$sql = "DELETE FROM kvstore_FreePBX_modules_Userman WHERE `id` = ? ; INSERT INTO kvstore_FreePBX_modules_Userman (`key`, `val`, `type`, `id`) VALUES ('auth-settings',?,'json-arr',?)";
$stmt = $db->prepare($sql);
$stmt->execute([$id, json_encode($ldap_settings), $id]);

// Check if domain changed and clean extensions
$stmt = $db->prepare('SELECT `value` FROM `freepbx_settings` WHERE `keyword` = "USER_DOMAIN"');
$stmt->execute();
$old_domain = $stmt->fetchColumn();
$new_domain = $_ENV['USER_DOMAIN'] ?? '';

// this array list all tables => [fields] that could contain an extension as destination
$extensions_destinations_table_field = array(
	'announcement' => ['post_dest'],
	'daynight' => ['dest'],
	'findmefollow' => ['postdest'],
	'incoming' => ['destination'],
	'ivr_details' => ['invalid_destination','timeout_destination'],
	'ivr_entries' => ['dest'],
	'nethcqr_details' => ['default_destination'],
	'nethcqr_entries' => ['destination'],
	'parkplus' => ['dest'],
	'queueexit' => ['timeout_destination','full_destination','joinempty_destination','leaveempty_destination','joinunavail_destination','leaveunavail_destination','continue_destination'],
	'queues_config' => ['dest'],
	'ringgroups' => ['postdest'],
	'timeconditions' => ['truegoto','falsegoto'],
);

if (empty($old_domain) && !empty($new_domain)) {
	$db->prepare('INSERT IGNORE INTO `freepbx_settings` (`keyword`, `value`, `name`, `level`, `description`, `type`, `options`, `defaultval`,`readonly`,`hidden`,`category`,`module`,`emptyok`,`sortorder`) VALUES ("USER_DOMAIN", ?, "Name of NethVoice user base domain", 0, "This is automatically configured at FreePBX container startup using environment NETHVOICE_LDAP_ variables", "text", "", "",1,1,"System Setup","",1,0)')->execute([$new_domain]);
} elseif (!empty($old_domain) && !empty($new_domain) && $old_domain !== $new_domain) {
	// Only a real change of domain: an empty USER_DOMAIN never deletes anything
	// Optional modules may not be installed: work only on the tables that exist
	$tables = $db->query('SHOW TABLES')->fetchAll(\PDO::FETCH_COLUMN);
	$has_table = fn($table) => in_array($table, $tables, true);
	// Every extension (main and secondary devices: each is a FreePBX user),
	// plus the SIP/PJSIP devices with a numeric id and no user, left by an
	// earlier partial deletion. Trunks are not devices (their settings are
	// in `pjsip`, or `sip` rows with tr-* ids), so they are never touched.
	$extensions = user_domain_cleanup_extensions($db);
	user_domain_cleanup_add(array_values(array_filter($extensions, fn($e) => preg_match('/^[0-9]+$/D', $e) === 1)));
	foreach ($extensions as $extension) {
		$db->prepare('DELETE IGNORE FROM `users` WHERE `extension` = ?')->execute([$extension]);
		$db->prepare('DELETE IGNORE FROM `sip` WHERE `id` = ?')->execute([$extension]);
		$db->prepare('DELETE IGNORE FROM `devices` WHERE `id` = ?')->execute([$extension]);
		// as deleteExtension() does: the phones stay in the inventory, unassigned
		// (their Tancredi configuration is rewritten when they are assigned again)
		if ($has_table('rest_devices_phones')) {
			$db->prepare('UPDATE `rest_devices_phones` SET `user_id` = NULL, `extension` = NULL, `secret` = NULL WHERE `extension` = ?')->execute([$extension]);
		}
		if ($has_table('pin')) {
			$db->prepare('DELETE IGNORE FROM `pin` WHERE `extension` = ?')->execute([$extension]);
		}
		// the follow me of a deleted extension would keep its ring list
		if ($has_table('findmefollow')) {
			$db->prepare('DELETE IGNORE FROM `findmefollow` WHERE `grpnum` = ?')->execute([$extension]);
		}
		// paging group members
		if ($has_table('paging_groups')) {
			$db->prepare('DELETE IGNORE FROM `paging_groups` WHERE `ext` = ?')->execute([$extension]);
		}
		// a video source (camera, door phone) keeps working without its extension
		if ($has_table('rest_cti_streaming') && preg_match('/^[0-9]{1,10}$/D', $extension) === 1) {
			$db->prepare('UPDATE `rest_cti_streaming` SET `exten` = NULL WHERE `exten` = ?')->execute([$extension]);
		}
		// destinations to the extension or to its voicemail box hang up
		foreach ($extensions_destinations_table_field as $table => $fields) {
			if (!$has_table($table)) {
				continue;
			}
			foreach ($fields as $field) {
				$destinations = user_domain_destinations($extension);
				$db->prepare('UPDATE `' . $table . '` SET `' . $field . '` = "app-blackhole,hangup,1" WHERE `' . $field . '` IN (' . implode(',', array_fill(0, count($destinations), '?')) . ')')->execute($destinations);
			}
		}
	}
	if ($has_table('rest_devices_phones')) {
		$db->prepare('DELETE FROM `rest_devices_phones` WHERE `user_id` IS NULL AND `mac` IS NULL')->execute();
	}
	//remove all extensions from ring groups
	if ($has_table('ringgroups')) {
		$db->prepare('UPDATE `ringgroups` SET `grplist` = ""')->execute();
	}
	//remove all extensions from queues members
	if ($has_table('queues_details')) {
		$db->prepare('DELETE IGNORE FROM `queues_details` WHERE `keyword` = "member" AND `data` LIKE "Local/%@%"')->execute();
	}
	// the test phones of the administrators were deleted with the extensions: forget them (and the
	// shared phone of earlier versions), each administrator of the new domain gets a new one
	if ($has_table('kvstore_FreePBX_modules_Nethcti3')) {
		$db->prepare('DELETE FROM `kvstore_FreePBX_modules_Nethcti3` WHERE `id` IN ("adminphones", "adminphone")')->execute();
	}
	// users kept by the new domain must not point to a deleted extension
	if ($has_table('userman_users')) {
		$db->prepare('UPDATE `userman_users` SET `default_extension` = "none" WHERE `default_extension` <> "none"')->execute();
	}
	if ($has_table('rest_orphan_extensions')) {
		$db->prepare('DELETE FROM `rest_orphan_extensions`')->execute();
	}
	if ($has_table('rest_users_origin')) {
		$db->prepare('DELETE FROM `rest_users_origin`')->execute();
	}
	// Record the new domain last: if the cleanup fails it runs again at the next start
	$db->prepare('UPDATE `freepbx_settings` SET `value` = ? WHERE `keyword` = "USER_DOMAIN"')->execute([$new_domain]);
}

