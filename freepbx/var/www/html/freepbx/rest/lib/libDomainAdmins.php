<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/Permissions.php';
require_once __DIR__ . '/libUsersAdmin.php';
require_once __DIR__ . '/libDomainDirectory.php';
require_once __DIR__ . '/libTwoFactor.php';
require_once __DIR__ . '/libCsvImport.php';
require_once __DIR__ . '/libApiKeys.php';

const DOMAIN_ADMINS_FULL_ACCESS = 'full_access';
const DOMAIN_ADMINS_READ_ONLY = 'read_only';
const DOMAIN_ADMINS_LOCK = '/var/run/nethvoice/domain-admins.lock';
const DOMAIN_ADMINS_FAILURES = '/var/run/nethvoice/signin-failures.json';
const DOMAIN_ADMINS_FAILURE_WINDOW = 300;
const DOMAIN_ADMINS_FAILURES_PER_ACCOUNT = 5;
const DOMAIN_ADMINS_FAILURES_PER_ADDRESS = 20;
const DOMAIN_ADMINS_FAILURES_TRACKED = 10000;
const DOMAIN_ADMINS_SIGNIN_MESSAGES = [
    'invalid_request' => 'Invalid request',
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
const DOMAIN_ADMINS_MESSAGES = [
    'invalid_request' => 'Invalid request',
    'own_account' => 'You cannot change the permissions of the account you are signed in with',
    'protected_account' => 'This account cannot be managed here',
    'domain_admin' => 'Domain administrators always have full access',
    'local_account' => 'A local administrator has the same username',
    'user_not_found' => 'The user is not an administrator or does not exist in the user domain',
    'domain_not_manageable' => 'The user domain cannot be managed from NethVoice',
    'domain_unavailable' => 'The user domain is not reachable',
    'provider_error' => 'The user domain did not complete the request',
    'username_taken' => 'The username is already in use in the user domain',
    'invalid_mail' => 'Invalid email address',
    'password_rejected' => 'The password does not meet the rules of the user domain',
    'account_created' => 'The account was created in the user domain, but its permissions could not be granted',
    'password_same' => 'The new password must be different from the current one',
    'password_complexity' => 'The password does not meet the complexity rules of the user domain',
    'password_history' => 'The password was used recently',
    'password_minimum_age' => 'The password was changed too recently',
];
const DOMAIN_ADMINS_PASSWORD_ERRORS = [
    'error_password_complexity' => 'password_complexity',
    'error_password_length' => 'password_complexity',
    'error_password_history' => 'password_history',
    'error_password_minimum_age' => 'password_minimum_age',
];
const DOMAIN_ADMINS_NEW_USERNAME_PATTERN = '/^[a-z][a-z0-9._-]{0,31}$/D';
const DOMAIN_ADMINS_DISPLAY_NAME_MAX_LENGTH = 50;
const DOMAIN_ADMINS_KEY_RENEW_AFTER = 21600;
const DOMAIN_ADMINS_SYNC_GRACE = 600;

function domainAdminsError(int $status, string $code): array
{
    return [$status, ['code' => $code, 'message' => DOMAIN_ADMINS_MESSAGES[$code]]];
}

function domainAdminsSignInError(int $status, string $code, array $headers = []): array
{
    return [$status, ['code' => $code, 'message' => DOMAIN_ADMINS_SIGNIN_MESSAGES[$code]], $headers];
}

function domainAdminsSections(array $permissions): string
{
    $suffix = in_array(DOMAIN_ADMINS_READ_ONLY, $permissions, true) ? NETHVOICE_READ_SUFFIX : '';
    $permissions = domainAdminsWithoutReadOnly($permissions);
    $permissions = $permissions === [DOMAIN_ADMINS_FULL_ACCESS] ? NETHVOICE_SECTIONS : $permissions;
    if ($permissions === [NETHVOICE_SUPERADMIN]) {
        $suffix = '';
    }
    return implode(';', array_map(fn($permission) => NETHVOICE_SECTION_PREFIX . $permission . $suffix, $permissions));
}

function domainAdminsWithoutReadOnly(array $permissions): array
{
    return array_values(array_filter($permissions, fn($permission) => $permission !== DOMAIN_ADMINS_READ_ONLY));
}

function domainAdminsIsReadOnly(array $permissions): bool
{
    return in_array(DOMAIN_ADMINS_READ_ONLY, $permissions, true);
}

function domainAdminsIsLegacyLocal(string $username, string $sections): bool
{
    $entries = array_values(array_filter(array_map('trim', explode(';', $sections)), fn($entry) => $entry !== ''));
    if (!$entries || strtolower($username) === 'admin' || stripos($username, 'support-') === 0) {
        return false;
    }
    foreach ($entries as $entry) {
        if (!str_starts_with($entry, NETHVOICE_SECTION_PREFIX)) {
            return false;
        }
    }
    return nethvoiceParseSections($sections) !== [];
}

function domainAdminsLocalAccess(string $sections): array
{
    $permissions = nethvoiceParseSections($sections);
    $permissions = $permissions === [NETHVOICE_SUPERADMIN] ? [DOMAIN_ADMINS_FULL_ACCESS] : $permissions;
    return nethvoiceReadOnlySections($sections) ? [...$permissions, DOMAIN_ADMINS_READ_ONLY] : $permissions;
}

function domainAdminsCallsTrunks(?string $sections): bool
{
    return (bool) array_intersect([NETHVOICE_SUPERADMIN, 'trunks'], nethvoiceWritableSections((string) $sections));
}

function domainAdminsAccountKey($dbh, string $username): string
{
    $stmt = $dbh->prepare('SELECT username FROM ampusers WHERE username = ?');
    $stmt->execute([$username]);
    $stored = $stmt->fetchColumn();

    return strtolower(is_string($stored) ? $stored : $username);
}

function domainAdminsTrustedAddress(string $remote, string $forwarded): string
{
    $forwarded = trim($forwarded);
    if (in_array($remote, ['127.0.0.1', '::1', '::ffff:127.0.0.1'], true) && filter_var($forwarded, FILTER_VALIDATE_IP) !== false) {
        return $forwarded;
    }
    return $remote;
}

function domainAdminsSignInThrottle(string $failuresFile = DOMAIN_ADMINS_FAILURES): SignInThrottle
{
    return new SignInThrottle($failuresFile);
}

class SignInThrottle
{
    private $clock;

    public function __construct(private string $failuresFile = DOMAIN_ADMINS_FAILURES, ?callable $clock = null)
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
        foreach ($this->keys($address, $account) as $key => $limit) {
            [$count, $first] = $failures[$key] ?? [0, $now];
            if ($count >= $limit && $now - $first < DOMAIN_ADMINS_FAILURE_WINDOW) {
                $retry = max($retry ?? 0, DOMAIN_ADMINS_FAILURE_WINDOW - ($now - $first));
            }
        }
        return $retry;
    }

    public function fail(string $address, string $account): void
    {
        $now = ($this->clock)();
        $this->update(function ($failures) use ($address, $account, $now) {
            foreach ($this->keys($address, $account) as $key => $limit) {
                if (!isset($failures[$key]) && count($failures) >= DOMAIN_ADMINS_FAILURES_TRACKED) {
                    uasort($failures, fn($a, $b) => $a[1] <=> $b[1]);
                    $failures = array_slice($failures, count($failures) - DOMAIN_ADMINS_FAILURES_TRACKED + 1, null, true);
                }
                [$count, $first] = $failures[$key] ?? [0, $now];
                $failures[$key] = $now - $first < DOMAIN_ADMINS_FAILURE_WINDOW ? [$count + 1, $first] : [1, $now];
            }
            return $failures;
        });
    }

    public function succeed(string $address, string $account): void
    {
        $keys = $this->keys($address, $account);
        $this->update(fn($failures) => array_diff_key($failures, [array_key_first($keys) => true]));
    }

    private function keys(string $address, string $account): array
    {
        return [
            'a' . hash('sha256', $address . "\n" . $account) => DOMAIN_ADMINS_FAILURES_PER_ACCOUNT,
            's' . hash('sha256', $address) => DOMAIN_ADMINS_FAILURES_PER_ADDRESS,
        ];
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
                if (is_string($key) && is_array($value) && count($value) === 2 && is_int($value[0]) && is_int($value[1])
                    && $value[1] <= $now && $now - $value[1] < DOMAIN_ADMINS_FAILURE_WINDOW) {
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

function domainAdminsPortalCall(string $url, string $handler, array $payload, string $token): array
{
    try {
        $result = usersAdminCurlTransport($url . '/' . $handler, $payload, $token);
    } catch (\Throwable $e) {
        $result = ['status' => 0, 'body' => ''];
    }
    if (!in_array($handler, USERS_ADMIN_READ_HANDLERS, true)) {
        usersAdminDropListCache();
    }
    $data = json_decode($result['body'], true);
    return ['status' => $result['status'], 'data' => is_array($data) ? $data : null];
}

class DomainAdmins
{
    private $portal;
    private $clock;
    private $random;
    private $revoke = null;
    private bool $revoked = false;
    private SignInThrottle $throttle;

    public function __construct(
        private $dbh,
        private string $secret,
        private UsersAdminClient $client,
        ?callable $portal,
        private ?string $prefix,
        private string $domain,
        private string $host,
        private string $lockFile = DOMAIN_ADMINS_LOCK,
        private string $failuresFile = DOMAIN_ADMINS_FAILURES,
        ?callable $clock = null,
        ?callable $random = null,
        private ?DomainAdminsDirectory $external = null,
        private ?TwoFactorClient $twoFactor = null
    ) {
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

    public function groupNames(): array
    {
        $groups = usersAdminOwnGroups($this->prefix);
        return $groups ?: array_fill_keys(array_merge([DOMAIN_ADMINS_FULL_ACCESS], NETHVOICE_SECTIONS, [DOMAIN_ADMINS_READ_ONLY]), '');
    }

    public function accessOf(array $groupNames): array
    {
        if ($this->prefix === null) {
            return [];
        }
        $names = array_map('strtolower', array_filter($groupNames, 'is_string'));
        if (in_array(USERS_ADMIN_DOMAIN_ADMINS_GROUP, $names, true)) {
            return [NETHVOICE_SUPERADMIN];
        }
        $readOnly = in_array($this->prefix . '-readonly', $names, true) ? [DOMAIN_ADMINS_READ_ONLY] : [];
        if (in_array($this->prefix . '-admins', $names, true)) {
            return [DOMAIN_ADMINS_FULL_ACCESS, ...$readOnly];
        }
        $sections = array_values(array_filter(NETHVOICE_SECTIONS, fn($section) => in_array($this->prefix . '-' . (USERS_ADMIN_SECTION_GROUP_SUFFIXES[$section] ?? $section), $names, true)));
        return $sections ? [...$sections, ...$readOnly] : [];
    }

    public function permissionsOf(array $groupNames): array
    {
        $access = $this->accessOf($groupNames);
        $sections = domainAdminsWithoutReadOnly($access);
        $sections = $sections === [DOMAIN_ADMINS_FULL_ACCESS] ? NETHVOICE_SECTIONS : $sections;
        return domainAdminsIsReadOnly($access) ? [...$sections, DOMAIN_ADMINS_READ_ONLY] : $sections;
    }

    private function isExternal(): bool
    {
        return !$this->client->isConfigured();
    }

    private function readsDomain(): bool
    {
        return $this->client->isConfigured() || $this->external !== null;
    }

    private function watchedGroups(): array
    {
        return array_values(array_unique(array_merge([USERS_ADMIN_DOMAIN_ADMINS_GROUP], array_values(usersAdminOwnGroups($this->prefix)))));
    }

    private function snapshot(): ?array
    {
        if ($this->prefix === null) {
            return null;
        }
        if ($this->isExternal()) {
            $read = $this->external?->read($this->watchedGroups());
            if (!is_array($read) || !is_array($read['groups'] ?? null) || !is_array($read['users'] ?? null)) {
                return null;
            }
            $groups = array_values(array_filter($read['groups'], fn($group) => is_array($group) && is_string($group['group'] ?? null) && is_array($group['users'] ?? null)));
            $users = array_values(array_filter($read['users'], fn($user) => is_array($user) && is_string($user['user'] ?? null) && $user['user'] !== ''));
            return ['groups' => $groups, 'users' => array_map(fn($user) => [
                'user' => $user['user'],
                'display_name' => is_string($user['display_name'] ?? null) ? $user['display_name'] : null,
                'locked' => is_bool($user['locked'] ?? null) ? $user['locked'] : null,
            ], $users)];
        }
        $results = $this->client->callAll(['list-groups', 'list-users']);
        $groups = usersAdminParseGroups($results['list-groups']);
        $users = $groups === null ? null : $this->parseUsers($results['list-users']);
        return $users === null ? null : ['groups' => $groups, 'users' => $users];
    }

    public function signIn($body, string $address): array
    {
        if (!is_array($body) || array_diff(array_keys($body), ['username', 'password', 'otp'])
            || !is_string($body['username'] ?? null) || !is_string($body['password'] ?? null)
            || $body['username'] === '' || $body['password'] === ''
            || strlen($body['username']) > USERS_ADMIN_MAX_LENGTH || strlen($body['password']) > USERS_ADMIN_MAX_LENGTH
            || (array_key_exists('otp', $body) && $body['otp'] !== '' && !twoFactorValidOtp($body['otp']))) {
            return domainAdminsSignInError(400, 'invalid_request');
        }
        $username = $body['username'];
        $password = $body['password'];
        $otp = $body['otp'] ?? '';
        if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return domainAdminsSignInError(400, 'invalid_request');
        }
        $local = $this->ampuser($username);
        $account = strtolower($local['username'] ?? $username);
        if (!$this->throttle->available()) {
            return domainAdminsSignInError(503, 'throttle_unavailable');
        }
        $retry = $this->throttle->retryAfter($address, $account);
        if ($retry !== null) {
            return domainAdminsSignInError(429, 'too_many_attempts', ['Retry-After' => (string) $retry]);
        }

        if ($local !== null && !$this->isManaged($local['username'])) {
            return domainAdminsSignInError(401, 'invalid_credentials');
        }
        if ($this->isReserved($username) || $this->prefix === null) {
            return $this->failed($address, $account);
        }

        $checked = $this->checkCredentials($username, $password);
        if ($checked === false) {
            return $this->failed($address, $account);
        }
        if ($checked === null) {
            return domainAdminsSignInError(503, 'domain_unavailable');
        }
        [$claims, $token] = $checked;
        $permissions = $this->permissionsOf($claims['groups']);
        if (!$permissions) {
            return $this->failed($address, $account);
        }
        if ($token !== null) {
            $expiration = ($this->portal)('get-password-expiration', [], $token);
            if ($expiration['status'] !== 200 || !is_array($expiration['data'])) {
                return domainAdminsSignInError(503, 'domain_unavailable');
            }
            if (!empty($expiration['data']['expired']) || !empty($expiration['data']['must_change'])) {
                $this->locked(fn() => $this->revokeKey($claims['uid']));
                return domainAdminsSignInError(403, 'password_expired');
            }
        }
        $uid = $claims['uid'];
        if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $uid) !== 1 || $this->isReserved($uid)) {
            return domainAdminsSignInError(403, 'account_conflict');
        }
        $refused = $this->secondFactor($uid, $otp);
        if ($refused !== null) {
            return $refused;
        }

        $hash = $this->locked(function () use ($uid, $permissions) {
            $row = $this->ampuser($uid);
            $managed = $this->isManaged($uid);
            if ($row !== null && !$managed) {
                return null;
            }
            $reuse = $row !== null && $managed && preg_match('/^[0-9a-f]{40}$/D', (string) $row['password_sha1']) === 1 && $this->keyFresh($uid);
            $hash = $reuse ? (string) $row['password_sha1'] : ($this->random)();
            $this->noteSections($row['sections'] ?? null, domainAdminsSections($permissions));
            $this->store($uid, $hash, domainAdminsSections($permissions), $row !== null, $managed, !$reuse);
            return $hash;
        });
        if ($hash === null) {
            return domainAdminsSignInError(403, 'account_conflict');
        }
        $this->throttle->succeed($address, $account);
        return [200, [
            'user' => $uid,
            'secretkey' => sha1($uid . $hash . $this->secret),
            'permissions' => domainAdminsWithoutReadOnly($permissions),
            'source' => 'domain',
        ], []];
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
            return [...domainAdminsError(400, 'invalid_request'), []];
        }
        if ($this->isExternal()) {
            return [...domainAdminsError(409, 'domain_not_manageable'), []];
        }
        $current = $body['current_password'];
        $new = $body['new_password'];
        $checked = $this->checkOwnPassword($username, $current, $address, 'current_password');
        if (!array_key_exists('token', $checked)) {
            return $checked;
        }
        if ($new === $current) {
            return $this->newPasswordError(422, 'password_same');
        }
        if (csvImportWeakPassword($new, usersAdminPasswordPolicy($this->client))) {
            return $this->newPasswordError(422, 'password_complexity');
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
            return $this->newPasswordError(422, is_string($message) && isset(DOMAIN_ADMINS_PASSWORD_ERRORS[$message]) ? DOMAIN_ADMINS_PASSWORD_ERRORS[$message] : 'password_rejected');
        }
        if ($result['status'] === 400) {
            return $this->newPasswordError(422, 'password_rejected');
        }
        return domainAdminsSignInError(503, 'domain_unavailable');
    }

    private function checkOwnPassword(string $username, $password, string $address, string $field): array
    {
        if (!is_string($password) || $password === '' || strlen($password) > USERS_ADMIN_MAX_LENGTH
            || preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return $this->incorrectPassword($field);
        }
        $account = strtolower($username);
        if (!$this->throttle->available()) {
            return domainAdminsSignInError(503, 'throttle_unavailable');
        }
        $retry = $this->throttle->retryAfter($address, $account);
        if ($retry !== null) {
            return domainAdminsSignInError(429, 'too_many_attempts', ['Retry-After' => (string) $retry]);
        }
        $checked = $this->isReserved($username) || $this->prefix === null ? false : $this->checkCredentials($username, $password);
        if ($checked === null) {
            return domainAdminsSignInError(503, 'domain_unavailable');
        }
        if ($checked === false || strcasecmp($checked[0]['uid'], $username) !== 0) {
            $this->throttle->fail($address, $account);
            return $this->incorrectPassword($field);
        }
        $this->throttle->succeed($address, $account);
        return ['token' => $checked[1]];
    }

    private function incorrectPassword(string $field = 'password'): array
    {
        [$status, $body, $headers] = domainAdminsSignInError(400, 'incorrect_password');
        return [$status, $body + ['field' => $field], $headers];
    }

    private function newPasswordError(int $status, string $code): array
    {
        [$status, $body] = domainAdminsError($status, $code);
        return [$status, $body + ['field' => 'new_password'], []];
    }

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
            $claims = $login['data']['claims'] ?? null;
            $token = $login['data']['token'] ?? null;
            if ($login['status'] !== 200 || !is_array($claims) || !is_string($claims['uid'] ?? null) || !is_array($claims['groups'] ?? null)
                || !is_string($token) || $token === '') {
                return null;
            }
            return [$claims, $token];
        }
        if ($this->external !== null) {
            $claims = $this->external->authenticate($username, $password);
            if ($claims === false) {
                return false;
            }
            if (!is_array($claims) || !is_string($claims['uid'] ?? null) || !is_array($claims['groups'] ?? null)) {
                return null;
            }
            return [$claims, null];
        }
        return false;
    }

    private function secondFactor(string $uid, string $otp): ?array
    {
        if ($this->twoFactor === null) {
            return null;
        }
        $enabled = $this->twoFactor->status($uid);
        if ($enabled === null) {
            return domainAdminsSignInError(503, 'two_factor_unavailable');
        }
        if (!$enabled) {
            return null;
        }
        if (trim($otp) === '') {
            return domainAdminsSignInError(401, 'otp_required');
        }
        $verify = $this->twoFactor->verify($uid, $otp);
        return match ($verify['result']) {
            'ok' => null,
            'invalid' => domainAdminsSignInError(401, 'invalid_otp'),
            'locked' => domainAdminsSignInError(429, 'too_many_attempts', $verify['retry'] === null ? [] : ['Retry-After' => (string) $verify['retry']]),
            default => domainAdminsSignInError(503, 'two_factor_unavailable'),
        };
    }

    public function overview(string $caller): array
    {
        $snapshot = $this->readsDomain() ? $this->snapshot() : null;
        if ($this->isExternal()) {
            $reason = 'external';
        } elseif ($snapshot === null) {
            $reason = 'unavailable';
        } else {
            $reason = null;
        }

        $managed = [];
        foreach ($this->managedRows() as $row) {
            $managed[strtolower($row['username'])] = $row;
        }
        $admins = [];
        $localNames = [];
        $locals = [];
        foreach ($this->query('SELECT username, sections FROM ampusers') as $row) {
            $name = (string) $row['username'];
            if (isset($managed[strtolower($name)])) {
                continue;
            }
            $localNames[strtolower($name)] = true;
            if (domainAdminsIsLegacyLocal($name, (string) $row['sections'])) {
                $access = domainAdminsLocalAccess((string) $row['sections']);
                $locals[] = ['username' => $name, 'permissions' => domainAdminsWithoutReadOnly($access), 'read_only' => domainAdminsIsReadOnly($access)];
            }
        }

        if ($snapshot !== null) {
            $groups = $snapshot['groups'];
            $roles = usersAdminRoles($groups, $this->prefix);
            $memberships = $this->memberships($groups);
            foreach ($snapshot['users'] as $user) {
                $key = strtolower($user['user']);
                $own = $memberships[$key] ?? [];
                $domainAdmin = isset($roles['domain'][$key]);
                if ((!$domainAdmin && !$own) || isset($localNames[$key])) {
                    continue;
                }
                $permissions = $domainAdmin ? [NETHVOICE_SUPERADMIN] : $this->accessOf($own);
                if (!$permissions) {
                    continue;
                }
                if (strcasecmp($user['user'], $caller) === 0) {
                    $why = 'own_account';
                } elseif ($domainAdmin) {
                    $why = 'domain_admin';
                } elseif ($this->isReserved($user['user'])) {
                    $why = 'builtin';
                } elseif ($reason !== null) {
                    $why = 'domain_not_manageable';
                } else {
                    $why = null;
                }
                $admins[] = $this->entry($user['user'], $user['display_name'], $domainAdmin ? 'domain_admin' : 'domain', $permissions, $own, $user['locked'], $why === null, $why === null, $why);
            }
        } else {
            foreach ($managed as $row) {
                $own = strcasecmp($row['username'], $caller) === 0;
                $admins[] = $this->entry($row['username'], null, 'domain', $this->storedAccess((string) ($row['sections'] ?? '')), [], null, false, false, $own ? 'own_account' : 'domain_not_manageable');
            }
        }
        usort($admins, fn($a, $b) => strcasecmp($a['username'], $b['username']));
        usort($locals, fn($a, $b) => strcasecmp($a['username'], $b['username']));

        return [200, [
            'prefix' => $this->prefix ?? '',
            'groups' => $this->groupNames(),
            'manageable' => $reason === null,
            'reason' => $reason,
            'admins' => $admins,
            'domain_groups' => $this->domainGroups($snapshot['groups'] ?? null),
            'local_admins' => $locals,
        ]];
    }

    private function storedAccess(string $sections): array
    {
        $permissions = nethvoiceParseSections($sections);
        $permissions = $permissions === NETHVOICE_SECTIONS ? [DOMAIN_ADMINS_FULL_ACCESS] : $permissions;
        return nethvoiceReadOnlySections($sections) ? [...$permissions, DOMAIN_ADMINS_READ_ONLY] : $permissions;
    }

    private function domainGroups(?array $groups): array
    {
        $found = [];
        foreach ($groups ?? [] as $group) {
            $found[strtolower($group['group'])] = $group;
        }
        $wanted = [NETHVOICE_SUPERADMIN => USERS_ADMIN_DOMAIN_ADMINS_GROUP] + ($this->prefix === null ? [] : usersAdminOwnGroups($this->prefix));
        $rows = [];
        foreach ($wanted as $permission => $name) {
            $group = $found[strtolower($name)] ?? null;
            $rows[] = [
                'permission' => $permission,
                'group' => $group['group'] ?? $name,
                'exists' => $groups === null ? null : $group !== null,
                'members' => $groups === null ? null : array_values($group['users'] ?? []),
            ];
        }
        return $rows;
    }

    public function setPermissions(string $username, $body, string $caller): array
    {
        return $this->grant($username, $body, $caller, null);
    }

    private function grant(string $username, $body, string $caller, ?string $replacing): array
    {
        $permissions = $this->requestedPermissions($body);
        if ($permissions === null || preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return domainAdminsError(400, 'invalid_request');
        }
        $error = $this->targetError($username, $caller);
        if ($error !== null) {
            return $error;
        }
        $local = $this->ampuser($username);
        if ($local !== null && !$this->isManaged($local['username']) && !$this->replaces($local['username'], $replacing)) {
            return domainAdminsError(403, 'local_account');
        }
        $error = $this->availabilityError();
        if ($error !== null) {
            return $error;
        }
        return $this->locked(function () use ($username, $permissions, $replacing) {
            [$users, $groups] = $this->directory();
            if ($groups === null) {
                return domainAdminsError(502, 'provider_error');
            }
            $user = null;
            foreach ($users as $candidate) {
                if (strcasecmp($candidate['user'], $username) === 0) {
                    $user = $candidate;
                }
            }
            if ($user === null) {
                return domainAdminsError(404, 'user_not_found');
            }
            if (isset(usersAdminRoles($groups, $this->prefix)['domain'][strtolower($user['user'])])) {
                return domainAdminsError(403, 'domain_admin');
            }
            if (!$this->applyMembership($user['user'], $permissions, $groups)) {
                return domainAdminsError(502, 'provider_error');
            }
            if ($this->isManaged($user['user'])) {
                $this->noteSections($this->ampuser($user['user'])['sections'] ?? null, domainAdminsSections($permissions));
                $this->execute('UPDATE ampusers SET sections = ? WHERE username = ?', [domainAdminsSections($permissions), $user['user']]);
            }
            $this->dropReplaced($replacing);
            $own = array_values(array_intersect_key($this->groupNames(), array_flip($permissions)));
            return [200, $this->entry($user['user'], $user['display_name'], 'domain', $permissions, $own, $user['locked'], true, true, null)];
        });
    }

    public function create($body, string $caller): array
    {
        return $this->createAccount($body, $caller, null);
    }

    public function convert(string $localUsername, $body, string $caller): array
    {
        if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $localUsername) !== 1 || !is_array($body) || !is_string($body['username'] ?? null)) {
            return domainAdminsError(400, 'invalid_request');
        }
        $local = $this->ampuser($localUsername);
        if ($local === null || $this->isManaged($local['username'])) {
            return domainAdminsError(404, 'user_not_found');
        }
        if (!domainAdminsIsLegacyLocal($local['username'], $local['sections'])) {
            return domainAdminsError(403, 'protected_account');
        }
        if (array_key_exists('password', $body)) {
            return $this->createAccount($body, $caller, $local['username']);
        }
        if (array_diff(array_keys($body), ['username', 'permissions', 'read_only'])) {
            return domainAdminsError(400, 'invalid_request');
        }
        return $this->grant($body['username'], array_intersect_key($body, ['permissions' => true, 'read_only' => true]) + ['permissions' => null], $caller, $local['username']);
    }

    private function replaces(string $username, ?string $replacing): bool
    {
        return $replacing !== null && strcasecmp($username, $replacing) === 0;
    }

    private function dropReplaced(?string $replacing): void
    {
        if ($replacing === null || $this->isManaged($replacing)) {
            return;
        }
        $this->execute('DELETE FROM ampusers WHERE username = ?', [$replacing]);
        $this->revoked = true;
    }

    private function createAccount($body, string $caller, ?string $replacing): array
    {
        $account = $this->requestedAccount($body);
        $permissions = $account === null ? null : $this->requestedPermissions(array_intersect_key($body, ['permissions' => true, 'read_only' => true]));
        if ($permissions === null) {
            return domainAdminsError(400, 'invalid_request');
        }
        if (isset($account['mail']) && (strlen($account['mail']) > USERS_ADMIN_MAX_LENGTH || filter_var($account['mail'], FILTER_VALIDATE_EMAIL) === false)) {
            return domainAdminsError(422, 'invalid_mail');
        }
        $username = $account['user'];
        $error = $this->targetError($username, $caller);
        if ($error !== null) {
            return $error;
        }
        $local = $this->ampuser($username);
        if ($local !== null && !$this->replaces($local['username'], $replacing)) {
            return domainAdminsError(409, 'local_account');
        }
        $error = $this->availabilityError();
        if ($error !== null) {
            return $error;
        }
        return $this->locked(function () use ($account, $username, $permissions, $replacing) {
            [$users, $groups] = $this->directory();
            if ($groups === null) {
                return domainAdminsError(502, 'provider_error');
            }
            foreach ($users as $user) {
                if (strcasecmp($user['user'], $username) === 0) {
                    return domainAdminsError(409, 'username_taken');
                }
            }
            $result = $this->client->call('add-user', $account);
            if (!usersAdminSucceeded($result)) {
                return $this->addUserError($result);
            }
            if (!$this->applyMembership($username, $permissions, $groups)) {
                $removed = usersAdminSucceeded($this->client->call('remove-user', ['user' => $username]));
                return domainAdminsError(502, $removed ? 'provider_error' : 'account_created');
            }
            if (!usersAdminAddMembers($this->client, [$username])) {
                error_log('domain-admins: cannot add ' . $username . ' to the members of this NethVoice');
            }
            $this->dropReplaced($replacing);
            $own = array_values(array_intersect_key($this->groupNames(), array_flip($permissions)));
            return [201, $this->entry($username, $account['display_name'], 'domain', $permissions, $own, false, true, true, null)];
        });
    }

    public function remove(string $username, string $caller): array
    {
        if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
            return domainAdminsError(400, 'invalid_request');
        }
        $error = $this->targetError($username, $caller);
        if ($error !== null) {
            return $error;
        }
        $local = $this->ampuser($username);
        if ($local !== null && !$this->isManaged($local['username'])) {
            if (!domainAdminsIsLegacyLocal($local['username'], $local['sections'])) {
                return domainAdminsError(403, 'protected_account');
            }
            $this->execute('DELETE FROM ampusers WHERE username = ?', [$local['username']]);
            $this->revoked = true;
            $this->notifyRevoked();
            return [204, null];
        }
        $error = $this->availabilityError();
        if ($error !== null) {
            return $error;
        }
        return $this->locked(function () use ($username) {
            $groups = usersAdminGroups($this->client);
            if ($groups === null) {
                return domainAdminsError(502, 'provider_error');
            }
            if (isset(usersAdminRoles($groups, $this->prefix)['domain'][strtolower($username)])) {
                return domainAdminsError(403, 'domain_admin');
            }
            $member = ($this->memberships($groups)[strtolower($username)] ?? []) !== [];
            $managed = $this->managedName($username);
            if (!$member && $managed === null) {
                return domainAdminsError(404, 'user_not_found');
            }
            if ($member && !$this->applyMembership($username, [], $groups)) {
                return domainAdminsError(502, 'provider_error');
            }
            if ($managed !== null) {
                $this->forget($managed);
            }
            return [204, null];
        });
    }

    public function signOut(string $username): void
    {
        $this->locked(fn() => $this->revokeKey($username));
    }

    public function userDeleted(string $username): bool
    {
        apiKeysRevokeOwner($this->dbh, $username, $this->now(), 'user_deleted');
        return $this->sync();
    }

    public function sync(): bool
    {
        return $this->locked(function () {
            $rows = [];
            foreach ($this->managedRows() as $row) {
                if ($row['domain'] !== $this->domain || $row['sections'] === null) {
                    $this->forget($row['username']);
                    continue;
                }
                $rows[] = $row;
            }
            if (!$rows) {
                return true;
            }
            if (!$this->readsDomain()) {
                $this->withdrawStale($rows);
                return true;
            }
            $snapshot = $this->snapshot();
            if ($snapshot === null) {
                $this->withdrawStale($rows);
                return false;
            }
            $groups = $snapshot['groups'];
            $users = $snapshot['users'];
            $locked = [];
            foreach ($users as $user) {
                $locked[strtolower($user['user'])] = $user['locked'] === true;
            }
            $memberships = $this->memberships($groups);
            $roles = usersAdminRoles($groups, $this->prefix);
            foreach ($rows as $row) {
                $key = strtolower($row['username']);
                $permissions = !isset($locked[$key]) ? [] : (isset($roles['domain'][$key]) ? [NETHVOICE_SUPERADMIN] : $this->permissionsOf($memberships[$key] ?? []));
                if (!$permissions) {
                    $this->forget($row['username']);
                    continue;
                }
                if ($locked[$key]) {
                    $this->suspend($row);
                    continue;
                }
                $sections = domainAdminsSections($permissions);
                if ($sections !== $row['sections']) {
                    $this->noteSections($row['sections'], $sections);
                    $this->execute('UPDATE ampusers SET sections = ? WHERE username = ?', [$sections, $row['username']]);
                }
                $this->execute('UPDATE rest_domain_admins SET synced_at = ? WHERE username = ?', [$this->now(), $row['username']]);
            }
            return true;
        });
    }

    private function entry(string $username, ?string $displayName, string $source, array $permissions, array $groups, ?bool $locked, bool $editable, bool $removable, ?string $reason): array
    {
        return [
            'username' => $username,
            'display_name' => $displayName,
            'source' => $source,
            'permissions' => domainAdminsWithoutReadOnly($permissions),
            'read_only' => domainAdminsIsReadOnly($permissions),
            'groups' => array_values($groups),
            'locked' => $locked,
            'editable' => $editable,
            'removable' => $removable,
            'reason' => $reason,
        ];
    }

    private function requestedPermissions($body): ?array
    {
        if (!is_array($body) || !array_key_exists('permissions', $body) || array_diff(array_keys($body), ['permissions', 'read_only'])
            || !is_array($body['permissions']) || !array_is_list($body['permissions'])
            || (array_key_exists('read_only', $body) && !is_bool($body['read_only']))) {
            return null;
        }
        $readOnly = !empty($body['read_only']) ? [DOMAIN_ADMINS_READ_ONLY] : [];
        $permissions = $body['permissions'];
        if ($permissions === [] || count($permissions) !== count(array_unique($permissions, SORT_REGULAR))) {
            return null;
        }
        foreach ($permissions as $permission) {
            if (!is_string($permission) || !in_array($permission, array_merge([DOMAIN_ADMINS_FULL_ACCESS], NETHVOICE_SECTIONS), true)) {
                return null;
            }
        }
        if (in_array(DOMAIN_ADMINS_FULL_ACCESS, $permissions, true)) {
            return count($permissions) === 1 ? [...$permissions, ...$readOnly] : null;
        }
        return [...array_values(array_intersect(NETHVOICE_SECTIONS, $permissions)), ...$readOnly];
    }

    private function requestedAccount($body): ?array
    {
        if (!is_array($body) || array_diff(array_keys($body), ['username', 'display_name', 'password', 'mail', 'permissions', 'read_only'])
            || !isset($body['permissions']) || !is_string($body['username'] ?? null) || !is_string($body['display_name'] ?? null)
            || !is_string($body['password'] ?? null) || (array_key_exists('mail', $body) && !is_string($body['mail']))) {
            return null;
        }
        $displayName = trim($body['display_name']);
        if (preg_match(DOMAIN_ADMINS_NEW_USERNAME_PATTERN, $body['username']) !== 1
            || preg_match('/^[^\x00-\x1F\x7F]{1,' . DOMAIN_ADMINS_DISPLAY_NAME_MAX_LENGTH . '}$/u', $displayName) !== 1
            || $body['password'] === '' || strlen($body['password']) > USERS_ADMIN_MAX_LENGTH) {
            return null;
        }
        $account = ['user' => $body['username'], 'display_name' => $displayName, 'password' => $body['password'], 'locked' => false, 'groups' => []];
        $mail = trim($body['mail'] ?? '');
        return $mail === '' ? $account : $account + ['mail' => $mail];
    }

    private function addUserError(array $result): array
    {
        $errors = is_array($result['data']['error'] ?? null) ? array_filter($result['data']['error'], 'is_array') : [];
        if (in_array('user_already_exists', array_column($errors, 'error'), true)) {
            return domainAdminsError(409, 'username_taken');
        }
        $fields = array_column($errors, 'field');
        if (in_array('mail', $fields, true)) {
            return domainAdminsError(422, 'invalid_mail');
        }
        $message = $result['data']['message'] ?? null;
        if (in_array('password', $fields, true) || ($result['status'] === 200 && is_string($message) && isset(USERS_ADMIN_POLICY_ERRORS[$message]))) {
            return domainAdminsError(422, 'password_rejected');
        }
        return domainAdminsError(502, 'provider_error');
    }

    private function targetError(string $username, string $caller): ?array
    {
        if (strcasecmp($username, $caller) === 0) {
            return domainAdminsError(403, 'own_account');
        }
        if ($this->isReserved($username) || in_array(strtolower($username), USERS_ADMIN_PROTECTED_ACCOUNTS, true)) {
            return domainAdminsError(403, 'protected_account');
        }
        return null;
    }

    private function availabilityError(): ?array
    {
        if (!$this->client->isConfigured()) {
            return domainAdminsError(409, 'domain_not_manageable');
        }
        if ($this->prefix === null || $this->client->token() === '') {
            return domainAdminsError(503, 'domain_unavailable');
        }
        return null;
    }

    private function isReserved(string $username): bool
    {
        return strtolower($username) === 'admin' || stripos($username, 'support-') === 0;
    }

    private function directory(): array
    {
        $results = $this->client->callAll(['list-users', 'list-groups']);
        $users = $this->parseUsers($results['list-users']);

        return [$users, $users === null ? null : usersAdminParseGroups($results['list-groups'])];
    }

    private function domainUsers(): ?array
    {
        return $this->parseUsers($this->client->call('list-users'));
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

    private function memberships(array $groups): array
    {
        $own = array_flip(array_map('strtolower', usersAdminOwnGroups($this->prefix)));
        $memberships = [];
        foreach ($groups as $group) {
            if (!isset($own[strtolower($group['group'])])) {
                continue;
            }
            foreach ($group['users'] as $member) {
                $memberships[strtolower($member)][] = strtolower($group['group']);
            }
        }
        return $memberships;
    }

    private function applyMembership(string $username, array $permissions, array $groups): bool
    {
        $existing = [];
        foreach ($groups as $group) {
            $existing[strtolower($group['group'])] = $group;
        }
        foreach (usersAdminOwnGroups($this->prefix) as $permission => $name) {
            $group = $existing[$name] ?? null;
            $members = $group['users'] ?? [];
            $others = array_values(array_filter($members, fn($member) => strcasecmp($member, $username) !== 0));
            $wanted = in_array($permission, $permissions, true);
            if ($wanted === (count($others) !== count($members))) {
                continue;
            }
            if ($group !== null) {
                $result = $this->writeGroup('alter-group', ['group' => $group['group'], 'users' => $wanted ? array_merge($others, [$username]) : $others]);
            } else {
                $result = $this->writeGroup('add-group', ['group' => $name, 'description' => $this->description($permission), 'users' => [$username]]);
            }
            if (!$result) {
                return false;
            }
        }
        return true;
    }

    private function writeGroup(string $handler, array $payload): bool
    {
        if (!in_array(strtolower($payload['group']), usersAdminOwnGroups($this->prefix), true)) {
            throw new LogicException('refusing to change a group that does not belong to this NethVoice');
        }
        return usersAdminSucceeded($this->client->call($handler, $payload));
    }

    private function description(string $permission): string
    {
        $name = trim('NethVoice ' . $this->host);
        if ($permission === DOMAIN_ADMINS_READ_ONLY) {
            return "$name: read-only access";
        }
        return $permission === DOMAIN_ADMINS_FULL_ACCESS ? "$name: full access" : $name . ': ' . ($permission === 'agents' ? 'Voice agents' : ucfirst($permission)) . ' section';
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
            'sections' => $row['sections'] === null ? null : (string) $row['sections'],
            'synced_at' => $row['synced_at'] === null ? null : (string) $row['synced_at'],
        ], $this->query('SELECT d.username, d.domain, d.synced_at, a.sections FROM rest_domain_admins d LEFT JOIN ampusers a ON a.username = d.username'));
    }

    private function store(string $username, string $hash, string $sections, bool $exists, bool $managed, bool $issued): void
    {
        if ($exists) {
            $this->execute('UPDATE ampusers SET sections = ?, password_sha1 = ? WHERE username = ?', [$sections, $hash, $username]);
        } else {
            $this->execute('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)', [$username, $hash, $sections]);
        }
        if ($managed) {
            $this->execute('UPDATE rest_domain_admins SET domain = ?, synced_at = ? WHERE username = ?', [$this->domain, $this->now(), $username]);
            if ($issued) {
                $this->execute('UPDATE rest_domain_admins SET key_issued_at = ? WHERE username = ?', [$this->now(), $username]);
            }
        } else {
            $this->execute('INSERT INTO rest_domain_admins (username, domain, created_at, synced_at, key_issued_at) VALUES (?, ?, ?, ?, ?)', [$username, $this->domain, $this->now(), $this->now(), $this->now()]);
        }
    }

    private function keyFresh(string $username): bool
    {
        $rows = $this->query('SELECT key_issued_at FROM rest_domain_admins WHERE username = ?', [$username]);
        $issuedAt = $rows[0]['key_issued_at'] ?? null;
        $issued = is_string($issuedAt) && $issuedAt !== '' ? strtotime($issuedAt . ' UTC') : false;
        return $issued !== false && ($this->clock)() - $issued < DOMAIN_ADMINS_KEY_RENEW_AFTER;
    }

    private function revokeKey(string $username): void
    {
        $managed = $this->managedName($username);
        if ($managed === null) {
            return;
        }
        $this->execute('UPDATE ampusers SET password_sha1 = ? WHERE username = ?', [($this->random)(), $managed]);
        $this->execute('UPDATE rest_domain_admins SET key_issued_at = NULL WHERE username = ?', [$managed]);
    }

    private function withdrawStale(array $rows): void
    {
        $now = ($this->clock)();
        foreach ($rows as $row) {
            $synced = $row['synced_at'] === null ? false : strtotime($row['synced_at'] . ' UTC');
            if ($row['sections'] !== '' && ($synced === false || $now - $synced > DOMAIN_ADMINS_SYNC_GRACE)) {
                $this->execute('UPDATE ampusers SET sections = ? WHERE username = ?', ['', $row['username']]);
                $this->revoked = true;
            }
        }
    }

    private function suspend(array $row): void
    {
        if ($row['sections'] !== '') {
            $this->execute('UPDATE ampusers SET sections = ? WHERE username = ?', ['', $row['username']]);
            $this->revoked = true;
        }
        $this->revokeKey($row['username']);
    }

    private function forget(string $username): void
    {
        $this->execute('DELETE FROM ampusers WHERE username = ?', [$username]);
        $this->execute('DELETE FROM rest_domain_admins WHERE username = ?', [$username]);
        $this->execute('DELETE FROM rest_admin_avatars WHERE username = ?', [$username]);
        apiKeysRevokeOwner($this->dbh, $username, $this->now(), 'access_removed');
        $this->revoked = true;
    }

    private function noteSections(?string $before, string $after): void
    {
        if (domainAdminsCallsTrunks($before) && !domainAdminsCallsTrunks($after)) {
            $this->revoked = true;
        }
    }

    private function notifyRevoked(): void
    {
        if (!$this->revoked) {
            return;
        }
        $this->revoked = false;
        if ($this->revoke === null) {
            return;
        }
        try {
            ($this->revoke)();
        } catch (\Throwable $e) {
            error_log('domain-admins: cannot rotate the administrator phone secret: ' . $e->getMessage());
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

    private function locked(callable $work)
    {
        $lock = @fopen($this->lockFile, 'c');
        if ($lock !== false) {
            flock($lock, LOCK_EX);
        }
        try {
            return $work();
        } finally {
            if ($lock !== false) {
                flock($lock, LOCK_UN);
                fclose($lock);
            }
            $this->notifyRevoked();
        }
    }

    private function failed(string $address, string $account): array
    {
        $this->throttle->fail($address, $account);
        return domainAdminsSignInError(401, 'invalid_credentials');
    }
}

function domainAdminsDefault(): DomainAdmins
{
    require __DIR__ . '/../config.inc.php';
    $url = getUserPortalUrl();
    return (new DomainAdmins(
        FreePBX::Database(),
        (string) ($config['settings']['secretkey'] ?? ''),
        usersAdminDefaultClient(),
        $url === '' ? null : fn(string $handler, array $payload, string $token) => domainAdminsPortalCall($url, $handler, $payload, $token),
        usersAdminGroupPrefix(),
        (string) ($_ENV['USER_DOMAIN'] ?? getenv('USER_DOMAIN') ?: ''),
        (string) ($_ENV['NETHVOICE_HOST'] ?? getenv('NETHVOICE_HOST') ?: ''),
        DOMAIN_ADMINS_LOCK,
        DOMAIN_ADMINS_FAILURES,
        null,
        null,
        domainDirectoryDefault(),
        twoFactorDefault()
    ))->onRevoke(function () {
        require_once __DIR__ . '/libAdminPhone.php';
        adminPhoneRevoke();
    });
}
