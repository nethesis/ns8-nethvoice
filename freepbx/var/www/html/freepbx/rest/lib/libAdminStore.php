<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libSections.php';

const ADMIN_STORE_FILE = '/var/lib/nethvoice/admins/admins.json';
// Written by adminRevoke.php: the NethVoice administrator it names has no access (nethvoiceAdministratorOf).
const ADMIN_REVOKED_FILE = '/var/lib/nethvoice/admins/revoked-administrator.json';
const ADMIN_STORE_VERSION = 1;
const ADMIN_STORE_MAX_SIZE = 1048576;
const ADMIN_STORE_REQUIRED_KEYS = ['permissions', 'read_only', 'two_factor_required'];
const ADMIN_STORE_OPTIONAL_KEYS = ['created_at', 'updated_at'];
const ADMIN_STORE_TIME_PATTERN = '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/D';
const ADMIN_FULL_ACCESS = 'full_access';
// Names of administrators: the NethVoice administrator (NETHVOICE_ADMIN_USER) and the granted users.
// Two-factor authentication is mandatory for the administrator, so a name must be one the two-factor
// client can represent: lowercased it matches TWO_FACTOR_USERNAME_PATTERN (libTwoFactor.php) and has no
// "..", so no "@". The same rule is in imageroot/pypkg/nethvoice_admin_user.py (admin_user_invalid).
const ADMIN_USERNAME_PATTERN = '/^[A-Za-z0-9][A-Za-z0-9._-]{0,189}$/D';
const ADMIN_RESERVED_NAMES = ['admin', 'guest', 'krbtgt', 'ldapservice'];
const ADMIN_RESERVED_PREFIX = 'support-';

// Local FreePBX accounts of the previous interface (admin, support-*), never domain administrators.
function adminIsReserved(string $username): bool
{
    $username = strtolower($username);
    return $username === 'admin' || str_starts_with($username, ADMIN_RESERVED_PREFIX);
}

function adminNameAllowed(string $username): bool
{
    $lower = strtolower($username);
    return preg_match(ADMIN_USERNAME_PATTERN, $username) === 1 && !str_contains($username, '..')
        && !in_array($lower, ADMIN_RESERVED_NAMES, true) && !str_starts_with($lower, ADMIN_RESERVED_PREFIX);
}

function nethvoiceAdministrator(): string
{
    $value = $_ENV['NETHVOICE_ADMIN_USER'] ?? getenv('NETHVOICE_ADMIN_USER');
    return nethvoiceAdministratorOf(is_string($value) ? $value : '');
}

/**
 * The NethVoice administrator named by $value (NETHVOICE_ADMIN_USER), unless adminRevoke.php revoked it:
 * while the revoked-administrator marker names it, nobody is the administrator. The marker applies only
 * to the name it holds: once NETHVOICE_ADMIN_USER names someone else it is removed. It applies only to the
 * user domain it was written for: after a user domain change it is removed too (the same name may be
 * another person). A marker that cannot be trusted counts as a revocation.
 */
function nethvoiceAdministratorOf(string $value, string $marker = ADMIN_REVOKED_FILE): string
{
    $value = trim($value);
    if (!adminNameAllowed($value)) {
        return '';
    }
    $foreign = false;
    $revoked = adminRevokedRead($marker, $foreign);
    if ($revoked === null) {
        return '';
    }
    if ($revoked === '') {
        if ($foreign) {
            adminRevokedClear($marker, null, true);
        }
        return $value;
    }
    if (strcasecmp($revoked, $value) === 0) {
        return '';
    }
    adminRevokedClear($marker, $revoked);
    return $value;
}

/**
 * The administrator named in the marker, '' without a marker or with one written for another user domain
 * ($foreign true), null when the marker cannot be trusted. A marker without a domain (written before the
 * domain was recorded) applies to every domain.
 */
