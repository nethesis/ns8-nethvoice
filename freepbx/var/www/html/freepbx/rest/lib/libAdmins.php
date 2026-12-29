<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/Permissions.php';
require_once __DIR__ . '/libAdminStore.php';
require_once __DIR__ . '/libUsersAdmin.php';
require_once __DIR__ . '/libDomainDirectory.php';
require_once __DIR__ . '/libTwoFactor.php';
// usersAdminSynchronize() (libUsersAdmin.php) reloads the profiles of nethcti-middleware.
require_once __DIR__ . '/libMiddleware.php';
require_once __DIR__ . '/libCsvImport.php';
require_once __DIR__ . '/libApiKeys.php';
require_once __DIR__ . '/libClientAddress.php';
require_once __DIR__ . '/libFreepbxSession.php';

const ADMINS_LOCK = '/var/run/nethvoice/admins.lock';
const ADMINS_FAILURES = '/var/run/nethvoice/signin-failures.json';
const ADMINS_FAILURE_WINDOW = 300;
const ADMINS_FAILURES_PER_ACCOUNT = 5;
const ADMINS_FAILURES_PER_ADDRESS = 20;
// Account-wide limit, whatever the address: it bounds a guessing attack spread over many addresses (or
// over forged X-Real-Ip values from a process on the node) to 30 attempts every 5 minutes. It is a
// temporary refusal with Retry-After (at most the window), never a lockout, and it does not apply to
// an address that signed in to the account successfully in the last 30 days, so that an attack cannot
// keep the owner out from the addresses they usually use.
const ADMINS_FAILURES_PER_ACCOUNT_WIDE = 30;
const ADMINS_KNOWN_ADDRESS_LIFETIME = 2592000;
const ADMINS_KNOWN_ADDRESSES_TRACKED = 1000;
const ADMINS_FAILURES_TRACKED = 10000;
const ADMINS_CANDIDATES_LIMIT = 50;
const ADMINS_SEARCH_MAX_LENGTH = 64;
const ADMINS_SIGNIN_MESSAGES = [
    'invalid_request' => 'Invalid request',
    'not_enabled' => 'Not found',
    'invalid_credentials' => 'Invalid username or password',
    'password_expired' => 'The password has expired and must be changed',
    'account_conflict' => 'A local administrator has the same username',
    'too_many_attempts' => 'Too many failed attempts, try again later',
    'domain_unavailable' => 'The user domain is not reachable',
    'throttle_unavailable' => 'Sign-in is temporarily unavailable, try again later',
    'incorrect_password' => 'Incorrect password',
    'otp_required' => 'Enter the verification code',
    'invalid_otp' => 'Invalid verification code',
    'two_factor_unavailable' => 'Two-factor authentication is not reachable, try again later',
];
const ADMINS_MESSAGES = [
    'invalid_request' => 'Invalid request',
    'own_account' => 'You cannot change the account you are signed in with',
    'protected_account' => 'This account cannot be managed here',
    'administrator_account' => 'This user is the NethVoice administrator',
    'already_granted' => 'This user can already access NethVoice',
    'user_not_found' => 'The user does not exist in the user domain',
    'admin_not_found' => 'This user cannot access NethVoice',
    'store_unavailable' => 'The list of the administrators cannot be read or written',
    'domain_not_manageable' => 'The user domain cannot be managed from NethVoice',
    'domain_unavailable' => 'The user domain is not reachable',
    'provider_error' => 'The user domain did not complete the request',
    'username_taken' => 'The username is already in use in the user domain',
    'invalid_mail' => 'Invalid email address',
    'password_rejected' => 'The password does not meet the rules of the user domain',
    'account_created' => 'The account was created in the user domain, but its access could not be granted',
    'password_same' => 'The new password must be different from the current one',
    'password_complexity' => 'The password does not meet the complexity rules of the user domain',
    'password_history' => 'The password was used recently',
    'password_minimum_age' => 'The password was changed too recently',
];
const ADMINS_PASSWORD_ERRORS = [
    'error_password_complexity' => 'password_complexity',
    'error_password_length' => 'password_complexity',
    'error_password_history' => 'password_history',
    'error_password_minimum_age' => 'password_minimum_age',
];
const ADMINS_NEW_USERNAME_PATTERN = '/^[a-z][a-z0-9._-]{0,31}$/D';
const ADMINS_DISPLAY_NAME_MAX_LENGTH = 50;
const ADMINS_KEY_RENEW_AFTER = 21600;

function adminsError(int $status, string $code): array
{
    return [$status, ['code' => $code, 'message' => ADMINS_MESSAGES[$code]], []];
}

function adminsSignInError(int $status, string $code, array $headers = []): array
{
    return [$status, ['code' => $code, 'message' => ADMINS_SIGNIN_MESSAGES[$code]], $headers];
}

function adminsAccountKey($dbh, string $username): string
{
    $stmt = $dbh->prepare('SELECT username FROM ampusers WHERE username = ?');
    $stmt->execute([$username]);
    $stored = $stmt->fetchColumn();

    return strtolower(is_string($stored) ? $stored : $username);
}

function adminsTrustedAddress(string $remote, string $forwarded): string
{
    return nethvoiceClientAddressOf($remote, $forwarded);
}

// A password with control characters (NUL included) is never checked against the user domain: it is a
// wrong password, counted by the throttle like any other, whether the user exists or not.
function adminsPasswordAcceptable(string $password): bool
{
    return preg_match('/[\x00-\x1F\x7F]/', $password) !== 1;
}

function adminsSignInThrottle(string $failuresFile = ADMINS_FAILURES): SignInThrottle
{
    return new SignInThrottle($failuresFile);
}

class SignInThrottle
{
    private $clock;

    public function __construct(private string $failuresFile = ADMINS_FAILURES, ?callable $clock = null)
    {
        $this->clock = $clock ?? 'time';
    }

    public function available(): bool
    {
        return $this->update(fn($failures) => $failures) !== null;
    }

    public function retryAfter(string $address, string $account): ?int
    {
        $now = ($this->clock)();
        $failures = $this->update(fn($failures) => $failures) ?? [];
        $retry = null;
        foreach ($this->limits($address, $account, isset($failures[$this->knownKey($address, $account)])) as $key => $limit) {
            [$count, $first] = $failures[$key] ?? [0, $now];
            if ($count >= $limit && $now - $first < ADMINS_FAILURE_WINDOW) {
                $retry = max($retry ?? 0, ADMINS_FAILURE_WINDOW - ($now - $first));
            }
        }
        return $retry;
    }

    public function fail(string $address, string $account): void
    {
        $now = ($this->clock)();
        $this->update(function ($failures) use ($address, $account, $now) {
            foreach ($this->limits($address, $account, false) as $key => $limit) {
                if (!isset($failures[$key])) {
                    $failures = $this->evict($failures, fn($name) => !str_starts_with($name, 'k'), ADMINS_FAILURES_TRACKED);
                }
                [$count, $first] = $failures[$key] ?? [0, $now];
                $failures[$key] = $now - $first < ADMINS_FAILURE_WINDOW ? [$count + 1, $first] : [1, $now];
            }
            return $failures;
        });
    }

