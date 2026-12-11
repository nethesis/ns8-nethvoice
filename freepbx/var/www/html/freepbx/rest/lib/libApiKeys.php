<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/Permissions.php';
require_once __DIR__ . '/libAdminStore.php';
require_once __DIR__ . '/libClientAddress.php';

const API_KEYS_PREFIX = 'nvk_';
const API_KEYS_TOKEN_PATTERN = '/^nvk_([0-9a-f]{30})\.([0-9a-f]{60})$/D';
const API_KEYS_BEARER_PATTERN = '/^Bearer\s+(nvk_\S*)\s*$/Di';
const API_KEYS_MAX_ACTIVE = 5;
const API_KEYS_DEFAULT_DAYS = 90;
const API_KEYS_MAX_DAYS = 365;
const API_KEYS_NAME_MAX_LENGTH = 100;
const API_KEYS_RATE = 10;
const API_KEYS_BURST = 20;
const API_KEYS_RATE_TRACKED = 10000;
const API_KEYS_LAST_USED_INTERVAL = 60;
const API_KEYS_LOCK = '/var/run/nethvoice/api-keys.lock';
const API_KEYS_RATE_FILE = '/var/run/nethvoice/api-keys-rate.json';
const API_KEYS_INVALID_MESSAGE = 'Unauthorized: invalid api key';
const API_KEYS_MESSAGES = [
    'invalid_request' => 'Invalid request',
    'name_required' => 'Name is required',
    'name_too_long' => 'The name is too long',
    'mode_required' => 'Access is required',
    'write_not_allowed' => 'Read-only administrators can create only read keys',
    'expires_in_days_invalid' => 'Expires in (days) must be between 1 and 365',
    'password_required' => 'Enter your account password',
    'incorrect_password' => 'Incorrect password',
    'max_keys_reached' => 'You have reached the maximum number of API keys',
    'not_found' => 'API key not found',
    'key_active' => 'Revoke the API key before removing it',
    'name_in_use' => 'An active API key with this name already exists',
    'too_many_attempts' => 'Too many failed attempts, try again later',
    'domain_unavailable' => 'The user domain is not reachable',
    'throttle_unavailable' => 'Sign-in is temporarily unavailable, try again later',
];

function apiKeysError(int $status, string $code, ?string $field = null, array $extra = [], array $headers = []): array
{
    $body = ['code' => $code, 'message' => API_KEYS_MESSAGES[$code]];
    if ($field !== null) {
        $body['field'] = $field;
    }
    return [$status, $body + $extra, $headers];
}

function apiKeysRevokeOwner($dbh, string $username, string $now, string $reason): void
{
    $stmt = $dbh->prepare('SELECT id, name, mode FROM rest_api_keys WHERE username = ? AND revoked_at IS NULL');
    $stmt->execute([$username]);
    foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $key) {
        $dbh->prepare('UPDATE rest_api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')->execute([$now, $key['id']]);
        $dbh->prepare('INSERT INTO rest_api_key_audit (api_key_id, username, event, reason, key_name, key_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$key['id'], $username, 'revoked', $reason, $key['name'], $key['mode'], $now]);
    }
}

function apiKeysParse(string $token): ?array
{
    return preg_match(API_KEYS_TOKEN_PATTERN, $token, $match) === 1 ? [$match[1], $match[2]] : null;
}

function apiKeysBearer(string $authorization): ?string
{
    return preg_match(API_KEYS_BEARER_PATTERN, $authorization, $match) === 1 ? $match[1] : null;
}

function apiKeysClientAddress(\Psr\Http\Message\ServerRequestInterface $request): string
{
    return nethvoiceRequestClientAddress($request);
}

function apiKeysHash(string $secret, string $salt): string
{
    return bin2hex($salt) . ':' . hash('sha256', $salt . $secret);
}

function apiKeysVerify(string $secret, string $stored): bool
{
    $parts = explode(':', $stored);
    if (count($parts) !== 2 || preg_match('/^[0-9a-f]{32}$/D', $parts[0]) !== 1) {
        return false;
    }
    return hash_equals($stored, apiKeysHash($secret, (string) hex2bin($parts[0])));
}

class ApiKeyRateLimiter
{
    private $clock;

    public function __construct(private string $file = API_KEYS_RATE_FILE, ?callable $clock = null)
    {
        $this->clock = $clock ?? fn() => microtime(true);
    }

