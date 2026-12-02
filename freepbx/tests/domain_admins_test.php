<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Sign-in, Admin control and re-read job of the administrators from the user domain, against a fake users-admin and SQLite.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/libDomainAdmins.php';

const SECRET = 'invented-shared-secret';
const PASSWORD = 'Invented-Secret-42!';
const DOMAIN = 'ns8.example.org';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function reply(int $status, $data): array {
    return ['status' => $status, 'body' => is_string($data) ? $data : json_encode($data)];
}

function groups(array $groups): array {
    return reply(200, ['status' => 'success', 'message' => 'groups_listed', 'groups' => $groups]);
}

function users(array $users): array {
    return reply(200, ['status' => 'success', 'message' => 'users_listed', 'users' => array_map(
        fn($user) => is_array($user) ? $user : ['user' => $user, 'display_name' => ucfirst($user), 'locked' => false],
        $users
    )]);
}

class Fixture {
    public PDO $db;
    public array $calls = [];
    public array $batches = [];
    public bool $parallel = false;
    public array $portalCalls = [];
    public array $responses = [];
    public array $accounts = [];
    public array $expiration = ['status' => 'success', 'expired' => false, 'must_change' => false];
    public ?array $portalFailure = null;
    public array $portalResponses = [];
    public string $token = 'invented-token';
    public string $url = 'https://users-admin.example.org/api';
    public ?string $prefix = 'nethvoice3';
    public ?FakeDirectory $external = null;
    public ?TwoFactorClient $twoFactor = null;
    public int $now = 1000000;
    public int $randoms = 0;
    public string $directory;

    public function __construct() {
        $this->db = new PDO('sqlite::memory:');
        $this->db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->db->exec("CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, password_sha1 TEXT NOT NULL, extension_low TEXT NOT NULL DEFAULT '', extension_high TEXT NOT NULL DEFAULT '', deptname TEXT NOT NULL DEFAULT '', sections BLOB NOT NULL, email TEXT DEFAULT '', extension TEXT DEFAULT '')");
        $this->db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, domain TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NULL, key_issued_at TEXT NULL)");
        $this->db->exec("CREATE TABLE rest_admin_avatars (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL, updated_at TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_api_keys (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, key_public TEXT NOT NULL UNIQUE, key_secret_sha256 TEXT NOT NULL, mode TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT NULL, last_used_ip TEXT NULL, revoked_at TEXT NULL, created_at TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_api_key_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, api_key_id TEXT NULL, username TEXT NULL, event TEXT NOT NULL, reason TEXT NULL, key_name TEXT NULL, key_mode TEXT NULL, ip TEXT NULL, method TEXT NULL, path TEXT NULL, created_at TEXT NOT NULL)");
        $this->local('admin', 'Admin-Password-1', '*');
        $this->local('qa_trunks', 'Trunks-Password-1', 'nethvoice:trunks');
        $this->local('support-abc123', 'Support-Password-1', '*');
        $this->local('fpbxonly', 'Fpbx-Password-1', 'core;cdr');
        $this->directory = sys_get_temp_dir() . '/domain-admins-' . bin2hex(random_bytes(6));
        mkdir($this->directory);
        $this->responses['list-users'] = users(['alice', 'Bob', 'carol', 'dave', 'administrator']);
        $this->responses['list-groups'] = groups([
            ['group' => 'domain admins', 'description' => '', 'users' => ['Bob', 'administrator']],
            ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice', 'dave']],
            ['group' => 'nethvoice3-phones', 'description' => '', 'users' => ['alice']],
            ['group' => 'nethvoice-admins', 'description' => '', 'users' => ['carol']],
            ['group' => 'sales', 'description' => '', 'users' => ['carol']],
        ]);
        $this->accounts = [
            'alice' => ['uid' => 'alice', 'groups' => ['nethvoice3-trunks', 'nethvoice3-phones', 'sales']],
            'bob' => ['uid' => 'Bob', 'groups' => ['domain admins']],
            'carol' => ['uid' => 'carol', 'groups' => ['nethvoice-admins', 'sales']],
            'erin' => ['uid' => 'erin', 'groups' => ['NethVoice3-Admins']],
        ];
    }

    public function local(string $username, string $password, string $sections): void {
        $this->db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute([$username, sha1($password), $sections]);
    }

    public function admins(): DomainAdmins {
        $send = function (string $url, array $payload, string $token) {
            $handler = substr($url, strrpos($url, '/') + 1);
            $this->calls[] = [$handler, $payload];
            return $this->responses[$handler] ?? reply(200, ['status' => 'success', 'message' => 'ok']);
        };
        $sendAll = function (array $urls, string $token) use ($send) {
            $this->batches[] = array_keys($urls);
            return array_map(fn($url) => $send($url, [], $token), $urls);
        };
        $client = new UsersAdminClient($this->url, fn() => $this->token, $send, null, $this->parallel ? $sendAll : null);
        $portal = $this->url === '' ? null : function (string $handler, array $payload, string $token) {
            $this->portalCalls[] = [$handler, $payload, $token];
            if ($this->portalFailure !== null) {
                return $this->portalFailure;
            }
            if ($handler === 'login') {
                $account = $this->accounts[strtolower($payload['username'])] ?? null;
                if ($account === null || $payload['password'] !== PASSWORD) {
                    return ['status' => 401, 'data' => ['code' => 401, 'message' => 'incorrect Username or Password']];
                }
                return ['status' => 200, 'data' => ['code' => 200, 'token' => 'user-token-' . $account['uid'], 'claims' => ['uid' => $account['uid'], 'groups' => $account['groups'], 'scope' => ['change-password']]]];
            }
            return $this->portalResponses[$handler] ?? ['status' => 200, 'data' => $this->expiration];
        };
        return new DomainAdmins(
            $this->db, SECRET, $client, $portal, $this->prefix, DOMAIN, 'voice.example.org',
            $this->directory . '/domain-admins.lock', $this->directory . '/signin-failures.json',
            fn() => $this->now,
            function () { $this->randoms++; return str_repeat(dechex($this->randoms % 16), 40); },
            $this->external,
            $this->twoFactor
        );
    }

    public function row(string $username): ?array {
        $stmt = $this->db->prepare('SELECT username, password_sha1, sections FROM ampusers WHERE username = ?');
        $stmt->execute([$username]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row === false ? null : $row;
    }

    public function managed(): array {
        return $this->db->query('SELECT username, domain FROM rest_domain_admins ORDER BY username')->fetchAll(PDO::FETCH_KEY_PAIR);
    }

    public function writes(): array {
        return array_values(array_filter($this->calls, fn($call) => !in_array($call[0], ['list-users', 'list-groups'], true)));
    }

    public function cleanup(): void {
        foreach (glob($this->directory . '/*') as $file) { unlink($file); }
        rmdir($this->directory);
    }
}

class FakeDirectory implements DomainAdminsDirectory {
    public array $reads = [];
    public bool $down = false;

    public function __construct(public array $accounts, public array $groups, public array $users) {}

    public function authenticate(string $username, string $password): array|false|null {
        if ($this->down) {
            return null;
        }
        $account = $this->accounts[strtolower($username)] ?? null;
        return $account === null || $password !== PASSWORD ? false : $account;
    }

    public function read(array $groupNames): ?array {
        $this->reads[] = $groupNames;
        if ($this->down) {
            return null;
        }
        $wanted = array_flip(array_map('strtolower', $groupNames));
        return ['groups' => array_values(array_filter($this->groups, fn($group) => isset($wanted[strtolower($group['group'])]))), 'users' => $this->users];
    }
}

function sambaDirectory(): FakeDirectory {
    return new FakeDirectory(
        [
            'administrator' => ['uid' => 'Administrator', 'groups' => ['Domain Admins', 'Domain Users']],
            'mario.rossi' => ['uid' => 'mario.rossi', 'groups' => ['NethVoice3-Users', 'Domain Users']],
            'anna' => ['uid' => 'anna', 'groups' => ['nethvoice3-admins']],
            'guido' => ['uid' => 'guido', 'groups' => ['Domain Users']],
        ],
        [
            ['group' => 'Domain Admins', 'users' => ['Administrator']],
            ['group' => 'NethVoice3-Users', 'users' => ['mario.rossi']],
            ['group' => 'nethvoice3-admins', 'users' => ['anna']],
            ['group' => 'Domain Users', 'users' => ['Administrator', 'mario.rossi', 'anna', 'guido']],
        ],
        [
            ['user' => 'Administrator', 'display_name' => null, 'locked' => false],
            ['user' => 'mario.rossi', 'display_name' => 'Mario Rossi', 'locked' => false],
            ['user' => 'anna', 'display_name' => 'Anna Neri', 'locked' => null],
        ]
    );
}

function signIn(Fixture $f, string $username, string $password, string $address = '192.0.2.10'): array {
    return $f->admins()->signIn(['username' => $username, 'password' => $password], $address);
}

$tests = [];

$tests['the sections of the group names are the sections of the permissions'] = function () {
    check(USERS_ADMIN_SECTIONS === NETHVOICE_SECTIONS, 'the section lists differ');
    foreach (['nethvoice', 'nethvoice3', 'nethvoice-sales', 'nethvoice1a'] as $prefix) {
        check(preg_match(USERS_ADMIN_GROUP_PREFIX_PATTERN, $prefix) === 1, "$prefix must be a valid prefix");
        foreach (usersAdminOwnGroups($prefix) as $group) {
            check(preg_match(USERS_ADMIN_NETHVOICE_GROUP_PATTERN, $group) === 1, "$group must be recognized as a NethVoice group");
        }
    }
    foreach (['', 'NethVoice', 'voice3', 'nethvoice-', 'nethvoice3_x', 'nethvoice-' . str_repeat('a', 30)] as $prefix) {
        check(preg_match(USERS_ADMIN_GROUP_PREFIX_PATTERN, $prefix) !== 1, "$prefix must be refused");
    }
};

$tests['local accounts never sign in to the new UI and get the answer of a wrong password'] = function () {
    $f = new Fixture();
    $wrong = [401, ['code' => 'invalid_credentials', 'message' => 'Invalid username or password'], []];
    foreach ([['admin', 'Admin-Password-1'], ['ADMIN', 'Admin-Password-1'], ['admin', 'wrong'], ['qa_trunks', 'Trunks-Password-1'], ['qa_trunks', 'wrong'], ['fpbxonly', 'Fpbx-Password-1'], ['support-abc123', 'Support-Password-1'], ['support-other', PASSWORD]] as [$user, $password]) {
        check(signIn($f, $user, $password) === $wrong, "$user must get the answer of a wrong password");
    }
    check($f->portalCalls === [] && $f->calls === [], 'local and reserved names must never reach the user domain');
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT * 2; $i++) {
        check(signIn($f, 'admin', 'Admin-Password-1') === $wrong, 'admin must never be throttled into another answer');
    }
    check((new SignInThrottle($f->directory . '/signin-failures.json', fn() => $f->now))->retryAfter('192.0.2.10', 'admin') === null, 'the refused sign-ins of admin must not throttle the login of the previous wizard');
    $f->cleanup();
};