    // Clears the failures of the address on the account and remembers the address as known to it.
    public function succeed(string $address, string $account): void
    {
        $now = ($this->clock)();
        $this->update(function ($failures) use ($address, $account, $now) {
            unset($failures[array_key_first($this->limits($address, $account, false))]);
            $known = $this->knownKey($address, $account);
            if (!isset($failures[$known])) {
                $failures = $this->evict($failures, fn($name) => str_starts_with($name, 'k'), ADMINS_KNOWN_ADDRESSES_TRACKED);
            }
            $failures[$known] = [0, $now];
            return $failures;
        });
    }

    private function limits(string $address, string $account, bool $known): array
    {
        $limits = [
            'a' . hash('sha256', $address . "\n" . $account) => ADMINS_FAILURES_PER_ACCOUNT,
            's' . hash('sha256', $address) => ADMINS_FAILURES_PER_ADDRESS,
        ];
        if (!$known) {
            $limits['g' . hash('sha256', $account)] = ADMINS_FAILURES_PER_ACCOUNT_WIDE;
        }
        return $limits;
    }

    private function knownKey(string $address, string $account): string
    {
        return 'k' . hash('sha256', $address . "\n" . $account);
    }

    // Makes room for one more entry of a kind: the oldest entries of that kind go first. Failures and
    // known addresses have separate budgets, so a flood of failures cannot push a known address out.
    private function evict(array $failures, callable $kind, int $max): array
    {
        $entries = array_filter($failures, $kind, ARRAY_FILTER_USE_KEY);
        if (count($entries) < $max) {
            return $failures;
        }
        uasort($entries, fn($a, $b) => $a[1] <=> $b[1]);
        return array_diff_key($failures, array_slice($entries, 0, count($entries) - $max + 1, true));
    }

    private function update(callable $change): ?array
    {
        $now = ($this->clock)();
        $handle = @fopen($this->failuresFile, 'c+');
        if ($handle === false) {
            return null;
        }
        if (!@flock($handle, LOCK_EX)) {
            fclose($handle);
            return null;
        }
        try {
            $data = json_decode((string) stream_get_contents($handle), true);
            $failures = [];
            foreach (is_array($data) ? $data : [] as $key => $value) {
                $lifetime = is_string($key) && str_starts_with($key, 'k') ? ADMINS_KNOWN_ADDRESS_LIFETIME : ADMINS_FAILURE_WINDOW;
                if (is_string($key) && is_array($value) && count($value) === 2 && is_int($value[0]) && is_int($value[1])
                    && $value[1] <= $now && $now - $value[1] < $lifetime) {
                    $failures[$key] = $value;
                }
            }
            $changed = $change($failures);
            if ($changed !== $failures || $data !== $failures) {
                ftruncate($handle, 0);
                rewind($handle);
                fwrite($handle, json_encode((object) $changed));
            }
            return $changed;
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }
}

function adminsPortalCall(string $url, string $handler, array $payload, string $token): array
{
    try {
        $result = usersAdminCurlTransport($url . '/' . $handler, $payload, $token);
    } catch (\Throwable $e) {
        $result = ['status' => 0, 'body' => ''];
    }
    if (!in_array($handler, [...USERS_ADMIN_READ_HANDLERS, 'login', 'get-password-expiration'], true)) {
        usersAdminDropListCache();
    }
    $data = json_decode($result['body'], true);
    return ['status' => $result['status'], 'data' => is_array($data) ? $data : null];
}

/**
 * Administrators of the new interface: the NethVoice administrator (NETHVOICE_ADMIN_USER) and the users
 * granted in the administrators file. The rows of ampusers and rest_domain_admins hold only the sessions.
 */
class Admins
{
    private $portal;
    private $clock;
    private $random;
    private $revoke = null;
    // The test phones to change once the lock is released: lowercase username => 'rotate' or 'delete',
    // and after a housekeeping the usernames whose phones are kept (null: none removed).
    private array $phoneChanges = [];
    private ?array $phoneKeep = null;
    private SignInThrottle $throttle;
    private FreepbxAccounts $freepbx;

    public function __construct(
        private $dbh,
        private string $secret,
        private UsersAdminClient $client,
        ?callable $portal,
        private AdminStore $store,
        private string $administrator,
        private string $domain,
        private string $lockFile = ADMINS_LOCK,
        private string $failuresFile = ADMINS_FAILURES,
        ?callable $clock = null,
        ?callable $random = null,
        private ?UserDirectory $external = null,
        private ?AdminTwoFactor $twoFactor = null,
        ?FreepbxAccounts $freepbx = null
    ) {
        $this->freepbx = $freepbx ?? new FreepbxAccounts($dbh, null, $clock);
        $this->portal = $portal;
        $this->clock = $clock ?? 'time';
        $this->random = $random ?? fn() => bin2hex(random_bytes(20));
        $this->throttle = new SignInThrottle($failuresFile, $this->clock);
    }

    public function onRevoke(callable $revoke): static
    {
        $this->revoke = $revoke;
        return $this;
    }

    private function isExternal(): bool
    {
        return !$this->client->isConfigured();
    }

    public function access(string $username): ?array
    {
        return adminAccess($username, $this->store, $this->administrator);
    }

    public function signIn($body, string $address): array
    {
        if (!is_array($body) || array_diff(array_keys($body), ['username', 'password', 'otp'])
            || !is_string($body['username'] ?? null) || !is_string($body['password'] ?? null)
            || $body['username'] === '' || $body['password'] === ''
            || strlen($body['username']) > USERS_ADMIN_MAX_LENGTH || strlen($body['password']) > USERS_ADMIN_MAX_LENGTH
            || (array_key_exists('otp', $body) && $body['otp'] !== '' && !twoFactorValidOtp($body['otp']))) {
            return adminsSignInError(400, 'invalid_request');
        }
        if ($this->administrator === '') {
            return adminsSignInError(404, 'not_enabled');
        }
        $username = $body['username'];
        $otp = $body['otp'] ?? '';
        if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return adminsSignInError(400, 'invalid_request');
        }
        $local = $this->ampuser($username);
        $account = strtolower($local['username'] ?? $username);
        if (!$this->throttle->available()) {
            return adminsSignInError(503, 'throttle_unavailable');
        }
        $retry = $this->throttle->retryAfter($address, $account);
        if ($retry !== null) {
            return adminsSignInError(429, 'too_many_attempts', ['Retry-After' => (string) $retry]);
        }
        if (adminIsReserved($username) || ($local !== null && !$this->isManaged($local['username']))
            || !adminsPasswordAcceptable($body['password'])) {
            return $this->failed($address, $account);
        }

