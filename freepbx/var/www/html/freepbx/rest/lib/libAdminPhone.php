<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# http://www.nethesis.it - nethserver@nethesis.it
#
# This script is part of NethServer.
#
# NethServer is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License,
# or any later version.
#
# NethServer is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with NethServer.  If not, see COPYING.
#

include_once __DIR__.'/libExtensions.php';
require_once __DIR__.'/libSections.php';

/*
 * The test phones of the administration interface: every user who signs in to it (the NethVoice
 * administrator and every granted administrator) gets a WebRTC extension of its own, created at the
 * first session and kept in the nethcti3 kvstore under ADMINPHONE_PHONES_ID, one key per lowercase
 * username: ['extension', 'display_name', 'holder', 'issued_at']. The holder is a hash of the username
 * and of the random token of one browser: the other browsers of the same user take the phone over,
 * other users never touch it. ADMINPHONE_KVSTORE_ID held the single phone shared by everybody before:
 * adminPhoneMigrateLegacy() gives it to the NethVoice administrator, or removes it.
 */
define('ADMINPHONE_KVSTORE_ID', 'adminphone');
define('ADMINPHONE_PHONES_ID', 'adminphones');
define('ADMINPHONE_ACCOUNTCODE', 'nv-admin');
define('ADMINPHONE_DEFAULT_NAME', 'Admin (test)');
define('ADMINPHONE_NAME_SUFFIX', ' (test)');
define('ADMINPHONE_NAME_MAX_LENGTH', 50);
define('ADMINPHONE_FIRST_NUMBER', 770000);
define('ADMINPHONE_MAX_PHONES', 100);
define('ADMINPHONE_SIP_HOST', '127.0.0.1');
define('ADMINPHONE_CONTEXT', 'nethvoice-adminphone');
define('ADMINPHONE_LOCK', '/var/run/nethvoice/adminphone.lock');
define('ADMINPHONE_AUTH_CONF', '/etc/asterisk/pjsip.auth.conf');
// The dialplan lets an extension call through trunks only while NETHVOICE_ADMINPHONE/trunks/<extension> exists.
define('ADMINPHONE_TRUNKS_FAMILY', 'NETHVOICE_ADMINPHONE');
define('ADMINPHONE_TRUNKS_KEY', 'trunks');
define('ADMINPHONE_SECRET_LIFETIME', 12 * 3600);
define('ADMINPHONE_LOAD_TIMEOUT', 3.0);
define('ADMINPHONE_LOAD_INTERVAL', 200000);

// Another browser of the same user has the phone registered.
class AdminPhoneInUseException extends RuntimeException {}
// A read-only administrator asked to rename its phone: a rename reloads the whole PBX.
class AdminPhoneReadOnlyException extends RuntimeException {}
// Every number of the range is taken.
class AdminPhoneExhaustedException extends RuntimeException {}

// An administrator without any writable section (read-only, or no section at all: fail closed).
function adminPhoneReadOnlyCaller(array $permissions, array $readOnly) {
    return !in_array(NETHVOICE_SUPERADMIN, $permissions, true) && !array_diff($permissions, $readOnly);
}

