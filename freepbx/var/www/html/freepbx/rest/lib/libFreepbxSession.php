<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

# The FreePBX GUI session (PHPSESSID, AMP_user) that the NethVoice administrator opens from the new
# interface (POST /v2/freepbx-sessions). FreePBX knows only the local account 'admin', so the session is
# bound to the REST session that opened it: freepbxSessionGuard.php, prepended to every PHP request under
# /freepbx except the REST API, ends it when that REST session is gone (sign-out, expiry, key rotation,
# two-factor reset, suspension, removal) or its owner is no longer the administrator. Sessions of the
# previous wizard (GET /login, POST /testauth, the FreePBX login form) carry no binding and are untouched.

require_once __DIR__ . '/libAdminStore.php';

const FREEPBX_SESSION_BINDING = 'nethvoice_owner';

function freepbxSessionBindingOf(string $username, string $passwordSha1, $issuedAt): array
{
    return ['username' => $username, 'key' => hash('sha256', $passwordSha1), 'issued_at' => (string) $issuedAt];
}

// $binding null: a session of the previous wizard, never checked by the guard.
function freepbxOpenSession(?array $binding = null): void
{
    include_once(__DIR__ . '/../../admin/libraries/ampuser.class.php');
    if (session_status() !== PHP_SESSION_ACTIVE) {
        session_start();
    }
    if (!isset($_SESSION['AMP_user'])) {
        $_SESSION['AMP_user'] = new ampuser('admin');
    }
    if ($binding === null) {
        unset($_SESSION[FREEPBX_SESSION_BINDING]);
    } else {
        $_SESSION[FREEPBX_SESSION_BINDING] = $binding;
    }
    @session_regenerate_id(true);
}

// Starts the session only when the browser sent one: no empty session (and cookie) for nothing.
function freepbxEndSession(): void
{
    if (session_status() !== PHP_SESSION_ACTIVE) {
        $id = $_COOKIE[session_name()] ?? null;
        if (!is_string($id) || $id === '' || !@session_start()) {
            return;
        }
    }
    unset($_SESSION['AMP_user'], $_SESSION[FREEPBX_SESSION_BINDING]);
}

/**
 * Whether the session data may still be used. Without a binding: a session of the previous wizard, kept.
 * With one: the bound user must still be the NethVoice administrator with the same, unexpired session
 * key, a verified second factor and live sections. $lookup(username) returns the ampusers row joined with
 * rest_domain_admins (password_sha1, sections, key_issued_at, key_used_at, two_factor_verified_at) or null; when it
 * fails the session ends.
 */
function freepbxSessionAllowed(array $session, callable $lookup, string $administrator, int $now): bool
{
    if (!array_key_exists(FREEPBX_SESSION_BINDING, $session)) {
        return true;
    }
    $binding = $session[FREEPBX_SESSION_BINDING];
    if (!is_array($binding) || !is_string($binding['username'] ?? null) || !is_string($binding['key'] ?? null)
        || !is_string($binding['issued_at'] ?? null) || $administrator === ''
        || strcasecmp($binding['username'], $administrator) !== 0) {
        return false;
    }
    try {
        $row = $lookup($binding['username']);
    } catch (\Throwable $e) {
        error_log('[ERROR][FREEPBX-SESSION] cannot check the FreePBX session of ' . $binding['username'] . ': ' . $e->getMessage());
        return false;
    }
    if (!is_array($row)) {
        return false;
    }
    $sections = (string) ($row['sections'] ?? '');
    return hash_equals(hash('sha256', (string) ($row['password_sha1'] ?? '')), $binding['key'])
        && (string) ($row['key_issued_at'] ?? '') === $binding['issued_at']
        && !nethvoiceAdminKeyExpired($row['key_issued_at'] ?? null, $now, $row['key_used_at'] ?? null)
        && $sections !== '' && $sections !== NETHVOICE_TWO_FACTOR_SETUP_SECTIONS
        && !in_array($row['two_factor_verified_at'] ?? null, [null, ''], true);
}

function freepbxSessionLookup($dbh, string $username): ?array
{
    $stmt = $dbh->prepare('SELECT a.password_sha1, a.sections, d.key_issued_at, d.key_used_at, d.two_factor_verified_at FROM ampusers a JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?');
    $stmt->execute([$username]);
    $row = $stmt->fetch(\PDO::FETCH_ASSOC);
    return is_array($row) ? $row : null;
}

// The database of FreePBX without its bootstrap, which the guard runs before.
function freepbxSessionDatabase()
{
    $db = null;
    require '/etc/freepbx_db.conf';
    return $db;
}

/**
 * The guard, run before FreePBX by freepbxSessionGuard.php: reads the session without locking it and, when
 * it may not be used any more, destroys it and drops the cookie, so FreePBX starts a new, signed-out one.
 */
function freepbxSessionGuard(?callable $lookup = null, ?string $administrator = null, ?int $now = null): bool
{
    $name = session_name();
    $id = $_COOKIE[$name] ?? null;
    if (!is_string($id) || $id === '' || session_status() !== PHP_SESSION_NONE) {
        return true;
    }
    if (!@session_start(['read_and_close' => true])) {
        return true;
    }
    $session = is_array($_SESSION ?? null) ? $_SESSION : [];
    // FreePBX starts its session only when $_SESSION is not set.
    unset($GLOBALS['_SESSION']);
    $lookup = $lookup ?? function (string $username) {
        return freepbxSessionLookup(freepbxSessionDatabase(), $username);
    };
    if (freepbxSessionAllowed($session, $lookup, $administrator ?? nethvoiceAdministrator(), $now ?? time())) {
        return true;
    }
    if (@session_start()) {
        $_SESSION = [];
        @session_destroy();
    }
    unset($GLOBALS['_SESSION'], $_COOKIE[$name]);
    if (!headers_sent()) {
        $params = session_get_cookie_params();
        setcookie($name, '', [
            'expires' => 1,
            'path' => $params['path'],
            'domain' => $params['domain'],
            'secure' => $params['secure'],
            'httponly' => $params['httponly'],
            'samesite' => $params['samesite'] ?: 'Lax',
        ]);
    }
    error_log('[NOTICE][FREEPBX-SESSION] ended a FreePBX session whose NethVoice session is over');
    return false;
}

/**
 * Deletes the stored FreePBX sessions bound to $username (adminRevoke.php): the guard would end them at
 * their next request anyway. Returns how many were deleted.
 */
function freepbxSessionEndAll(string $username, ?string $directory = null): int
{
    $directory = $directory ?? (ini_get('session.save_path') ?: sys_get_temp_dir());
    $directory = preg_replace('/^.*;/', '', $directory);
    $needle = '/' . preg_quote(FREEPBX_SESSION_BINDING . '|a:3:{s:8:"username";s:' . strlen($username) . ':"', '/')
        . preg_quote($username, '/') . '"/i';
    $deleted = 0;
    foreach (glob(rtrim($directory, '/') . '/sess_*') ?: [] as $file) {
        $data = @file_get_contents($file);
        if (is_string($data) && preg_match($needle, $data) === 1 && @unlink($file)) {
            $deleted++;
        }
    }
    return $deleted;
}