$tests['a domain administrator signs in with the sections of the groups'] = function () {
    $f = new Fixture();
    $result = signIn($f, 'ALICE', PASSWORD);
    $hash = str_repeat('1', 40);
    check($result === [200, ['user' => 'alice', 'secretkey' => sha1('alice' . $hash . SECRET), 'permissions' => ['trunks', 'phones'], 'source' => 'domain'], []], 'unexpected answer: ' . json_encode($result));
    check($f->row('alice') === ['username' => 'alice', 'password_sha1' => $hash, 'sections' => 'nethvoice:trunks;nethvoice:phones'], 'unexpected row: ' . json_encode($f->row('alice')));
    check(nethvoicePermissionsFor($f->row('alice')) === ['trunks', 'phones'], 'the row must give the same permissions to the authenticator');
    check($f->managed() === ['alice' => DOMAIN], 'the row must be marked as managed');
    check(array_column($f->portalCalls, 0) === ['login', 'get-password-expiration'] && $f->portalCalls[0][2] === '' && $f->portalCalls[1][2] === 'user-token-alice', 'unexpected portal calls');
    check(!str_contains(json_encode($result), SECRET), 'the shared secret must never be returned');

    $f->accounts['alice']['groups'] = ['nethvoice3-routes'];
    $again = signIn($f, 'alice', PASSWORD);
    check($again[1]['secretkey'] === $result[1]['secretkey'] && $f->randoms === 1, 'a second sign-in must reuse the credential');
    check($again[1]['permissions'] === ['routes'] && $f->row('alice')['sections'] === 'nethvoice:routes', 'a second sign-in must refresh the sections');

    $answer = signIn($f, 'bob', PASSWORD);
    check($answer[1]['user'] === 'Bob' && $answer[1]['permissions'] === ['superadmin'], 'a domain administrator must be a superadmin: ' . json_encode($answer));
    check($f->row('Bob')['sections'] === 'nethvoice:superadmin', "a domain administrator must never get the FreePBX '*' section");
    $answer = signIn($f, 'erin', PASSWORD);
    check($answer[1]['user'] === 'erin' && $answer[1]['permissions'] === NETHVOICE_SECTIONS, 'a member of <prefix>-admins must get every section and not superadmin: ' . json_encode($answer));
    check($f->row('erin')['sections'] === domainAdminsSections(NETHVOICE_SECTIONS) && !in_array('superadmin', nethvoicePermissionsFor($f->row('erin')), true), 'full access must be stored as every section');
    $f->cleanup();
};

$tests['an account without permissions gets the answer of a wrong password'] = function () {
    $f = new Fixture();
    $wrong = signIn($f, 'alice', 'wrong');
    check($wrong === [401, ['code' => 'invalid_credentials', 'message' => 'Invalid username or password'], []], 'unexpected answer: ' . json_encode($wrong));
    $f->portalCalls = [];
    check(signIn($f, 'carol', PASSWORD) === $wrong, 'a member of another instance only must get the wrong password answer');
    check(array_column($f->portalCalls, 0) === ['login'], 'the password expiration must not be read without permissions');
    $f->accounts['carol']['groups'] = [];
    check(signIn($f, 'carol', PASSWORD) === $wrong, 'an account without groups must get the wrong password answer');
    check($f->managed() === [] && $f->row('carol') === null, 'no row may be written');
    $f->cleanup();
};

$tests['an expired password, a conflict and an unreachable domain are told apart'] = function () {
    foreach ([['expired' => true], ['must_change' => true]] as $expiration) {
        $f = new Fixture();
        $f->expiration = $expiration + ['status' => 'success'];
        check(signIn($f, 'alice', PASSWORD)[1]['code'] === 'password_expired' && $f->managed() === [], 'an expired password must be refused: ' . json_encode($expiration));
        $f->cleanup();
    }
    $f = new Fixture();
    $f->accounts['qa_alias'] = ['uid' => 'qa_trunks', 'groups' => ['nethvoice3-admins']];
    $f->accounts['administrator2'] = ['uid' => 'admin', 'groups' => ['domain admins']];
    foreach (['qa_alias', 'administrator2'] as $user) {
        check(signIn($f, $user, PASSWORD)[0] === 403 && signIn($f, $user, PASSWORD)[1]['code'] === 'account_conflict', "$user must be a conflict");
    }
    check($f->row('qa_trunks')['sections'] === 'nethvoice:trunks' && $f->row('admin')['sections'] === '*' && $f->managed() === [], 'a local row must stay as it is');
    foreach ([['status' => 0, 'data' => null], ['status' => 502, 'data' => null], ['status' => 200, 'data' => ['token' => 'x']]] as $failure) {
        $f->portalFailure = $failure;
        check(signIn($f, 'alice', PASSWORD, '192.0.2.99')[1]['code'] === 'domain_unavailable', 'an unreachable domain must be told: ' . json_encode($failure));
    }
    $f->portalFailure = null;
    check(signIn($f, 'alice', PASSWORD, '192.0.2.99')[0] === 200, 'an unreachable domain must not count as a failure');
    $f->cleanup();
};

$tests['the domain is not asked without a prefix or a users-admin service'] = function () {
    foreach (['prefix' => null, 'url' => ''] as $property => $value) {
        $f = new Fixture();
        $f->$property = $value;
        check(signIn($f, 'alice', PASSWORD)[0] === 401 && $f->portalCalls === [], "no $property must disable the domain sign-in");
        check(signIn($f, 'admin', 'Admin-Password-1')[0] === 401, "no $property must not open the local sign-in");
        $f->cleanup();
    }
};

$tests['repeated failures are throttled'] = function () {
    $f = new Fixture();
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        check(signIn($f, 'alice', 'wrong')[0] === 401, 'a wrong password must be refused');
    }
    $f->now += 10;
    $throttled = signIn($f, 'Alice', PASSWORD);
    check($throttled[0] === 429 && $throttled[1]['code'] === 'too_many_attempts' && $throttled[2] === ['Retry-After' => '290'], 'unexpected answer: ' . json_encode($throttled));
    check(signIn($f, 'bob', PASSWORD)[0] === 200, 'other usernames must not be throttled');
    check(signIn($f, 'alice', PASSWORD, '192.0.2.11')[0] === 200, 'another address must not be throttled');
    $f->now += DOMAIN_ADMINS_FAILURE_WINDOW;
    check(signIn($f, 'alice', PASSWORD)[0] === 200, 'the throttle must end after the window');
    check(signIn($f, 'alice', 'wrong')[0] === 401 && signIn($f, 'alice', PASSWORD)[0] === 200, 'a success must reset the failures of the address');
    $f->cleanup();
};

$tests['usernames outside the valid pattern are refused before the throttle and the lookup'] = function () {
    $f = new Fixture();
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        signIn($f, 'alice', 'wrong');
    }
    $f->portalCalls = [];
    foreach (['alice  ', ' alice', "alice\t", 'àlice', 'älice', "alice\0", 'al ice'] as $username) {
        $answer = signIn($f, $username, PASSWORD);
        check($answer[0] === 400 && $answer[1]['code'] === 'invalid_request', json_encode($username) . ' must be refused, got ' . json_encode($answer));
    }
    check(signIn($f, 'ALICE', PASSWORD)[0] === 429, 'another case of the same account must share its failures');
    check($f->portalCalls === [], 'refused usernames must not reach the domain');
    $f->cleanup();
};

$tests['failures are counted on the account found, whatever the spelling'] = function () {
    $f = new Fixture();
    if (method_exists($f->db, 'sqliteCreateCollation')) {
        $f->db->sqliteCreateCollation('PADCI', fn($a, $b) => strcmp(strtolower(rtrim($a)), strtolower(rtrim($b))));
        $f->db->exec('CREATE TABLE padded (username TEXT NOT NULL COLLATE PADCI PRIMARY KEY)');
        $f->db->exec("INSERT INTO padded VALUES ('Admin')");
        $f->db->exec('ALTER TABLE ampusers RENAME TO ampusers_nocase');
        $f->db->exec('CREATE TABLE ampusers (username TEXT NOT NULL COLLATE PADCI PRIMARY KEY, password_sha1 TEXT NOT NULL, sections BLOB NOT NULL)');
        $f->db->exec('INSERT INTO ampusers SELECT username, password_sha1, sections FROM ampusers_nocase');
        check(domainAdminsAccountKey($f->db, 'admin  ') === 'admin' && domainAdminsAccountKey($f->db, 'ADMIN') === 'admin', 'a padded or differently cased name must give the stored account');
    }
    check(domainAdminsAccountKey($f->db, 'Nobody') === 'nobody', 'an unknown name must give its lowercase spelling');
    $f->cleanup();
};

$tests['failures from one address are limited across usernames'] = function () {
    $f = new Fixture();
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ADDRESS; $i++) {
        check(signIn($f, 'sprayed' . $i, 'Common-Password-1', '198.51.100.7')[0] === 401, 'a wrong password must be refused');
    }
    $throttled = signIn($f, 'bob', PASSWORD, '198.51.100.7');
    check($throttled[0] === 429 && $throttled[2] === ['Retry-After' => '300'], 'too many failures from one address must throttle every username: ' . json_encode($throttled));
    check(signIn($f, 'bob', PASSWORD, '198.51.100.8')[0] === 200, 'another address must not be throttled');
    $f->now += DOMAIN_ADMINS_FAILURE_WINDOW;
    check(signIn($f, 'bob', PASSWORD, '198.51.100.7')[0] === 200, 'the address throttle must end after the window');
    $f->cleanup();
};

$tests['failures from many addresses do not lock an account out'] = function () {
    $f = new Fixture();
    for ($i = 0; $i < 50; $i++) {
        signIn($f, 'alice', 'wrong', '198.51.100.' . $i);
    }
    check(signIn($f, 'alice', PASSWORD, '203.0.113.1')[0] === 200, 'failures from other addresses must not lock alice out');
    $stored = (string) file_get_contents($f->directory . '/signin-failures.json');
    check(!str_contains($stored, 'alice') && !str_contains($stored, '198.51.100'), 'the failure file must not hold usernames or addresses');
    $f->cleanup();
};

$tests['a full failure table drops the oldest entries instead of new failures'] = function () {
    $f = new Fixture();
    $old = [];
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_TRACKED; $i++) {
        $old['x' . $i] = [1, $f->now - 100 + intdiv($i, 1000)];
    }
    file_put_contents($f->directory . '/signin-failures.json', json_encode($old));
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        signIn($f, 'alice', 'wrong');
    }
    check(signIn($f, 'alice', PASSWORD)[0] === 429, 'new failures must be counted when the table is full');
    $stored = json_decode((string) file_get_contents($f->directory . '/signin-failures.json'), true);
    check(count($stored) === DOMAIN_ADMINS_FAILURES_TRACKED && !isset($stored['x0']) && isset($stored['x' . (DOMAIN_ADMINS_FAILURES_TRACKED - 1)]), 'the oldest entries must be dropped first: ' . count($stored));
    $f->cleanup();
};

$tests['sign-in is refused when the failures cannot be recorded'] = function () {
    $f = new Fixture();
    mkdir($f->directory . '/signin-failures.json');
    check(signIn($f, 'admin', 'Admin-Password-1') === domainAdminsSignInError(503, 'throttle_unavailable'), 'sign-in must fail closed without the failure file');
    rmdir($f->directory . '/signin-failures.json');
    check(signIn($f, 'alice', PASSWORD)[0] === 200, 'sign-in must work again with the failure file');
    $f->cleanup();
};

$tests['only the proxy on the node can set the client address'] = function () {
    check(domainAdminsTrustedAddress('127.0.0.1', '198.51.100.7') === '198.51.100.7', 'the address from the local proxy was ignored');
    check(domainAdminsTrustedAddress('::1', ' 2001:db8::7 ') === '2001:db8::7', 'the IPv6 address from the local proxy was ignored');
    check(domainAdminsTrustedAddress('203.0.113.9', '198.51.100.7') === '203.0.113.9', 'a remote client chose its own address');
    check(domainAdminsTrustedAddress('127.0.0.1', 'not-an-address') === '127.0.0.1', 'an invalid forwarded address was used');
};

$tests['invalid sign-in requests are refused before any check'] = function () {
    $f = new Fixture();
    foreach ([null, [], ['username' => 'alice'], ['username' => '', 'password' => 'x'], ['username' => 'alice', 'password' => 5], ['username' => 'alice', 'password' => 'x', 'extra' => 1], ['username' => str_repeat('a', 257), 'password' => 'x']] as $body) {
        check($f->admins()->signIn($body, '192.0.2.10')[1]['code'] === 'invalid_request', 'accepted: ' . json_encode($body));
    }
    check($f->portalCalls === [], 'invalid requests must not reach the domain');
    $f->cleanup();
};