function adminPhoneLocked(callable $callback, $lockFile = ADMINPHONE_LOCK) {
    $lock = fopen($lockFile, 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Cannot lock the administrator phone');
    }
    try {
        return $callback();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function adminPhoneReload() {
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

function adminPhoneCandidates() {
    $candidates = array();
    for ($i = 0; $i < ADMINPHONE_MAX_PHONES; $i++) {
        $candidates[] = (string) (ADMINPHONE_FIRST_NUMBER + $i);
    }
    return $candidates;
}

function adminPhoneKey($username) {
    $key = is_string($username) ? strtolower(trim($username)) : '';
    if ($key === '') {
        throw new InvalidArgumentException('The administrator phone needs the name of its user');
    }
    return $key;
}

function adminPhoneValidEntry($entry) {
    return is_array($entry) && is_string($entry['extension'] ?? null) && preg_match('/^[0-9]+$/D', $entry['extension']) === 1;
}

function adminPhoneEntry($key) {
    $entry = FreePBX::Nethcti3()->getConfig($key, ADMINPHONE_PHONES_ID);
    return adminPhoneValidEntry($entry) ? $entry : null;
}

function adminPhoneSaveEntry($key, $entry) {
    FreePBX::Nethcti3()->setConfig($key, $entry === null ? false : $entry, ADMINPHONE_PHONES_ID);
}

// Lowercase username => entry, for every test phone.
function adminPhoneEntries() {
    $entries = array();
    foreach ((array) FreePBX::Nethcti3()->getAll(ADMINPHONE_PHONES_ID) as $key => $entry) {
        if (adminPhoneValidEntry($entry)) {
            $entries[(string) $key] = $entry;
        }
    }
    return $entries;
}

function adminPhoneLegacyExtension() {
    $extension = FreePBX::Nethcti3()->getConfig('extension', ADMINPHONE_KVSTORE_ID);
    return is_string($extension) && preg_match('/^[0-9]+$/D', $extension) === 1 ? $extension : null;
}

// The numbers of every test phone (also the shared phone not migrated yet): not destinations for calls.
function adminPhoneExtensions() {
    $extensions = array_column(adminPhoneEntries(), 'extension');
    $legacy = adminPhoneLegacyExtension();
    if ($legacy !== null) {
        $extensions[] = $legacy;
    }
    return array_values(array_unique(array_map('strval', $extensions)));
}

// For the lists of call destinations: a PBX that cannot be read hides nothing.
function adminPhoneHiddenExtensions() {
    try {
        return adminPhoneExtensions();
    } catch (Throwable $e) {
        return array();
    }
}

// A FreePBX destination (context,extension,priority) that reaches a test phone or its voicemail.
function adminPhoneIsDestination($destination, array $extensions) {
    $parts = explode(',', (string) $destination);
    return count($parts) >= 2 && in_array(preg_replace('/^vm[a-z]/', '', $parts[1]), $extensions, true);
}

function adminPhoneDefaultName($key) {
    $name = trim(preg_replace('/[\x00-\x1F\x7F<>"]/u', '', (string) $key));
    $max = ADMINPHONE_NAME_MAX_LENGTH - iconv_strlen(ADMINPHONE_NAME_SUFFIX, 'UTF-8');
    $name = trim((string) iconv_substr($name, 0, $max, 'UTF-8'));
    return $name === '' ? ADMINPHONE_DEFAULT_NAME : $name.ADMINPHONE_NAME_SUFFIX;
}

function adminPhoneNormalizeName($name) {
    if ($name === null) {
        return null;
    }
    if (!is_string($name)) {
        throw new InvalidArgumentException('display_name must be a string');
    }
    $name = trim(preg_replace('/[\x00-\x1F\x7F<>"]/u', '', $name));
    if ($name === '' || iconv_strlen($name, 'UTF-8') > ADMINPHONE_NAME_MAX_LENGTH) {
        throw new InvalidArgumentException('display_name must be 1-'.ADMINPHONE_NAME_MAX_LENGTH.' characters');
    }
    return $name;
}

function adminPhoneSipData($extension) {
    $dbh = FreePBX::Database();
    $stmt = $dbh->prepare('SELECT `keyword`, `data` FROM `sip` WHERE `id` = ?');
    $stmt->execute(array($extension));
    $data = array();
    foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
        $data[$row['keyword']] = (string) $row['data'];
    }
    return $data;
}

function adminPhoneExtensionExists($extension) {
    return $extension !== null && array_key_exists('secret', adminPhoneSipData($extension));
}

// An existing extension that is a test phone: never repair or delete an extension someone else created on its number.
function adminPhoneOwned($extension) {
    $data = adminPhoneSipData($extension);
    return array_key_exists('secret', $data) && (($data['accountcode'] ?? '') === ADMINPHONE_ACCOUNTCODE || ($data['context'] ?? '') === ADMINPHONE_CONTEXT);
}

function adminPhoneStatus($username) {
    $entry = adminPhoneEntry(adminPhoneKey($username));
    $enabled = $entry !== null && adminPhoneOwned($entry['extension']);
    return array(
        'enabled' => $enabled,
        'extension' => $enabled ? $entry['extension'] : null,
    );
}

function adminPhoneIsFree($candidate) {
    if (checkFreeExtension($candidate) !== true) {
        return false;
    }
    $dbh = FreePBX::Database();
    $stmt = $dbh->prepare('SELECT `id` FROM `sip` WHERE `id` = ? LIMIT 1');
    $stmt->execute(array(substr($candidate, 2)));
    return $stmt->fetchColumn() === false;
}

// The first free number of the range, $preferred first; $reserved are kept for the other phones even when
// their extension is missing (it is created again on the same number).
function adminPhoneChooseExtension($preferred = null, array $reserved = array()) {
    $candidates = adminPhoneCandidates();
    if ($preferred !== null) {
        array_unshift($candidates, $preferred);
    }
    foreach (array_unique($candidates) as $candidate) {
        if (!in_array($candidate, $reserved, true) && adminPhoneIsFree($candidate)) {
            return $candidate;
        }
    }
    throw new AdminPhoneExhaustedException('No free number available for the administrator phone');
}

function adminPhoneDesiredSettings() {
    return array(
        'allow' => NETHVOICE_CODECS_SOFTPHONE,
        'rewrite_contact' => 'yes',
        'media_encryption' => 'no',
        'outbound_proxy' => '',
        'force_rport' => 'yes',
        'rtp_symmetric' => 'yes',
        'transport' => '0.0.0.0-udp',
        'direct_media' => 'no',
        'accountcode' => ADMINPHONE_ACCOUNTCODE,
        'context' => ADMINPHONE_CONTEXT,
    );
}

function adminPhoneApplySettings($extension, $name) {
    global $astman;
    $changed = false;
    $current = adminPhoneSipData($extension);
    foreach (adminPhoneDesiredSettings() as $keyword => $value) {
        if (!array_key_exists($keyword, $current) || $current[$keyword] !== $value) {
            setSipData($extension, $keyword, $value);
            $changed = true;
        }
    }
    if ($astman->database_get('AMPUSER', $extension.'/accountcode') !== ADMINPHONE_ACCOUNTCODE) {
        $astman->database_put('AMPUSER', $extension.'/accountcode', ADMINPHONE_ACCOUNTCODE);
        $changed = true;
    }
    if ($astman->database_get('CW', $extension) !== false) {
        $astman->database_del('CW', $extension);
        $changed = true;
    }
    if (adminPhoneApplyName($extension, $name)) {
        $changed = true;
    }
    return $changed;
}

// The name of the phone on its user (users.name, caller ID, AstDB cidname) and on its FreePBX device
// (devices.description, kept from the creation otherwise: FreePBX 17 has no copy in the AstDB). Returns
// true when something changed: the caller reloads FreePBX.
function adminPhoneApplyName($extension, $name) {
    $changed = FreePBX::Nethcti3()->setExtensionsDisplayName(array($extension), $name, $extension);
    $dbh = FreePBX::Database();
    $stmt = $dbh->prepare('SELECT `description` FROM `devices` WHERE `id` = ?');
    $stmt->execute(array($extension));
    $description = $stmt->fetchColumn();
    if ($description !== false && (string) $description !== $name) {
        $dbh->prepare('UPDATE `devices` SET `description` = ? WHERE `id` = ?')->execute(array($name, $extension));
        $changed = true;
    }
    return $changed;
}

function adminPhoneNewSecret() {
    return bin2hex(random_bytes(16));
}

// The phone of $key, created on the first free number when missing. Only the numbers of the other phones
// are reserved: the phone of $key keeps its own number when it is still free.
function adminPhoneEnsure($key, $name = null) {
    $name = adminPhoneNormalizeName($name);
    $entry = adminPhoneEntry($key);
    if ($name === null) {
        $name = is_string($entry['display_name'] ?? null) && $entry['display_name'] !== '' ? $entry['display_name'] : adminPhoneDefaultName($key);
    }

    $extension = $entry['extension'] ?? null;
    $created = false;
    if ($extension === null || !adminPhoneOwned($extension)) {
        $reserved = array_values(array_diff(adminPhoneExtensions(), $extension === null ? array() : array($extension)));
        $preferred = $extension !== null && !adminPhoneExtensionExists($extension) ? $extension : null;
        $extension = adminPhoneChooseExtension($preferred, $reserved);
        $res = FreePBX::create()->Core->processQuickCreate('pjsip', $extension, array(
            'name' => $name,
            'outboundcid' => '',
            'vm' => 'no',
        ));
        if (!is_array($res) || empty($res['status'])) {
            throw new RuntimeException('Cannot create the administrator phone extension '.$extension);
        }
        setSipData($extension, 'secret', adminPhoneNewSecret());
        $entry = array('extension' => $extension, 'display_name' => $name, 'holder' => '', 'issued_at' => 0);
        $created = true;
    }
    if ($created || ($entry['display_name'] ?? null) !== $name) {
        $entry['display_name'] = $name;
        adminPhoneSaveEntry($key, $entry);
    }

    $changed = adminPhoneApplySettings($extension, $name);
    return array(
        'extension' => $extension,
        'display_name' => $name,
        'created' => $created,
        'changed' => $created || $changed,
    );
}

function adminPhoneWriteAuthSecret($extension, $secret, $file = ADMINPHONE_AUTH_CONF) {
    $config = @file_get_contents($file);
    if (!is_string($config)) {
        return false;
    }
    $header = '/^\['.preg_quote($extension.'-auth', '/').'\][ \t]*\R/m';
    if (preg_match($header, $config, $match, PREG_OFFSET_CAPTURE) !== 1) {
        return false;
    }
    $start = $match[0][1] + strlen($match[0][0]);
    $end = preg_match('/^\[/m', $config, $next, PREG_OFFSET_CAPTURE, $start) === 1 ? $next[0][1] : strlen($config);
    $section = substr($config, $start, $end - $start);
    $updated = preg_replace('/^password=.*$/m', 'password='.$secret, $section, 1, $count);
    if ($count !== 1) {
        return false;
    }
    if ($updated === $section) {
        return true;
    }
    return file_put_contents($file, substr($config, 0, $start).$updated.substr($config, $end), LOCK_EX) !== false;
}

function adminPhoneReloadSip() {
    global $astman;
    $result = $astman->send_request('Command', array('Command' => 'module reload res_pjsip.so'));
    return is_array($result) && ($result['Response'] ?? '') !== 'Error';
}

function adminPhoneLoadedSecret($extension) {
    global $astman;
    $result = $astman->send_request('Command', array('Command' => 'pjsip show auth '.$extension.'-auth'));
    $output = is_array($result) ? (string) ($result['data'] ?? '') : '';
    if (preg_match('/^\s*password\s*:\s*(\S*)\s*$/m', $output, $match) !== 1) {
        return null;
    }
    return $match[1];
}

function adminPhoneAwaitSecret($extension, $secret, $timeout = ADMINPHONE_LOAD_TIMEOUT, $interval = ADMINPHONE_LOAD_INTERVAL) {
    $deadline = microtime(true) + $timeout;
    while (true) {
        $loaded = adminPhoneLoadedSecret($extension);
        if ($loaded === null || hash_equals($secret, $loaded)) {
            return true;
        }
        if (microtime(true) >= $deadline) {
            return false;
        }
        usleep($interval);
    }
}

function adminPhoneContactKeys($extension) {
    global $astman;
    $prefix = '/registrar/contact/'.$extension.';@';
    $keys = array();
    foreach ((array) $astman->database_show('registrar/contact') as $key => $value) {
        if (strpos((string) $key, $prefix) === 0) {
            $keys[] = substr((string) $key, strlen('/registrar/'));
        }
    }
    return $keys;
}

function adminPhoneDropContacts($extension) {
    global $astman;
    $dropped = 0;
    foreach (adminPhoneContactKeys($extension) as $key) {
        if ($astman->database_del('registrar', $key)) {
            $dropped++;
        }
    }
    return $dropped;
}

function adminPhoneSetHolder($key, $holder, $now) {
    $entry = adminPhoneEntry($key);
    if ($entry === null) {
        return;
    }
    $entry['holder'] = $holder;
    $entry['issued_at'] = (int) $now;
    adminPhoneSaveEntry($key, $entry);
}

// A new secret for the phone of $key, loaded live when possible: the registrations made with the old one go.
function adminPhoneRotateSecret($key, $extension, $authFile = ADMINPHONE_AUTH_CONF, $now = null, $holder = '') {
    $secret = adminPhoneNewSecret();
    setSipData($extension, 'secret', $secret);
    adminPhoneSetHolder($key, $holder, $now ?? time());
    $live = adminPhoneWriteAuthSecret($extension, $secret, $authFile) && adminPhoneReloadSip() && adminPhoneAwaitSecret($extension, $secret);
    adminPhoneDropContacts($extension);
    return $live;
}

function adminPhoneHolder($key, $token) {
    return is_string($token) && $token !== '' ? hash('sha256', (string) $key."\0".$token) : '';
}

// True when the browser of $holder keeps the current secret; a phone registered by another browser of the
// same user answers AdminPhoneInUseException unless $takeOver.
function adminPhoneReusable($key, $extension, $holder, $takeOver, $now) {
    $entry = adminPhoneEntry($key) ?? array();
    $stored = (string) ($entry['holder'] ?? '');
    if ($holder !== '' && $stored !== '' && hash_equals($stored, $holder)) {
        $issuedAt = (int) ($entry['issued_at'] ?? 0);
        return $issuedAt > 0 && $now - $issuedAt < ADMINPHONE_SECRET_LIFETIME;
    }
    if (!$takeOver && $stored !== '' && adminPhoneContactKeys($extension)) {
        throw new AdminPhoneInUseException('The administrator phone is in use elsewhere');
    }
    return false;
}

function adminPhoneTrunkCaller($extension) {
    global $astman;
    $caller = $astman->database_get(ADMINPHONE_TRUNKS_FAMILY, ADMINPHONE_TRUNKS_KEY.'/'.$extension);
    return $caller === false ? null : (string) $caller;
}

function adminPhoneClearTrunkCaller($extension) {
    global $astman;
    $astman->database_del(ADMINPHONE_TRUNKS_FAMILY, ADMINPHONE_TRUNKS_KEY.'/'.$extension);
    if (adminPhoneTrunkCaller($extension) !== null) {
        throw new RuntimeException('Cannot clear the trunk calls of the administrator phone '.$extension);
    }
}

function adminPhoneMayCallTrunks($username) {
    if (!is_string($username) || $username === '') {
        return false;
    }
    require_once __DIR__ . '/libAdminStore.php';
    $access = adminAccess($username);
    if ($access !== null) {
        return adminCallsTrunks($access);
    }
    // FreePBX superadmins of the previous wizard (admin, support accounts); managed rows never hold '*'.
    $stmt = FreePBX::Database()->prepare('SELECT `sections` FROM `ampusers` WHERE `username` = ?');
    $stmt->execute(array($username));
    return in_array('*', explode(';', (string) $stmt->fetchColumn()), true);
}

function adminPhoneSecret($extension) {
    $data = adminPhoneSipData($extension);
    return isset($data['secret']) ? $data['secret'] : null;
}

// Removes a test phone extension, never an extension someone else created on its number. Returns true when
// FreePBX must be reloaded.
function adminPhoneDeleteExtension($extension) {
    global $astman;
    adminPhoneClearTrunkCaller($extension);
    if (!adminPhoneOwned($extension)) {
        return false;
    }
    $core = FreePBX::create()->Core;
    $core->delUser($extension);
    $core->delDevice($extension);
    $astman->database_del('CW', $extension);
    adminPhoneDropContacts($extension);
    return true;
}

// Removes the phone of $username with its secret, its registrations and its trunk calls. Returns true when
// FreePBX must be reloaded. Call it under adminPhoneLocked().
function adminPhoneDelete($username) {
    $key = adminPhoneKey($username);
    $entry = adminPhoneEntry($key);
    if ($entry === null) {
        adminPhoneSaveEntry($key, null);
        return false;
    }
    $existed = adminPhoneDeleteExtension($entry['extension']);
    adminPhoneSaveEntry($key, null);
    return $existed;
}

/*
 * The single phone shared by every administrator before: it becomes the phone of the NethVoice
 * administrator when it has none (its secret is rotated, so the others lose it), otherwise it is removed.
 * Idempotent; returns true when FreePBX must be reloaded. Call it under adminPhoneLocked().
 */
function adminPhoneMigrateLegacy($authFile = ADMINPHONE_AUTH_CONF, $administrator = null) {
    global $astman;
    $nethcti3 = FreePBX::Nethcti3();
    $extension = adminPhoneLegacyExtension();
    if ($extension === null && $nethcti3->getConfig('holder', ADMINPHONE_KVSTORE_ID) === false
        && $astman->database_get(ADMINPHONE_TRUNKS_FAMILY, ADMINPHONE_TRUNKS_KEY) === false) {
        return false;
    }
    $astman->database_del(ADMINPHONE_TRUNKS_FAMILY, ADMINPHONE_TRUNKS_KEY);
    if ($administrator === null) {
        require_once __DIR__ . '/libAdminStore.php';
        $administrator = nethvoiceAdministrator();
    }
    $reload = false;
    if ($extension !== null && adminPhoneOwned($extension)) {
        $key = $administrator === '' ? null : adminPhoneKey($administrator);
        if ($key !== null && adminPhoneEntry($key) === null && !in_array($extension, array_column(adminPhoneEntries(), 'extension'), true)) {
            $name = $nethcti3->getConfig('display_name', ADMINPHONE_KVSTORE_ID);
            $name = is_string($name) && $name !== '' ? $name : adminPhoneDefaultName($key);
            adminPhoneSaveEntry($key, array(
                'extension' => $extension,
                'display_name' => $name,
                'holder' => '',
                'issued_at' => 0,
            ));
            adminPhoneClearTrunkCaller($extension);
            $renamed = adminPhoneApplyName($extension, $name);
            $reload = !adminPhoneRotateSecret($key, $extension, $authFile) || $renamed;
        } else {
            $reload = adminPhoneDeleteExtension($extension);
        }
    }
    foreach (array('extension', 'display_name', 'holder', 'issued_at') as $legacy) {
        $nethcti3->setConfig($legacy, false, ADMINPHONE_KVSTORE_ID);
    }
    return $reload;
}

/*
 * Applies the changes of the administrators to their phones, at once and under the lock: $changes maps a
 * username to 'rotate' (new secret, registrations and trunk calls dropped: access reduced, suspended or
 * revoked, second factor reset) or 'delete' (no longer an administrator); with $keep (the usernames that
 * are administrators) the phones of everybody else are removed too. FreePBX is reloaded once, only when
 * an extension was removed or a secret could not be loaded live.
 */
function adminPhoneApply(array $changes, ?array $keep = null, $lockFile = ADMINPHONE_LOCK, $authFile = ADMINPHONE_AUTH_CONF, ?callable $reload = null) {
    $needed = adminPhoneLocked(function () use ($changes, $keep, $authFile) {
        $needed = adminPhoneMigrateLegacy($authFile);
        foreach ($changes as $username => $change) {
            $key = adminPhoneKey((string) $username);
            if ($change === 'delete') {
                $needed = adminPhoneDelete($key) || $needed;
                continue;
            }
            $entry = adminPhoneEntry($key);
            if ($entry === null) {
                continue;
            }
            adminPhoneClearTrunkCaller($entry['extension']);
            if (adminPhoneOwned($entry['extension']) && !adminPhoneRotateSecret($key, $entry['extension'], $authFile)) {
                $needed = true;
            }
        }
        if ($keep !== null) {
            $kept = array_map(fn($username) => strtolower(trim((string) $username)), $keep);
            foreach (array_map('strval', array_keys(adminPhoneEntries())) as $key) {
                if (!in_array($key, $kept, true)) {
                    $needed = adminPhoneDelete($key) || $needed;
                }
            }
        }
        return $needed;
    }, $lockFile);
    if ($needed) {
        ($reload ?? 'adminPhoneReload')();
    }
    return $needed;
}

/*
 * Opens a session of the phone of $username, created when missing: every user has its own, so a session
 * never changes the phone of another user. The same browser ($token) keeps a fresh secret; another browser
 * of the same user rotates it, or gets AdminPhoneInUseException while the phone is registered unless
 * $takeOver. A read-only administrator gets its phone too but cannot rename it.
 */
function adminPhoneSession($env, $name = null, $authFile = ADMINPHONE_AUTH_CONF, $username = null, $token = null, $takeOver = true, $now = null, $readOnly = false) {
    global $astman;
    $port = isset($env['ASTERISK_SIP_UDP_PORT']) ? (int) $env['ASTERISK_SIP_UDP_PORT'] : 0;
    if ($port <= 0) {
        throw new RuntimeException('ASTERISK_SIP_UDP_PORT is not set');
    }
    $key = adminPhoneKey($username);
    $name = adminPhoneNormalizeName($name);
    if ($readOnly && $name !== null) {
        throw new AdminPhoneReadOnlyException('A read-only administrator cannot rename the administrator phone');
    }
    $now = $now ?? time();
    $holder = adminPhoneHolder($key, $token);
    $migrated = adminPhoneMigrateLegacy($authFile);
    $state = adminPhoneEnsure($key, $name);
    $reused = !$state['created'] && adminPhoneReusable($key, $state['extension'], $holder, $takeOver, $now);
    adminPhoneClearTrunkCaller($state['extension']);
    if ($state['created']) {
        adminPhoneSetHolder($key, $holder, $now);
    }
    $live = $state['created'] || $reused || adminPhoneRotateSecret($key, $state['extension'], $authFile, $now, $holder);
    if (!$live || $migrated) {
        $state['changed'] = true;
    }
    $trunkCalls = $live && adminPhoneMayCallTrunks($username);
    if ($trunkCalls && !$astman->database_put(ADMINPHONE_TRUNKS_FAMILY, ADMINPHONE_TRUNKS_KEY.'/'.$state['extension'], $key)) {
        $trunkCalls = false;
    }
    return array(
        'session' => array(
            'extension' => $state['extension'],
            'secret' => adminPhoneSecret($state['extension']),
            'display_name' => $state['display_name'],
            'sip_host' => ADMINPHONE_SIP_HOST,
            'sip_port' => $port,
            'cti_host' => isset($env['NETHCTI_UI_HOST']) ? (string) $env['NETHCTI_UI_HOST'] : '',
            'reloading' => $state['changed'],
            'trunk_calls' => $trunkCalls,
            'reused' => $reused,
        ),
        'changed' => $state['changed'],
    );
}
