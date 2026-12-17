<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libAdminStore.php';

// Builtin accounts of the user domain and the local accounts: never managed from the Users section.
const USERS_ADMIN_PROTECTED_ACCOUNTS = ['admin', 'administrator', 'guest', 'krbtgt', 'ldapservice'];
const USERS_ADMIN_DOMAIN_ADMINS_GROUP = 'domain admins';
const USERS_ADMIN_PRIVILEGED_GROUPS = ['administrators', 'account operators', 'enterprise admins', 'schema admins', 'server operators', 'print operators', 'backup operators'];
const USERS_ADMIN_USERNAME_PATTERN = '/^[A-Za-z0-9._@-]+$/D';
const USERS_ADMIN_MAX_LENGTH = 256;
const USERS_ADMIN_STATUS_CACHE = '/var/run/nethvoice/users-domain.json';
const USERS_ADMIN_STATUS_CACHE_SECONDS = 30;
const USERS_ADMIN_TOKEN_CACHE = '/var/run/nethvoice/users-admin-token.json';
const USERS_ADMIN_TOKEN_CACHE_SECONDS = 300;
const USERS_ADMIN_LIST_CACHE = '/var/run/nethvoice/users-admin-lists.json';
const USERS_ADMIN_LIST_CACHE_SECONDS = 10;
const USERS_ADMIN_LIST_STALE_SECONDS = 600;
const USERS_ADMIN_LISTS_REFRESH_SCRIPT = '/var/www/html/freepbx/rest/lib/usersAdminListsRefresh.php';
const USERS_ADMIN_LIST_HANDLERS = ['list-users', 'list-groups'];
const USERS_ADMIN_READ_HANDLERS = ['list-users', 'list-groups', 'get-password-policy'];
const USERS_ADMIN_SYNC_LOCK = '/var/run/nethvoice/users-sync.lock';
const USERS_ADMIN_DOMAIN_GROUPS_SCRIPT = '/var/www/html/freepbx/rest/lib/domainGroupsSync.php';
const USERS_ADMIN_SYNC_WAIT_MICROSECONDS = 6000000;
const USERS_ADMIN_SYNC_STEP_MICROSECONDS = 250000;
const USERS_ADMIN_DISPLAY_NAME_MAX_LENGTH = 50;
const USERS_ADMIN_POLICY_ERRORS = [
    'error_password_complexity' => 'password_complexity',
    'error_password_history' => 'password_history',
    'error_password_same' => 'password_same',
];
const USERS_ADMIN_MESSAGES = [
    'invalid_request' => 'Invalid request',
    'protected_account' => 'This account cannot be managed here',
    'own_account' => 'You cannot change the account you are signed in with',
    'domain_admin' => 'Domain administrator accounts are managed in the user domain',
    'superadmin_account' => 'The account of the NethVoice administrator cannot be changed here',
    'nethvoice_admin' => 'Only the NethVoice administrator can change the account of an administrator',
    'domain_not_manageable' => 'The user domain cannot be managed from NethVoice',
    'domain_unavailable' => 'The user domain is not reachable',
    'provider_error' => 'The user domain did not complete the request',
    'password_complexity' => 'The password does not meet the complexity rules of the user domain',
    'password_history' => 'The password was used recently',
    'password_same' => 'The password is the same as the current one',
    'password_rejected' => 'The password does not meet the rules of the user domain',
    'invalid_mail' => 'Invalid email address',
    'invalid_display_name' => 'The display name contains control characters',
    'user_not_found' => 'The user does not exist in the user domain',
    'display_name_too_long' => 'The display name is too long',
    'not_instance_user' => 'Only the NethVoice administrator can manage a user without an extension of this NethVoice',
    'store_unavailable' => 'The administrators of NethVoice cannot be read, try again later',
];

class UsersAdminTokenCache
{
    public function __construct(private string $file, private string $key, private $clock = 'time')
    {
    }

    public function get(): ?string
    {
        $data = is_file($this->file) ? json_decode((string) @file_get_contents($this->file), true) : null;
        $now = ($this->clock)();
        if (!is_array($data) || !is_string($data['key'] ?? null) || !hash_equals($this->key, $data['key'])
            || !is_string($data['token'] ?? null) || $data['token'] === '' || !is_int($data['stored_at'] ?? null)
            || $now < $data['stored_at'] || $now - $data['stored_at'] >= USERS_ADMIN_TOKEN_CACHE_SECONDS) {
            return null;
        }
        return $data['token'];
    }

    public function put(string $token): void
    {
        $directory = dirname($this->file);
        $temporary = is_dir($directory) ? @tempnam($directory, 'token') : false;
        if ($temporary === false) {
            return;
        }
        if (dirname($temporary) !== (realpath($directory) ?: $directory) || !@chmod($temporary, 0600)
            || @file_put_contents($temporary, json_encode(['key' => $this->key, 'token' => $token, 'stored_at' => ($this->clock)()])) === false
            || !@rename($temporary, $this->file)) {
            @unlink($temporary);
        }
    }