$tests['Admin control lists the domain accounts and apart the local administrators of earlier builds'] = function () {
    $f = new Fixture();
    $f->local('qa_boss', 'Boss-Password-1', 'nethvoice:superadmin');
    $f->local('mario', 'Mario-Password-1', '*');
    $f->local('qa_mixed', 'Mixed-Password-1', 'nethvoice:users;cdr');
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol', 'dave', 'administrator', 'erin', 'admin']);
    $f->responses['list-groups'] = groups([
        ['group' => 'domain admins', 'description' => '', 'users' => ['Bob', 'administrator']],
        ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice', 'dave']],
        ['group' => 'nethvoice3-phones', 'description' => '', 'users' => ['alice']],
        ['group' => 'nethvoice3-admins', 'description' => '', 'users' => ['erin']],
        ['group' => 'nethvoice-admins', 'description' => '', 'users' => ['carol']],
        ['group' => 'sales', 'description' => '', 'users' => ['carol']],
    ]);
    signIn($f, 'alice', PASSWORD);
    [$status, $data] = $f->admins()->overview('Bob');
    check($status === 200 && $data['prefix'] === 'nethvoice3' && $data['manageable'] === true && $data['reason'] === null, 'unexpected status: ' . json_encode($data));
    check($data['groups'] === ['full_access' => 'nethvoice3-admins', 'dashboard' => 'nethvoice3-dashboard', 'users' => 'nethvoice3-users', 'trunks' => 'nethvoice3-trunks', 'routes' => 'nethvoice3-routes', 'phones' => 'nethvoice3-phones', 'agents' => 'nethvoice3-voiceagents', 'integrations' => 'nethvoice3-integrations', 'read_only' => 'nethvoice3-readonly'], 'unexpected groups');
    $admins = array_column($data['admins'], null, 'username');
    check(array_keys($admins) === ['administrator', 'alice', 'Bob', 'dave', 'erin'], 'local accounts must never be listed as administrators: ' . json_encode(array_keys($admins)));
    check($admins['Bob']['source'] === 'domain_admin' && $admins['Bob']['permissions'] === ['superadmin'] && $admins['Bob']['reason'] === 'own_account' && !$admins['Bob']['editable'], 'unexpected own entry');
    check($admins['administrator']['source'] === 'domain_admin' && $admins['administrator']['reason'] === 'domain_admin' && !$admins['administrator']['editable'] && !$admins['administrator']['removable'], 'a domain administrator must be read-only');
    check($admins['erin'] === ['username' => 'erin', 'display_name' => 'Erin', 'source' => 'domain', 'permissions' => ['full_access'], 'read_only' => false, 'groups' => ['nethvoice3-admins'], 'locked' => false, 'editable' => true, 'removable' => true, 'reason' => null], 'a member of <prefix>-admins must have full access: ' . json_encode($admins['erin']));
    check($admins['alice'] === ['username' => 'alice', 'display_name' => 'Alice', 'source' => 'domain', 'permissions' => ['trunks', 'phones'], 'read_only' => false, 'groups' => ['nethvoice3-trunks', 'nethvoice3-phones'], 'locked' => false, 'editable' => true, 'removable' => true, 'reason' => null], 'unexpected domain administrator alice: ' . json_encode($admins['alice']));
    check(!isset($admins['carol']), 'the administrators of another instance must not be listed');
    check($data['local_admins'] === [['username' => 'qa_boss', 'permissions' => ['full_access'], 'read_only' => false], ['username' => 'qa_trunks', 'permissions' => ['trunks'], 'read_only' => false]], 'only the local administrators created by the new UI must be listed apart: ' . json_encode($data['local_admins']));
    check($f->admins()->overview('alice')[1]['admins'][1]['reason'] === 'own_account', 'the caller must not edit the own entry');

    $byPermission = array_column($data['domain_groups'], null, 'permission');
    check(array_keys($byPermission) === ['superadmin', 'full_access', 'dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations', 'read_only'], 'unexpected domain groups: ' . json_encode(array_keys($byPermission)));
    check($byPermission['superadmin'] === ['permission' => 'superadmin', 'group' => 'domain admins', 'exists' => true, 'members' => ['Bob', 'administrator']], 'unexpected domain admins group: ' . json_encode($byPermission['superadmin']));
    check($byPermission['trunks'] === ['permission' => 'trunks', 'group' => 'nethvoice3-trunks', 'exists' => true, 'members' => ['alice', 'dave']], 'unexpected trunks group');
    check($byPermission['users'] === ['permission' => 'users', 'group' => 'nethvoice3-users', 'exists' => false, 'members' => []], 'a missing group must be told: ' . json_encode($byPermission['users']));

    $f->responses['list-groups'] = reply(500, ['code' => 500]);
    [, $data] = $f->admins()->overview('Bob');
    check($data['manageable'] === false && $data['reason'] === 'unavailable', 'an unreachable domain must be unavailable');
    $alice = array_column($data['admins'], null, 'username')['alice'];
    check($alice['source'] === 'domain' && $alice['permissions'] === ['trunks', 'phones'] && $alice['reason'] === 'domain_not_manageable' && !$alice['removable'], 'known domain rows must be read-only: ' . json_encode($alice));
    check($data['domain_groups'][1] === ['permission' => 'full_access', 'group' => 'nethvoice3-admins', 'exists' => null, 'members' => null], 'unreadable groups must be unknown');
    $f->url = '';
    check($f->admins()->overview('Bob')[1]['reason'] === 'external', 'no users-admin must mean external');
    $f->cleanup();
};

$tests['Admin control reads the groups and the users of the domain with one parallel request'] = function () {
    $f = new Fixture();
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol', 'dave', 'administrator', 'erin', ['user' => 'gina', 'locked' => true]]);
    $f->responses['list-groups'] = groups([
        ['group' => 'domain admins', 'description' => '', 'users' => ['Bob', 'administrator']],
        ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice', 'dave', 'gina']],
        ['group' => 'nethvoice3-admins', 'description' => '', 'users' => ['erin']],
    ]);
    $sequential = $f->admins()->overview('Bob');
    $f->calls = [];
    $f->parallel = true;
    $parallel = $f->admins()->overview('Bob');
    check($sequential[0] === 200 && $sequential[1]['manageable'] === true && $parallel === $sequential, 'the parallel overview must match the sequential one: ' . json_encode($parallel));
    check($f->batches === [['list-groups', 'list-users']] && array_column($f->calls, 0) === ['list-groups', 'list-users'], 'unexpected requests: ' . json_encode([$f->batches, $f->calls]));

    foreach (['list-groups', 'list-users'] as $failing) {
        $saved = $f->responses[$failing];
        $f->responses[$failing] = reply(500, ['code' => 500]);
        $f->parallel = false;
        $sequential = $f->admins()->overview('Bob');
        $f->parallel = true;
        $parallel = $f->admins()->overview('Bob');
        check($parallel[1]['reason'] === 'unavailable' && $parallel === $sequential, "a failing $failing must make the overview unavailable as before: " . json_encode($parallel));
        $f->responses[$failing] = $saved;
    }
    $f->cleanup();
};

$tests['The group of the removed settings section gives no access'] = function () {
    $f = new Fixture();
    check($f->admins()->accessOf(['nethvoice3-settings']) === [], 'the settings group must give nothing');
    check($f->admins()->accessOf(['nethvoice3-settings', 'nethvoice3-trunks']) === ['trunks'], 'the settings group must be ignored next to a section');
    check(!in_array('nethvoice3-settings', $f->admins()->groupNames(), true), 'the settings group must not be offered');
    $f->cleanup();
};

$tests['Admin control sets exactly the groups of the permissions'] = function () {
    $f = new Fixture();
    signIn($f, 'alice', PASSWORD);
    $f->calls = [];
    $result = $f->admins()->setPermissions('ALICE', ['permissions' => ['full_access']], 'admin');
    check($result === [200, ['username' => 'alice', 'display_name' => 'Alice', 'source' => 'domain', 'permissions' => ['full_access'], 'read_only' => false, 'groups' => ['nethvoice3-admins'], 'locked' => false, 'editable' => true, 'removable' => true, 'reason' => null]], 'unexpected answer: ' . json_encode($result));
    check($f->writes() === [
        ['add-group', ['group' => 'nethvoice3-admins', 'description' => 'NethVoice voice.example.org: full access', 'users' => ['alice']]],
        ['alter-group', ['group' => 'nethvoice3-trunks', 'users' => ['dave']]],
        ['alter-group', ['group' => 'nethvoice3-phones', 'users' => []]],
    ], 'unexpected writes: ' . json_encode($f->writes()));
    check($f->row('alice')['sections'] === domainAdminsSections(NETHVOICE_SECTIONS), 'a signed-in administrator must get every section, not superadmin, at once');

    $f->calls = [];
    check($f->admins()->setPermissions('dave', ['permissions' => ['integrations', 'users', 'trunks']], 'admin')[1]['permissions'] === ['users', 'trunks', 'integrations'], 'the sections must be in the canonical order');
    check($f->writes() === [
        ['add-group', ['group' => 'nethvoice3-users', 'description' => 'NethVoice voice.example.org: Users section', 'users' => ['dave']]],
        ['add-group', ['group' => 'nethvoice3-integrations', 'description' => 'NethVoice voice.example.org: Integrations section', 'users' => ['dave']]],
    ], 'only the missing groups must be written: ' . json_encode($f->writes()));
    check($f->row('dave') === null, 'no row is created before the sign-in');
    foreach ($f->writes() as [, $payload]) {
        check(str_starts_with($payload['group'], 'nethvoice3-'), 'a group of another owner was written: ' . $payload['group']);
    }

    $f->calls = [];
    check($f->admins()->setPermissions('carol', ['permissions' => ['phones']], 'admin')[0] === 200, 'an administrator of another instance can get permissions here');
    check($f->writes() === [['alter-group', ['group' => 'nethvoice3-phones', 'users' => ['alice', 'carol']]]], 'only the own group may change: ' . json_encode($f->writes()));
    $f->cleanup();
};

$tests['Admin control grants the voice agents section with its own group'] = function () {
    $f = new Fixture();
    check($f->admins()->accessOf(['nethvoice3-voiceagents']) === ['agents'], 'the voice agents group must grant the section');
    check($f->admins()->accessOf(['nethvoice3-voiceagents', 'nethvoice3-readonly']) === ['agents', 'read_only'], 'the voice agents group must follow the readonly group');
    check($f->admins()->permissionsOf(['nethvoice3-admins']) === NETHVOICE_SECTIONS && in_array('agents', NETHVOICE_SECTIONS, true), 'full access must include the voice agents section');
    check(domainAdminsSections(['full_access', 'read_only']) === 'nethvoice:dashboard:read;nethvoice:users:read;nethvoice:trunks:read;nethvoice:routes:read;nethvoice:phones:read;nethvoice:agents:read;nethvoice:integrations:read', 'read-only full access must read the voice agents');
    signIn($f, 'alice', PASSWORD);
    $f->calls = [];
    [$status, $data] = $f->admins()->setPermissions('dave', ['permissions' => ['integrations', 'agents'], 'read_only' => true], 'admin');
    check($status === 200 && $data['permissions'] === ['agents', 'integrations'] && $data['read_only'] === true, 'unexpected answer: ' . json_encode($data));
    check($f->writes() === [
        ['alter-group', ['group' => 'nethvoice3-trunks', 'users' => ['alice']]],
        ['add-group', ['group' => 'nethvoice3-voiceagents', 'description' => 'NethVoice voice.example.org: Voice agents section', 'users' => ['dave']]],
        ['add-group', ['group' => 'nethvoice3-integrations', 'description' => 'NethVoice voice.example.org: Integrations section', 'users' => ['dave']]],
        ['add-group', ['group' => 'nethvoice3-readonly', 'description' => 'NethVoice voice.example.org: read-only access', 'users' => ['dave']]],
    ], 'unexpected writes: ' . json_encode($f->writes()));
    $f->cleanup();
};