    public function take(string $id): ?int
    {
        $now = (float) ($this->clock)();
        $handle = @fopen($this->file, 'c+');
        if ($handle === false || !@flock($handle, LOCK_EX)) {
            if ($handle !== false) {
                fclose($handle);
            }
            error_log('api-keys: the rate limit file is not available');
            return null;
        }
        try {
            $data = json_decode((string) stream_get_contents($handle), true);
            $buckets = [];
            foreach (is_array($data) ? $data : [] as $key => $value) {
                if (is_string($key) && is_array($value) && count($value) === 2 && is_numeric($value[0]) && is_numeric($value[1])
                    && $value[1] <= $now && $now - $value[1] < API_KEYS_BURST / API_KEYS_RATE) {
                    $buckets[$key] = [(float) $value[0], (float) $value[1]];
                }
            }
            [$tokens, $last] = $buckets[$id] ?? [API_KEYS_BURST, $now];
            $tokens = min(API_KEYS_BURST, $tokens + ($now - $last) * API_KEYS_RATE);
            $retry = null;
            if ($tokens < 1) {
                $retry = max(1, (int) ceil((1 - $tokens) / API_KEYS_RATE));
            } else {
                $tokens -= 1;
            }
            if (!isset($buckets[$id]) && count($buckets) >= API_KEYS_RATE_TRACKED) {
                uasort($buckets, fn($a, $b) => $a[1] <=> $b[1]);
                $buckets = array_slice($buckets, count($buckets) - API_KEYS_RATE_TRACKED + 1, null, true);
            }
            $buckets[$id] = [$tokens, $now];
            ftruncate($handle, 0);
            rewind($handle);
            fwrite($handle, json_encode((object) $buckets));
            return $retry;
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }
}

class ApiKeys
{
    private $clock;
    private $random;
    private $access;
    private ApiKeyRateLimiter $limiter;

    public function __construct(
        private $dbh,
        private string $lockFile = API_KEYS_LOCK,
        ?ApiKeyRateLimiter $limiter = null,
        ?callable $clock = null,
        ?callable $random = null,
        ?callable $access = null
    ) {
        $this->clock = $clock ?? 'time';
        $this->random = $random ?? fn(int $length) => random_bytes($length);
        $this->access = $access ?? fn(string $username) => adminAccess($username);
        $this->limiter = $limiter ?? new ApiKeyRateLimiter(API_KEYS_RATE_FILE, $this->clock === 'time' ? null : fn() => (float) ($this->clock)());
    }

    public function list(string $username): array
    {
        $rows = $this->query('SELECT id, name, key_public, mode, expires_at, last_used_at, last_used_ip, revoked_at, created_at FROM rest_api_keys WHERE username = ? ORDER BY created_at DESC, id', [$username]);
        return [200, ['api_keys' => array_map(fn($row) => $this->publicRow($row), $rows)], []];
    }

    public function create(string $username, $body, callable $verifyPassword, bool $writeAllowed = true, bool $uniqueName = false): array
    {
        if (!is_array($body) || array_diff(array_keys($body), ['name', 'mode', 'expires_in_days', 'password'])) {
            return apiKeysError(400, 'invalid_request');
        }
        $name = $body['name'] ?? null;
        if (!is_string($name) || trim($name) === '') {
            return apiKeysError(400, 'name_required', 'name');
        }
        $name = trim($name);
        if (mb_strlen($name, 'UTF-8') > API_KEYS_NAME_MAX_LENGTH || preg_match('/[\x00-\x1F\x7F]/', $name) === 1 || !mb_check_encoding($name, 'UTF-8')) {
            return apiKeysError(400, 'name_too_long', 'name');
        }
        $mode = $body['mode'] ?? null;
        if (!in_array($mode, ['read', 'write'], true)) {
            return apiKeysError(400, 'mode_required', 'mode');
        }
        if ($mode === 'write' && !$writeAllowed) {
            return apiKeysError(400, 'write_not_allowed', 'mode');
        }
        $days = $body['expires_in_days'] ?? API_KEYS_DEFAULT_DAYS;
        if (!is_int($days) || $days < 1 || $days > API_KEYS_MAX_DAYS) {
            return apiKeysError(400, 'expires_in_days_invalid', 'expires_in_days');
        }
        $password = $body['password'] ?? null;
        if (!is_string($password) || $password === '') {
            return apiKeysError(400, 'password_required', 'password');
        }
        $verified = $verifyPassword($password);
        if ($verified !== null) {
            return $verified;
        }

        return $this->locked(function () use ($username, $name, $mode, $days, $uniqueName) {
            $now = ($this->clock)();
            if ($uniqueName && $this->query('SELECT id FROM rest_api_keys WHERE username = ? AND LOWER(name) = LOWER(?) AND revoked_at IS NULL AND expires_at > ?', [$username, $name, $this->time($now)])) {
                return apiKeysError(400, 'name_in_use', 'name');
            }
            $active = $this->query('SELECT COUNT(*) AS active FROM rest_api_keys WHERE username = ? AND revoked_at IS NULL AND expires_at > ?', [$username, $this->time($now)]);
            if ((int) ($active[0]['active'] ?? 0) >= API_KEYS_MAX_ACTIVE) {
                return apiKeysError(409, 'max_keys_reached', 'limit', ['value' => (string) API_KEYS_MAX_ACTIVE]);
            }
            $public = bin2hex(($this->random)(15));
            $secret = bin2hex(($this->random)(30));
            $row = [
                'id' => $this->uuid(),
                'name' => $name,
                'key_public' => $public,
                'mode' => $mode,
                'expires_at' => $this->time($now + $days * 86400),
                'last_used_at' => null,
                'last_used_ip' => null,
                'revoked_at' => null,
                'created_at' => $this->time($now),
            ];
            $this->execute(
                'INSERT INTO rest_api_keys (id, username, name, key_public, key_secret_sha256, mode, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [$row['id'], $username, $name, $public, apiKeysHash($secret, ($this->random)(16)), $mode, $row['expires_at'], $row['created_at']]
            );
            $this->audit('created', null, $row['id'], $username, $name, $mode, null, null, null);
            return [201, $this->publicRow($row) + ['token' => API_KEYS_PREFIX . $public . '.' . $secret], []];
        });
    }