        $checked = $this->checkCredentials($username, $body['password']);
        if ($checked === false) {
            return $this->failed($address, $account);
        }
        if ($checked === null) {
            return adminsSignInError(503, 'domain_unavailable');
        }
        [$uid, $token] = $checked;
        $access = preg_match(USERS_ADMIN_USERNAME_PATTERN, $uid) === 1 ? $this->access($uid) : null;
        if ($access === null) {
            return $this->failed($address, $account);
        }
        if ($token !== null) {
            $expiration = ($this->portal)('get-password-expiration', [], $token);
            if ($expiration['status'] !== 200 || !is_array($expiration['data'])) {
                return adminsSignInError(503, 'domain_unavailable');
            }
            if (!empty($expiration['data']['expired']) || !empty($expiration['data']['must_change'])) {
                $this->locked(fn() => $this->revokeKey($uid));
                return adminsSignInError(403, 'password_expired');
            }
        }
        if (!adminNameAllowed($uid)) {
            return adminsSignInError(403, 'account_conflict');
        }
        // The second factor of the administration interface (libTwoFactor.php), separate from the one of
        // NethVoice CTI: nethcti-middleware plays no part here. It is reached only after a correct password.
        // An unknown state (two-factor file unreadable or corrupt, entry invalid) fails closed for everyone:
        // treating it as "not enrolled" would skip the factor of an enrolled user, or let whoever has the
        // password enroll a new one.
        $enabled = $this->twoFactor?->status($uid);
        if ($enabled === null) {
            return adminsSignInError(503, 'two_factor_unavailable');
        }
        if ($enabled) {
            $refused = $this->secondFactor($uid, $otp, $address, $account);
            if ($refused !== null) {
                return $refused;
            }
        }
        $setup = !$enabled && $access['two_factor_required'];

        $hash = $this->locked(function () use ($uid, $setup, $enabled) {
            $row = $this->ampuser($uid);
            $managed = $this->isManaged($uid);
            if ($row !== null && !$managed) {
                return null;
            }
            $access = $this->access($uid);
            $before = $row === null ? null : $row['sections'];
            // The key is shared by the sessions of a user only when they were opened the same way: a session
            // that still has to enroll never shares it, and a session opened with the second factor never
            // shares the key of one opened with the password only (and the other way around).
            $reuse = $row !== null && !$setup && $before !== NETHVOICE_TWO_FACTOR_SETUP_SECTIONS
                && ($this->verifiedAt($uid) !== null) === $enabled
                && preg_match('/^[0-9a-f]{40}$/D', $row['password_sha1']) === 1 && $this->keyFresh($uid);
            $hash = $reuse ? $row['password_sha1'] : ($this->random)();
            $this->saveSession($uid, $hash, $setup ? NETHVOICE_TWO_FACTOR_SETUP_SECTIONS : adminSections($access), $row !== null, $managed, !$reuse, $enabled);
            return $hash;
        });
        if ($hash === null) {
            return adminsSignInError(403, 'account_conflict');
        }
        $this->throttle->succeed($address, $account);
        return [200, [
            'user' => $uid,
            'secretkey' => sha1($uid . $hash . $this->secret),
            'permissions' => $access['permissions'],
            'read_only' => $access['read_only'],
            'administrator' => $access['administrator'],
            'two_factor_required' => $access['two_factor_required'],
            'two_factor_setup_required' => $setup,
            'freepbx_access' => ($access['freepbx'] ?? false) === true,
            'source' => 'domain',
        ], []];
    }

    /**
     * Called once the second factor of $username is enabled: when the row still holds the key the caller
     * authenticated with, issue a new key marked as verified with the second factor and return its secret
     * key. Every other session of the user ends. Null when the key changed meanwhile (session expired).
     */
    public function enrollTwoFactor(string $username, string $secretKey): ?string
    {
        return $this->locked(function () use ($username, $secretKey) {
            $row = $this->ampuser($username);
            $managed = $this->managedName($username);
            if ($row === null || $managed === null || $secretKey === ''
                || !hash_equals(sha1($row['username'] . $row['password_sha1'] . $this->secret), $secretKey)) {
                return null;
            }
            $access = $this->access($row['username']);
            if ($access === null) {
                return null;
            }
            $hash = ($this->random)();
            $this->setSections($row['username'], $row['sections'], adminSections($access));
            $this->execute('UPDATE ampusers SET password_sha1 = ? WHERE username = ?', [$hash, $row['username']]);
            $this->execute('UPDATE rest_domain_admins SET key_issued_at = ?, key_used_at = ?, two_factor_verified_at = ? WHERE username = ?', [$this->now(), $this->now(), $this->now(), $managed]);
            return sha1($row['username'] . $hash . $this->secret);
        });
    }

    // The second factor of $username was disabled: its sessions no longer count as verified.
    public function twoFactorDisabled(string $username): void
    {
        $this->locked(fn() => $this->clearVerified($username));
    }

    public function verifyPassword(string $username, $password, string $address): ?array
    {
        $checked = $this->checkOwnPassword($username, $password, $address, 'password');
        return array_key_exists('token', $checked) ? null : $checked;
    }

    public function passwordStatus(): array
    {
        $external = $this->isExternal();
        return [200, ['manageable' => !$external, 'reason' => $external ? 'external' : null], []];
    }

    public function changePassword(string $username, $body, string $address): array
    {
        if (!is_array($body) || array_diff(array_keys($body), ['current_password', 'new_password'])
            || !array_key_exists('current_password', $body) || !is_string($body['new_password'] ?? null)
            || $body['new_password'] === '' || strlen($body['new_password']) > USERS_ADMIN_MAX_LENGTH) {
            return adminsError(400, 'invalid_request');
        }
        if ($this->isExternal()) {
            return adminsError(409, 'domain_not_manageable');
        }
        $current = $body['current_password'];
        $new = $body['new_password'];
        $checked = $this->checkOwnPassword($username, $current, $address, 'current_password');
        if (!array_key_exists('token', $checked)) {
            return $checked;
        }
        if ($new === $current) {
            return $this->fieldError(422, 'password_same', 'new_password');
        }
        if (csvImportWeakPassword($new, usersAdminPasswordPolicy($this->client))) {
            return $this->fieldError(422, 'password_complexity', 'new_password');
        }
        $result = ($this->portal)('change-password', ['current_password' => $current, 'new_password' => $new], (string) $checked['token']);
        $status = $result['data']['status'] ?? null;
        if ($result['status'] === 200 && $status === 'success') {
            return [204, null, []];
        }
        if ($result['status'] === 200 && $status === 'failure') {
            $message = $result['data']['message'] ?? null;
            if ($message === 'error_invalid_credentials') {
                return $this->incorrectPassword('current_password');
            }
            return $this->fieldError(422, is_string($message) && isset(ADMINS_PASSWORD_ERRORS[$message]) ? ADMINS_PASSWORD_ERRORS[$message] : 'password_rejected', 'new_password');
        }
        if ($result['status'] === 400) {
            return $this->fieldError(422, 'password_rejected', 'new_password');
        }
        return adminsSignInError(503, 'domain_unavailable');
    }

    private function checkOwnPassword(string $username, $password, string $address, string $field): array
    {
        if (!is_string($password) || $password === '' || strlen($password) > USERS_ADMIN_MAX_LENGTH
            || preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return $this->incorrectPassword($field);
        }
        $account = strtolower($username);
        if (!$this->throttle->available()) {
            return adminsSignInError(503, 'throttle_unavailable');
        }
        $retry = $this->throttle->retryAfter($address, $account);
        if ($retry !== null) {
            return adminsSignInError(429, 'too_many_attempts', ['Retry-After' => (string) $retry]);
        }
        $checked = adminIsReserved($username) || $this->administrator === '' || !adminsPasswordAcceptable($password)
            ? false : $this->checkCredentials($username, $password);
        if ($checked === null) {
            return adminsSignInError(503, 'domain_unavailable');
        }
        if ($checked === false || strcasecmp($checked[0], $username) !== 0) {
            $this->throttle->fail($address, $account);
            return $this->incorrectPassword($field);
        }
        $this->throttle->succeed($address, $account);
        return ['token' => $checked[1]];
    }