$tests['Admin control refuses invalid requests and protected accounts without writing'] = function () {
    $f = new Fixture();
    foreach ([null, [], ['permissions' => []], ['permissions' => ['superadmin']], ['permissions' => ['full_access', 'users']], ['permissions' => ['bogus']], ['permissions' => ['settings']], ['permissions' => ['users', 'users']], ['permissions' => ['users'], 'extra' => 1], ['permissions' => 'users'], ['permissions' => ['a' => 'users']], ['permissions' => ['lookup']]] as $body) {
        check($f->admins()->setPermissions('alice', $body, 'admin') === domainAdminsError(400, 'invalid_request'), 'accepted: ' . json_encode($body));
    }
    $cases = [
        ['alice', 'Alice', 'own_account'],
        ['admin', 'qa_trunks', 'protected_account'],
        ['support-x1', 'admin', 'protected_account'],
        ['Administrator', 'admin', 'protected_account'],
        ['qa_trunks', 'admin', 'local_account'],
        ['bob', 'admin', 'domain_admin'],
        ['zoe', 'admin', 'user_not_found'],
        ['bad name', 'admin', 'invalid_request'],
    ];
    foreach ($cases as [$target, $caller, $code]) {
        check($f->admins()->setPermissions($target, ['permissions' => ['users']], $caller)[1]['code'] === $code, "$target by $caller must be $code");
    }
    $f->token = '';
    check($f->admins()->setPermissions('alice', ['permissions' => ['users']], 'admin')[1]['code'] === 'domain_unavailable', 'no token must be unavailable');
    $f->token = 'invented-token';
    $f->prefix = null;
    check($f->admins()->setPermissions('alice', ['permissions' => ['users']], 'admin')[1]['code'] === 'domain_unavailable', 'no prefix must be unavailable');
    $f->prefix = 'nethvoice3';
    $f->url = '';
    check($f->admins()->setPermissions('alice', ['permissions' => ['users']], 'admin') === domainAdminsError(409, 'domain_not_manageable'), 'an external domain must not be managed');
    $f->url = 'https://users-admin.example.org/api';
    $f->responses['add-group'] = reply(500, ['code' => 500]);
    check($f->admins()->setPermissions('alice', ['permissions' => ['users']], 'admin')[1]['code'] === 'provider_error', 'a failed write must be a provider error');
    check(array_column($f->writes(), 0) === ['add-group'], 'only the failed write may run: ' . json_encode($f->writes()));
    $f->cleanup();
};

$tests['Admin control removes the permissions and signs the administrator out'] = function () {
    $f = new Fixture();
    signIn($f, 'alice', PASSWORD);
    $f->db->exec("INSERT INTO rest_admin_avatars (username, mime, image, updated_at) VALUES ('alice', 'image/png', 'x', '2026-12-01 10:00:00')");
    $f->calls = [];
    check($f->admins()->remove('alice', 'admin') === [204, null], 'the removal must succeed');
    check((int) $f->db->query("SELECT COUNT(*) FROM rest_admin_avatars WHERE username = 'alice'")->fetchColumn() === 0, 'the picture must go with the administrator');
    check($f->writes() === [['alter-group', ['group' => 'nethvoice3-trunks', 'users' => ['dave']]], ['alter-group', ['group' => 'nethvoice3-phones', 'users' => []]]], 'unexpected writes: ' . json_encode($f->writes()));
    check($f->row('alice') === null && $f->managed() === [], 'the administrator must be signed out at once');

    $f->calls = [];
    check($f->admins()->remove('qa_trunks', 'admin') === [204, null] && $f->row('qa_trunks') === null && $f->calls === [], 'a local administrator must be deleted locally');
    $f->local('mario', 'Mario-Password-1', '*');
    $f->local('qa_mixed', 'Mixed-Password-1', 'nethvoice:users;cdr');
    foreach ([['admin', 'qa_x', 'protected_account'], ['support-abc123', 'admin', 'protected_account'], ['fpbxonly', 'Bob', 'protected_account'], ['mario', 'Bob', 'protected_account'], ['qa_mixed', 'Bob', 'protected_account'], ['bob', 'admin', 'domain_admin'], ['carol', 'admin', 'user_not_found'], ['admin', 'admin', 'own_account']] as [$target, $caller, $code]) {
        check($f->admins()->remove($target, $caller)[1]['code'] === $code, "$target by $caller must be $code");
    }
    check($f->row('admin') !== null && $f->row('support-abc123') !== null && $f->row('fpbxonly') !== null && $f->row('mario') !== null && $f->row('qa_mixed') !== null && $f->writes() === [], 'nothing else may change');
    $f->cleanup();
};

function newAdmin(array $overrides = []): array {
    return array_merge(['username' => 'zoe', 'display_name' => 'Zoe Hart', 'password' => PASSWORD, 'permissions' => ['users', 'trunks']], $overrides);
}

$tests['Admin control creates an account without an extension and grants its permissions'] = function () {
    $f = new Fixture();
    $result = $f->admins()->create(newAdmin(['mail' => 'zoe@example.org', 'permissions' => ['trunks', 'users']]), 'admin');
    check($result === [201, ['username' => 'zoe', 'display_name' => 'Zoe Hart', 'source' => 'domain', 'permissions' => ['users', 'trunks'], 'read_only' => false, 'groups' => ['nethvoice3-users', 'nethvoice3-trunks'], 'locked' => false, 'editable' => true, 'removable' => true, 'reason' => null]], 'unexpected answer: ' . json_encode($result));
    check($f->writes() === [
        ['add-user', ['user' => 'zoe', 'display_name' => 'Zoe Hart', 'password' => PASSWORD, 'locked' => false, 'groups' => [], 'mail' => 'zoe@example.org']],
        ['add-group', ['group' => 'nethvoice3-users', 'description' => 'NethVoice voice.example.org: Users section', 'users' => ['zoe']]],
        ['alter-group', ['group' => 'nethvoice3-trunks', 'users' => ['alice', 'dave', 'zoe']]],
    ], 'unexpected writes: ' . json_encode($f->writes()));
    check($f->row('zoe') === null && $f->managed() === [], 'no row is created before the sign-in');

    $f->calls = [];
    $result = $f->admins()->create(newAdmin(['username' => 'yuri', 'display_name' => '  Yuri Lane ', 'mail' => '', 'permissions' => ['full_access']]), 'admin');
    check($result[0] === 201 && $result[1]['display_name'] === 'Yuri Lane' && $result[1]['groups'] === ['nethvoice3-admins'], 'unexpected answer: ' . json_encode($result));
    check($f->writes()[0] === ['add-user', ['user' => 'yuri', 'display_name' => 'Yuri Lane', 'password' => PASSWORD, 'locked' => false, 'groups' => []]], 'an empty email must not be sent: ' . json_encode($f->writes()[0]));
    $f->cleanup();
};

$tests['Admin control makes a new account a member of this NethVoice'] = function () {
    $f = new Fixture();
    $_ENV['NETHVOICE_ADMIN_GROUP_PREFIX'] = 'nethvoice3';
    try {
        $f->responses['list-groups'] = groups([
            ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice']],
            ['group' => 'nethvoice3-members', 'description' => '', 'users' => ['alice']],
        ]);
        $result = $f->admins()->create(newAdmin(['permissions' => ['users']]), 'admin');
        check($result[0] === 201 && end($f->calls) === ['alter-group', ['group' => 'nethvoice3-members', 'users' => ['alice', 'zoe']]], 'the new account is not a member: ' . json_encode($f->calls));
    } finally {
        unset($_ENV['NETHVOICE_ADMIN_GROUP_PREFIX']);
        $f->cleanup();
    }
};

$tests['Admin control refuses to create invalid, taken or protected accounts without writing'] = function () {
    $f = new Fixture();
    $bodies = [
        null,
        [],
        ['username' => 'zoe', 'permissions' => ['users']],
        newAdmin(['extra' => 1]),
        newAdmin(['username' => 'Zoe']),
        newAdmin(['username' => '1zoe']),
        newAdmin(['username' => 'zoe hart']),
        newAdmin(['username' => str_repeat('z', 33)]),
        newAdmin(['display_name' => ' ']),
        newAdmin(['display_name' => str_repeat('z', 51)]),
        newAdmin(['display_name' => "Zoe\tHart"]),
        newAdmin(['password' => '']),
        newAdmin(['password' => str_repeat('x', 257)]),
        newAdmin(['mail' => 5]),
        newAdmin(['permissions' => []]),
        newAdmin(['permissions' => ['superadmin', 'users']]),
        newAdmin(['permissions' => ['superadmin']]),
        newAdmin(['permissions' => ['full_access', 'users']]),
    ];
    foreach ($bodies as $body) {
        check($f->admins()->create($body, 'admin') === domainAdminsError(400, 'invalid_request'), 'accepted: ' . json_encode($body));
    }
    check($f->admins()->create(newAdmin(['display_name' => str_repeat('è', 50)]), 'admin')[0] === 201, 'the length of the display name must count characters');
    $f->calls = [];
    $cases = [
        ['alice', 'admin', 409, 'username_taken'],
        ['bob', 'admin', 409, 'username_taken'],
        ['qa_trunks', 'admin', 409, 'local_account'],
        ['admin', 'qa_x', 403, 'protected_account'],
        ['administrator', 'admin', 403, 'protected_account'],
        ['support-team', 'admin', 403, 'protected_account'],
        ['helpdesk', 'helpdesk', 403, 'own_account'],
    ];
    foreach ($cases as [$username, $caller, $status, $code]) {
        $result = $f->admins()->create(newAdmin(['username' => $username]), $caller);
        check($result === domainAdminsError($status, $code), "$username by $caller must be $code: " . json_encode($result));
    }
    check($f->admins()->create(newAdmin(['mail' => 'zoe@']), 'admin') === domainAdminsError(422, 'invalid_mail'), 'an invalid email must be refused');
    check($f->writes() === [], 'nothing may be written: ' . json_encode($f->writes()));
    $f->token = '';
    check($f->admins()->create(newAdmin(), 'admin') === domainAdminsError(503, 'domain_unavailable'), 'no token must be unavailable');
    $f->token = 'invented-token';
    $f->url = '';
    check($f->admins()->create(newAdmin(), 'admin') === domainAdminsError(409, 'domain_not_manageable'), 'an external domain must not be changed');
    $f->url = 'https://users-admin.example.org/api';
    $f->responses['list-users'] = reply(500, ['code' => 500]);
    check($f->admins()->create(newAdmin(), 'admin') === domainAdminsError(502, 'provider_error'), 'an unreadable domain must be a provider error');
    check($f->writes() === [], 'nothing may be written: ' . json_encode($f->writes()));
    $f->cleanup();
};

$tests['Admin control tells why the user domain refused the new account'] = function () {
    $failure = fn(string $field, string $error) => reply(400, ['status' => 'failure', 'message' => 'validation_failed', 'error' => [['field' => $field, 'parameter' => $field, 'value' => '', 'error' => $error]]]);
    $cases = [
        [$failure('user', 'user_already_exists'), 409, 'username_taken'],
        [$failure('mail', 'format'), 422, 'invalid_mail'],
        [$failure('password', 'maxLength'), 422, 'password_rejected'],
        [reply(200, ['status' => 'failure', 'message' => 'error_password_complexity']), 422, 'password_rejected'],
        [reply(500, ['code' => 500]), 502, 'provider_error'],
        [reply(0, ''), 502, 'provider_error'],
    ];
    foreach ($cases as [$response, $status, $code]) {
        $f = new Fixture();
        $f->responses['add-user'] = $response;
        $result = $f->admins()->create(newAdmin(), 'admin');
        check($result === domainAdminsError($status, $code), "expected $code: " . json_encode($result));
        check(array_column($f->writes(), 0) === ['add-user'], 'no group may change after a refused account: ' . json_encode($f->writes()));
        $f->cleanup();
    }
};

$tests['Admin control deletes the new account when its permissions cannot be granted'] = function () {
    $f = new Fixture();
    $f->responses['add-group'] = reply(500, ['code' => 500]);
    check($f->admins()->create(newAdmin(), 'admin') === domainAdminsError(502, 'provider_error'), 'a failed grant must be a provider error');
    check($f->writes() === [
        ['add-user', ['user' => 'zoe', 'display_name' => 'Zoe Hart', 'password' => PASSWORD, 'locked' => false, 'groups' => []]],
        ['add-group', ['group' => 'nethvoice3-users', 'description' => 'NethVoice voice.example.org: Users section', 'users' => ['zoe']]],
        ['remove-user', ['user' => 'zoe']],
    ], 'the new account must be deleted: ' . json_encode($f->writes()));

    $f->calls = [];
    $f->responses['remove-user'] = reply(500, ['code' => 500]);
    check($f->admins()->create(newAdmin(), 'admin') === domainAdminsError(502, 'account_created'), 'an account left behind must be told');
    check(array_column($f->writes(), 0) === ['add-user', 'add-group', 'remove-user'], 'unexpected writes: ' . json_encode($f->writes()));
    $f->cleanup();
};