    public function drop(): void
    {
        @unlink($this->file);
    }
}

class UsersAdminListCache
{
    public function __construct(private string $file, private string $key, private $clock = null)
    {
    }

    public function now(): float
    {
        return $this->clock === null ? microtime(true) : (float) ($this->clock)();
    }

    private function read(): array
    {
        $data = is_file($this->file) ? json_decode((string) @file_get_contents($this->file), true) : null;
        if (!is_array($data) || !is_string($data['key'] ?? null) || !hash_equals($this->key, $data['key'])) {
            return ['dropped_at' => is_array($data) && is_numeric($data['dropped_at'] ?? null) ? (float) $data['dropped_at'] : 0.0, 'entries' => []];
        }
        return ['dropped_at' => is_numeric($data['dropped_at'] ?? null) ? (float) $data['dropped_at'] : 0.0, 'entries' => is_array($data['entries'] ?? null) ? $data['entries'] : []];
    }

    private function write(array $data): void
    {
        $directory = dirname($this->file);
        $temporary = is_dir($directory) ? @tempnam($directory, 'lists') : false;
        if ($temporary === false) {
            return;
        }
        if (dirname($temporary) !== (realpath($directory) ?: $directory) || !@chmod($temporary, 0600)
            || @file_put_contents($temporary, json_encode(['key' => $this->key] + $data)) === false
            || !@rename($temporary, $this->file)) {
            @unlink($temporary);
        }
    }

    public function get(string $handler, int $lifetime = USERS_ADMIN_LIST_CACHE_SECONDS): ?array
    {
        $entry = $this->read()['entries'][$handler] ?? null;
        $now = $this->now();
        if (!is_array($entry) || !is_numeric($entry['stored_at'] ?? null) || !is_array($entry['result'] ?? null)
            || !is_int($entry['result']['status'] ?? null) || !is_array($entry['result']['data'] ?? null)
            || $now < (float) $entry['stored_at'] || $now - (float) $entry['stored_at'] >= $lifetime) {
            return null;
        }
        return $entry['result'];
    }

    public function put(string $handler, array $result, float $startedAt): void
    {
        $data = $this->read();
        if ($startedAt <= $data['dropped_at']) {
            return;
        }
        $data['entries'][$handler] = ['stored_at' => $this->now(), 'result' => $result];
        $this->write($data);
    }

    public function drop(): void
    {
        $this->write(['dropped_at' => $this->now(), 'entries' => []]);
    }

    public function exclusive(callable $work)
    {
        $lock = is_dir(dirname($this->file)) ? @fopen($this->file . '.lock', 'c') : false;
        if ($lock !== false && !@flock($lock, LOCK_EX)) {
            fclose($lock);
            $lock = false;
        }
        try {
            return $work();
        } finally {
            if ($lock !== false) {
                flock($lock, LOCK_UN);
                fclose($lock);
            }
        }
    }
}

function usersAdminDropListCache(): void
{
    (new UsersAdminListCache(USERS_ADMIN_LIST_CACHE, ''))->drop();
}

class UsersAdminClient
{
    private ?string $token = null;
    private bool $tokenFromCache = false;
    private array $remembered = [];

    private bool $refreshStarted = false;

    public function __construct(private string $url, private $tokenProvider, private $transport, private ?UsersAdminTokenCache $tokenCache = null, private $multiTransport = null, private ?UsersAdminListCache $listCache = null, private $listsRefresher = null)
    {
    }

    public function recentLists(array $handlers): ?array
    {
        if ($this->listCache === null || $this->listsRefresher === null || array_diff($handlers, USERS_ADMIN_LIST_HANDLERS)) {
            return null;
        }
        $results = [];
        $stale = false;
        foreach ($handlers as $handler) {
            $result = $this->listCache->get($handler, USERS_ADMIN_LIST_STALE_SECONDS);
            if ($result === null) {
                return null;
            }
            $stale = $stale || $this->listCache->get($handler) === null;
            $results[$handler] = $result;
        }
        if ($stale && !$this->refreshStarted) {
            $this->refreshStarted = true;
            ($this->listsRefresher)();
        }
        return $results;
    }

    private function cached(string $handler): ?array
    {
        return $this->listCache !== null && in_array($handler, USERS_ADMIN_LIST_HANDLERS, true) ? $this->listCache->get($handler) : null;
    }

    private function store(string $handler, array $result, float $startedAt): void
    {
        if ($this->listCache !== null && in_array($handler, USERS_ADMIN_LIST_HANDLERS, true) && usersAdminSucceeded($result)) {
            $this->listCache->put($handler, $result, $startedAt);
        }
    }

    public function isConfigured(): bool
    {
        return $this->url !== '';
    }

    public function token(): string
    {
        if ($this->token === null) {
            $cached = $this->isConfigured() && $this->tokenCache !== null ? $this->tokenCache->get() : null;
            $this->tokenFromCache = $cached !== null;
            $this->token = $cached ?? $this->login();
        }
        return $this->token;
    }