    private function incorrectPassword(string $field = 'password'): array
    {
        [$status, $body, $headers] = adminsSignInError(400, 'incorrect_password');
        return [$status, $body + ['field' => $field], $headers];
    }

    private function fieldError(int $status, string $code, string $field): array
    {
        [$status, $body] = adminsError($status, $code);
        return [$status, $body + ['field' => $field], []];
    }

    // [uid, portal token or null], false for wrong credentials, null when the user domain cannot answer.
    private function checkCredentials(string $username, string $password): array|false|null
    {
        if ($this->client->isConfigured()) {
            if ($this->portal === null) {
                return false;
            }
            $login = ($this->portal)('login', ['username' => $username, 'password' => $password], '');
            if ($login['status'] === 401) {
                return false;
            }
            $uid = $login['data']['claims']['uid'] ?? null;
            $token = $login['data']['token'] ?? null;
            if ($login['status'] !== 200 || !is_string($uid) || $uid === '' || !is_string($token) || $token === '') {
                return null;
            }
            return [$uid, $token];
        }
        if ($this->external !== null) {
            $claims = $this->external->authenticate($username, $password);
            if ($claims === false) {
                return false;
            }
            if (!is_array($claims) || !is_string($claims['uid'] ?? null) || $claims['uid'] === '') {
                return null;
            }
            return [$claims['uid'], null];
        }
        return false;
    }

    private function secondFactor(string $uid, string $otp, string $address, string $account): ?array
    {
        if (trim($otp) === '') {
            return adminsSignInError(401, 'otp_required');
        }
        $verify = $this->twoFactor->verify($uid, $otp);
        if ($verify['result'] === 'invalid') {
            // A wrong code counts like a wrong password, on the same address and account counters.
            $this->throttle->fail($address, $account);
        }
        return match ($verify['result']) {
            'ok' => null,
            'invalid' => adminsSignInError(401, 'invalid_otp'),
            'locked' => adminsSignInError(429, 'too_many_attempts', $verify['retry'] === null ? [] : ['Retry-After' => (string) $verify['retry']]),
            default => adminsSignInError(503, 'two_factor_unavailable'),
        };
    }

    public function overview(): array
    {
        $admins = $this->store->verbose()->read();
        $names = array_merge([$this->administrator], array_column($admins ?? [], 'username'));
        $users = $this->domainUsers($names);
        $entries = [$this->entry($this->administrator, null, $users)];
        foreach ($admins ?? [] as $key => $stored) {
            if ($key !== strtolower($this->administrator)) {
                $entries[] = $this->entry($stored['username'], $stored, $users);
            }
        }
        usort($entries, fn($a, $b) => [$a['source'] !== 'administrator', strtolower($a['username'])] <=> [$b['source'] !== 'administrator', strtolower($b['username'])]);
        $reason = $this->isExternal() ? 'external' : ($users === null ? 'unavailable' : null);
        return [200, ['admins' => $entries, 'manageable' => $reason === null, 'reason' => $reason, 'store_available' => $admins !== null], []];
    }

    public function candidates(string $search): array
    {
        $admins = $this->store->read() ?? [];
        if ($this->client->isConfigured()) {
            if ($this->client->token() === '') {
                return adminsError(503, 'domain_unavailable');
            }
            $users = $this->parseUsers($this->client->call('list-users'));
            if ($users === null) {
                return adminsError(502, 'provider_error');
            }
            $needle = mb_strtolower($search, 'UTF-8');
            $users = array_values(array_filter($users, fn($user) => $needle === ''
                || str_contains(mb_strtolower($user['user'], 'UTF-8'), $needle)
                || str_contains(mb_strtolower((string) $user['display_name'], 'UTF-8'), $needle)));
        } else {
            $users = $this->external?->search($search, ADMINS_CANDIDATES_LIMIT + count($admins) + 2);
            if ($users === null) {
                return adminsError(503, 'domain_unavailable');
            }
        }
        $candidates = [];
        foreach ($users as $user) {
            $key = strtolower($user['user']);
            // Names the two-factor client cannot represent can never be administrators.
            if (!adminNameAllowed($user['user']) || isset($admins[$key]) || $key === strtolower($this->administrator)) {
                continue;
            }
            $candidates[$key] = ['username' => $user['user'], 'display_name' => $user['display_name'], 'locked' => $user['locked']];
        }
        uasort($candidates, fn($a, $b) => strcasecmp($a['username'], $b['username']));
        return [200, [
            'candidates' => array_slice(array_values($candidates), 0, ADMINS_CANDIDATES_LIMIT),
            'truncated' => count($candidates) > ADMINS_CANDIDATES_LIMIT,
        ], []];
    }

    public function grant(array $request): array
    {
        $grant = $this->requestedGrant($request, ['username', 'permissions', 'read_only', 'two_factor_required']);
        if ($grant === null || preg_match(ADMIN_USERNAME_PATTERN, (string) ($request['username'] ?? '')) !== 1) {
            return adminsError(400, 'invalid_request');
        }
        $error = $this->targetError($request['username']) ?? $this->notGranted($request['username']);
        if ($error !== null) {
            return $error;
        }
        $users = $this->domainUsers([$request['username']]);
        if ($users === null) {
            return $this->isExternal() || $this->client->token() === '' ? adminsError(503, 'domain_unavailable') : adminsError(502, 'provider_error');
        }
        $user = $users[strtolower($request['username'])] ?? null;
        if ($user === null) {
            return adminsError(404, 'user_not_found');
        }
        $saved = $this->locked(fn() => $this->saveEntry($user['user'], $grant, true));
        return $saved ?? [201, $this->entry($user['user'], $grant, $users), []];
    }