$tests['the re-read job revokes and updates the domain administrators'] = function () {
    $f = new Fixture();
    $f->accounts['dave'] = ['uid' => 'dave', 'groups' => ['nethvoice3-trunks']];
    $f->accounts['frank'] = ['uid' => 'frank', 'groups' => ['nethvoice3-users']];
    $f->accounts['gina'] = ['uid' => 'gina', 'groups' => ['nethvoice3-users']];
    foreach (['alice', 'bob', 'dave', 'frank', 'gina', 'carol'] as $user) {
        signIn($f, $user, PASSWORD);
    }
    $f->db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at) VALUES (?, ?, ?)')->execute(['olddomain', 'old.example.org', '2026-01-01 00:00:00']);
    $f->local('olddomain', 'x', 'nethvoice:users');
    $f->db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at) VALUES (?, ?, ?)')->execute(['orphan', DOMAIN, '2026-01-01 00:00:00']);
    check(array_keys($f->managed()) === ['alice', 'Bob', 'dave', 'frank', 'gina', 'olddomain', 'orphan'], 'unexpected rows: ' . json_encode($f->managed()));

    $f->responses['list-users'] = users(['alice', 'Bob', 'dave', ['user' => 'gina', 'locked' => true], 'administrator']);
    $f->responses['list-groups'] = groups([
        ['group' => 'domain admins', 'users' => ['Bob']],
        ['group' => 'nethvoice3-routes', 'users' => ['alice']],
        ['group' => 'nethvoice3-users', 'users' => ['gina']],
        ['group' => 'nethvoice-admins', 'users' => ['dave']],
    ]);
    $saved = $f->responses['list-groups'];
    $f->responses['list-groups'] = reply(500, ['code' => 500]);
    check($f->admins()->sync() === false, 'an unreadable domain must fail');
    check(array_keys($f->managed()) === ['alice', 'Bob', 'dave', 'frank', 'gina'] && $f->row('dave') !== null && $f->row('olddomain') === null, 'only the rows of another domain or without an account may go when the domain cannot be read: ' . json_encode($f->managed()));
    $f->responses['list-groups'] = $saved;
    $gina = $f->row('gina')['password_sha1'];
    check($f->admins()->sync() === true, 'the re-read must succeed');
    check($f->managed() === ['alice' => DOMAIN, 'Bob' => DOMAIN, 'gina' => DOMAIN], 'unexpected rows: ' . json_encode($f->managed()));
    check($f->row('alice')['sections'] === 'nethvoice:routes' && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'the sections must follow the groups');
    check($f->row('gina')['sections'] === '' && $f->row('gina')['password_sha1'] !== $gina, 'a locked administrator must be suspended and signed out');
    foreach (['dave', 'frank', 'olddomain', 'orphan'] as $user) {
        check($f->row($user) === null, "$user must be signed out");
    }
    check($f->row('admin') !== null && $f->row('qa_trunks') !== null && $f->row('support-abc123') !== null, 'local rows must never be touched');
    $f->url = '';
    check($f->admins()->sync() === true && count($f->managed()) === 3, 'an external domain must change nothing');
    $f->cleanup();
};

$tests['Admin control grants read-only access through the readonly group of the instance'] = function () {
    $f = new Fixture();
    signIn($f, 'alice', PASSWORD);
    $revoked = 0;
    $f->calls = [];
    $result = $f->admins()->onRevoke(function () use (&$revoked) { $revoked++; })->setPermissions('alice', ['permissions' => ['phones', 'trunks'], 'read_only' => true], 'Bob');
    check($result === [200, ['username' => 'alice', 'display_name' => 'Alice', 'source' => 'domain', 'permissions' => ['trunks', 'phones'], 'read_only' => true, 'groups' => ['nethvoice3-trunks', 'nethvoice3-phones', 'nethvoice3-readonly'], 'locked' => false, 'editable' => true, 'removable' => true, 'reason' => null]], 'unexpected answer: ' . json_encode($result));
    check($f->writes() === [['add-group', ['group' => 'nethvoice3-readonly', 'description' => 'NethVoice voice.example.org: read-only access', 'users' => ['alice']]]], 'only the readonly group must be written: ' . json_encode($f->writes()));
    check($f->row('alice')['sections'] === 'nethvoice:trunks:read;nethvoice:phones:read', 'a signed-in administrator must lose writing at once: ' . $f->row('alice')['sections']);
    check($revoked === 1, 'losing the trunks writing must rotate the administrator phone');

    $f->responses['list-groups'] = groups([
        ['group' => 'domain admins', 'description' => '', 'users' => ['Bob']],
        ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice', 'dave']],
        ['group' => 'nethvoice3-phones', 'description' => '', 'users' => ['alice']],
        ['group' => 'nethvoice3-admins', 'description' => '', 'users' => ['erin']],
        ['group' => 'nethvoice3-readonly', 'description' => '', 'users' => ['alice', 'erin', 'Bob', 'carol']],
    ]);
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol', 'dave', 'erin']);
    [, $data] = $f->admins()->overview('Bob');
    $listed = array_column($data['admins'], null, 'username');
    check($listed['alice']['permissions'] === ['trunks', 'phones'] && $listed['alice']['read_only'] === true, 'a member of the readonly group must be listed read-only: ' . json_encode($listed['alice']));
    check($listed['erin']['permissions'] === ['full_access'] && $listed['erin']['read_only'] === true, 'full access can be read-only: ' . json_encode($listed['erin']));
    check($listed['Bob']['permissions'] === ['superadmin'] && $listed['Bob']['read_only'] === false, 'a domain administrator is never read-only');
    check($listed['dave']['read_only'] === false, 'the other administrators must keep writing');
    check(!isset($listed['carol']), 'the readonly group alone gives no section and must not list the user: ' . json_encode($listed['carol'] ?? null));
    $groups = array_column($data['domain_groups'], null, 'permission');
    check($groups['read_only']['group'] === 'nethvoice3-readonly' && $groups['read_only']['exists'] === true, 'the readonly group must be shown');

    $f->accounts['alice']['groups'] = ['nethvoice3-trunks', 'nethvoice3-phones', 'nethvoice3-readonly'];
    $f->accounts['erin']['groups'] = ['NethVoice3-Admins', 'nethvoice3-readonly'];
    $f->accounts['carol'] = ['uid' => 'carol', 'groups' => ['nethvoice3-readonly']];
    $f->accounts['bob']['groups'] = ['domain admins', 'nethvoice3-readonly'];
    check(signIn($f, 'alice', PASSWORD)[1]['permissions'] === ['trunks', 'phones'], 'a read-only administrator must sign in with its sections');
    check(signIn($f, 'erin', PASSWORD)[0] === 200 && $f->row('erin')['sections'] === domainAdminsSections([...NETHVOICE_SECTIONS, DOMAIN_ADMINS_READ_ONLY]), 'full access read-only must give every section read-only: ' . $f->row('erin')['sections']);
    check(nethvoiceReadOnlySections($f->row('erin')['sections']) === NETHVOICE_SECTIONS, 'every section of erin must be read-only');
    check(signIn($f, 'carol', PASSWORD)[0] === 401 && $f->row('carol') === null, 'the readonly group alone must not sign in');
    check(signIn($f, 'bob', PASSWORD)[0] === 200 && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'a domain administrator must stay superadmin');
    check($f->admins()->sync() === true && $f->row('alice')['sections'] === 'nethvoice:trunks:read;nethvoice:phones:read', 'the re-read job must keep read-only');

    $f->calls = [];
    check($f->admins()->setPermissions('alice', ['permissions' => ['phones']], 'Bob')[1]['read_only'] === false, 'omitting read_only must give writing back');
    check($f->writes() === [
        ['alter-group', ['group' => 'nethvoice3-trunks', 'users' => ['dave']]],
        ['alter-group', ['group' => 'nethvoice3-readonly', 'users' => ['erin', 'Bob', 'carol']]],
    ], 'writing back must leave the readonly group: ' . json_encode($f->writes()));
    check($f->row('alice')['sections'] === 'nethvoice:phones', 'the stored sections must be writable again');

    foreach ([['permissions' => ['users'], 'read_only' => 'yes'], ['permissions' => ['users'], 'read_only' => 1], ['permissions' => ['read_only']], ['permissions' => [], 'read_only' => true], ['read_only' => true]] as $body) {
        check($f->admins()->setPermissions('dave', $body, 'Bob') === domainAdminsError(400, 'invalid_request'), 'accepted: ' . json_encode($body));
    }
    $f->cleanup();
};

$tests['Admin control creates and converts read-only administrators'] = function () {
    $f = new Fixture();
    $result = $f->admins()->create(newAdmin(['permissions' => ['users'], 'read_only' => true]), 'admin');
    check($result[0] === 201 && $result[1]['permissions'] === ['users'] && $result[1]['read_only'] === true && $result[1]['groups'] === ['nethvoice3-users', 'nethvoice3-readonly'], 'unexpected answer: ' . json_encode($result));
    check(array_slice($f->writes(), 1) === [
        ['add-group', ['group' => 'nethvoice3-users', 'description' => 'NethVoice voice.example.org: Users section', 'users' => ['zoe']]],
        ['add-group', ['group' => 'nethvoice3-readonly', 'description' => 'NethVoice voice.example.org: read-only access', 'users' => ['zoe']]],
    ], 'unexpected writes: ' . json_encode($f->writes()));
    check($f->admins()->create(newAdmin(['username' => 'yuri', 'read_only' => 'true']), 'admin') === domainAdminsError(400, 'invalid_request'), 'read_only must be a boolean');

    $f->local('qa_reader', 'Reader-Password-1', 'nethvoice:users:read;nethvoice:phones:read');
    [, $data] = $f->admins()->overview('Bob');
    $locals = array_column($data['local_admins'], null, 'username');
    check($locals['qa_reader'] === ['username' => 'qa_reader', 'permissions' => ['users', 'phones'], 'read_only' => true], 'a read-only local administrator must be listed read-only: ' . json_encode($locals['qa_reader']));
    check($locals['qa_trunks']['read_only'] === false, 'the other local administrators must keep writing');

    $f->responses['list-users'] = users(['alice', 'Bob', 'dave', 'qa_reader']);
    $f->calls = [];
    check($f->admins()->convert('qa_reader', ['username' => 'qa_reader', 'permissions' => ['users', 'phones'], 'read_only' => true], 'Bob')[0] === 200, 'the conversion must succeed');
    check(in_array(['add-group', ['group' => 'nethvoice3-readonly', 'description' => 'NethVoice voice.example.org: read-only access', 'users' => ['qa_reader']]], $f->writes(), true), 'the converted administrator must join the readonly group: ' . json_encode($f->writes()));
    check($f->row('qa_reader') === null, 'the local row must be deleted');
    check($f->admins()->convert('qa_trunks', ['username' => 'dave', 'permissions' => ['trunks'], 'read_only' => 'no'], 'Bob') === domainAdminsError(400, 'invalid_request'), 'read_only must be a boolean in a conversion');
    $f->cleanup();
};