    private function login(): string
    {
        $token = $this->isConfigured() ? ($this->tokenProvider)() : '';
        $token = is_string($token) ? $token : '';
        if ($token !== '' && $this->tokenCache !== null) {
            $this->tokenCache->put($token);
        }
        return $token;
    }

    public function remember(array $handlers): void
    {
        $this->remembered = $this->callAll($handlers);
    }

    public function call(string $handler, array $payload = []): array
    {
        if ($payload === [] && isset($this->remembered[$handler])) {
            return $this->remembered[$handler];
        }
        $this->remembered = [];
        $cached = $payload === [] ? $this->cached($handler) : null;
        if ($cached !== null) {
            return $cached;
        }
        if ($payload === [] && $this->listCache !== null && in_array($handler, USERS_ADMIN_LIST_HANDLERS, true)) {
            return $this->listCache->exclusive(fn() => $this->cached($handler) ?? $this->request($handler, $payload));
        }
        return $this->request($handler, $payload);
    }

    private function request(string $handler, array $payload): array
    {
        $write = !in_array($handler, USERS_ADMIN_READ_HANDLERS, true);
        if ($write) {
            $this->listCache?->drop();
        }
        $startedAt = $this->listCache?->now() ?? 0.0;
        $result = $this->send($handler, $payload);
        if ($this->tokenFromCache && $result['status'] === 401) {
            $this->tokenCache->drop();
            $this->tokenFromCache = false;
            $this->token = $this->login();
            $result = $this->send($handler, $payload);
        }
        if ($write) {
            $this->listCache?->drop();
        } elseif ($payload === []) {
            $this->store($handler, $result, $startedAt);
        }
        return $result;
    }

    public function callAll(array $handlers): array
    {
        $results = [];
        foreach ($handlers as $handler) {
            $cached = $this->cached($handler);
            if ($cached !== null) {
                $results[$handler] = $cached;
            }
        }
        $missing = array_values(array_diff($handlers, array_keys($results)));
        if ($missing === []) {
            return $results;
        }
        if ($this->listCache !== null && array_intersect($missing, USERS_ADMIN_LIST_HANDLERS)) {
            return $this->listCache->exclusive(fn() => $this->fetchAll($handlers));
        }
        return $this->fetchAll($handlers);
    }

    private function fetchAll(array $handlers): array
    {
        $results = [];
        foreach ($handlers as $handler) {
            $cached = $this->cached($handler);
            if ($cached !== null) {
                $results[$handler] = $cached;
            }
        }
        $missing = array_values(array_diff($handlers, array_keys($results)));
        if ($missing === []) {
            return $results;
        }
        if ($this->multiTransport === null) {
            foreach ($missing as $handler) {
                $results[$handler] = $this->request($handler, []);
            }
            return array_merge(array_flip($handlers), $results);
        }
        $startedAt = $this->listCache?->now() ?? 0.0;
        $sent = $this->sendAll($missing);
        $rejected = array_keys(array_filter($sent, fn($result) => $result['status'] === 401));
        if ($this->tokenFromCache && $rejected) {
            $this->tokenCache->drop();
            $this->tokenFromCache = false;
            $this->token = $this->login();
            $sent = array_replace($sent, $this->sendAll($rejected));
        }
        foreach ($sent as $handler => $result) {
            $this->store($handler, $result, $startedAt);
        }
        return array_merge(array_flip($handlers), $results, $sent);
    }

    private function sendAll(array $handlers): array
    {
        $token = $this->token();
        if ($token === '') {
            return array_fill_keys($handlers, ['status' => 0, 'data' => null]);
        }
        $urls = [];
        foreach ($handlers as $handler) {
            $urls[$handler] = $this->url . '/' . $handler;
        }
        try {
            $responses = ($this->multiTransport)($urls, $token);
        } catch (\Throwable $e) {
            $responses = [];
        }
        $results = [];
        foreach ($handlers as $handler) {
            $results[$handler] = $this->decode($handler, is_array($responses) ? ($responses[$handler] ?? null) : null);
        }
        return $results;
    }

    private function send(string $handler, array $payload): array
    {
        $token = $this->token();
        if ($token === '') {
            return ['status' => 0, 'data' => null];
        }
        try {
            $result = ($this->transport)($this->url . '/' . $handler, $payload, $token);
        } catch (\Throwable $e) {
            $result = null;
        }
        return $this->decode($handler, $result);
    }

    private function decode(string $handler, $result): array
    {
        $status = is_array($result) && is_int($result['status'] ?? null) ? $result['status'] : 0;
        $body = is_array($result) && is_string($result['body'] ?? null) ? $result['body'] : '';
        $data = json_decode($body, true);
        if ($status === 0 || $status >= 500) {
            error_log('users-admin ' . $handler . ' failed with status ' . $status);
        }
        return ['status' => $status, 'data' => is_array($data) ? $data : null];
    }
}