    public function create(array $request): array
    {
        $grant = $this->requestedGrant($request, ['username', 'permissions', 'read_only', 'two_factor_required', 'account']);
        $account = $this->requestedAccount($request);
        if ($grant === null || $account === null) {
            return adminsError(400, 'invalid_request');
        }
        if (isset($account['mail']) && (strlen($account['mail']) > USERS_ADMIN_MAX_LENGTH || filter_var($account['mail'], FILTER_VALIDATE_EMAIL) === false)) {
            return adminsError(422, 'invalid_mail');
        }
        $username = $account['user'];
        $error = $this->targetError($username) ?? $this->notGranted($username);
        if ($error !== null) {
            return $error;
        }
        if (!$this->client->isConfigured()) {
            return adminsError(409, 'domain_not_manageable');
        }
        if ($this->client->token() === '') {
            return adminsError(503, 'domain_unavailable');
        }
        // The answer is all or nothing: an account this call creates is removed again when a later step
        // fails. Only an account that did not exist before is removed, and the existence is checked
        // under the same lock as the creation.
        return $this->locked(function () use ($account, $username, $grant) {
            $users = $this->parseUsers($this->client->call('list-users'));
            if ($users === null) {
                return adminsError(502, 'provider_error');
            }
            foreach ($users as $user) {
                if (strcasecmp($user['user'], $username) === 0) {
                    return adminsError(409, 'username_taken');
                }
            }
            // The OpenLDAP provider adds the entry first and sets the password after: a password its
            // policy refuses fails the action (HTTP 500, generic body) and leaves the entry. The policy
            // of the domain is checked first. The provider does not let the module read it (OpenLDAP
            // grants get-password-policy neither to the api-server login nor to the domadm role), and
            // then the built-in rules apply, as for the CSV import and the password change.
            if (csvImportWeakPassword($account['password'], usersAdminPasswordPolicy($this->client))) {
                return adminsError(422, 'password_rejected');
            }
            $result = $this->client->call('add-user', $account);
            if (!usersAdminSucceeded($result)) {
                $error = $this->addUserError($result);
                if (($error[1]['code'] ?? null) === 'username_taken') {
                    return $error;
                }
                return $this->rollBackAccount($username, 'the user domain refused it') ? $error : adminsError(502, 'account_created');
            }
            try {
                $refused = $this->saveEntry($username, $grant, true);
            } catch (\Throwable $e) {
                $this->rollBackAccount($username, 'its access could not be saved');
                throw $e;
            }
            if ($refused !== null) {
                return $this->rollBackAccount($username, 'its access could not be saved') ? $refused : adminsError(502, 'account_created');
            }
            $user = ['user' => $username, 'display_name' => $account['display_name'], 'locked' => false];
            return [201, $this->entry($username, $grant, [strtolower($username) => $user]), []];
        });
    }

    // Removes the account create() has just added, if the user domain has it. False, logged as an
    // error, when the account may still be there.
    private function rollBackAccount(string $username, string $reason): bool
    {
        $removed = usersAdminRemoveCreatedAccount($this->client, $username);
        if ($removed !== true) {
            error_log("[ERROR][ADMINS] the account $username was created in the user domain but $reason, and it could not be removed: remove it from the user domain");
            return false;
        }
        error_log("[WARNING][ADMINS] the account $username was not created: $reason");
        return true;
    }