$tests['removing an administrator revokes their API keys, locking or a stale domain only suspends them'] = function () {
    $f = new Fixture();
    $key = function (string $id, string $username) use ($f) {
        $f->db->prepare("INSERT INTO rest_api_keys (id, username, name, key_public, key_secret_sha256, mode, expires_at, created_at) VALUES (?, ?, ?, ?, 'hash', 'write', '2999-01-01 00:00:00', '2026-01-01 00:00:00')")
            ->execute([$id, $username, "Key $id", "public-$id"]);
    };
    $revoked = fn(string $id) => $f->db->query("SELECT revoked_at FROM rest_api_keys WHERE id = '$id'")->fetchColumn();
    signIn($f, 'alice', PASSWORD);
    signIn($f, 'bob', PASSWORD);
    $key('k1', 'alice');
    $key('k4', 'alice');
    $f->db->exec("UPDATE rest_api_keys SET revoked_at = '2026-06-01 00:00:00' WHERE id = 'k4'");
    $keys = new ApiKeys($f->db, $f->directory . '/api-keys.lock', new ApiKeyRateLimiter($f->directory . '/rate.json', fn() => (float) $f->now), fn() => $f->now);
    $token = $keys->create('Bob', ['name' => 'Bob key', 'mode' => 'write', 'password' => PASSWORD], fn() => null)[1]['token'];
    $bobKey = $f->db->query("SELECT id FROM rest_api_keys WHERE username = 'Bob'")->fetchColumn();
    $bobSince = $f->db->query("SELECT created_at FROM rest_domain_admins WHERE username = 'Bob'")->fetchColumn();
    check($keys->authenticate($token, '192.0.2.50', 'GET', '/x')['status'] === 200, 'the key of an active administrator must work');
    check($f->admins()->sync() === true && $revoked('k1') === null && $revoked($bobKey) === null, 'a re-read that keeps everyone must keep the keys');
    check($f->admins()->remove('alice', 'admin') === [204, null], 'the removal must succeed');
    check($revoked('k1') === gmdate('Y-m-d H:i:s', $f->now) && $revoked('k4') === '2026-06-01 00:00:00' && $revoked($bobKey) === null, 'the removal must revoke only the active keys of the administrator');
    $audit = $f->db->query("SELECT api_key_id, username, event, reason, key_name, key_mode FROM rest_api_key_audit WHERE event = 'revoked'")->fetchAll(PDO::FETCH_ASSOC);
    check($audit === [['api_key_id' => 'k1', 'username' => 'alice', 'event' => 'revoked', 'reason' => 'access_removed', 'key_name' => 'Key k1', 'key_mode' => 'write']], 'the revocation must be audited: ' . json_encode($audit));
    signIn($f, 'alice', PASSWORD);
    $key('k3', 'alice');
    $session = $f->row('Bob')['password_sha1'];
    $f->responses['list-users'] = users(['alice', ['user' => 'Bob', 'locked' => true], 'administrator']);
    check($f->admins()->sync() === true && $f->row('Bob')['sections'] === '' && $f->row('Bob')['password_sha1'] !== $session, 'locking an administrator must suspend the access and end the session');
    check($revoked($bobKey) === null && $revoked('k3') === null, 'locking an administrator must not revoke the keys');
    check($keys->authenticate($token, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'the keys of a locked administrator must be refused');
    check($f->admins()->sync() === true && $f->row('Bob')['sections'] === '' && $revoked($bobKey) === null, 'a re-read of a locked administrator must keep the keys suspended');
    $f->responses['list-users'] = users(['alice', 'Bob', 'administrator']);
    check($f->admins()->sync() === true && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'unlocking an administrator must restore the access');
    check($f->db->query("SELECT created_at FROM rest_domain_admins WHERE username = 'Bob'")->fetchColumn() === $bobSince, 'unlocking must keep the same administrator row');
    check($keys->authenticate($token, '192.0.2.50', 'GET', '/x')['status'] === 200 && $revoked($bobKey) === null, 'the keys of an unlocked administrator must work again');
    $f->responses['list-users'] = users(['alice', ['user' => 'Bob', 'locked' => true], 'administrator']);
    $f->responses['list-groups'] = groups([['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice']], ['group' => 'nethvoice3-phones', 'description' => '', 'users' => ['alice']]]);
    check($f->admins()->sync() === true && $f->row('Bob') === null && $revoked($bobKey) !== null, 'a locked administrator who loses the access must lose the keys');
    $reasons = $f->db->query("SELECT reason FROM rest_api_key_audit WHERE event = 'revoked' AND username = 'Bob'")->fetchAll(PDO::FETCH_COLUMN);
    check($reasons === ['access_removed'], 'unexpected revocation reasons: ' . json_encode($reasons));
    $f->responses['list-groups'] = reply(500, ['code' => 500]);
    $f->now += 3600;
    check($f->admins()->sync() === false && $f->row('alice')['sections'] === '' && $revoked('k3') === null, 'an administrator withdrawn because the domain cannot be read must keep the keys');
    $f->cleanup();
};

$tests['deleting a user revokes the keys as user deleted'] = function () {
    $f = new Fixture();
    $key = function (string $id, string $username) use ($f) {
        $f->db->prepare("INSERT INTO rest_api_keys (id, username, name, key_public, key_secret_sha256, mode, expires_at, created_at) VALUES (?, ?, ?, ?, 'hash', 'read', '2999-01-01 00:00:00', '2026-01-01 00:00:00')")
            ->execute([$id, $username, "Key $id", "public-$id"]);
    };
    signIn($f, 'alice', PASSWORD);
    $key('k1', 'alice');
    $key('k2', 'Bob');
    $key('k3', 'qa_former');
    $f->responses['list-users'] = users(['Bob', 'carol', 'dave', 'administrator']);
    check($f->admins()->userDeleted('alice') === true && $f->row('alice') === null && $f->managed() === [], 'the deleted administrator must be forgotten');
    check($f->admins()->userDeleted('qa_former') === true, 'a deleted user who is not an administrator must be accepted');
    $audit = $f->db->query("SELECT api_key_id, username, reason FROM rest_api_key_audit WHERE event = 'revoked' ORDER BY id")->fetchAll(PDO::FETCH_ASSOC);
    check($audit === [['api_key_id' => 'k1', 'username' => 'alice', 'reason' => 'user_deleted'], ['api_key_id' => 'k3', 'username' => 'qa_former', 'reason' => 'user_deleted']], 'the keys must be revoked once as user deleted: ' . json_encode($audit));
    check($f->db->query("SELECT revoked_at FROM rest_api_keys WHERE id = 'k2'")->fetchColumn() === null, 'the keys of other users must stay');
    $f->cleanup();
};

$tests['Admin control does not list a member of the readonly group without sections'] = function () {
    $f = new Fixture();
    $f->responses['list-users'] = users(['alice', 'Bob', 'administrator', 'rita', 'sam']);
    $f->responses['list-groups'] = groups([
        ['group' => 'domain admins', 'description' => '', 'users' => ['Bob', 'administrator', 'sam']],
        ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice']],
        ['group' => 'nethvoice3-readonly', 'description' => '', 'users' => ['alice', 'rita', 'sam']],
    ]);
    [$status, $data] = $f->admins()->overview('Bob');
    $admins = array_column($data['admins'], null, 'username');
    check($status === 200 && array_keys($admins) === ['administrator', 'alice', 'Bob', 'sam'], 'a member of the readonly group only must not be listed: ' . json_encode(array_keys($admins)));
    check($admins['alice']['permissions'] === ['trunks'] && $admins['alice']['read_only'] === true && $admins['sam']['permissions'] === ['superadmin'], 'unexpected entries: ' . json_encode($admins));
    $readOnly = array_column($data['domain_groups'], null, 'permission')['read_only'];
    check($readOnly['members'] === ['alice', 'rita', 'sam'], 'the readonly group must still list its members: ' . json_encode($readOnly));
    $f->cleanup();
};

$tests['removing, locking or withdrawing an administrator rotates the administrator phone once'] = function () {
    $f = new Fixture();
    $revoked = 0;
    $count = function () use (&$revoked) { $revoked++; };
    $admins = fn() => $f->admins()->onRevoke($count);
    signIn($f, 'alice', PASSWORD);
    signIn($f, 'bob', PASSWORD);
    check($revoked === 0, 'signing in must not rotate');
    check($admins()->sync() === true && $revoked === 0, 'a re-read that keeps everyone must not rotate');
    check($admins()->remove('carol', 'admin')[1]['code'] === 'user_not_found' && $revoked === 0, 'a refused removal must not rotate');
    check($admins()->remove('qa_trunks', 'admin') === [204, null] && $revoked === 1, 'removing a local administrator must rotate');
    check($admins()->remove('alice', 'admin') === [204, null] && $revoked === 2, 'removing a domain administrator must rotate');

    signIn($f, 'alice', PASSWORD);
    $f->responses['list-users'] = users(['alice', ['user' => 'Bob', 'locked' => true], 'administrator']);
    check($admins()->sync() === true && $f->row('Bob')['sections'] === '' && $revoked === 3, 'locking an administrator must rotate once');
    check($admins()->sync() === true && $revoked === 3, 'a re-read without changes must not rotate again');

    $f->responses['list-groups'] = reply(500, ['code' => 500]);
    $f->now += 3600;
    check($admins()->sync() === false && $f->row('alice')['sections'] === '' && $revoked === 4, 'withdrawing the sections of a stale administrator must rotate');
    check($admins()->sync() === false && $revoked === 4, 'an administrator already withdrawn must not rotate again');

    $f->local('qa_phones', 'Phones-Password-1', 'nethvoice:phones');
    $failing = $f->admins()->onRevoke(function () { throw new RuntimeException('Asterisk is down'); });
    check($failing->remove('qa_phones', 'admin') === [204, null] && $f->row('qa_phones') === null, 'a failed rotation must not block the removal');
    $f->cleanup();
};

$tests['losing the trunk calls rotates the administrator phone once'] = function () {
    $f = new Fixture();
    $revoked = 0;
    $count = function () use (&$revoked) { $revoked++; };
    $admins = fn() => $f->admins()->onRevoke($count);
    signIn($f, 'alice', PASSWORD);
    check($f->row('alice')['sections'] === 'nethvoice:trunks;nethvoice:phones', 'unexpected sections after the sign-in');
    check($admins()->setPermissions('alice', ['permissions' => ['users', 'trunks']], 'admin')[0] === 200 && $revoked === 0, 'keeping the trunks section must not rotate');
    check($admins()->setPermissions('alice', ['permissions' => ['users']], 'admin')[0] === 200 && $f->row('alice')['sections'] === 'nethvoice:users' && $revoked === 1, 'losing the trunk calls must rotate');
    check($admins()->setPermissions('alice', ['permissions' => ['phones']], 'admin')[0] === 200 && $revoked === 1, 'an administrator without trunk calls must not rotate again');

    check($admins()->sync() === true && $f->row('alice')['sections'] === 'nethvoice:trunks;nethvoice:phones' && $revoked === 1, 'a re-read that adds the trunks section must not rotate');
    $f->responses['list-groups'] = groups([
        ['group' => 'domain admins', 'description' => '', 'users' => ['Bob', 'administrator']],
        ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['dave']],
        ['group' => 'nethvoice3-phones', 'description' => '', 'users' => ['alice']],
    ]);
    check($admins()->sync() === true && $f->row('alice')['sections'] === 'nethvoice:phones' && $revoked === 2, 'a re-read that removes the trunks section must rotate');

    $f->accounts['alice']['groups'] = ['nethvoice3-trunks'];
    check($admins()->signIn(['username' => 'alice', 'password' => PASSWORD], '192.0.2.10')[0] === 200 && $f->row('alice')['sections'] === 'nethvoice:trunks' && $revoked === 2, 'a sign-in that adds the trunks section must not rotate');
    $f->accounts['alice']['groups'] = ['nethvoice3-phones'];
    $admins()->signIn(['username' => 'alice', 'password' => PASSWORD], '192.0.2.10');
    check($f->row('alice')['sections'] === 'nethvoice:phones' && $revoked === 3, 'a sign-in that removes the trunks section must rotate');
    $f->cleanup();
};

$tests['a local administrator of an earlier build is converted to an existing domain user with the same name'] = function () {
    $f = new Fixture();
    $f->responses['list-users'] = users(['alice', 'Bob', 'dave', 'qa_trunks']);
    check($f->admins()->convert('qa_trunks', ['username' => 'qa_trunks', 'permissions' => ['trunks']], 'Bob')[0] === 200, 'the conversion must succeed');
    check($f->writes() === [['alter-group', ['group' => 'nethvoice3-trunks', 'users' => ['alice', 'dave', 'qa_trunks']]]], 'the domain user must join the section groups: ' . json_encode($f->writes()));
    check($f->row('qa_trunks') === null, 'the local row must be deleted');
    $f->accounts['qa_trunks'] = ['uid' => 'qa_trunks', 'groups' => ['nethvoice3-trunks']];
    check(signIn($f, 'qa_trunks', PASSWORD)[1]['permissions'] === ['trunks'], 'the converted administrator must sign in from the user domain');
    $f->cleanup();
};