function usersAdminCurlTransport(string $url, array $payload, string $token): array
{
    $ch = curl_init($url);
    setUserPortalCurlDefaults($ch, ['Content-Type: application/json', 'Authorization: Bearer ' . $token]);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($payload ?: new \stdClass()));
    $body = curl_exec($ch);
    $status = curl_errno($ch) ? 0 : (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return ['status' => $status, 'body' => is_string($body) ? $body : ''];
}

function usersAdminCurlMultiTransport(array $urls, string $token): array
{
    $multi = curl_multi_init();
    $handles = [];
    foreach ($urls as $key => $url) {
        $ch = curl_init($url);
        setUserPortalCurlDefaults($ch, ['Content-Type: application/json', 'Authorization: Bearer ' . $token]);
        curl_setopt($ch, CURLOPT_POSTFIELDS, '{}');
        curl_multi_add_handle($multi, $ch);
        $handles[$key] = $ch;
    }
    do {
        $code = curl_multi_exec($multi, $running);
        if ($running && curl_multi_select($multi, 1.0) === -1) {
            usleep(1000);
        }
    } while ($running && $code === CURLM_OK);
    $errors = [];
    while (($info = curl_multi_info_read($multi)) !== false) {
        $errors[spl_object_id($info['handle'])] = $info['result'];
    }
    $results = [];
    foreach ($handles as $key => $ch) {
        $failed = ($errors[spl_object_id($ch)] ?? -1) !== CURLE_OK;
        $body = $failed ? '' : curl_multi_getcontent($ch);
        $results[$key] = ['status' => $failed ? 0 : (int) curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => is_string($body) ? $body : ''];
        curl_multi_remove_handle($multi, $ch);
    }
    curl_multi_close($multi);
    return $results;
}

function usersAdminDefaultClient(bool $refreshInBackground = true): UsersAdminClient
{
    $url = getUserPortalUrl();
    $key = hash_hmac('sha256', $url . "\n" . (string) ($_ENV['REDIS_USER'] ?? ''), (string) ($_ENV['REDIS_PASSWORD'] ?? ''));
    return new UsersAdminClient($url, 'getToken', 'usersAdminCurlTransport', new UsersAdminTokenCache(USERS_ADMIN_TOKEN_CACHE, $key), 'usersAdminCurlMultiTransport', new UsersAdminListCache(USERS_ADMIN_LIST_CACHE, $key), $refreshInBackground ? 'usersAdminStartListsRefresh' : null);
}

function usersAdminStartListsRefresh(?callable $system = null): void
{
    ($system ?? 'system')('/usr/bin/flock -n ' . escapeshellarg(USERS_ADMIN_LIST_CACHE . '.refresh') . ' /usr/bin/php ' . escapeshellarg(USERS_ADMIN_LISTS_REFRESH_SCRIPT) . ' > /dev/null 2>&1 &');
}

function usersAdminRunSynchronization(): array
{
    exec('/usr/bin/fwconsole userman --syncall --force --lock-timeout=60 2>&1', $output, $status);
    if ($status === 0) {
        require_once __DIR__ . '/libCTIDomainGroups.php';
        ctiDomainGroupsSync();
    }
    return [$status, implode("\n", $output)];
}

function usersAdminLockSynchronization(string $lockFile, callable $sleep, int &$budget)
{
    $lock = @fopen($lockFile, 'c');
    if ($lock === false) {
        return null;
    }
    while (!@flock($lock, LOCK_EX | LOCK_NB)) {
        if ($budget <= 0) {
            fclose($lock);
            return null;
        }
        $sleep(USERS_ADMIN_SYNC_STEP_MICROSECONDS);
        $budget -= USERS_ADMIN_SYNC_STEP_MICROSECONDS;
    }
    return $lock;
}