    public function update(string $username, array $request): array
    {
        $grant = $this->requestedGrant($request, ['permissions', 'read_only', 'two_factor_required']);
        if ($grant === null || preg_match(ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return adminsError(400, 'invalid_request');
        }
        $error = $this->targetError($username);
        if ($error !== null) {
            return $error;
        }
        $saved = $this->locked(fn() => $this->saveEntry($username, $grant, false));
        if ($saved !== null) {
            return $saved;
        }
        return [200, $this->entry($username, $grant, $this->domainUsers([$username])), []];
    }

    public function remove(string $username): array
    {
        if (preg_match(ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return adminsError(400, 'invalid_request');
        }
        $error = $this->targetError($username);
        if ($error !== null) {
            return $error;
        }
        return $this->locked(function () use ($username) {
            [$ok, $removed] = $this->store->update(function (array &$admins) use ($username) {
                $found = isset($admins[strtolower($username)]);
                unset($admins[strtolower($username)]);
                return $found;
            });
            if (!$ok) {
                return adminsError(503, 'store_unavailable');
            }
            $this->forgetTwoFactor($username, 'access removed');
            $this->notePhone($username, 'delete');
            $this->freepbx->remove($username);
            $managed = $this->managedName($username);
            if ($managed !== null) {
                $this->forget($managed, 'access_removed');
            }
            return [200, ['removed' => $removed || $managed !== null], []];
        });
    }

    public function resetTwoFactor(string $username, string $caller): array
    {
        if (preg_match(ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return adminsError(400, 'invalid_request');
        }
        if (strcasecmp($username, $caller) === 0 || strcasecmp($username, $this->administrator) === 0) {
            return adminsError(403, 'own_account');
        }
        $admins = $this->store->read();
        if ($admins === null) {
            return adminsError(503, 'store_unavailable');
        }
        if (!isset($admins[strtolower($username)])) {
            return adminsError(404, 'admin_not_found');
        }
        // Only the factor of the administration interface: the one of NethVoice CTI and its sessions stay.
        if ($this->twoFactor === null || !$this->twoFactor->disable($username)) {
            return twoFactorError(503, 'two_factor_unavailable');
        }
        $this->endTwoFactorSessions($admins[strtolower($username)]['username']);
        return [200, null, []];
    }

    /**
     * Resets the second factor of the NethVoice administrator, whom resetTwoFactor() refuses by design.
     * Only for the root-level path (the reset-admin-two-factor module action, reserved to the cluster
     * administrator, through adminTwoFactorReset.php): never reachable over HTTP. The sessions and the API
     * keys of the administrator end even when no second factor was enabled; at the next sign-in the
     * administrator enrolls again. Returns 'reset', 'no_administrator' or 'two_factor_unavailable'.
     */
    public function resetAdministratorTwoFactor(): string
    {
        if ($this->administrator === '') {
            return 'no_administrator';
        }
        if ($this->twoFactor === null || !$this->twoFactor->disable($this->administrator)) {
            error_log('[ERROR][ADMINS] cannot reset the two-factor authentication of the NethVoice administrator '
                . $this->administrator . ': the two-factor file cannot be read or written');
            return 'two_factor_unavailable';
        }
        $this->endTwoFactorSessions($this->administrator);
        error_log('[NOTICE][ADMINS] two-factor authentication of the NethVoice administrator ' . $this->administrator
            . ' reset by the cluster administrator: sessions and API keys revoked, enrollment required at the next sign-in');
        return 'reset';
    }

    // The grant of $username is gone: so is its second factor (a new grant enrolls again). A failure is
    // only logged: without a grant the factor gives no access, and the housekeeping removes it later.
    private function forgetTwoFactor(string $username, string $reason): void
    {
        if ($this->twoFactor !== null && !$this->twoFactor->disable($username)) {
            error_log('[ERROR][ADMINS] cannot remove the second factor of ' . $username . ' (' . $reason . '): the two-factor file cannot be written');
        }
    }

    // After the second factor of $owner is disabled: its sessions end and its API keys are revoked.
    private function endTwoFactorSessions(string $owner): void
    {
        $this->locked(function () use ($owner) {
            $this->notePhone($owner, 'rotate');
            $this->revokeKey($owner);
            $this->clearVerified($owner);
            apiKeysRevokeOwner($this->dbh, $this->managedName($owner) ?? $owner, $this->now(), 'two_factor_reset');
        });
    }

    /**
     * Ends every access of $username at once, for adminRevoke.php (root-level path only, never over HTTP):
     * the session key is replaced, the cached sections emptied (so Tancredi, nethcti-middleware and FreePBX
     * grant nothing), the second factor must be verified again and the API keys are revoked. The FreePBX
     * session bound to the key ends at its next request. Returns false when $username had no session.
     */
    public function revokeAccess(string $username): bool
    {
        return $this->locked(function () use ($username) {
            $managed = $this->managedName($username);
            apiKeysRevokeOwner($this->dbh, $managed ?? $username, $this->now(), 'administrator_revoked');
            $this->followFreepbx($username, $this->access($username));
            if ($managed === null) {
                return false;
            }
            $row = $this->ampuser($managed);
            if ($row !== null) {
                $this->setSections($managed, $row['sections'], '');
            }
            $this->revokeKey($managed);
            $this->execute('UPDATE rest_domain_admins SET two_factor_verified_at = NULL WHERE username = ?', [$managed]);
            $this->notePhone($managed, 'rotate');
            error_log('[NOTICE][ADMINS] every session and API key of ' . $managed . ' revoked by the cluster administrator');
            return true;
        });
    }

    public function signOut(string $username): void
    {
        $this->locked(fn() => $this->revokeKey($username));
    }

    // Returns false when the grant could not be removed from the administrators file; the sessions
    // and the API keys of the user are revoked anyway.
    public function userDeleted(string $username): bool
    {
        return $this->locked(function () use ($username) {
            [$ok] = $this->store->update(function (array &$admins) use ($username) {
                unset($admins[strtolower($username)]);
            });
            if (!$ok) {
                adminStoreLog('ERROR', 'cannot remove the grant of the deleted user ' . $username . ': remove it from Admin control');
            }
            $this->forgetTwoFactor($username, 'user deleted');
            $this->notePhone($username, 'delete');
            $this->freepbx->remove($username);
            apiKeysRevokeOwner($this->dbh, $username, $this->now(), 'user_deleted');
            $managed = $this->managedName($username);
            if ($managed !== null) {
                $this->forget($managed, 'user_deleted');
            }
            return $ok;
        });
    }

    /**
     * Housekeeping of the sessions, every minute: drop those of users that are neither the administrator
     * nor in the administrators file, refresh the cached sections and suspend the accounts that are locked
     * or deleted in the user domain. Returns false when the file or the user domain cannot be read.
     */
    public function sync(): bool
    {
        // While adminRevoke.php has revoked the administrator nobody has access, but the sessions and the API
        // keys of the granted users are kept for when NETHVOICE_ADMIN_USER names the new administrator.
        if ($this->administrator === '' && adminRevokedRead() !== '') {
            error_log('[NOTICE][ADMINS] the NethVoice administrator is revoked: housekeeping skipped');
            return true;
        }
        return $this->locked(function () {
            // After a user domain change the files of the pbx-admins volume still name the people of the
            // previous domain: rewrite them once for this domain, without entries, and drop a revoked
            // administrator marker of the previous domain (it reads as no marker already).
            $this->store->adopt();
            if ($this->twoFactor !== null && !$this->twoFactor->adoptDomain()) {
                error_log('[ERROR][ADMINS] cannot rewrite the two-factor file for the user domain ' . $this->domain);
            }
            adminRevokedClear(ADMIN_REVOKED_FILE, null, true);
            $admins = $this->pruneStore($this->store->verbose()->read());
            // Second factors of users who are no longer administrators go (also those written for another
            // user domain). Only with a readable administrators file: an unreadable one removes nothing.
            if ($admins !== null && $this->administrator !== '' && $this->twoFactor !== null
                && !$this->twoFactor->retain([$this->administrator, ...array_keys($admins)])) {
                error_log('[ERROR][ADMINS] cannot remove the second factors of former administrators: the two-factor file cannot be written');
            }
            // The test phones of users who are no longer administrators go too.
            if ($admins !== null && $this->administrator !== '') {
                $this->phoneKeep = [$this->administrator, ...array_keys($admins)];
            }
            $rows = $this->managedRows();
            $live = [];
            foreach ($rows as $row) {
                $access = adminAccessOf($row['username'], $this->administrator, $admins ?? []);
                if ($row['domain'] !== $this->domain || ($access === null && ($admins !== null || $this->administrator === ''))) {
                    $this->forget($row['username'], 'access_removed');
                } elseif ($access === null) {
                    $this->suspend($row);
                } else {
                    $live[] = $row + ['access' => $access];
                }
            }
            $users = $live === [] ? [] : $this->domainUsers(array_column($live, 'username'));
            foreach ($live as $row) {
                $user = $users === null ? null : ($users[strtolower($row['username'])] ?? false);
                if ($user === false) {
                    apiKeysRevokeOwner($this->dbh, $row['username'], $this->now(), 'user_deleted');
                    $this->forget($row['username'], 'user_deleted');
                } elseif (($user['locked'] ?? null) === true) {
                    $this->suspend($row);
                } elseif ($user !== null || $row['sections'] !== '') {
                    $this->setSections($row['username'], $row['sections'], $this->sessionSections($row['username'], $row['access']));
                }
            }
            $this->freepbx->reconcile($this->freepbxOwners($admins));
            return $admins !== null && $users !== null;
        });
    }

    /**
     * Drops the grants that can no longer apply: the current administrator, and users the user domain
     * reports as missing. Only a complete answer of the user domain removes anything.
     */
    private function pruneStore(?array $admins): ?array
    {
        if ($admins === null || $admins === []) {
            return $admins;
        }
        $users = $this->domainUsers(array_column($admins, 'username'));
        $stale = [];
        foreach ($admins as $key => $entry) {
            if ($key === strtolower($this->administrator)) {
                $stale[$key] = 'it is the NethVoice administrator';
            } elseif ($users !== null && !isset($users[$key])) {
                $stale[$key] = 'the user no longer exists in the user domain';
            }
        }
        if ($stale === []) {
            return $admins;
        }
        [$ok] = $this->store->update(function (array &$current) use ($stale) {
            foreach (array_keys($stale) as $key) {
                unset($current[$key]);
            }
        });
        if (!$ok) {
            adminStoreLog('ERROR', 'cannot remove the stale grants');
            return $admins;
        }
        foreach ($stale as $key => $reason) {
            adminStoreLog('INFO', 'removed the grant of ' . $admins[$key]['username'] . ': ' . $reason);
        }
        return array_diff_key($admins, $stale);
    }

    private function freepbxOwners(?array $admins): array
    {
        if ($this->administrator === '') {
            return [];
        }
        $owners = [$this->administrator];
        foreach ($admins ?? [] as $entry) {
            if ((adminAccessOf($entry['username'], $this->administrator, $admins)['freepbx'] ?? false) === true) {
                $owners[] = $entry['username'];
            }
        }
        return $owners;
    }

    private function followFreepbx(string $username, ?array $access): void
    {
        if (($access['freepbx'] ?? false) === true) {
            $this->freepbx->ensure($username);
        } else {
            $this->freepbx->remove($username);
        }
    }

    // The cached sections of a session: restricted to the enrollment while a mandatory second factor
    // was not verified when its key was issued.
    private function sessionSections(string $username, array $access): string
    {
        return $access['two_factor_required'] && $this->verifiedAt($username) === null ? NETHVOICE_TWO_FACTOR_SETUP_SECTIONS : adminSections($access);
    }

    private function entry(string $username, ?array $stored, ?array $users): array
    {
        $administrator = $stored === null;
        $user = $users === null ? null : ($users[strtolower($username)] ?? false);
        return [
            'username' => is_array($user) ? $user['user'] : $username,
            'display_name' => is_array($user) ? $user['display_name'] : null,
            'source' => $administrator ? 'administrator' : 'granted',
            'permissions' => $administrator ? [NETHVOICE_SUPERADMIN] : $stored['permissions'],
            'read_only' => !$administrator && $stored['read_only'],
            'two_factor_required' => $administrator || $stored['two_factor_required'],
            'two_factor_enabled' => $this->twoFactor?->status($username),
            'locked' => is_array($user) ? $user['locked'] : null,
            'exists' => $users === null ? null : is_array($user),
            'has_extension' => $this->hasExtension($username),
            'editable' => !$administrator,
            'removable' => !$administrator,
        ];
    }

    private function saveEntry(string $username, array $grant, bool $new): ?array
    {
        $before = $this->access($username);
        [$ok, $refused] = $this->store->update(function (array &$admins) use ($username, $grant, $new) {
            $key = strtolower($username);
            if ($new && isset($admins[$key])) {
                return adminsError(409, 'already_granted');
            }
            if (!$new && !isset($admins[$key])) {
                return adminsError(404, 'admin_not_found');
            }
            $now = gmdate('Y-m-d\TH:i:s\Z', ($this->clock)());
            $admins[$key] = [
                'username' => $new ? $username : $admins[$key]['username'],
                'permissions' => $grant['permissions'],
                'read_only' => $grant['read_only'],
                'two_factor_required' => $grant['two_factor_required'],
                'created_at' => $new ? $now : $admins[$key]['created_at'],
                'updated_at' => $now,
            ];
            return null;
        });
        if (!$ok) {
            return adminsError(503, 'store_unavailable');
        }
        if ($refused !== null) {
            return $refused;
        }
        $after = $this->access($username);
        if (adminCallsTrunks($before) && !adminCallsTrunks($after)) {
            $this->notePhone($username, 'rotate');
        }
        $this->followFreepbx($username, $after);
        $row = $this->ampuser($username);
        if ($row === null || !$this->isManaged($username) || $row['sections'] === '') {
            return null;
        }
        $this->setSections($row['username'], $row['sections'], $this->sessionSections($row['username'], $after));
        return null;
    }

    private function notGranted(string $username): ?array
    {
        $admins = $this->store->read();
        if ($admins === null) {
            return adminsError(503, 'store_unavailable');
        }
        return isset($admins[strtolower($username)]) ? adminsError(409, 'already_granted') : null;
    }

    private function requestedGrant(array $request, array $allowed): ?array
    {
        if (array_diff(array_keys($request), $allowed) || !is_bool($request['read_only'] ?? null) || !is_bool($request['two_factor_required'] ?? null)) {
            return null;
        }
        $permissions = adminValidPermissions($request['permissions'] ?? null);
        return $permissions === null ? null : ['permissions' => $permissions, 'read_only' => $request['read_only'], 'two_factor_required' => $request['two_factor_required']];
    }

    private function requestedAccount(array $request): ?array
    {
        $account = $request['account'] ?? null;
        if (!is_string($request['username'] ?? null) || !is_array($account) || array_diff(array_keys($account), ['display_name', 'password', 'mail'])
            || !is_string($account['display_name'] ?? null) || !is_string($account['password'] ?? null)
            || (array_key_exists('mail', $account) && !is_string($account['mail']))) {
            return null;
        }
        $displayName = trim($account['display_name']);
        if (preg_match(ADMINS_NEW_USERNAME_PATTERN, $request['username']) !== 1
            || preg_match('/^[^\x00-\x1F\x7F]{1,' . ADMINS_DISPLAY_NAME_MAX_LENGTH . '}$/u', $displayName) !== 1
            || $account['password'] === '' || strlen($account['password']) > USERS_ADMIN_MAX_LENGTH) {
            return null;
        }
        $created = ['user' => $request['username'], 'display_name' => $displayName, 'password' => $account['password'], 'locked' => false, 'groups' => []];
        $mail = trim($account['mail'] ?? '');
        return $mail === '' ? $created : $created + ['mail' => $mail];
    }

    private function addUserError(array $result): array
    {
        $errors = is_array($result['data']['error'] ?? null) ? array_filter($result['data']['error'], 'is_array') : [];
        if (in_array('user_already_exists', array_column($errors, 'error'), true)) {
            return adminsError(409, 'username_taken');
        }
        $fields = array_column($errors, 'field');
        if (in_array('mail', $fields, true)) {
            return adminsError(422, 'invalid_mail');
        }
        $message = $result['data']['message'] ?? null;
        if (in_array('password', $fields, true) || ($result['status'] === 200 && is_string($message) && (isset(USERS_ADMIN_POLICY_ERRORS[$message]) || isset(ADMINS_PASSWORD_ERRORS[$message])))) {
            return adminsError(422, 'password_rejected');
        }
        return adminsError(502, 'provider_error');
    }

    private function targetError(string $username): ?array
    {
        if (!adminNameAllowed($username)) {
            return adminsError(403, 'protected_account');
        }
        if (strcasecmp($username, $this->administrator) === 0) {
            return adminsError(409, 'administrator_account');
        }
        return null;
    }

    // Users of the domain keyed by lowercase username, or null when the user domain cannot be read.
    private function domainUsers(array $usernames): ?array
    {
        $usernames = array_values(array_filter($usernames, fn($name) => $name !== ''));
        if ($this->client->isConfigured()) {
            $users = $this->parseUsers($this->client->call('list-users'));
            if ($users === null) {
                return null;
            }
            $found = [];
            foreach ($users as $user) {
                $found[strtolower($user['user'])] = $user;
            }
            return $found;
        }
        $users = $usernames === [] ? [] : $this->external?->users($usernames);
        return is_array($users) ? $users : null;
    }

    private function parseUsers(array $result): ?array
    {
        if (!usersAdminSucceeded($result) || !is_array($result['data']['users'] ?? null)) {
            return null;
        }
        $users = [];
        foreach ($result['data']['users'] as $user) {
            if (!is_array($user) || !is_string($user['user'] ?? null) || $user['user'] === '') {
                continue;
            }
            $users[] = [
                'user' => $user['user'],
                'display_name' => is_string($user['display_name'] ?? null) ? $user['display_name'] : null,
                'locked' => is_bool($user['locked'] ?? null) ? $user['locked'] : null,
            ];
        }
        return $users;
    }

    private function ampuser(string $username): ?array
    {
        $rows = $this->query('SELECT username, password_sha1, sections FROM ampusers WHERE username = ?', [$username]);
        return $rows ? ['username' => (string) $rows[0]['username'], 'password_sha1' => (string) $rows[0]['password_sha1'], 'sections' => (string) $rows[0]['sections']] : null;
    }

    private function isManaged(string $username): bool
    {
        return $this->managedName($username) !== null;
    }

    private function managedName(string $username): ?string
    {
        foreach ($this->query('SELECT username FROM rest_domain_admins') as $row) {
            if (strcasecmp((string) $row['username'], $username) === 0) {
                return (string) $row['username'];
            }
        }
        return null;
    }

    private function managedRows(): array
    {
        return array_map(fn($row) => [
            'username' => (string) $row['username'],
            'domain' => (string) $row['domain'],
            'sections' => (string) $row['sections'],
        ], $this->query('SELECT d.username, d.domain, a.sections FROM rest_domain_admins d LEFT JOIN ampusers a ON a.username = d.username'));
    }

    private function saveSession(string $username, string $hash, string $sections, bool $exists, bool $managed, bool $issued, bool $verified): void
    {
        $before = $exists ? $this->ampuser($username)['sections'] : '';
        if ($exists) {
            $this->execute('UPDATE ampusers SET sections = ?, password_sha1 = ? WHERE username = ?', [$sections, $hash, $username]);
        } else {
            $this->execute('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)', [$username, $hash, $sections]);
        }
        $this->noteSections($username, $before, $sections);
        $verifiedAt = $verified ? $this->now() : null;
        if ($managed) {
            $this->execute('UPDATE rest_domain_admins SET domain = ?, synced_at = ?, key_used_at = ?, two_factor_verified_at = ? WHERE username = ?', [$this->domain, $this->now(), $this->now(), $verifiedAt, $username]);
            if ($issued) {
                $this->execute('UPDATE rest_domain_admins SET key_issued_at = ? WHERE username = ?', [$this->now(), $username]);
            }
        } else {
            $this->execute('INSERT INTO rest_domain_admins (username, domain, created_at, synced_at, key_issued_at, key_used_at, two_factor_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [$username, $this->domain, $this->now(), $this->now(), $this->now(), $this->now(), $verifiedAt]);
        }
    }

    private function setSections(string $username, string $before, string $after): void
    {
        if ($before !== $after) {
            $this->noteSections($username, $before, $after);
            $this->execute('UPDATE ampusers SET sections = ? WHERE username = ?', [$after, $username]);
        }
    }

    private function verifiedAt(string $username): ?string
    {
        $rows = $this->query('SELECT two_factor_verified_at FROM rest_domain_admins WHERE username = ?', [$username]);
        $value = $rows[0]['two_factor_verified_at'] ?? null;
        return is_string($value) && $value !== '' ? $value : null;
    }

    private function clearVerified(string $username): void
    {
        $managed = $this->managedName($username);
        if ($managed === null) {
            return;
        }
        $this->execute('UPDATE rest_domain_admins SET two_factor_verified_at = NULL WHERE username = ?', [$managed]);
        $row = $this->ampuser($managed);
        $access = $this->access($managed);
        if ($row !== null && $access !== null && $row['sections'] !== '') {
            $this->setSections($managed, $row['sections'], $this->sessionSections($managed, $access));
        }
    }

    private function keyFresh(string $username): bool
    {
        $rows = $this->query('SELECT key_issued_at FROM rest_domain_admins WHERE username = ?', [$username]);
        $issuedAt = $rows[0]['key_issued_at'] ?? null;
        $issued = is_string($issuedAt) && $issuedAt !== '' ? strtotime($issuedAt . ' UTC') : false;
        return $issued !== false && ($this->clock)() - $issued < ADMINS_KEY_RENEW_AFTER;
    }

    private function revokeKey(string $username): void
    {
        $managed = $this->managedName($username);
        if ($managed === null) {
            return;
        }
        $this->execute('UPDATE ampusers SET password_sha1 = ? WHERE username = ?', [($this->random)(), $managed]);
        $this->execute('UPDATE rest_domain_admins SET key_issued_at = NULL, key_used_at = NULL WHERE username = ?', [$managed]);
    }

    private function suspend(array $row): void
    {
        $this->setSections($row['username'], $row['sections'], '');
        $this->revokeKey($row['username']);
    }

    private function forget(string $username, string $reason): void
    {
        $this->execute('DELETE FROM ampusers WHERE username = ?', [$username]);
        $this->execute('DELETE FROM rest_domain_admins WHERE username = ?', [$username]);
        $this->execute('DELETE FROM rest_admin_avatars WHERE username = ?', [$username]);
        apiKeysRevokeOwner($this->dbh, $username, $this->now(), $reason);
        $this->notePhone($username, 'delete');
    }

    // The test phone of $username loses its trunk calls (and its registrations) when the user can no longer
    // call through trunks or loses every section.
    private function noteSections(string $username, string $before, string $after): void
    {
        $writable = fn($sections) => (bool) array_intersect([NETHVOICE_SUPERADMIN, 'trunks'], nethvoiceWritableSections($sections));
        if (($writable($before) && !$writable($after)) || ($before !== '' && $after === '')) {
            $this->notePhone($username, 'rotate');
        }
    }

    // A deletion wins over a rotation.
    private function notePhone(string $username, string $change): void
    {
        $key = strtolower($username);
        if (($this->phoneChanges[$key] ?? null) !== 'delete') {
            $this->phoneChanges[$key] = $change;
        }
    }

    private function notifyRevoked(): void
    {
        $changes = $this->phoneChanges;
        $keep = $this->phoneKeep;
        $this->phoneChanges = [];
        $this->phoneKeep = null;
        if ($this->revoke === null || ($changes === [] && $keep === null)) {
            return;
        }
        try {
            ($this->revoke)($changes, $keep);
        } catch (\Throwable $e) {
            error_log('admins: cannot update the administrator phones: ' . $e->getMessage());
        }
    }

    private function hasExtension(string $username): ?bool
    {
        try {
            return $this->query("SELECT 1 FROM userman_users WHERE LOWER(username) = LOWER(?) AND default_extension IS NOT NULL AND default_extension NOT IN ('', 'none') LIMIT 1", [$username]) !== [];
        } catch (\Throwable) {
            return null;
        }
    }

    private function now(): string
    {
        return gmdate('Y-m-d H:i:s', ($this->clock)());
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

    // Without the lock the work does not run: a concurrent sign-in or sync could undo a revocation.
    private function locked(callable $work)
    {
        $lock = @fopen($this->lockFile, 'c');
        if ($lock === false) {
            throw new RuntimeException('admins: cannot open the lock file ' . $this->lockFile);
        }
        if (!@flock($lock, LOCK_EX)) {
            fclose($lock);
            throw new RuntimeException('admins: cannot lock ' . $this->lockFile);
        }
        try {
            return $work();
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
            $this->notifyRevoked();
        }
    }

    private function failed(string $address, string $account): array
    {
        $this->throttle->fail($address, $account);
        return adminsSignInError(401, 'invalid_credentials');
    }
}

function adminsDefault(): Admins
{
    require __DIR__ . '/../config.inc.php';
    $url = getUserPortalUrl();
    return (new Admins(
        FreePBX::Database(),
        (string) ($config['settings']['secretkey'] ?? ''),
        usersAdminDefaultClient(),
        $url === '' ? null : fn(string $handler, array $payload, string $token) => adminsPortalCall($url, $handler, $payload, $token),
        adminStoreDefault(),
        nethvoiceAdministrator(),
        (string) ($_ENV['USER_DOMAIN'] ?? getenv('USER_DOMAIN') ?: ''),
        ADMINS_LOCK,
        ADMINS_FAILURES,
        null,
        null,
        domainDirectoryDefault(),
        twoFactorDefault()
    ))->onRevoke(function (array $changes, ?array $keep) {
        require_once __DIR__ . '/libAdminPhone.php';
        adminPhoneApply($changes, $keep);
    });
}