$tests['a local administrator of an earlier build is converted to a new or another domain user'] = function () {
    $f = new Fixture();
    $f->local('qa_boss', 'Boss-Password-1', 'nethvoice:superadmin');
    $result = $f->admins()->convert('qa_boss', ['username' => 'qa_boss', 'display_name' => 'Boss Hart', 'password' => PASSWORD, 'permissions' => ['full_access']], 'Bob');
    check($result[0] === 201 && $result[1]['permissions'] === ['full_access'], 'unexpected answer: ' . json_encode($result));
    check(array_column($f->writes(), 0) === ['add-user', 'add-group'] && $f->writes()[1][1]['group'] === 'nethvoice3-admins', 'the new user must get full access: ' . json_encode($f->writes()));
    check($f->row('qa_boss') === null, 'the local row must be deleted');

    $f->calls = [];
    check($f->admins()->convert('qa_trunks', ['username' => 'dave', 'permissions' => ['trunks', 'routes']], 'Bob')[0] === 200 && $f->row('qa_trunks') === null, 'another domain user must replace the local row');

    $f->local('qa_users', 'Users-Password-1', 'nethvoice:users');
    $f->local('mario', 'Mario-Password-1', '*');
    $f->calls = [];
    $cases = [
        ['admin', ['username' => 'alice', 'permissions' => ['users']], 403, 'protected_account'],
        ['mario', ['username' => 'alice', 'permissions' => ['users']], 403, 'protected_account'],
        ['fpbxonly', ['username' => 'alice', 'permissions' => ['users']], 403, 'protected_account'],
        ['nobody', ['username' => 'alice', 'permissions' => ['users']], 404, 'user_not_found'],
        ['qa_users', ['username' => 'bob', 'permissions' => ['users']], 403, 'domain_admin'],
        ['qa_users', ['username' => 'zoe', 'permissions' => ['users']], 404, 'user_not_found'],
        ['qa_users', ['username' => 'alice', 'permissions' => ['superadmin']], 400, 'invalid_request'],
        ['qa_users', ['username' => 'alice', 'permissions' => ['users'], 'extra' => 1], 400, 'invalid_request'],
        ['qa_users', ['username' => 'qa_users', 'display_name' => 'Q', 'password' => '', 'permissions' => ['users']], 400, 'invalid_request'],
        ['qa_users', ['username' => 'alice', 'display_name' => 'Alice', 'password' => PASSWORD, 'permissions' => ['users']], 409, 'username_taken'],
    ];
    foreach ($cases as [$local, $body, $status, $code]) {
        $result = $f->admins()->convert($local, $body, 'erin');
        check($result[0] === $status && $result[1]['code'] === $code, "$local must be $code: " . json_encode($result));
    }
    check($f->writes() === [] && $f->row('qa_users') !== null && $f->row('admin') !== null && $f->row('mario') !== null, 'a refused conversion must change nothing');
    $f->url = '';
    check($f->admins()->convert('qa_users', ['username' => 'alice', 'permissions' => ['users']], 'Bob') === domainAdminsError(409, 'domain_not_manageable') && $f->row('qa_users') !== null, 'an external domain must keep the local row');
    $f->cleanup();
};

$tests['Samba names: Domain Admins and groups in another case give the same permissions'] = function () {
    $f = new Fixture();
    $f->responses['list-users'] = users(['Administrator', 'mario.rossi', 'anna']);
    $f->responses['list-groups'] = groups([
        ['group' => 'Domain Admins', 'description' => '', 'users' => ['Administrator']],
        ['group' => 'NethVoice3-Trunks', 'description' => '', 'users' => ['mario.rossi']],
        ['group' => 'Administrators', 'description' => '', 'users' => ['Administrator']],
    ]);
    $f->accounts['administrator'] = ['uid' => 'Administrator', 'groups' => ['Domain Admins', 'Administrators']];
    $f->accounts['mario.rossi'] = ['uid' => 'mario.rossi', 'groups' => ['NethVoice3-Trunks', 'Domain Users']];
    check(signIn($f, 'administrator', PASSWORD)[1]['permissions'] === ['superadmin'], 'a member of Domain Admins must be the superadmin');
    check(signIn($f, 'mario.rossi', PASSWORD)[1]['permissions'] === ['trunks'], 'a group in another case must give its section');
    [, $data] = $f->admins()->overview('Administrator');
    $admins = array_column($data['admins'], null, 'username');
    check($admins['mario.rossi']['permissions'] === ['trunks'] && $admins['mario.rossi']['groups'] === ['nethvoice3-trunks'], 'unexpected Samba administrator: ' . json_encode($admins['mario.rossi']));
    check($data['domain_groups'][0]['group'] === 'Domain Admins' && $data['domain_groups'][4]['group'] === 'NethVoice3-Trunks', 'the group names must be shown as the domain spells them');
    $f->calls = [];
    check($f->admins()->setPermissions('anna', ['permissions' => ['trunks']], 'Administrator')[0] === 200, 'a Samba user must get a section');
    check($f->writes() === [['alter-group', ['group' => 'NethVoice3-Trunks', 'users' => ['mario.rossi', 'anna']]]], 'an existing group must keep its spelling: ' . json_encode($f->writes()));
    check($f->admins()->setPermissions('administrator', ['permissions' => ['users']], 'mario.rossi')[1]['code'] === 'protected_account', 'Administrator is protected');
    $f->cleanup();
};

$tests['an external user domain signs in its administrators and shows them read-only'] = function () {
    $f = new Fixture();
    $f->url = '';
    $f->external = sambaDirectory();
    $result = signIn($f, 'ADMINISTRATOR', PASSWORD);
    check($result[0] === 200 && $result[1]['user'] === 'Administrator' && $result[1]['permissions'] === ['superadmin'] && $result[1]['source'] === 'domain', 'a member of Domain Admins must sign in as superadmin: ' . json_encode($result));
    check(signIn($f, 'mario.rossi', PASSWORD)[1]['permissions'] === ['users'], 'a section group must be read from the external domain');
    check(signIn($f, 'anna', PASSWORD)[1]['permissions'] === NETHVOICE_SECTIONS, '<prefix>-admins must give full access');
    check(signIn($f, 'guido', PASSWORD) === [401, ['code' => 'invalid_credentials', 'message' => 'Invalid username or password'], []], 'a user without groups must get the answer of a wrong password');
    check(signIn($f, 'mario.rossi', 'wrong')[0] === 401 && signIn($f, 'admin', 'Admin-Password-1')[0] === 401, 'wrong passwords and local accounts must be refused');
    check($f->portalCalls === [] && $f->calls === [], 'an external domain must never reach users-admin');
    check(array_keys($f->managed()) === ['Administrator', 'anna', 'mario.rossi'], 'unexpected rows: ' . json_encode($f->managed()));

    [$status, $data] = $f->admins()->overview('Administrator');
    check($status === 200 && $data['manageable'] === false && $data['reason'] === 'external', 'an external domain must be read-only: ' . json_encode($data));
    $admins = array_column($data['admins'], null, 'username');
    check(array_keys($admins) === ['Administrator', 'anna', 'mario.rossi'], 'unexpected admins: ' . json_encode(array_keys($admins)));
    check($admins['mario.rossi'] === ['username' => 'mario.rossi', 'display_name' => 'Mario Rossi', 'source' => 'domain', 'permissions' => ['users'], 'read_only' => false, 'groups' => ['nethvoice3-users'], 'locked' => false, 'editable' => false, 'removable' => false, 'reason' => 'domain_not_manageable'], 'unexpected external administrator: ' . json_encode($admins['mario.rossi']));
    check($admins['anna']['permissions'] === ['full_access'] && !$admins['anna']['editable'], 'full access must be shown read-only');
    $byPermission = array_column($data['domain_groups'], null, 'permission');
    check($byPermission['superadmin']['group'] === 'Domain Admins' && $byPermission['superadmin']['members'] === ['Administrator'], 'unexpected domain admins group');
    check($byPermission['trunks'] === ['permission' => 'trunks', 'group' => 'nethvoice3-trunks', 'exists' => false, 'members' => []], 'a group the customer did not create must be told');
    check(!in_array('Domain Users', array_merge(...$f->external->reads), true), 'only the groups of the permissions may be read');

    check($f->admins()->setPermissions('mario.rossi', ['permissions' => ['trunks']], 'Administrator') === domainAdminsError(409, 'domain_not_manageable'), 'an external domain must not be changed');
    check($f->admins()->remove('mario.rossi', 'Administrator') === domainAdminsError(409, 'domain_not_manageable'), 'an external administrator must not be removed');
    check($f->admins()->create(newAdmin(), 'Administrator') === domainAdminsError(409, 'domain_not_manageable'), 'an external domain must not get new accounts');

    $f->external->groups[1]['users'] = [];
    check($f->admins()->sync() === true && $f->row('mario.rossi') === null && $f->row('anna') !== null, 'the re-read must follow the external groups');
    $f->external->down = true;
    check(signIn($f, 'anna', PASSWORD)[1]['code'] === 'domain_unavailable', 'an unreachable external domain must be told');
    check($f->admins()->sync() === false && $f->row('anna') !== null, 'an unreachable external domain must keep the rows within the grace time');
    check($f->admins()->overview('anna')[1]['domain_groups'][0]['exists'] === null, 'unreadable external groups must be unknown');
    $f->cleanup();
};

$tests['the external directory escapes the LDAP filters and reads the entries'] = function () {
    check(domainDirectoryEscape('a*b(c)\\d' . "\0") === 'a\\2ab\\28c\\29\\5cd\\00', 'unexpected escape: ' . domainDirectoryEscape('a*b(c)\\d' . "\0"));
    check(domainDirectoryAny('cn', ['domain admins']) === '(cn=domain admins)', 'a single value must not be wrapped');
    check(domainDirectoryAny('cn', ['Domain Admins', 'x*)(uid=*']) === '(|(cn=Domain Admins)(cn=x\\2a\\29\\28uid=\\2a))', 'unexpected filter: ' . domainDirectoryAny('cn', ['Domain Admins', 'x*)(uid=*']));
    $entry = ['count' => 2, 'cn' => ['count' => 1, 0 => 'Domain Admins'], 'member' => ['count' => 2, 0 => 'CN=Administrator,CN=Users,DC=ad,DC=example,DC=org', 1 => '']];
    check(domainDirectoryValue($entry, 'CN') === 'Domain Admins' && domainDirectoryValues($entry, 'member') === ['CN=Administrator,CN=Users,DC=ad,DC=example,DC=org'], 'unexpected values');
    check(domainDirectoryEntries(['count' => 1, 0 => $entry]) === [$entry] && domainDirectoryEntries(false) === [], 'unexpected entries');
    $unconfigured = new LdapDomainDirectory('', '389', 'cn=reader', 'x', '', 'ad');
    check($unconfigured->authenticate('alice', '') === false && $unconfigured->authenticate('alice', PASSWORD) === null && $unconfigured->read(['domain admins']) === null, 'an unconfigured directory must be unavailable and never accept an empty password');
    $saved = [$_ENV['NETHVOICE_LDAP_HOST'] ?? null, $_ENV['NETHVOICE_LDAP_BASE'] ?? null];
    unset($_ENV['NETHVOICE_LDAP_HOST'], $_ENV['NETHVOICE_LDAP_BASE']);
    check(domainDirectoryDefault() === null, 'no LDAP settings must give no directory');
    $_ENV['NETHVOICE_LDAP_HOST'] = '127.0.0.1';
    $_ENV['NETHVOICE_LDAP_BASE'] = 'dc=example,dc=org';
    check(domainDirectoryDefault() instanceof LdapDomainDirectory, 'the LDAP settings must give a directory');
    foreach (['NETHVOICE_LDAP_HOST', 'NETHVOICE_LDAP_BASE'] as $i => $name) {
        if ($saved[$i] === null) { unset($_ENV[$name]); } else { $_ENV[$name] = $saved[$i]; }
    }
};

class FakeTwoFactor {
    public array $enabled = ['alice' => true, 'bob' => false];
    public array $calls = [];
    public array $verify = [200, ['status' => true, 'enabled_now' => false], []];