    public function revoke(string $username, string $id): array
    {
        if (preg_match('/^[0-9a-f-]{36}$/D', $id) !== 1) {
            return apiKeysError(404, 'not_found');
        }
        $rows = $this->query('SELECT name, mode FROM rest_api_keys WHERE id = ? AND username = ? AND revoked_at IS NULL', [$id, $username]);
        if (!$rows) {
            return apiKeysError(404, 'not_found');
        }
        $stmt = $this->dbh->prepare('UPDATE rest_api_keys SET revoked_at = ? WHERE id = ? AND username = ? AND revoked_at IS NULL');
        $stmt->execute([$this->time(($this->clock)()), $id, $username]);
        if ($stmt->rowCount() === 0) {
            return apiKeysError(404, 'not_found');
        }
        $this->audit('revoked', null, $id, $username, (string) $rows[0]['name'], (string) $rows[0]['mode'], null, null, null);
        return [204, null, []];
    }

    public function find(string $username, string $id): ?array
    {
        if (preg_match('/^[0-9a-f-]{36}$/D', $id) !== 1) {
            return null;
        }
        $rows = $this->query('SELECT id, name, key_public, mode, expires_at, last_used_at, last_used_ip, revoked_at, created_at FROM rest_api_keys WHERE id = ? AND username = ?', [$id, $username]);
        return $rows ? $this->publicRow($rows[0]) : null;
    }

    public function remove(string $username, string $id): array
    {
        if (preg_match('/^[0-9a-f-]{36}$/D', $id) !== 1) {
            return apiKeysError(404, 'not_found');
        }
        return $this->locked(function () use ($username, $id) {
            $rows = $this->query('SELECT name, mode, expires_at, revoked_at FROM rest_api_keys WHERE id = ? AND username = ?', [$id, $username]);
            if (!$rows) {
                return apiKeysError(404, 'not_found');
            }
            $now = ($this->clock)();
            if ($rows[0]['revoked_at'] === null && !$this->expired((string) $rows[0]['expires_at'], $now)) {
                return apiKeysError(409, 'key_active');
            }
            $stmt = $this->dbh->prepare('DELETE FROM rest_api_keys WHERE id = ? AND username = ? AND (revoked_at IS NOT NULL OR expires_at <= ?)');
            $stmt->execute([$id, $username, $this->time($now)]);
            if ($stmt->rowCount() === 0) {
                return apiKeysError(404, 'not_found');
            }
            $this->audit('removed', null, $id, $username, (string) $rows[0]['name'], (string) $rows[0]['mode'], null, null, null);
            return [204, null, []];
        });
    }