function adminRevokedRead(string $file = ADMIN_REVOKED_FILE, ?bool &$foreign = null): ?string
{
    $foreign = false;
    clearstatcache(true, $file);
    $stat = @lstat($file);
    if ($stat === false) {
        return file_exists($file) || is_link($file) ? null : '';
    }
    if (($stat['mode'] & 0170000) !== 0100000 || ($stat['mode'] & 0022) !== 0 || $stat['size'] > 4096) {
        error_log('[ERROR][ADMINS] the revoked administrator marker is not a regular file or is writable by others: no administrator');
        return null;
    }
    $data = json_decode((string) @file_get_contents($file), true, 4);
    $username = is_array($data) ? ($data['username'] ?? null) : null;
    $domain = is_array($data) && array_key_exists('domain', $data) ? $data['domain'] : adminStoreDomain();
    if (!is_string($username) || !adminNameAllowed($username) || !is_string($domain)) {
        error_log('[ERROR][ADMINS] the revoked administrator marker cannot be read: no administrator');
        return null;
    }
    if ($domain !== adminStoreDomain()) {
        $foreign = true;
        return '';
    }
    return $username;
}

// Writes the marker atomically, under the lock of the administrators file. False when it was not written.
function adminRevokedWrite(string $username, string $file = ADMIN_REVOKED_FILE): bool
{
    if (!adminNameAllowed($username)) {
        return false;
    }
    $json = json_encode(['username' => $username, 'domain' => adminStoreDomain(), 'revoked_at' => gmdate('Y-m-d\TH:i:s\Z')], JSON_UNESCAPED_SLASHES) . "\n";
    return adminRevokedLocked($file, true, function () use ($file, $json) {
        $temporary = @tempnam(dirname($file), '.revoked-');
        if ($temporary === false) {
            return false;
        }
        $handle = @chmod($temporary, 0600) ? @fopen($temporary, 'w') : false;
        $written = $handle !== false && @fwrite($handle, $json) === strlen($json) && @fflush($handle) && @fsync($handle);
        if ($handle !== false) {
            fclose($handle);
        }
        if (!$written || !@rename($temporary, $file)) {
            @unlink($temporary);
            return false;
        }
        return adminRevokedRead($file) === json_decode($json, true)['username'];
    }) === true;
}

/**
 * Removes the marker. With $only, only while it still names that user, and without waiting for the
 * lock: it runs on the request path, maybe inside AdminStore::update(), and the next request retries.
 * With $foreignOnly, only a marker written for another user domain, without waiting for the lock either.
 */
function adminRevokedClear(string $file = ADMIN_REVOKED_FILE, ?string $only = null, bool $foreignOnly = false): bool
{
    return adminRevokedLocked($file, $only === null && !$foreignOnly, function () use ($file, $only, $foreignOnly) {
        $foreign = false;
        $current = adminRevokedRead($file, $foreign);
        if ($foreign) {
            if (!@unlink($file)) {
                return false;
            }
            error_log('[NOTICE][ADMINS] the revoked administrator marker of another user domain was removed');
            return true;
        }
        if ($current === '' || $foreignOnly) {
            return $current === '';
        }
        if ($only !== null && ($current === null || strcasecmp($current, $only) !== 0)) {
            return false;
        }
        if (!@unlink($file)) {
            return false;
        }
        error_log('[NOTICE][ADMINS] the revoked administrator marker of ' . ($current ?? '(unreadable)') . ' was removed');
        return true;
    }) === true;
}