    public function client(): TwoFactorClient {
        return new TwoFactorClient(function (string $method, string $path, ?array $body) {
            $this->calls[] = [$method, $path, $body];
            $user = explode('/', $path)[3];
            if ($method === 'GET') {
                return array_key_exists($user, $this->enabled) ? ['status' => 200, 'data' => ['status' => $this->enabled[$user]]] : ['status' => 500, 'data' => null];
            }
            return ['status' => $this->verify[0], 'data' => $this->verify[1], 'headers' => $this->verify[2]];
        });
    }
}

$tests['the password check of a signed-in administrator answers 400 and shares the sign-in throttle'] = function () {
    $f = new Fixture();
    $admins = $f->admins();
    $incorrect = [400, ['code' => 'incorrect_password', 'message' => 'Incorrect password', 'field' => 'password'], []];
    check($admins->verifyPassword('alice', PASSWORD, '192.0.2.10') === null, 'the right password must pass');
    check($f->portalCalls[0] === ['login', ['username' => 'alice', 'password' => PASSWORD], ''], 'the password must be checked by the user domain');
    foreach ([['alice', 'wrong'], ['alice', ''], ['alice', null], ['alice', ['x']], ['admin', 'Admin-Password-1'], ['support-abc123', 'Support-Password-1']] as [$user, $password]) {
        check($admins->verifyPassword($user, $password, '192.0.2.11') === $incorrect, json_encode([$user, $password]) . ' must be an incorrect password');
    }
    check(count($f->portalCalls) === 2, 'empty passwords and reserved accounts must not reach the user domain: ' . count($f->portalCalls));
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        $admins->verifyPassword('carol', 'wrong', '192.0.2.12');
    }
    $throttled = $admins->verifyPassword('carol', PASSWORD, '192.0.2.12');
    check($throttled[0] === 429 && $throttled[1]['code'] === 'too_many_attempts' && isset($throttled[2]['Retry-After']), 'repeated failures must be throttled: ' . json_encode($throttled));
    check(signIn($f, 'carol', PASSWORD, '192.0.2.12')[0] === 429, 'the sign-in must share the throttle');
    $f->portalFailure = ['status' => 500, 'data' => null];
    check($admins->verifyPassword('alice', PASSWORD, '192.0.2.13')[1]['code'] === 'domain_unavailable', 'an unreachable user domain must not look like a wrong password');
    $f->cleanup();
};

$tests['an administrator with two-factor authentication signs in only with a valid code'] = function () {
    $f = new Fixture();
    $fake = new FakeTwoFactor();
    $f->twoFactor = $fake->client();
    $otp = fn(string $user, $code) => $f->admins()->signIn(['username' => $user, 'password' => PASSWORD, 'otp' => $code], '192.0.2.20');
    check(signIn($f, 'alice', PASSWORD) === [401, ['code' => 'otp_required', 'message' => 'Enter the verification code'], []], 'a missing code must be asked');
    check($otp('alice', '') [1]['code'] === 'otp_required' && $f->row('alice') === null, 'no key without the code');
    $fake->verify = [400, ['message' => 'invalid_otp'], []];
    check($otp('alice', '000000') === [401, ['code' => 'invalid_otp', 'message' => 'Invalid verification code'], []] && $f->row('alice') === null, 'a wrong code must be refused');
    $fake->verify = [429, ['message' => 'too_many_attempts'], ['Retry-After' => '900']];
    check($otp('alice', '000000') === [429, ['code' => 'too_many_attempts', 'message' => 'Too many failed attempts, try again later'], ['Retry-After' => '900']], 'the middleware lockout must be returned');
    $fake->verify = [200, ['status' => true, 'enabled_now' => false], []];
    $signed = $otp('alice', ' 123456 ');
    check($signed[0] === 200 && $signed[1]['user'] === 'alice' && $f->row('alice') !== null, 'a valid code must sign in: ' . json_encode($signed));
    check(end($fake->calls) === ['POST', '/admin/2fa/alice/verify-otp', ['otp' => '123456']], 'unexpected verification: ' . json_encode(end($fake->calls)));
    $calls = count($fake->calls);
    check(signIn($f, 'bob', PASSWORD)[0] === 200 && count($fake->calls) === $calls + 1, 'an administrator without two-factor authentication must sign in with the password only');
    check(signIn($f, 'erin', PASSWORD) === [503, ['code' => 'two_factor_unavailable', 'message' => 'Two-factor authentication is not reachable, try again later'], []] && $f->row('erin') === null, 'an unknown two-factor status must refuse the sign-in');
    check($otp('alice', ['123456'])[0] === 400 && $otp('alice', str_repeat('1', 65))[0] === 400, 'a malformed code must be refused');
    check(signIn($f, 'alice', 'wrong')[1]['code'] === 'invalid_credentials', 'a wrong password must still be a wrong password');
    $f->cleanup();
};

const NEW_PASSWORD = 'Brand-New-Pass-7';

function changeOwn(DomainAdmins $admins, string $user, $body, string $address = '192.0.2.30'): array {
    return $admins->changePassword($user, $body, $address);
}

$tests['an administrator changes their own password through the user domain and keeps the session'] = function () {
    $f = new Fixture();
    $signed = signIn($f, 'alice', PASSWORD);
    check($signed[0] === 200, 'alice must sign in');
    $before = $f->row('alice');
    $issued = $f->db->query("SELECT key_issued_at FROM rest_domain_admins WHERE username = 'alice'")->fetchColumn();
    $f->portalCalls = [];
    $f->calls = [];
    $f->portalResponses['change-password'] = ['status' => 200, 'data' => ['status' => 'success', 'message' => 'password_changed']];
    $result = changeOwn($f->admins(), 'alice', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD]);
    check($result === [204, null, []], 'the password must be changed: ' . json_encode($result));
    check($f->portalCalls === [
        ['login', ['username' => 'alice', 'password' => PASSWORD], ''],
        ['change-password', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD], 'user-token-alice'],
    ], 'the password must be changed with the session of the administrator: ' . json_encode($f->portalCalls));
    check(array_column($f->calls, 0) === ['get-password-policy'], 'only the policy must be read with the NethVoice account: ' . json_encode($f->calls));
    check($f->row('alice') === $before, 'the session key must stay valid');
    check($f->db->query("SELECT key_issued_at FROM rest_domain_admins WHERE username = 'alice'")->fetchColumn() === $issued, 'the session must not be renewed');
    $f->cleanup();
};

$tests['a wrong current password answers 400 on its field, never 401, and shares the sign-in throttle'] = function () {
    $f = new Fixture();
    $admins = $f->admins();
    $incorrect = [400, ['code' => 'incorrect_password', 'message' => 'Incorrect password', 'field' => 'current_password'], []];
    foreach ([['alice', 'wrong'], ['alice', ''], ['admin', 'Admin-Password-1'], ['support-abc123', 'Support-Password-1']] as [$user, $current]) {
        $result = changeOwn($admins, $user, ['current_password' => $current, 'new_password' => NEW_PASSWORD], '192.0.2.31');
        check($result === $incorrect, json_encode([$user, $current]) . ' must be an incorrect current password: ' . json_encode($result));
    }
    check(!in_array('change-password', array_column($f->portalCalls, 0), true), 'a wrong current password must not reach the change');
    for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        changeOwn($admins, 'carol', ['current_password' => 'wrong', 'new_password' => NEW_PASSWORD], '192.0.2.32');
    }
    $throttled = changeOwn($admins, 'carol', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD], '192.0.2.32');
    check($throttled[0] === 429 && $throttled[1]['code'] === 'too_many_attempts' && isset($throttled[2]['Retry-After']), 'repeated failures must be throttled: ' . json_encode($throttled));
    check(signIn($f, 'carol', PASSWORD, '192.0.2.32')[0] === 429, 'the sign-in must share the throttle');
    $f->portalFailure = ['status' => 500, 'data' => null];
    check(changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD], '192.0.2.33')[1]['code'] === 'domain_unavailable', 'an unreachable user domain must not look like a wrong password');
    $f->cleanup();
};

$tests['the change of the own password refuses invalid, equal and weak passwords before the user domain'] = function () {
    $f = new Fixture();
    $admins = $f->admins();
    foreach ([null, [], ['current_password' => PASSWORD], ['current_password' => PASSWORD, 'new_password' => ''], ['current_password' => PASSWORD, 'new_password' => ['x']],
        ['current_password' => PASSWORD, 'new_password' => str_repeat('Aa1!', 65)], ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD, 'user' => 'bob']] as $body) {
        check(changeOwn($admins, 'alice', $body) === [400, ['code' => 'invalid_request', 'message' => 'Invalid request'], []], json_encode($body) . ' must be refused');
    }
    check($f->portalCalls === [], 'invalid requests must not reach the user domain');
    $same = changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => PASSWORD]);
    check($same === [422, ['code' => 'password_same', 'message' => 'The new password must be different from the current one', 'field' => 'new_password'], []], 'the same password must be refused: ' . json_encode($same));
    $f->responses['get-password-policy'] = reply(500, null);
    $weak = [422, ['code' => 'password_complexity', 'message' => 'The password does not meet the complexity rules of the user domain', 'field' => 'new_password'], []];
    foreach (['Sh-1a', 'alllowercase-1', 'ALLUPPERCASE-1', 'NoDigits-here', 'NoSymbols123'] as $password) {
        check(changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => $password]) === $weak, "$password must be weak with the fallback rules");
    }
    $f->responses['get-password-policy'] = reply(200, ['status' => 'success', 'policy' => ['strength' => ['enforced' => true, 'password_min_length' => 20, 'complexity_check' => true]]]);
    check(changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD]) === $weak, 'the minimum length of the domain must apply');
    check(!in_array('change-password', array_column($f->portalCalls, 0), true), 'refused passwords must not reach the change');
    $f->responses['get-password-policy'] = reply(200, ['status' => 'success', 'policy' => ['strength' => ['enforced' => false]]]);
    $f->portalResponses['change-password'] = ['status' => 200, 'data' => ['status' => 'success', 'message' => 'password_changed']];
    check(changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => 'simple'])[0] === 204, 'a domain without strength rules decides alone');
    $f->cleanup();
};

$tests['the answers of the user domain to the change of the own password are told apart'] = function () {
    $f = new Fixture();
    $admins = $f->admins();
    $cases = [
        ['error_password_complexity', 422, 'password_complexity', 'new_password'],
        ['error_password_length', 422, 'password_complexity', 'new_password'],
        ['error_password_history', 422, 'password_history', 'new_password'],
        ['error_password_minimum_age', 422, 'password_minimum_age', 'new_password'],
        ['error_invalid_credentials', 400, 'incorrect_password', 'current_password'],
        ['error_unknown', 422, 'password_rejected', 'new_password'],
    ];
    foreach ($cases as [$message, $status, $code, $field]) {
        $f->portalResponses['change-password'] = ['status' => 200, 'data' => ['status' => 'failure', 'message' => $message]];
        $result = changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD]);
        check($result[0] === $status && $result[1]['code'] === $code && $result[1]['field'] === $field, "$message must be $code: " . json_encode($result));
    }
    $f->portalResponses['change-password'] = ['status' => 0, 'data' => null];
    check(changeOwn($admins, 'alice', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD])[1]['code'] === 'domain_unavailable', 'an unreachable user domain must be told');
    $f->cleanup();
};

$tests['an external user domain cannot change passwords and says so before asking for one'] = function () {
    $f = new Fixture();
    check($f->admins()->passwordStatus() === [200, ['manageable' => true, 'reason' => null], []], 'an internal user domain changes passwords');
    $f->url = '';
    $f->external = sambaDirectory();
    $admins = $f->admins();
    check($admins->passwordStatus() === [200, ['manageable' => false, 'reason' => 'external'], []], 'an external user domain must be told');
    check(changeOwn($admins, 'administrator', ['current_password' => PASSWORD, 'new_password' => NEW_PASSWORD]) === [409, ['code' => 'domain_not_manageable', 'message' => 'The user domain cannot be managed from NethVoice'], []], 'an external user domain must refuse the change');
    check($f->external->reads === [] && $f->portalCalls === [], 'the external directory must not be asked');
    $f->cleanup();
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n";
    }
}
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