function usersAdminSynchronize(?callable $run = null, ?callable $sleep = null, string $lockFile = USERS_ADMIN_SYNC_LOCK): bool
{
    $run = $run ?? 'usersAdminRunSynchronization';
    $sleep = $sleep ?? 'usleep';
    $budget = USERS_ADMIN_SYNC_WAIT_MICROSECONDS;
    $lock = usersAdminLockSynchronization($lockFile, $sleep, $budget);
    try {
        while (true) {
            [$status, $output] = $run();
            if ($status === 0) {
                triggerMiddlewareProfilesReload();
                return true;
            }
            if ($budget <= 0 || stripos((string) $output, 'already syncing') === false) {
                break;
            }
            $sleep(USERS_ADMIN_SYNC_STEP_MICROSECONDS);
            $budget -= USERS_ADMIN_SYNC_STEP_MICROSECONDS;
        }
        error_log('users-admin: FreePBX user synchronization failed (exit ' . $status . ')');
        return false;
    } finally {
        if ($lock !== null) {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
}

function usersAdminSynchronizationRunning(string $lockFile = USERS_ADMIN_SYNC_LOCK): bool
{
    $lock = @fopen($lockFile, 'c');
    if ($lock === false) {
        return false;
    }
    $free = @flock($lock, LOCK_EX | LOCK_NB);
    if ($free) {
        flock($lock, LOCK_UN);
    }
    fclose($lock);
    return !$free;
}

function usersAdminStartSynchronization(?callable $system = null, string $lockFile = USERS_ADMIN_SYNC_LOCK): bool
{
    if (usersAdminSynchronizationRunning($lockFile)) {
        return false;
    }
    usersAdminDropListCache();
    ($system ?? 'system')('/usr/bin/flock -n ' . escapeshellarg($lockFile) . ' /bin/sh -c ' . escapeshellarg('/usr/bin/fwconsole userman --syncall --force; /usr/bin/php ' . USERS_ADMIN_DOMAIN_GROUPS_SCRIPT . ' 2>&3 3>&-') . ' 3>&2 > /dev/null 2>&1 &');
    return true;
}

function usersAdminScheduleReload(): void
{
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null 2>&1 &');
}

function usersAdminApplyDisplayName(string $username, string $displayName, $dbh = null, $voicemail = null, ?callable $reload = null): bool
{
    $dbh = $dbh ?? FreePBX::Database();
    $stmt = $dbh->prepare('SELECT id, default_extension FROM userman_users WHERE username = ?');
    $stmt->execute([$username]);
    $user = $stmt->fetch(\PDO::FETCH_ASSOC);
    if (!is_array($user) || empty($user['default_extension']) || $user['default_extension'] === 'none') {
        return false;
    }
    $mainextension = (string) $user['default_extension'];
    $stmt = $dbh->prepare('SELECT extension FROM rest_devices_phones WHERE user_id = ? AND extension IS NOT NULL AND extension != ""');
    $stmt->execute([$user['id']]);
    $extensions = array_unique(array_merge([$mainextension], array_map('strval', $stmt->fetchAll(\PDO::FETCH_COLUMN))));

    $description = (string) iconv_substr($displayName, 0, USERS_ADMIN_DISPLAY_NAME_MAX_LENGTH, 'UTF-8');
    $update = $dbh->prepare('UPDATE devices SET description = ? WHERE id = ? AND description != ?');
    $changed = false;
    foreach ($extensions as $extension) {
        $update->execute([$description, $extension, $description]);
        $changed = $update->rowCount() > 0 || $changed;
    }

    $voicemail = $voicemail ?? FreePBX::create()->Voicemail;
    $mailbox = $voicemail->getMailbox($mainextension, false);
    if (is_array($mailbox) && ($mailbox['name'] ?? null) !== $displayName) {
        $mailbox['name'] = $displayName;
        $voicemail->updateMailbox($mainextension, $mailbox, false);
        $changed = true;
    }

    if ($changed) {
        ($reload ?? 'usersAdminScheduleReload')();
    }
    return $changed;
}

function usersAdminError(int $status, string $code): array
{
    return [$status, ['code' => $code, 'message' => USERS_ADMIN_MESSAGES[$code]]];
}

function usersAdminSucceeded(array $result): bool
{
    return $result['status'] === 200 && ($result['data']['status'] ?? null) === 'success';
}

function usersAdminDomainStatus(UsersAdminClient $client, ?string $cacheFile = USERS_ADMIN_STATUS_CACHE, ?int $now = null): array
{
    if (!$client->isConfigured()) {
        return ['manageable' => false, 'reason' => 'external'];
    }
    $now = $now ?? time();
    $cached = $cacheFile !== null && is_file($cacheFile) ? json_decode((string) @file_get_contents($cacheFile), true) : null;
    if (is_array($cached) && ($cached['manageable'] ?? null) === true && is_int($cached['checked_at'] ?? null)
        && $now >= $cached['checked_at'] && $now - $cached['checked_at'] < USERS_ADMIN_STATUS_CACHE_SECONDS) {
        $manageable = $cached['manageable'];
    } else {
        $manageable = $client->token() !== '';
        if ($cacheFile !== null && $manageable) {
            @file_put_contents($cacheFile, json_encode(['manageable' => $manageable, 'checked_at' => $now]));
        } elseif ($cacheFile !== null) {
            @unlink($cacheFile);
        }
    }
    return ['manageable' => $manageable, 'reason' => $manageable ? null : 'unavailable'];
}

function usersAdminAvailabilityError(UsersAdminClient $client): ?array
{
    if (!$client->isConfigured()) {
        return usersAdminError(409, 'domain_not_manageable');
    }
    if ($client->token() === '') {
        return usersAdminError(503, 'domain_unavailable');
    }
    return null;
}

function usersAdminGroups(UsersAdminClient $client): ?array
{
    return usersAdminParseGroups($client->call('list-groups'));
}

function usersAdminParseGroups(array $result): ?array
{
    if (!usersAdminSucceeded($result) || !is_array($result['data']['groups'] ?? null)) {
        return null;
    }
    $groups = [];
    foreach ($result['data']['groups'] as $group) {
        if (!is_array($group) || !is_string($group['group'] ?? null)) {
            continue;
        }
        $members = array_values(array_filter(is_array($group['users'] ?? null) ? $group['users'] : [], fn($member) => is_string($member) && $member !== ''));
        $groups[] = ['group' => $group['group'], 'users' => $members];
    }
    return $groups;
}

// Lowercase usernames of the members of the privileged groups of the user domain, which NethVoice never manages.
function usersAdminPrivileged(array $groups): array
{
    $privileged = [];
    foreach ($groups as $group) {
        $name = strtolower($group['group']);
        if ($name === USERS_ADMIN_DOMAIN_ADMINS_GROUP || in_array($name, USERS_ADMIN_PRIVILEGED_GROUPS, true)) {
            foreach ($group['users'] as $member) {
                $privileged[strtolower($member)] = true;
            }
        }
    }
    return $privileged;
}

// 'superadmin' for the NethVoice administrator, 'full_access' or 'sections' for the users granted in the administrators file.
function usersAdminAccessOf(?array $access): ?string
{
    if ($access === null) {
        return null;
    }
    if ($access['administrator']) {
        return 'superadmin';
    }
    return $access['permissions'] === NETHVOICE_SECTIONS ? 'full_access' : 'sections';
}

function usersAdminListAccounts(UsersAdminClient $client): array
{
    $results = $client->isConfigured() ? $client->recentLists(['list-users', 'list-groups']) : null;
    if ($results === null) {
        $unavailable = usersAdminAvailabilityError($client);
        if ($unavailable !== null) {
            return $unavailable;
        }
        $results = $client->callAll(['list-users', 'list-groups']);
    }
    $result = $results['list-users'];
    if (!usersAdminSucceeded($result) || !is_array($result['data']['users'] ?? null)) {
        return usersAdminError(502, 'provider_error');
    }
    $groups = usersAdminParseGroups($results['list-groups']);
    $privileged = $groups === null ? null : usersAdminPrivileged($groups);
    $administrator = nethvoiceAdministrator();
    $admins = adminStoreDefault()->read() ?? [];
    $accounts = [];
    foreach ($result['data']['users'] as $user) {
        if (!is_array($user) || !is_string($user['user'] ?? null) || $user['user'] === '') {
            continue;
        }
        $access = adminAccessOf($user['user'], $administrator, $admins);
        $accounts[] = [
            'username' => $user['user'],
            'display_name' => is_string($user['display_name'] ?? null) ? $user['display_name'] : '',
            'mail' => is_string($user['mail'] ?? null) ? $user['mail'] : '',
            'locked' => is_bool($user['locked'] ?? null) ? $user['locked'] : null,
            'domain_admin' => $privileged === null ? null : isset($privileged[strtolower($user['user'])]),
            'admin_access' => usersAdminAccessOf($access),
            'read_only' => $access !== null && $access['read_only'] !== [],
        ];
    }
    return [200, $accounts];
}

function usersAdminAccountError(UsersAdminClient $client, string $username): ?array
{
    $result = $client->call('list-users');
    if (!usersAdminSucceeded($result) || !is_array($result['data']['users'] ?? null)) {
        return usersAdminError(502, 'provider_error');
    }
    foreach ($result['data']['users'] as $user) {
        if (is_array($user) && is_string($user['user'] ?? null) && strcasecmp($user['user'], $username) === 0) {
            return null;
        }
    }
    return usersAdminError(404, 'user_not_found');
}

function usersAdminRememberDirectory(UsersAdminClient $client): void
{
    if ($client->isConfigured()) {
        $client->remember(['list-users', 'list-groups']);
    }
}

function usersAdminTargetError(string $username, array $caller, bool $selfAllowed): ?array
{
    if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
        return usersAdminError(400, 'invalid_request');
    }
    if (in_array(strtolower($username), USERS_ADMIN_PROTECTED_ACCOUNTS, true)) {
        return usersAdminError(403, 'protected_account');
    }
    if (!$selfAllowed && strcasecmp($username, (string) ($caller['username'] ?? '')) === 0) {
        return usersAdminError(403, 'own_account');
    }
    return null;
}

// A user belongs to this NethVoice when it has a main extension here.
function usersAdminHasExtension(string $username): bool
{
    $stmt = FreePBX::Database()->prepare('SELECT default_extension FROM userman_users WHERE LOWER(username) = LOWER(?)');
    $stmt->execute([$username]);
    foreach ($stmt->fetchAll(\PDO::FETCH_COLUMN) as $extension) {
        $extension = trim((string) $extension);
        if ($extension !== '' && $extension !== 'none') {
            return true;
        }
    }
    return false;
}

/**
 * Callers other than the NethVoice administrator manage only the users of this NethVoice: a user domain can
 * be shared by other NethVoice instances and other applications, whose users must stay out of reach.
 */
function usersAdminInstanceError(string $username, array $caller, ?callable $hasExtension = null): ?array
{
    if (!empty($caller['superadmin']) || strcasecmp($username, (string) ($caller['username'] ?? '')) === 0) {
        return null;
    }
    return ($hasExtension ?? 'usersAdminHasExtension')($username) ? null : usersAdminError(403, 'not_instance_user');
}

function usersAdminProtectedTargetError(UsersAdminClient $client, string $username, array $caller, ?AdminStore $store = null, ?string $administrator = null): ?array
{
    if (strcasecmp($username, (string) ($caller['username'] ?? '')) === 0) {
        return null;
    }
    $groups = usersAdminGroups($client);
    if ($groups === null) {
        return usersAdminError(502, 'provider_error');
    }
    if (isset(usersAdminPrivileged($groups)[strtolower($username)])) {
        return usersAdminError(403, 'domain_admin');
    }
    return usersAdminAdministratorNameError($username, $caller, $store, $administrator);
}

/**
 * The name of the NethVoice administrator or, for callers other than the administrator, of a granted
 * administrator. Checked also for accounts that do not exist yet: an account created with such a name
 * receives that grant at its first sign-in.
 */
function usersAdminAdministratorNameError(string $username, array $caller, ?AdminStore $store = null, ?string $administrator = null): ?array
{
    $administrator = $administrator ?? nethvoiceAdministrator();
    if ($administrator !== '' && strcasecmp($username, $administrator) === 0) {
        return usersAdminError(403, 'superadmin_account');
    }
    if (!empty($caller['superadmin'])) {
        return null;
    }
    // Fail closed: without the administrators file a limited administrator could change another one.
    $admins = ($store ?? adminStoreDefault())->read();
    if ($admins === null) {
        return usersAdminError(503, 'store_unavailable');
    }
    return isset($admins[strtolower($username)]) ? usersAdminError(403, 'nethvoice_admin') : null;
}

function usersAdminExclusive(string $lockFile, callable $work)
{
    $lock = @fopen($lockFile, 'c');
    if ($lock !== false && !@flock($lock, LOCK_EX)) {
        fclose($lock);
        $lock = false;
    }
    try {
        return $work();
    } finally {
        if ($lock !== false) {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
}

function usersAdminPasswordPolicy(UsersAdminClient $client): ?array
{
    if (!$client->isConfigured()) {
        return null;
    }
    $result = $client->call('get-password-policy');
    return usersAdminSucceeded($result) && is_array($result['data']['policy'] ?? null) ? $result['data']['policy'] : null;
}

function usersAdminRemoveCreatedAccount(UsersAdminClient $client, string $username): ?bool
{
    $result = $client->call('list-users');
    if (!usersAdminSucceeded($result) || !is_array($result['data']['users'] ?? null)) {
        return null;
    }
    foreach ($result['data']['users'] as $user) {
        if (is_array($user) && is_string($user['user'] ?? null) && strcasecmp($user['user'], $username) === 0) {
            return usersAdminSucceeded($client->call('remove-user', ['user' => $user['user']]));
        }
    }
    return true;
}

function usersAdminChangePassword(UsersAdminClient $client, string $username, $body, array $caller, ?callable $hasExtension = null): array
{
    $password = is_array($body) ? ($body['password'] ?? null) : null;
    if (!is_string($password) || $password === '' || strlen($password) > USERS_ADMIN_MAX_LENGTH || array_diff(array_keys($body), ['password'])) {
        return usersAdminError(400, 'invalid_request');
    }
    $error = usersAdminTargetError($username, $caller, false) ?? usersAdminInstanceError($username, $caller, $hasExtension);
    if ($error === null) {
        usersAdminRememberDirectory($client);
    }
    $error = $error
        ?? usersAdminAvailabilityError($client)
        ?? usersAdminAccountError($client, $username)
        ?? usersAdminProtectedTargetError($client, $username, $caller);
    if ($error !== null) {
        return $error;
    }
    $result = $client->call('alter-user', ['user' => $username, 'password' => $password, 'must_change_password' => false]);
    if (usersAdminSucceeded($result)) {
        return [204, null];
    }
    if ($result['status'] === 200 && ($result['data']['status'] ?? null) === 'failure') {
        $message = $result['data']['message'] ?? null;
        return usersAdminError(422, is_string($message) && isset(USERS_ADMIN_POLICY_ERRORS[$message]) ? USERS_ADMIN_POLICY_ERRORS[$message] : 'password_rejected');
    }
    if ($result['status'] === 400 || $result['status'] >= 500) {
        return usersAdminError(422, 'password_rejected');
    }
    return usersAdminError(502, 'provider_error');
}

function usersAdminAccountChanges($body): ?array
{
    if (!is_array($body) || $body === [] || array_diff(array_keys($body), ['display_name', 'mail', 'locked'])) {
        return null;
    }
    $changes = [];
    if (array_key_exists('display_name', $body)) {
        $name = is_string($body['display_name']) ? trim($body['display_name']) : '';
        if (preg_match('/^.{1,' . USERS_ADMIN_MAX_LENGTH . '}$/us', $name) !== 1) {
            return null;
        }
        $changes['display_name'] = $name;
    }
    if (array_key_exists('mail', $body)) {
        if (!is_string($body['mail'])) {
            return null;
        }
        $changes['mail'] = trim($body['mail']);
    }
    if (array_key_exists('locked', $body)) {
        if (!is_bool($body['locked'])) {
            return null;
        }
        $changes['locked'] = $body['locked'];
    }
    return $changes;
}

function usersAdminUpdateAccount(UsersAdminClient $client, string $username, $body, array $caller, callable $synchronize, ?callable $renamed = null, ?callable $hasExtension = null): array
{
    $changes = usersAdminAccountChanges($body);
    if ($changes === null) {
        return usersAdminError(400, 'invalid_request');
    }
    if (isset($changes['display_name']) && preg_match('/[\x00-\x1F\x7F]/', $body['display_name']) === 1) {
        return usersAdminError(422, 'invalid_display_name');
    }
    if (isset($changes['display_name']) && empty($caller['superadmin']) && mb_strlen($changes['display_name'], 'UTF-8') > USERS_ADMIN_DISPLAY_NAME_MAX_LENGTH) {
        return usersAdminError(422, 'display_name_too_long');
    }
    if (isset($changes['mail']) && $changes['mail'] !== '' && (strlen($changes['mail']) > USERS_ADMIN_MAX_LENGTH || filter_var($changes['mail'], FILTER_VALIDATE_EMAIL) === false)) {
        return usersAdminError(422, 'invalid_mail');
    }
    $locking = array_key_exists('locked', $changes);
    $error = usersAdminTargetError($username, $caller, !$locking) ?? usersAdminInstanceError($username, $caller, $hasExtension);
    if ($error === null) {
        usersAdminRememberDirectory($client);
    }
    $error = $error
        ?? usersAdminAvailabilityError($client)
        ?? usersAdminAccountError($client, $username)
        ?? usersAdminProtectedTargetError($client, $username, $caller);
    if ($error !== null) {
        return $error;
    }
    $result = $client->call('alter-user', ['user' => $username] + $changes);
    if (!usersAdminSucceeded($result)) {
        if ($result['status'] === 400 && isset($changes['mail']) && in_array('mail', array_column(is_array($result['data']['error'] ?? null) ? array_filter($result['data']['error'], 'is_array') : [], 'field'), true)) {
            return usersAdminError(422, 'invalid_mail');
        }
        return usersAdminError(502, 'provider_error');
    }
    $synchronized = isset($changes['display_name']) || isset($changes['mail']) ? (bool) $synchronize() : null;
    if (isset($changes['display_name']) && $renamed !== null) {
        try {
            $renamed($username, $changes['display_name']);
        } catch (\Throwable $e) {
            error_log('users-admin: cannot apply the new display name to the extensions of ' . $username);
        }
    }
    return [200, ['synchronized' => $synchronized]];
}

function usersAdminDeleteAccount(UsersAdminClient $client, string $username, array $caller, callable $synchronize, ?callable $cleanup = null, ?callable $hasExtension = null): array
{
    $error = usersAdminTargetError($username, $caller, false) ?? usersAdminInstanceError($username, $caller, $hasExtension);
    if ($error === null) {
        usersAdminRememberDirectory($client);
    }
    $error = $error
        ?? usersAdminAvailabilityError($client)
        ?? usersAdminAccountError($client, $username)
        ?? usersAdminProtectedTargetError($client, $username, $caller);
    if ($error !== null) {
        return $error;
    }
    if (!usersAdminSucceeded($client->call('remove-user', ['user' => $username]))) {
        return usersAdminError(502, 'provider_error');
    }
    $synchronized = (bool) $synchronize();
    if ($cleanup === null) {
        return [200, ['synchronized' => $synchronized]];
    }
    try {
        $cleaned = (bool) $cleanup($username);
    } catch (\Throwable $e) {
        error_log('users-admin: cannot delete the NethVoice data of ' . $username);
        $cleaned = false;
    }
    return [200, ['synchronized' => $synchronized, 'cleaned' => $cleaned]];
}

function usersAdminDeleteNethvoiceData(string $username, array $steps = ['deleteRemovedUserExtensions', 'deleteCtiUserData'], ?callable $reload = null): bool
{
    $deleted = true;
    foreach ($steps as $step) {
        try {
            $deleted = (bool) $step($username) && $deleted;
        } catch (\Throwable $e) {
            error_log('users-admin: cannot delete part of the NethVoice data of ' . $username . ': ' . $e->getMessage());
            $deleted = false;
        }
    }
    ($reload ?? 'usersAdminScheduleReload')();
    return $deleted;
}