function adminRevokedLocked(string $file, bool $wait, callable $work)
{
    $directory = dirname($file);
    $lock = is_dir($directory) && !is_link($directory) ? @fopen($directory . '/.admins.lock', 'c') : false;
    if ($lock === false) {
        return null;
    }
    if (!@flock($lock, $wait ? LOCK_EX : LOCK_EX | LOCK_NB)) {
        fclose($lock);
        return null;
    }
    try {
        return $work();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

// The user domain the administrators file belongs to: grants never move to another domain.
function adminStoreDomain(): string
{
    $value = $_ENV['USER_DOMAIN'] ?? getenv('USER_DOMAIN');
    return is_string($value) ? trim($value) : '';
}

function nethvoiceNewInterfaceEnabled(): bool
{
    return nethvoiceAdministrator() !== '';
}

function adminValidPermissions($permissions): ?array
{
    if (!is_array($permissions) || !array_is_list($permissions) || $permissions === []
        || count($permissions) !== count(array_unique(array_map('json_encode', $permissions)))) {
        return null;
    }
    foreach ($permissions as $permission) {
        if (!is_string($permission) || !in_array($permission, [ADMIN_FULL_ACCESS, ...NETHVOICE_SECTIONS], true)) {
            return null;
        }
    }
    if (in_array(ADMIN_FULL_ACCESS, $permissions, true)) {
        return count($permissions) === 1 ? [ADMIN_FULL_ACCESS] : null;
    }
    return array_values(array_intersect(NETHVOICE_SECTIONS, $permissions));
}

function adminAccessOf(string $username, string $administrator, ?array $admins): ?array
{
    if ($administrator === '' || $username === '') {
        return null;
    }
    if (strcasecmp($username, $administrator) === 0) {
        return ['administrator' => true, 'permissions' => [NETHVOICE_SUPERADMIN], 'read_only' => [], 'two_factor_required' => true, 'freepbx' => true];
    }
    $entry = $admins[strtolower($username)] ?? null;
    if ($entry === null) {
        return null;
    }
    $sections = $entry['permissions'] === [ADMIN_FULL_ACCESS] ? NETHVOICE_SECTIONS : $entry['permissions'];
    return [
        'administrator' => false,
        'permissions' => $sections,
        'read_only' => $entry['read_only'] ? $sections : [],
        'two_factor_required' => $entry['two_factor_required'],
        'freepbx' => $entry['permissions'] === [ADMIN_FULL_ACCESS] && !$entry['read_only'],
    ];
}

function adminSections(?array $access): string
{
    if ($access === null) {
        return '';
    }
    $suffix = fn($section) => in_array($section, $access['read_only'], true) ? NETHVOICE_READ_SUFFIX : '';
    return implode(';', array_map(fn($section) => NETHVOICE_SECTION_PREFIX . $section . $suffix($section), $access['permissions']));
}

function adminCallsTrunks(?array $access): bool
{
    $writable = $access === null ? [] : array_diff($access['permissions'], $access['read_only']);
    return (bool) array_intersect([NETHVOICE_SUPERADMIN, 'trunks'], $writable);
}

function adminStoreLog(string $level, string $message): void
{
    error_log('[' . $level . '][ADMINS] administrators file: ' . $message);
}

/*
 * Helpers shared by the files of the pbx-admins volume (admins.json, two-factor.json): one lock for the
 * directory, strict reads and atomic writes. Never take the lock while holding it (AdminStore::update()
 * and LocalTwoFactor run one after the other, never one inside the other): flock() does not nest.
 */

function adminStoreJsonMap(string $raw, string $field): bool
{
    $object = json_decode($raw, false, 8);
    return is_object($object) && property_exists($object, $field) && ($object->$field instanceof stdClass || $object->$field === []);
}

/**
 * The content of $file, '' when it does not exist, null when it cannot be trusted: the directory is
 * missing, or it is not a regular file, has a mode bit of $forbidden, is too large or cannot be read.
 * An empty file is returned as 'invalid', so that it never reads as a missing one.
 */
function adminStoreLoad(string $file, int $maxSize, int $forbidden, callable $log): ?string
{
    $directory = dirname($file);
    clearstatcache();
    if (!is_dir($directory) || is_link($directory)) {
        $log('the directory ' . $directory . ' is missing');
        return null;
    }
    $stat = @lstat($file);
    if ($stat === false) {
        return file_exists($file) || is_link($file) ? null : '';
    }
    if (($stat['mode'] & 0170000) !== 0100000 || ($stat['mode'] & $forbidden) !== 0 || $stat['size'] > $maxSize) {
        $log('not a regular file, readable or writable by others, or too large');
        return null;
    }
    $raw = @file_get_contents($file);
    if (!is_string($raw)) {
        $log('cannot be read');
        return null;
    }
    return $raw === '' ? 'invalid' : $raw;
}

// Writes $json to $file atomically (temporary file, fsync, rename), mode 0600. False when it was not written.
function adminStoreWrite(string $file, string $json, string $prefix, callable $log): bool
{
    $directory = dirname($file);
    $temporary = @tempnam($directory, $prefix);
    if ($temporary === false) {
        $log('cannot create a temporary file in ' . $directory);
        return false;
    }
    $written = dirname($temporary) === (realpath($directory) ?: $directory) && @chmod($temporary, 0600);
    $handle = $written ? @fopen($temporary, 'w') : false;
    if ($handle !== false) {
        $written = @fwrite($handle, $json) === strlen($json) && @fflush($handle) && @fsync($handle);
        fclose($handle);
    }
    if ($handle === false || !$written || !@rename($temporary, $file)) {
        @unlink($temporary);
        $log('cannot be written');
        return false;
    }
    return true;
}

// The exclusive lock of the pbx-admins directory, null when it cannot be taken. Release it with adminStoreUnlock().
function adminStoreLock(string $directory, callable $log)
{
    $file = $directory . '/.admins.lock';
    $lock = is_dir($directory) ? @fopen($file, 'c') : false;
    if ($lock === false) {
        $log('cannot open the lock file');
        return null;
    }
    @chmod($file, 0600);
    if (!@flock($lock, LOCK_EX)) {
        fclose($lock);
        return null;
    }
    return $lock;
}

function adminStoreUnlock($lock): void
{
    flock($lock, LOCK_UN);
    fclose($lock);
}

final class AdminStore
{
    private string $domain;

    public function __construct(private string $file = ADMIN_STORE_FILE, private bool $verbose = false, ?string $domain = null)
    {
        $this->domain = $domain ?? adminStoreDomain();
    }

    public function verbose(): self
    {
        return new self($this->file, true, $this->domain);
    }

    /**
     * The entries keyed by lowercase username, or null when the file cannot be trusted:
     * then nobody but the administrator has access, and writes are refused.
     */
    public function read(?string &$foreign = null): ?array
    {
        $foreign = null;
        $raw = $this->load();
        if ($raw === null) {
            return null;
        }
        if ($raw === '') {
            return [];
        }
        $data = json_decode($raw, true, 8);
        if (!is_array($data) || array_diff(array_keys($data), ['version', 'domain', 'admins']) || ($data['version'] ?? null) !== ADMIN_STORE_VERSION
            || !is_string($data['domain'] ?? null)
            || !is_array($data['admins'] ?? null) || !adminStoreJsonMap($raw, 'admins')) {
            $this->log('ERROR', 'unknown format or version, no limited administrator has access');
            return null;
        }
        if ($data['domain'] !== $this->domain) {
            // Written for another user domain: those grants name other people. The next write (at the latest
            // adopt(), from the housekeeping of the minute) rewrites it empty for the current domain.
            $foreign = $data['domain'];
            $this->log('WARNING', 'written for the user domain ' . json_encode($data['domain']) . ', not ' . json_encode($this->domain) . ': its entries are ignored');
            return [];
        }
        $admins = [];
        foreach ($data['admins'] as $username => $entry) {
            $username = (string) $username;
            $valid = $this->entry($username, $entry);
            if ($valid === null || isset($admins[strtolower($username)])) {
                $this->log('WARNING', 'ignored the invalid entry ' . (preg_match(ADMIN_USERNAME_PATTERN, $username) === 1 ? $username : '(invalid username)'));
                continue;
            }
            $admins[strtolower($username)] = $valid;
        }
        return $admins;
    }

    /**
     * Runs $change(array &$admins) under an exclusive lock and writes the result atomically.
     * Returns [false, null] when the file cannot be read or written.
     */
    public function update(callable $change): array
    {
        $lock = $this->lock();
        if ($lock === null) {
            return [false, null];
        }
        try {
            $foreign = null;
            $admins = $this->read($foreign);
            if ($admins === null) {
                return [false, null];
            }
            $before = $admins;
            $result = $change($admins);
            if ($admins === $before && $foreign === null) {
                return [true, $result];
            }
            if (!$this->write($admins)) {
                return [false, null];
            }
            if ($foreign !== null) {
                adminStoreLog('NOTICE', 'written for the user domain ' . json_encode($foreign) . ': rewritten for ' . json_encode($this->domain) . ' without its entries');
            }
            return [true, $result];
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /**
     * After a user domain change the file still holds the grants of the previous domain: rewrites it for the
     * current one, without entries (once: then it belongs to this domain). False when it cannot be read or written.
     */
    public function adopt(): bool
    {
        [$ok] = $this->update(fn(array &$admins) => null);
        return $ok;
    }

    private function entry(string $username, $entry): ?array
    {
        if (!adminNameAllowed($username) || !is_array($entry)
            || array_diff(ADMIN_STORE_REQUIRED_KEYS, array_keys($entry))
            || array_diff(array_keys($entry), [...ADMIN_STORE_REQUIRED_KEYS, ...ADMIN_STORE_OPTIONAL_KEYS])
            || !is_bool($entry['read_only']) || !is_bool($entry['two_factor_required'])) {
            return null;
        }
        $permissions = adminValidPermissions($entry['permissions']);
        if ($permissions === null || $permissions !== $entry['permissions']) {
            return null;
        }
        foreach (ADMIN_STORE_OPTIONAL_KEYS as $key) {
            if (array_key_exists($key, $entry) && (!is_string($entry[$key]) || preg_match(ADMIN_STORE_TIME_PATTERN, $entry[$key]) !== 1)) {
                return null;
            }
        }
        return [
            'username' => $username,
            'permissions' => $permissions,
            'read_only' => $entry['read_only'],
            'two_factor_required' => $entry['two_factor_required'],
            'created_at' => $entry['created_at'] ?? null,
            'updated_at' => $entry['updated_at'] ?? null,
        ];
    }

    private function load(): ?string
    {
        return adminStoreLoad($this->file, ADMIN_STORE_MAX_SIZE, 0022, fn($message) => $this->log('ERROR', $message . ': no limited administrator has access'));
    }

    private function write(array $admins): bool
    {
        ksort($admins, SORT_STRING);
        $entries = [];
        foreach ($admins as $entry) {
            $entries[$entry['username']] = array_filter([
                'permissions' => $entry['permissions'],
                'read_only' => $entry['read_only'],
                'two_factor_required' => $entry['two_factor_required'],
                'created_at' => $entry['created_at'] ?? null,
                'updated_at' => $entry['updated_at'] ?? null,
            ], fn($value) => $value !== null);
        }
        $json = json_encode(['version' => ADMIN_STORE_VERSION, 'domain' => $this->domain, 'admins' => (object) $entries], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
        return adminStoreWrite($this->file, $json, '.admins-', fn($message) => adminStoreLog('ERROR', $message));
    }

    private function lock()
    {
        return adminStoreLock(dirname($this->file), fn($message) => adminStoreLog('ERROR', $message));
    }

    private function log(string $level, string $message): void
    {
        if ($this->verbose) {
            adminStoreLog($level, $message);
        }
    }
}

// Tests that load the libraries directly declare their own store first.
if (!function_exists('adminStoreDefault')) {
    function adminStoreDefault(): AdminStore
    {
        return new AdminStore(ADMIN_STORE_FILE);
    }
}

function adminAccess(string $username, ?AdminStore $store = null, ?string $administrator = null): ?array
{
    $administrator = $administrator ?? nethvoiceAdministrator();
    if ($administrator === '') {
        return null;
    }
    if (strcasecmp($username, $administrator) === 0) {
        return adminAccessOf($username, $administrator, []);
    }
    return adminAccessOf($username, $administrator, ($store ?? adminStoreDefault())->read());
}