    public function authenticate(string $token, string $ip, string $method, string $path): array
    {
        $parsed = apiKeysParse($token);
        if ($parsed === null) {
            error_log('api-keys: malformed key from ' . $ip);
            return ['status' => 401];
        }
        [$public, $secret] = $parsed;
        $rows = $this->query('SELECT k.id, k.username, k.name, k.mode, k.key_secret_sha256, k.expires_at, k.revoked_at, k.created_at, d.username AS managed, d.created_at AS managed_since, d.two_factor_verified_at, a.sections FROM rest_api_keys k LEFT JOIN rest_domain_admins d ON d.username = k.username LEFT JOIN ampusers a ON a.username = k.username WHERE k.key_public = ?', [$public]);
        if (!$rows) {
            error_log('api-keys: unknown key from ' . $ip);
            return ['status' => 401];
        }
        $key = $rows[0];
        $now = ($this->clock)();
        $access = $key['managed'] === null || in_array($key['sections'], [null, ''], true) ? null : ($this->access)((string) $key['username']);
        $permissions = $access === null ? [] : $access['permissions'];
        $reason = match (true) {
            !apiKeysVerify($secret, (string) $key['key_secret_sha256']) => 'invalid_secret',
            $key['revoked_at'] !== null => 'revoked',
            $this->expired((string) $key['expires_at'], $now) => 'expired',
            !$permissions => 'user_inactive',
            // An owner who must enroll a mandatory second factor first cannot act through a key either.
            $key['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS
                || ($access['two_factor_required'] && in_array($key['two_factor_verified_at'] ?? null, [null, ''], true)) => 'two_factor_setup_required',
            (string) $key['managed_since'] > (string) $key['created_at'] => 'owner_replaced',
            default => null,
        };
        $id = (string) $key['id'];
        $username = (string) $key['username'];
        if ($reason !== null) {
            $this->audit('auth_failed', $reason, $id, $username, (string) $key['name'], (string) $key['mode'], $ip, $method, $path);
            return ['status' => 401];
        }
        $retry = $this->limiter->take($id);
        if ($retry !== null) {
            $this->audit('rate_limited', null, $id, $username, (string) $key['name'], (string) $key['mode'], $ip, $method, $path);
            return ['status' => 429, 'retry' => $retry];
        }
        $this->execute(
            'UPDATE rest_api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
            [$this->time($now), substr($ip, 0, 64), $id, $this->time($now - API_KEYS_LAST_USED_INTERVAL)]
        );
        error_log('api-keys: ' . $username . ' used key ' . $id . ' for ' . $method . ' ' . $path);
        return [
            'status' => 200,
            'username' => $username,
            'permissions' => nethvoiceApiKeyPermissions($permissions),
            'read_only' => $access['read_only'],
            'key' => ['id' => $id, 'mode' => (string) $key['mode']],
        ];
    }

    private function publicRow(array $row): array
    {
        return [
            'id' => (string) $row['id'],
            'name' => (string) $row['name'],
            'key_public' => (string) $row['key_public'],
            'mode' => (string) $row['mode'],
            'expires_at' => $this->iso($row['expires_at']),
            'last_used_at' => $this->iso($row['last_used_at']),
            'last_used_ip' => $row['last_used_ip'] === null ? null : (string) $row['last_used_ip'],
            'revoked_at' => $this->iso($row['revoked_at']),
            'created_at' => $this->iso($row['created_at']),
        ];
    }

    private function iso($value): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }
        $time = strtotime($value . ' UTC');
        return $time === false ? null : gmdate('Y-m-d\TH:i:s\Z', $time);
    }

    private function expired(string $expiresAt, int $now): bool
    {
        $time = strtotime($expiresAt . ' UTC');
        return $time === false || $time <= $now;
    }

    private function audit(string $event, ?string $reason, ?string $id, ?string $username, ?string $name, ?string $mode, ?string $ip, ?string $method, ?string $path): void
    {
        try {
            $this->execute(
                'INSERT INTO rest_api_key_audit (api_key_id, username, event, reason, key_name, key_mode, ip, method, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$id, $username, $event, $reason, $name, $mode, $ip === null ? null : substr($ip, 0, 64), $method, $path === null ? null : substr($path, 0, 2048), $this->time(($this->clock)())]
            );
        } catch (\Throwable $e) {
            error_log('api-keys: cannot write the audit event ' . $event . ': ' . $e->getMessage());
        }
    }

    private function uuid(): string
    {
        $bytes = ($this->random)(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }

    private function time(int $timestamp): string
    {
        return gmdate('Y-m-d H:i:s', $timestamp);
    }

    private function query(string $sql, array $parameters = []): array
    {
        $stmt = $this->dbh->prepare($sql);
        $stmt->execute($parameters);
        return $stmt->fetchAll(\PDO::FETCH_ASSOC);
    }

    private function execute(string $sql, array $parameters): void
    {
        $this->dbh->prepare($sql)->execute($parameters);
    }

    // Without the lock the work does not run: two concurrent changes could exceed the limits.
    private function locked(callable $work)
    {
        $lock = @fopen($this->lockFile, 'c');
        if ($lock === false) {
            throw new RuntimeException('api-keys: cannot open the lock file ' . $this->lockFile);
        }
        if (!@flock($lock, LOCK_EX)) {
            fclose($lock);
            throw new RuntimeException('api-keys: cannot lock ' . $this->lockFile);
        }
        try {
            return $work();
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
}

function apiKeysDefault(): ApiKeys
{
    return new ApiKeys(FreePBX::Database());
}
