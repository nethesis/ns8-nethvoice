<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Administrators file, sign-in, mandatory two-factor enrollment, authentication middleware and housekeeping of the sessions, against a fake user domain and SQLite.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/libAdmins.php';
require $rest . '/lib/AuthMiddleware.php';
require_once $rest . '/lib/libFreepbxSession.php';

use Slim\Psr7\Factory\ResponseFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Response as SlimResponse;

class FreePBX {
    public static ?PDO $db = null;

    public static function Database(): PDO {
        return self::$db;
    }
}

const SECRET = 'invented-shared-secret';
const PASSWORD = 'Invented-Secret-42!';
const DOMAIN = 'ns8.example.org';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function reply(int $status, $data): array {
    return ['status' => $status, 'body' => is_string($data) ? $data : json_encode($data)];
}

function users(array $users): array {
    return reply(200, ['status' => 'success', 'message' => 'users_listed', 'users' => array_map(
        fn($user) => is_array($user) ? $user : ['user' => $user, 'display_name' => ucfirst($user), 'locked' => false],
        $users
    )]);
}

class FakeDirectory implements UserDirectory {
    public array $calls = [];
    public bool $down = false;

    public function __construct(public array $users) {}

    public function authenticate(string $username, string $password): array|false|null {
        $this->calls[] = ['authenticate', $username];
        if ($this->down) {
            return null;
        }
        $user = $this->users[strtolower($username)] ?? null;
        return $user === null || $password !== PASSWORD ? false : ['uid' => $user['user'], 'display_name' => $user['display_name']];
    }

    public function users(array $usernames): ?array {
        $this->calls[] = ['users', $usernames];
        return $this->down ? null : array_intersect_key($this->users, array_flip(array_map('strtolower', $usernames)));
    }

    public function search(string $text, int $limit): ?array {
        $this->calls[] = ['search', $text, $limit];
        return $this->down ? null : array_slice(array_values($this->users), 0, $limit);
    }
}

// The second factor of the administration interface, in memory: $verify is the outcome of the next code
// ([200|400|404|429, body, headers] as an HTTP answer would be), $down makes every state unknown.
class FakeTwoFactor implements AdminTwoFactor {
    public array $enabled = [];
    public bool $down = false;
    public array $calls = [];
    public array $verify = [200, ['status' => true, 'enabled_now' => false], []];

    public function client(): AdminTwoFactor {
        return $this;
    }

    public function status(string $username): ?bool {
        $this->calls[] = ['status', $username];
        return $this->down || preg_match(TWO_FACTOR_USERNAME_PATTERN, strtolower($username)) !== 1 ? null : ($this->enabled[strtolower($username)] ?? false);
    }

    public function setup(string $username): array {
        return twoFactorError(503, 'two_factor_unavailable');
    }

    public function enable(string $username, string $otp): array {
        return ['result' => 'unavailable'];
    }

    public function verify(string $username, string $otp): array {
        $this->calls[] = ['verify', $username, $otp];
        if ($this->down) {
            return ['result' => 'unavailable'];
        }
        return match ($this->verify[0]) {
            200 => ['result' => 'ok'],
            400 => ['result' => 'invalid'],
            404 => ['result' => 'not_configured'],
            429 => ['result' => 'locked', 'retry' => (int) ($this->verify[2]['Retry-After'] ?? 0)],
            default => ['result' => 'unavailable'],
        };
    }

    public function disable(string $username): bool {
        $this->calls[] = ['disable', $username];
        if ($this->down) {
            return false;
        }
        $this->enabled[strtolower($username)] = false;
        return true;
    }

    public function adoptDomain(): bool {
        return !$this->down;
    }

    public function retain(array $usernames): bool {
        $this->calls[] = ['retain', $usernames];
        if ($this->down) {
            return false;
        }
        $keep = array_map('strtolower', $usernames);
        $this->enabled = array_filter($this->enabled, fn($user) => in_array($user, $keep, true), ARRAY_FILTER_USE_KEY);
        return true;
    }
}

class Fixture {
    public PDO $db;
    public array $calls = [];
    public array $portalCalls = [];
    public array $responses = [];
    public array $accounts = [];
    public array $expiration = ['status' => 'success', 'expired' => false, 'must_change' => false];
    public ?array $portalFailure = null;
    public array $portalResponses = [];
    public string $url = 'https://users-admin.example.org/api';
    public string $administrator = 'Bob';
    public ?FakeDirectory $external = null;
    public FakeTwoFactor $twoFactor;
    // The real second factor (two-factor.json in the fixture directory), when a test asks for it.
    public ?LocalTwoFactor $local = null;
    public int $now;
    public int $randoms = 0;
    public string $directory;
    public array $ended = [];

    public function __construct() {
        $this->now = time();
        $this->db = new PDO('sqlite::memory:');
        $this->db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->db->exec("CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, password_sha1 TEXT NOT NULL, extension_low TEXT NOT NULL DEFAULT '', extension_high TEXT NOT NULL DEFAULT '', deptname TEXT NOT NULL DEFAULT '', sections BLOB NOT NULL, email TEXT DEFAULT '', extension TEXT DEFAULT '')");
        $this->db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, domain TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NULL, key_issued_at TEXT NULL, key_used_at TEXT NULL, two_factor_verified_at TEXT NULL)");
        $this->db->exec("CREATE TABLE rest_admin_avatars (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL, updated_at TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_freepbx_accounts (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE UNIQUE, created_at TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_api_keys (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, key_public TEXT NOT NULL UNIQUE, key_secret_sha256 TEXT NOT NULL, mode TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT NULL, last_used_ip TEXT NULL, revoked_at TEXT NULL, created_at TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_api_key_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, api_key_id TEXT NULL, username TEXT NULL, event TEXT NOT NULL, reason TEXT NULL, key_name TEXT NULL, key_mode TEXT NULL, ip TEXT NULL, method TEXT NULL, path TEXT NULL, created_at TEXT NOT NULL)");
        $this->local('admin', 'Admin-Password-1', '*');
        $this->local('qa_trunks', 'Trunks-Password-1', 'nethvoice:trunks');
        $this->local('support-abc123', 'Support-Password-1', '*');
        $this->directory = sys_get_temp_dir() . '/admins-' . bin2hex(random_bytes(6));
        mkdir($this->directory . '/admins', 0700, true);
        $this->store([
            'alice' => ['permissions' => ['trunks', 'phones'], 'read_only' => false, 'two_factor_required' => false],
            'carol' => ['permissions' => ['full_access'], 'read_only' => true, 'two_factor_required' => false],
        ]);
        $this->responses['list-users'] = users(['alice', 'Bob', 'carol', 'dave', 'administrator']);
        $this->responses['list-groups'] = reply(200, ['status' => 'success', 'groups' => [['group' => 'domain admins', 'description' => '', 'users' => ['dave', 'administrator']]]]);
        $this->accounts = ['alice' => 'alice', 'bob' => 'Bob', 'carol' => 'carol', 'dave' => 'dave', 'erin' => 'erin'];
        $this->twoFactor = new FakeTwoFactor();
        $this->twoFactor->enabled = ['bob' => true];
    }

    public function local(string $username, string $password, string $sections): void {
        $this->db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute([$username, sha1($password), $sections]);
    }

    public function file(): string {
        return $this->directory . '/admins/admins.json';
    }

    public function store(array $admins): void {
        file_put_contents($this->file(), json_encode(['version' => 1, 'domain' => DOMAIN, 'admins' => (object) $admins]));
        chmod($this->file(), 0600);
    }

    public function stored(): array {
        return json_decode((string) file_get_contents($this->file()), true)['admins'];
    }

    public function adminStore(): AdminStore {
        return new AdminStore($this->file(), false, DOMAIN);
    }

    public function admins(): Admins {
        $send = function (string $url, array $payload, string $token) {
            $handler = substr($url, strrpos($url, '/') + 1);
            $this->calls[] = [$handler, $payload];
            return $this->responses[$handler] ?? reply(200, ['status' => 'success', 'message' => 'ok']);
        };
        $client = new UsersAdminClient($this->url, fn() => 'invented-token', $send);
        $portal = $this->url === '' ? null : function (string $handler, array $payload, string $token) {
            $this->portalCalls[] = [$handler, $payload, $token];
            if ($this->portalFailure !== null) {
                return $this->portalFailure;
            }
            if ($handler === 'login') {
                $uid = $this->accounts[strtolower($payload['username'])] ?? null;
                if ($uid === null || $payload['password'] !== PASSWORD) {
                    return ['status' => 401, 'data' => ['code' => 401, 'message' => 'incorrect Username or Password']];
                }
                return ['status' => 200, 'data' => ['code' => 200, 'token' => 'user-token-' . $uid, 'claims' => ['uid' => $uid, 'groups' => ['domain admins'], 'scope' => ['change-password']]]];
            }
            return $this->portalResponses[$handler] ?? ['status' => 200, 'data' => $this->expiration];
        };
        return new Admins(
            $this->db, SECRET, $client, $portal, $this->adminStore(), $this->administrator, DOMAIN,
            $this->directory . '/domain-admins.lock', $this->directory . '/signin-failures.json',
            fn() => $this->now,
            function () { $this->randoms++; return str_repeat(dechex($this->randoms % 16), 40); },
            $this->external,
            $this->local ?? $this->twoFactor->client(),
            $this->freepbx()
        );
    }

    public function freepbx(): FreepbxAccounts {
        return new FreepbxAccounts($this->db, function (string $owner) { $this->ended[] = $owner; }, fn() => $this->now);
    }

    public function accounts(): array {
        return $this->db->query('SELECT username, owner FROM rest_freepbx_accounts ORDER BY username')->fetchAll(PDO::FETCH_KEY_PAIR);
    }

    public function freepbxAccess(): callable {
        return fn(string $username) => adminAccess($username, $this->adminStore(), $this->administrator);
    }

    public function useLocalTwoFactor(string $domain = DOMAIN): LocalTwoFactor {
        return $this->local = new LocalTwoFactor($this->directory . '/admins/two-factor.json', 'invented-two-factor-key-0123456789', $domain, fn() => $this->now);
    }

    // Enrolls $username in the real second factor and returns its secret.
    public function enroll(string $username): string {
        $secret = twoFactorBase32Decode($this->local->setup($username)[1]['key']);
        check($this->local->enable($username, $this->code($secret))['result'] === 'ok', "$username must be enrolled");
        $this->now += 30;
        return $secret;
    }

    public function code(string $secret): string {
        return twoFactorTotp($secret, intdiv($this->now, 30));
    }

    public function twoFactorFile(): string {
        return (string) @file_get_contents($this->directory . '/admins/two-factor.json');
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

    public function key(string $id, string $username): void {
        $this->db->prepare("INSERT INTO rest_api_keys (id, username, name, key_public, key_secret_sha256, mode, expires_at, created_at) VALUES (?, ?, ?, ?, 'hash', 'write', '2999-01-01 00:00:00', '2026-01-01 00:00:00')")
            ->execute([$id, $username, "Key $id", "public-$id"]);
    }

    public function revoked(string $id) {
        return $this->db->query("SELECT revoked_at FROM rest_api_keys WHERE id = '$id'")->fetchColumn();
    }

    public function middleware(): AuthMiddleware {
        return new AuthMiddleware(SECRET, new ResponseFactory(), fn() => ['status' => 401], fn($username) => adminAccess($username, $this->adminStore(), $this->administrator), fn() => $this->administrator);
    }

    public function request(string $method, string $path, ?array $session): array {
        FreePBX::$db = $this->db;
        $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest' . $path);
        if ($session !== null) {
            $request = $request->withHeader('User', $session['user'])->withHeader('Secretkey', $session['secretkey']);
        }
        $seen = null;
        $handler = new class($seen) implements Psr\Http\Server\RequestHandlerInterface {
            public function __construct(public $seen) {}
            public function handle(Psr\Http\Message\ServerRequestInterface $request): Psr\Http\Message\ResponseInterface {
                $this->seen = $request;
                return new SlimResponse(200);
            }
        };
        $response = $this->middleware()->process($request, $handler);
        return [$response->getStatusCode(), json_decode((string) $response->getBody(), true), $handler->seen];
    }

    public function cleanup(): void {
        foreach ([...(glob($this->directory . '/admins/*') ?: []), ...(glob($this->directory . '/admins/.*') ?: []), ...(glob($this->directory . '/*') ?: [])] as $file) {
            if (is_file($file)) { unlink($file); }
        }
        @rmdir($this->directory . '/admins');
        rmdir($this->directory);
    }
}

function signIn(Fixture $f, string $username, string $password = PASSWORD, string $address = '192.0.2.10', ?string $otp = null): array {
    return $f->admins()->signIn(['username' => $username, 'password' => $password] + ($otp === null ? [] : ['otp' => $otp]), $address);
}

$tests = [];

// Administrators file

$tests['the administrators file is read strictly and fails closed'] = function () {
    $f = new Fixture();
    $store = $f->adminStore();
    check(array_keys($store->read()) === ['alice', 'carol'], 'the entries are keyed by lowercase username');
    $valid = ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false];
    $f->store(['Alice' => $valid, 'x y' => $valid, 'admin' => $valid, 'support-1' => $valid, 'krbtgt' => $valid,
        'p1' => ['permissions' => ['trunks', 'trunks']] + $valid, 'p2' => ['permissions' => ['full_access', 'users']] + $valid,
        'p3' => ['permissions' => ['routes', 'trunks']] + $valid, 'p4' => ['permissions' => ['superadmin']] + $valid,
        'p5' => ['read_only' => 'no'] + $valid, 'p6' => $valid + ['role' => 'x'], 'p7' => ['created_at' => 'yesterday'] + $valid,
        'p8' => ['permissions' => []] + $valid, 'ok' => ['permissions' => ['users', 'routes']] + $valid]);
    check(array_keys($store->read()) === ['alice', 'ok'], 'only the valid entries must be kept: ' . json_encode(array_keys($store->read())));
    foreach (['', 'null', '[]', '{"version":2,"admins":{}}', '{"version":1,"admins":[1]}', '{"version":1,"admins":{},"x":1}', '{"version":1}', '{'] as $raw) {
        file_put_contents($f->file(), $raw);
        check($store->read() === null, 'an unknown format must fail closed: ' . $raw);
    }
    $f->store(['alice' => $valid]);
    chmod($f->file(), 0666);
    check($store->read() === null, 'a file writable by others must fail closed');
    chmod($f->file(), 0600);
    unlink($f->file());
    check($store->read() === [], 'a missing file means no granted users');
    symlink('/etc/hostname', $f->file());
    check($store->read() === null, 'a link must fail closed');
    unlink($f->file());
    check((new AdminStore($f->directory . '/missing/admins.json'))->read() === null, 'a missing directory must fail closed');
    file_put_contents($f->file(), json_encode(['version' => 1, 'admins' => ['alice' => $valid]]));
    check($store->read() === null, 'a file without the user domain must fail closed');
    $f->cleanup();
};

$tests['the administrators file belongs to one user domain'] = function () {
    $f = new Fixture();
    $valid = ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false];
    file_put_contents($f->file(), json_encode(['version' => 1, 'domain' => 'old.example.org', 'admins' => ['alice' => $valid]]));
    check($f->adminStore()->read() === [] && adminAccess('alice', $f->adminStore(), 'Bob') === null, 'the grants of another user domain must be ignored');
    [$ok] = $f->adminStore()->update(function (array &$admins) use ($valid) {
        $admins['carol'] = ['username' => 'carol'] + $valid;
    });
    $written = json_decode(file_get_contents($f->file()), true);
    check($ok && $written['domain'] === DOMAIN && array_keys($written['admins']) === ['carol'], 'the next write must start empty in the current domain: ' . json_encode($written));

    // the housekeeping of the minute rewrites it once, without entries, logging at NOTICE level
    file_put_contents($f->file(), json_encode(['version' => 1, 'domain' => 'old.example.org', 'admins' => ['alice' => $valid]]));
    $log = tempnam(sys_get_temp_dir(), 'admins-log-');
    $previous = ini_set('error_log', $log);
    try {
        $f->admins()->sync();
        $first = file_get_contents($log);
        $f->admins()->sync();
        $second = substr(file_get_contents($log), strlen($first));
    } finally {
        ini_set('error_log', $previous === false ? '' : $previous);
        unlink($log);
    }
    $written = json_decode(file_get_contents($f->file()), true);
    check($written['domain'] === DOMAIN && $written['admins'] === [], 'the sync must rewrite the file for the current domain without entries: ' . json_encode($written));
    check(str_contains($first, '[NOTICE][ADMINS] administrators file: written for the user domain "old.example.org": rewritten') && !str_contains($first, 'its entries are ignored'), 'one notice, no warning: ' . $first);
    check(!str_contains($second, 'user domain'), 'the next sync logs nothing about the domain: ' . $second);
    $f->cleanup();
};

$tests['the administrators file is written atomically, sorted and private'] = function () {
    $f = new Fixture();
    $store = $f->adminStore();
    [$ok, $result] = $store->update(function (array &$admins) {
        $admins['dave'] = ['username' => 'Dave', 'permissions' => ['users'], 'read_only' => true, 'two_factor_required' => true, 'created_at' => '2026-01-01T00:00:00Z', 'updated_at' => '2026-01-01T00:00:00Z'];
        return 'done';
    });
    check($ok && $result === 'done', 'the update must succeed');
    check(array_keys($f->stored()) === ['alice', 'carol', 'Dave'] && $f->stored()['Dave'] === ['permissions' => ['users'], 'read_only' => true, 'two_factor_required' => true, 'created_at' => '2026-01-01T00:00:00Z', 'updated_at' => '2026-01-01T00:00:00Z'], 'unexpected file: ' . file_get_contents($f->file()));
    check((fileperms($f->file()) & 0777) === 0600 && glob($f->directory . '/admins/.admins-*') === [], 'the file must be private and no temporary file left');
    $before = file_get_contents($f->file());
    check($store->update(function (array &$admins) { return 'nothing'; }) === [true, 'nothing'] && file_get_contents($f->file()) === $before, 'an unchanged list must not be rewritten');
    [$ok] = $store->update(function (array &$admins) {
        $admins = ['0' => ['username' => '0', 'permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false, 'created_at' => '2026-01-01T00:00:00Z', 'updated_at' => '2026-01-01T00:00:00Z']];
    });
    check($ok && array_map('strval', array_keys($store->read() ?? ['unreadable' => true])) === ['0'], 'a grant to the user 0 made the file unreadable: ' . file_get_contents($f->file()));
    check($store->update(function (array &$admins) { return 'nothing'; }) === [true, 'nothing'], 'the file with the user 0 can no longer be updated');
    file_put_contents($f->file(), '{"version":9}');
    check($store->update(function (array &$admins) { $admins = []; }) === [false, null] && file_get_contents($f->file()) === '{"version":9}', 'an unreadable file must never be overwritten');
    $f->cleanup();
};

$tests['the administrator is the environment variable, never a reserved name'] = function () {
    $saved = $_ENV['NETHVOICE_ADMIN_USER'] ?? null;
    foreach (['' => '', '  Bob ' => 'Bob', 'admin' => '', 'ADMIN' => '', 'Administrator' => 'Administrator', 'support-x' => '', 'Support-X' => '', 'guest' => '', 'krbtgt' => '', 'ldapservice' => '',
        'a b' => '', 'a..b' => '', '.bob' => '', 'mario.rossi@ad.example.org' => '', 'mario.rossi' => 'mario.rossi', str_repeat('a', 190) => str_repeat('a', 190), str_repeat('a', 191) => ''] as $value => $expected) {
        $_ENV['NETHVOICE_ADMIN_USER'] = $value;
        check(nethvoiceAdministrator() === $expected, "unexpected administrator for '$value': " . nethvoiceAdministrator());
        // Every administrator name must be one the two-factor client can represent.
        check($expected === '' || preg_match(TWO_FACTOR_USERNAME_PATTERN, strtolower($expected)) === 1, "the two-factor client cannot represent '$expected'");
    }
    if ($saved === null) { unset($_ENV['NETHVOICE_ADMIN_USER']); } else { $_ENV['NETHVOICE_ADMIN_USER'] = $saved; }
    $f = new Fixture();
    $store = $f->adminStore();
    check(adminAccess('bob', $store, 'Bob') === ['administrator' => true, 'permissions' => ['superadmin'], 'read_only' => [], 'two_factor_required' => true, 'freepbx' => true], 'the administrator, any case');
    check(adminAccess('carol', $store, 'Bob') === ['administrator' => false, 'permissions' => NETHVOICE_SECTIONS, 'read_only' => NETHVOICE_SECTIONS, 'two_factor_required' => false, 'freepbx' => false], 'full access read-only');
    check(adminAccess('alice', $store, 'Bob')['freepbx'] === false, 'limited sections');
    check(adminAccess('dave', $store, 'Bob') === null && adminAccess('alice', $store, '') === null, 'nobody else, and nobody without the administrator');
    $f->store(['bob' => ['permissions' => ['users'], 'read_only' => true, 'two_factor_required' => false]]);
    check(adminAccess('Bob', $store, 'Bob')['administrator'] === true, 'an entry of the administrator must be ignored');
    file_put_contents($f->file(), 'broken');
    check(adminAccess('Bob', $store, 'Bob') !== null && adminAccess('alice', $store, 'Bob') === null, 'an unreadable file refuses everybody but the administrator');
    check(adminSections(adminAccess('carol', $f->adminStore(), 'Bob')) === '', 'no sections without access');
    $f->cleanup();
};

// Sign-in

$tests['the administrator and the granted users sign in, nobody else'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['bob'] = true;
    $signed = signIn($f, 'BOB', PASSWORD, '192.0.2.10', '123456');
    check($signed[0] === 200 && $signed[1]['user'] === 'Bob' && $signed[1]['permissions'] === ['superadmin'] && $signed[1]['administrator'] === true && $signed[1]['two_factor_setup_required'] === false, 'the administrator must sign in: ' . json_encode($signed));
    check($signed[1]['secretkey'] === sha1('Bob' . $f->row('Bob')['password_sha1'] . SECRET) && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'the key and the cached sections');
    $alice = signIn($f, 'alice');
    check($alice[0] === 200 && $alice[1]['permissions'] === ['trunks', 'phones'] && $alice[1]['read_only'] === [] && $alice[1]['administrator'] === false && $f->row('alice')['sections'] === 'nethvoice:trunks;nethvoice:phones', 'alice: ' . json_encode($alice));
    $carol = signIn($f, 'carol');
    check($carol[1]['permissions'] === NETHVOICE_SECTIONS && $carol[1]['read_only'] === NETHVOICE_SECTIONS && str_contains($f->row('carol')['sections'], 'nethvoice:users:read'), 'carol read-only: ' . json_encode($carol));
    foreach (['dave', 'erin'] as $user) {
        check(signIn($f, $user) === adminsSignInError(401, 'invalid_credentials') && $f->row($user) === null, "$user is in the domain admins group or the domain but not granted");
    }
    check(signIn($f, 'alice', 'wrong') === adminsSignInError(401, 'invalid_credentials'), 'a wrong password is the same answer');
    check($f->managed() === ['alice' => DOMAIN, 'Bob' => DOMAIN, 'carol' => DOMAIN], 'unexpected sessions: ' . json_encode($f->managed()));
    $f->cleanup();
};

$tests['without an administrator nothing signs in and nothing is asked'] = function () {
    $f = new Fixture();
    $f->administrator = '';
    check(signIn($f, 'alice') === adminsSignInError(404, 'not_enabled') && $f->portalCalls === [] && !file_exists($f->directory . '/signin-failures.json'), 'the sign-in is not enabled');
    $f->cleanup();
};

$tests['local accounts never sign in to the new UI and get the answer of a wrong password'] = function () {
    $f = new Fixture();
    foreach ([['admin', 'Admin-Password-1'], ['qa_trunks', 'Trunks-Password-1'], ['support-abc123', 'Support-Password-1'], ['support-other', PASSWORD]] as [$user, $password]) {
        check(signIn($f, $user, $password) === adminsSignInError(401, 'invalid_credentials'), "$user must be refused");
    }
    check($f->portalCalls === [], 'local and reserved accounts must not reach the user domain');
    check($f->row('admin')['password_sha1'] === sha1('Admin-Password-1'), 'the local account must not change');
    $f->cleanup();
};

$tests['an expired password and an unreachable domain are told apart'] = function () {
    $f = new Fixture();
    $f->expiration = ['status' => 'success', 'expired' => true, 'must_change' => false];
    check(signIn($f, 'alice') === adminsSignInError(403, 'password_expired') && $f->row('alice') === null, 'an expired password');
    $f->expiration = ['status' => 'success', 'expired' => false, 'must_change' => false];
    $f->portalFailure = ['status' => 500, 'data' => null];
    check(signIn($f, 'alice') === adminsSignInError(503, 'domain_unavailable'), 'an unreachable domain');
    $f->cleanup();
};

$tests['a session key is reused while fresh and renewed after six hours'] = function () {
    $f = new Fixture();
    $first = signIn($f, 'alice')[1]['secretkey'];
    $f->now += 3600;
    check(signIn($f, 'alice')[1]['secretkey'] === $first, 'a fresh key must be shared by the browsers of the user');
    $f->now += ADMINS_KEY_RENEW_AFTER;
    check(signIn($f, 'alice')[1]['secretkey'] !== $first, 'an old key must be renewed');
    $f->cleanup();
};

$tests['repeated failures are throttled, also across usernames'] = function () {
    $f = new Fixture();
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        check(signIn($f, 'alice', 'wrong')[0] === 401, 'a wrong password must be refused');
    }
    $f->now += 10;
    $throttled = signIn($f, 'Alice');
    check($throttled[0] === 429 && $throttled[1]['code'] === 'too_many_attempts' && $throttled[2] === ['Retry-After' => '290'], 'unexpected answer: ' . json_encode($throttled));
    check(signIn($f, 'carol')[0] === 200 && signIn($f, 'alice', PASSWORD, '192.0.2.11')[0] === 200, 'other usernames and addresses must not be throttled');
    $f->now += ADMINS_FAILURE_WINDOW;
    check(signIn($f, 'alice')[0] === 200, 'the throttle must end after the window');
    for ($i = 0; $i < ADMINS_FAILURES_PER_ADDRESS; $i++) {
        signIn($f, 'sprayed' . $i, 'Common-Password-1', '198.51.100.7');
    }
    check(signIn($f, 'carol', PASSWORD, '198.51.100.7')[0] === 429, 'too many failures from one address must throttle every username');
    $stored = (string) file_get_contents($f->directory . '/signin-failures.json');
    check(!str_contains($stored, 'alice') && !str_contains($stored, '198.51.100'), 'the failure file must not hold usernames or addresses');
    mkdir($f->directory . '/blocked');
    $blocked = new Admins($f->db, SECRET, new UsersAdminClient('', fn() => '', fn() => reply(500, null)), null, $f->adminStore(), 'Bob', DOMAIN, $f->directory . '/l', $f->directory . '/blocked');
    check($blocked->signIn(['username' => 'alice', 'password' => PASSWORD], '192.0.2.1') === adminsSignInError(503, 'throttle_unavailable'), 'sign-in must fail closed without the failure file');
    rmdir($f->directory . '/blocked');
    $f->cleanup();
};

$tests['invalid sign-in requests are refused before any check'] = function () {
    $f = new Fixture();
    foreach ([null, [], ['username' => 'alice'], ['username' => '', 'password' => 'x'], ['username' => 'alice', 'password' => 5], ['username' => 'alice', 'password' => 'x', 'extra' => 1], ['username' => str_repeat('a', 257), 'password' => 'x'], ['username' => 'al ice', 'password' => 'x'], ['username' => 'alice', 'password' => 'x', 'otp' => ['1']]] as $body) {
        check($f->admins()->signIn($body, '192.0.2.10')[1]['code'] === 'invalid_request', 'accepted: ' . json_encode($body));
    }
    check($f->portalCalls === [], 'invalid requests must not reach the domain');
    check(adminsTrustedAddress('127.0.0.1', '198.51.100.7') === '198.51.100.7' && adminsTrustedAddress('203.0.113.9', '198.51.100.7') === '203.0.113.9' && adminsTrustedAddress('127.0.0.1', 'x') === '127.0.0.1', 'only the local proxy sets the client address');
    check(adminsAccountKey($f->db, 'ADMIN') === 'admin' && adminsAccountKey($f->db, 'Nobody') === 'nobody', 'the failures are counted on the stored account');
    $f->cleanup();
};

$tests['a user with two-factor authentication signs in only with a valid code'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['alice'] = true;
    check(signIn($f, 'alice') === adminsSignInError(401, 'otp_required') && $f->row('alice') === null, 'a missing code must be asked');
    $f->twoFactor->verify = [400, ['message' => 'invalid_otp'], []];
    check(signIn($f, 'alice', PASSWORD, '192.0.2.10', '000000') === adminsSignInError(401, 'invalid_otp') && $f->row('alice') === null, 'a wrong code must be refused');
    $f->twoFactor->verify = [429, ['message' => 'too_many_attempts'], ['Retry-After' => '900']];
    check(signIn($f, 'alice', PASSWORD, '192.0.2.10', '000000') === adminsSignInError(429, 'too_many_attempts', ['Retry-After' => '900']), 'the lockout of the second factor must be returned');
    $f->twoFactor->verify = [200, ['status' => true, 'enabled_now' => false], []];
    $signed = signIn($f, 'alice', PASSWORD, '192.0.2.10', ' 123456 ');
    check($signed[0] === 200 && $signed[1]['two_factor_setup_required'] === false && end($f->twoFactor->calls) === ['verify', 'alice', ' 123456 '], 'a valid code must sign in: ' . json_encode($signed));
    $f->twoFactor->down = true;
    check(signIn($f, 'carol') === adminsSignInError(503, 'two_factor_unavailable') && $f->row('carol') === null, 'an unknown two-factor status must refuse the sign-in');
    $f->cleanup();
};

// Mandatory two-factor authentication

$tests['the administrator without two-factor authentication gets a session that can only enroll'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['bob'] = false;
    $f->key('k1', 'Bob');
    $signed = signIn($f, 'bob');
    check($signed[0] === 200 && $signed[1]['two_factor_setup_required'] === true && $signed[1]['two_factor_required'] === true && $signed[1]['permissions'] === ['superadmin'], 'a restricted session: ' . json_encode($signed));
    check($f->row('Bob')['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'the cached sections give nothing to the other readers');
    $session = ['user' => 'Bob', 'secretkey' => $signed[1]['secretkey']];
    foreach ([['GET', '/v2/me'], ['GET', '/v2/me/two-factor'], ['POST', '/v2/me/two-factor/setup'], ['PUT', '/v2/me/two-factor'], ['DELETE', '/v2/sessions/current'], ['GET', '/logout']] as [$method, $path]) {
        [$status, , $seen] = $f->request($method, $path, $session);
        check($status === 200 && $seen->getAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE) === true, "$method $path must be allowed while enrolling: $status");
    }
    foreach ([['GET', '/v2/users'], ['DELETE', '/v2/me/two-factor'], ['POST', '/v2/me/api-keys'], ['GET', '/v2/me/api-keys'], ['GET', '/v2/admins'], ['GET', '/v2/me/'], ['GET', '/v2/me/two-factor/x'], ['GET', '/trunks'], ['GET', '/login'], ['POST', '/freepbx-sessions']] as [$method, $path]) {
        [$status, $body] = $f->request($method, $path, $session);
        check($status === 403 && $body['code'] === 'two_factor_setup_required', "$method $path must be refused while enrolling: $status " . json_encode($body));
    }
    check(signIn($f, 'bob')[1]['secretkey'] !== $signed[1]['secretkey'], 'every enrolling sign-in gets a new key');
    check($f->revoked('k1') === false || $f->revoked('k1') === null, 'the API keys of the user are kept');
    $f->cleanup();
};

$tests['enabling two-factor authentication makes the session fully usable, a password-only session never'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['bob'] = false;
    $pending = signIn($f, 'bob')[1];
    $other = signIn($f, 'bob')[1];
    check($f->admins()->enrollTwoFactor('Bob', $pending['secretkey']) === null && $f->row('Bob')['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'a key replaced meanwhile must not be promoted');
    $pending = $other;
    $key = $f->admins()->enrollTwoFactor('Bob', $pending['secretkey']);
    check(is_string($key) && $key !== $pending['secretkey'] && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'the enrollment must issue a new key and lift the restriction');
    check($f->request('GET', '/v2/users', ['user' => 'Bob', 'secretkey' => $pending['secretkey']])[0] === 403, 'the key used to enroll must end');
    [$status, , $seen] = $f->request('GET', '/v2/users', ['user' => 'Bob', 'secretkey' => $key]);
    check($status === 200 && $seen->getAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE) === false, 'the new key must reach everything');
    $f->twoFactor->enabled['bob'] = true;
    $full = signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456')[1];
    check($full['secretkey'] === $key, 'a fresh key verified with the second factor is shared');
    $f->twoFactor->enabled['bob'] = false;
    $again = signIn($f, 'bob')[1];
    check($again['two_factor_setup_required'] === true && $again['secretkey'] !== $full['secretkey'], 'disabling two-factor elsewhere puts the next sign-in back to the setup with a new key');
    $f->twoFactor->enabled['bob'] = true;
    $after = signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456')[1];
    check($after['secretkey'] !== $again['secretkey'] && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'a full sign-in never inherits the key of an enrolling session');
    $f->cleanup();
};

$tests['a granted user with mandatory two-factor authentication enrolls, an optional one does not'] = function () {
    $f = new Fixture();
    $f->store(['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => true], 'carol' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false]]);
    check(signIn($f, 'alice')[1]['two_factor_setup_required'] === true && $f->row('alice')['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'alice must enroll');
    check(signIn($f, 'carol')[1]['two_factor_setup_required'] === false, 'carol must not');
    $f->cleanup();
};

$tests['the middleware refuses unknown, suspended, expired and revoked sessions'] = function () {
    $f = new Fixture();
    $alice = signIn($f, 'alice')[1];
    $session = ['user' => 'alice', 'secretkey' => $alice['secretkey']];
    [$status, , $seen] = $f->request('GET', '/v2/trunks', $session);
    check($status === 200 && $seen->getAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE) === ['trunks', 'phones'] && $seen->getAttribute(NETHVOICE_ADMINISTRATOR_ATTRIBUTE) === false, 'alice must pass');
    $f->store(['alice' => ['permissions' => ['users'], 'read_only' => true, 'two_factor_required' => false]]);
    [, , $seen] = $f->request('GET', '/v2/users', $session);
    check($seen->getAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE) === ['users'] && $seen->getAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE) === ['users'], 'a change of the file applies at the next request');
    $f->store([]);
    check($f->request('GET', '/v2/users', $session)[0] === 403, 'a removed grant must refuse the session at once');
    check($f->request('GET', '/v2/users', ['user' => 'alice', 'secretkey' => sha1('x')])[0] === 403, 'a wrong key');
    $f->administrator = '';
    [$status, $body] = $f->request('GET', '/v2/users', $session);
    check($status === 404 && $body === ['code' => 'not_enabled', 'message' => 'Not found'], 'without an administrator every v2 path is not found');
    check($f->request('POST', '/signin', null)[0] === 404, 'and the sign-in too');
    check($f->request('GET', '/testauth', null)[0] === 200, 'the previous interface keeps working');
    $f->cleanup();
};

// Housekeeping

$tests['the housekeeping forgets, suspends and refreshes the sessions'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['bob'] = true;
    foreach (['alice', 'carol'] as $user) { signIn($f, $user); }
    signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456');
    $f->key('k1', 'carol');
    $f->key('k2', 'alice');
    check($f->admins()->sync() === true && count($f->managed()) === 3, 'a housekeeping that keeps everyone');
    $f->store(['alice' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false]]);
    check($f->admins()->sync() === true && $f->row('carol') === null && $f->revoked('k1') !== null && $f->row('alice')['sections'] === 'nethvoice:users', 'carol forgotten with her keys, alice refreshed');
    $session = $f->row('alice')['password_sha1'];
    $f->responses['list-users'] = users([['user' => 'alice', 'display_name' => 'Alice', 'locked' => true], 'Bob']);
    check($f->admins()->sync() === true && $f->row('alice')['sections'] === '' && $f->row('alice')['password_sha1'] !== $session && $f->revoked('k2') === null, 'a locked user is suspended, the keys kept');
    $f->responses['list-users'] = users(['alice', 'Bob']);
    check($f->admins()->sync() === true && $f->row('alice')['sections'] === 'nethvoice:users', 'unlocking restores the access');
    $f->responses['list-users'] = reply(500, null);
    check($f->admins()->sync() === false && $f->row('alice')['sections'] === 'nethvoice:users', 'an unreachable domain changes nothing');
    $f->responses['list-users'] = users(['Bob']);
    check($f->admins()->sync() === true && $f->row('alice') === null && $f->revoked('k2') !== null && !isset($f->stored()['alice']), 'a user deleted from the domain loses the session, the keys and the grant');
    file_put_contents($f->file(), 'broken');
    signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456');
    check($f->admins()->sync() === false && $f->row('Bob')['sections'] === 'nethvoice:superadmin', 'an unreadable file keeps the administrator');
    $f->administrator = '';
    check($f->admins()->sync() === false && $f->row('Bob') === null, 'without an administrator every session is forgotten');
    $f->cleanup();
};

$tests['the housekeeping keeps a session that must enroll restricted'] = function () {
    $f = new Fixture();
    $f->store(['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => true]]);
    signIn($f, 'alice');
    check($f->admins()->sync() === true && $f->row('alice')['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'still enrolling');
    $f->store(['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false]]);
    check($f->admins()->sync() === true && $f->row('alice')['sections'] === 'nethvoice:trunks', 'no longer required: the restriction ends');
    $f->cleanup();
};

$tests['deleting a user removes the grant, the session and the keys'] = function () {
    $f = new Fixture();
    signIn($f, 'alice');
    $f->key('k1', 'alice');
    $f->key('k2', 'qa_former');
    $f->admins()->userDeleted('ALICE');
    $f->admins()->userDeleted('qa_former');
    check($f->row('alice') === null && !isset($f->stored()['alice']) && $f->revoked('k1') !== null && $f->revoked('k2') !== null, 'everything of the deleted users must go');
    $reasons = $f->db->query("SELECT reason FROM rest_api_key_audit WHERE event = 'revoked' ORDER BY id")->fetchAll(PDO::FETCH_COLUMN);
    check($reasons === ['user_deleted', 'user_deleted'], 'revoked once as user deleted: ' . json_encode($reasons));
    $f->cleanup();
};

$tests['the administrator phones follow the access of their users'] = function () {
    $f = new Fixture();
    $calls = [];
    $admins = function () use ($f, &$calls) { return $f->admins()->onRevoke(function (array $changes, ?array $keep) use (&$calls) { $calls[] = [$changes, $keep]; }); };
    $changes = function () use (&$calls) { return array_values(array_filter(array_column($calls, 0))); };
    signIn($f, 'alice');
    $access = fn(array $permissions, bool $readOnly = false) => ['permissions' => $permissions, 'read_only' => $readOnly, 'two_factor_required' => false];
    check($admins()->update('alice', $access(['trunks', 'users']))[0] === 200 && $changes() === [], 'keeping the trunks section');
    check($admins()->update('alice', $access(['trunks'], true))[0] === 200 && $changes() === [['alice' => 'rotate']], 'read-only trunks cannot call: only the phone of alice rotates');
    check($admins()->update('alice', $access(['users']))[0] === 200 && count($changes()) === 1, 'no trunk calls to lose');
    $calls = [];
    check($admins()->update('alice', $access(['trunks']))[0] === 200 && $admins()->sync() && $changes() === [], 'gaining them and a housekeeping without changes');
    $keep = array_values(array_filter(array_column($calls, 1)));
    check(count($keep) === 1 && in_array('Bob', $keep[0], true) && in_array('alice', $keep[0], true), 'the housekeeping keeps the phones of the administrators: ' . json_encode($calls));
    $calls = [];
    check($admins()->resetTwoFactor('ALICE', 'Bob')[0] === 200 && $changes() === [['alice' => 'rotate']], 'a reset second factor rotates the phone of the user');
    $calls = [];
    check($admins()->remove('alice')[0] === 200 && $changes() === [['alice' => 'delete']], 'removing the user removes its phone');
    $calls = [];
    check($admins()->userDeleted('Erin') === true && $changes() === [['erin' => 'delete']], 'a user deleted from the domain loses its phone');
    $failing = $f->admins()->onRevoke(function () { throw new RuntimeException('Asterisk is down'); });
    signIn($f, 'carol');
    check($failing->remove('carol') === [200, ['removed' => true], []], 'a failed rotation must not block the removal');
    $f->cleanup();
};

// External user domain

$tests['an external user domain signs in, lists and searches through LDAP'] = function () {
    $f = new Fixture();
    $f->url = '';
    $f->administrator = 'Administrator@AD';
    $f->external = new FakeDirectory([
        'administrator@ad' => ['user' => 'Administrator@AD', 'display_name' => null, 'locked' => false],
        'mario.rossi' => ['user' => 'mario.rossi', 'display_name' => 'Mario Rossi', 'locked' => false],
        'anna' => ['user' => 'anna', 'display_name' => 'Anna Neri', 'locked' => true],
    ]);
    $f->store(['mario.rossi' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false]]);
    check(signIn($f, 'mario.rossi')[1]['permissions'] === ['users'], 'a granted user signs in');
    check(signIn($f, 'anna') === adminsSignInError(401, 'invalid_credentials'), 'a user not granted');
    [$status, $control] = $f->admins()->overview();
    check($status === 200 && $control['manageable'] === false && $control['reason'] === 'external' && array_column($control['admins'], 'username') === ['Administrator@AD', 'mario.rossi'], 'unexpected overview: ' . json_encode($control));
    [, $found] = $f->admins()->candidates('a');
    check(array_column($found['candidates'], 'username') === ['anna'] && $found['candidates'][0]['locked'] === true, 'the administrator and the granted users are left out: ' . json_encode($found));
    check($f->admins()->grant(['username' => 'anna', 'permissions' => ['phones'], 'read_only' => false, 'two_factor_required' => false])[0] === 201, 'an existing user is granted');
    check($f->admins()->create(['username' => 'new', 'permissions' => ['phones'], 'read_only' => false, 'two_factor_required' => false, 'account' => ['display_name' => 'New', 'password' => PASSWORD]]) === adminsError(409, 'domain_not_manageable'), 'no account is created in an external domain');
    $f->external->down = true;
    check($f->admins()->candidates('')[1]['code'] === 'domain_unavailable' && signIn($f, 'mario.rossi') === adminsSignInError(503, 'domain_unavailable'), 'an unreachable directory');
    $f->cleanup();
};

$tests['the overview tells which users have an extension'] = function () {
    $f = new Fixture();
    $f->store([
        'alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false],
        'bob' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false],
    ]);
    [, $control] = $f->admins()->overview();
    check(array_unique(array_column($control['admins'], 'has_extension')) === [null], 'unknown without the users table: ' . json_encode($control['admins']));
    $f->db->exec("CREATE TABLE userman_users (id INTEGER PRIMARY KEY, username TEXT NOT NULL, default_extension TEXT NULL)");
    $f->db->exec("INSERT INTO userman_users (username, default_extension) VALUES ('Alice', '201'), ('bob', 'none')");
    [, $control] = $f->admins()->overview();
    $extensions = array_change_key_case(array_column($control['admins'], 'has_extension', 'username'));
    check($extensions['alice'] === true && $extensions['bob'] === false, 'unexpected extensions: ' . json_encode($extensions));
    $f->cleanup();
};

$tests['the LDAP filters are escaped'] = function () {
    check(domainDirectoryEscape('a*b(c)\\d' . "\0") === 'a\\2ab\\28c\\29\\5cd\\00', 'unexpected escape');
    check(domainDirectoryAny('uid', ['x*)(uid=*']) === '(uid=x\\2a\\29\\28uid=\\2a)', 'unexpected filter: ' . domainDirectoryAny('uid', ['x*)(uid=*']));
    $unconfigured = new LdapDomainDirectory('', '389', 'cn=reader', 'x', '', 'ad');
    check($unconfigured->authenticate('alice', '') === false && $unconfigured->authenticate('alice', PASSWORD) === null && $unconfigured->users(['alice']) === null && $unconfigured->search('a', 5) === null, 'an unconfigured directory is unavailable and never accepts an empty password');
};

$tests['a password with control characters is a wrong password, the same for existing and unknown users'] = function () {
    foreach (['' => 'portal', 'external' => 'external'] as $mode) {
        $f = new Fixture();
        if ($mode === 'external') {
            $f->url = '';
            $f->external = new FakeDirectory(['alice' => ['user' => 'alice', 'display_name' => 'Alice', 'locked' => false]]);
        }
        $existing = signIn($f, 'alice', "Invented\0Secret");
        $unknown = signIn($f, 'nobody', "Invented\0Secret", '192.0.2.20');
        check($existing === adminsSignInError(401, 'invalid_credentials') && $unknown === $existing, "$mode: unexpected answers: " . json_encode([$existing, $unknown]));
        check(signIn($f, 'alice', "tab\tinside", '192.0.2.21') === $existing && signIn($f, 'alice', "del\x7f", '192.0.2.22') === $existing, "$mode: control characters");
        check($f->portalCalls === [] && ($f->external === null || $f->external->calls === []), "$mode: the password must not reach the user domain");
        for ($i = 1; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
            signIn($f, 'alice', "x\0", '192.0.2.10');
        }
        check(signIn($f, 'alice')[0] === 429, "$mode: the attempts are counted by the throttle");
        $f->cleanup();
    }
    $f = new Fixture();
    $f->db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at) VALUES (?, ?, ?)')->execute(['alice', DOMAIN, '2026-01-01 00:00:00']);
    check($f->admins()->verifyPassword('alice', "Invented\0", '192.0.2.10') === [400, ['code' => 'incorrect_password', 'message' => ADMINS_SIGNIN_MESSAGES['incorrect_password'], 'field' => 'password'], []] && $f->portalCalls === [], 'the own password check refuses control characters without asking the domain');
    $f->cleanup();
};

$tests['failures spread over many addresses throttle the account, never from its known addresses'] = function () {
    $f = new Fixture();
    check(signIn($f, 'alice', PASSWORD, '192.0.2.200')[0] === 200, 'alice signs in from her usual address');
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT_WIDE; $i++) {
        check(signIn($f, 'alice', 'wrong', '203.0.113.' . $i)[0] === 401, 'a wrong password from a new address');
    }
    $f->now += 20;
    check(signIn($f, 'alice', PASSWORD, '203.0.113.250') === adminsSignInError(429, 'too_many_attempts', ['Retry-After' => (string) (ADMINS_FAILURE_WINDOW - 20)]), 'a new address is refused once the account-wide limit is reached');
    check(signIn($f, 'alice', PASSWORD, '192.0.2.200')[0] === 200, 'the known address of alice is not refused');
    check(signIn($f, 'carol', PASSWORD, '203.0.113.251')[0] === 200, 'other accounts are not affected');
    $f->now += ADMINS_FAILURE_WINDOW;
    check(signIn($f, 'alice', PASSWORD, '203.0.113.252')[0] === 200, 'the refusal ends with the window: it is never a lockout');
    $stored = (string) file_get_contents($f->directory . '/signin-failures.json');
    check(!str_contains($stored, 'alice') && !str_contains($stored, '192.0.2'), 'the known addresses are stored hashed');
    $f->now += ADMINS_KNOWN_ADDRESS_LIFETIME;
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT_WIDE; $i++) {
        signIn($f, 'alice', 'wrong', '198.51.100.' . $i);
    }
    check(signIn($f, 'alice', PASSWORD, '192.0.2.200')[0] === 429, 'an address known too long ago is no longer exempt');
    $f->cleanup();
};

$tests['wrong second factor codes count towards the account-wide limit'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['alice'] = true;
    $f->twoFactor->verify = [400, ['message' => 'invalid_otp'], []];
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT_WIDE; $i++) {
        check(signIn($f, 'alice', PASSWORD, '203.0.113.' . $i, '000000') === adminsSignInError(401, 'invalid_otp'), 'a wrong code');
    }
    $f->twoFactor->verify = [200, ['status' => true, 'enabled_now' => false], []];
    check(signIn($f, 'alice', PASSWORD, '203.0.113.200', '123456')[0] === 429, 'codes guessed from many addresses throttle the account');
    $f->cleanup();
};

$tests['the administrators lock fails closed'] = function () {
    $f = new Fixture();
    $admins = new Admins($f->db, SECRET, new UsersAdminClient('', fn() => '', fn() => reply(500, null)), null, $f->adminStore(), 'Bob', DOMAIN, $f->directory . '/missing/dir/lock', $f->directory . '/signin-failures.json');
    $thrown = false;
    try {
        $admins->signOut('alice');
    } catch (RuntimeException $e) {
        $thrown = str_contains($e->getMessage(), 'lock');
    }
    check($thrown, 'work must not run without the lock');
    $f->cleanup();
};

// Own password

$tests['the password check of a signed-in administrator answers 400 and shares the sign-in throttle'] = function () {
    $f = new Fixture();
    $admins = $f->admins();
    $incorrect = [400, ['code' => 'incorrect_password', 'message' => 'Incorrect password', 'field' => 'password'], []];
    check($admins->verifyPassword('alice', PASSWORD, '192.0.2.10') === null, 'the right password must pass');
    foreach ([['alice', 'wrong'], ['alice', ''], ['alice', null], ['admin', 'Admin-Password-1'], ['support-abc123', 'Support-Password-1'], ['carol', PASSWORD . 'x']] as [$user, $password]) {
        check($admins->verifyPassword($user, $password, '192.0.2.11') === $incorrect, json_encode([$user, $password]) . ' must be an incorrect password');
    }
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        $admins->verifyPassword('dave', 'wrong', '192.0.2.12');
    }
    check($admins->verifyPassword('dave', PASSWORD, '192.0.2.12')[0] === 429, 'repeated failures must be throttled');
    $f->cleanup();
};

$tests['an administrator changes their own password through the user domain'] = function () {
    $f = new Fixture();
    signIn($f, 'alice');
    $before = $f->row('alice');
    $f->portalCalls = [];
    $f->portalResponses['change-password'] = ['status' => 200, 'data' => ['status' => 'success', 'message' => 'password_changed']];
    $new = 'Brand-New-Pass-7';
    check($f->admins()->changePassword('alice', ['current_password' => PASSWORD, 'new_password' => $new], '192.0.2.30') === [204, null, []], 'the password must be changed');
    check($f->portalCalls[1] === ['change-password', ['current_password' => PASSWORD, 'new_password' => $new], 'user-token-alice'] && $f->row('alice') === $before, 'changed with the session of the user, the key kept');
    $f->portalResponses['change-password'] = ['status' => 200, 'data' => ['status' => 'failure', 'message' => 'error_password_history']];
    $refused = $f->admins()->changePassword('alice', ['current_password' => PASSWORD, 'new_password' => $new], '192.0.2.30');
    check($refused[0] === 422 && $refused[1]['code'] === 'password_history', 'the reasons of the domain: ' . json_encode($refused));
    check($f->admins()->changePassword('alice', ['current_password' => PASSWORD, 'new_password' => PASSWORD], '192.0.2.30')[1]['code'] === 'password_same', 'the same password');
    $f->url = '';
    $f->external = new FakeDirectory([]);
    check($f->admins()->passwordStatus() === [200, ['manageable' => false, 'reason' => 'external'], []] && $f->admins()->changePassword('alice', ['current_password' => PASSWORD, 'new_password' => $new], '192.0.2.30') === adminsError(409, 'domain_not_manageable'), 'an external domain');
    $f->cleanup();
};


// Security review follow-up

$tests['a mandatory second factor applies to live sessions whenever the requirement appears'] = function () {
    $f = new Fixture();
    $alice = signIn($f, 'alice')[1];
    $carol = signIn($f, 'carol')[1];
    $session = ['user' => 'alice', 'secretkey' => $alice['secretkey']];
    check($f->request('GET', '/v2/trunks', $session)[0] === 200, 'a password-only session without requirement is full');
    $f->store(['alice' => ['permissions' => ['trunks', 'phones'], 'read_only' => false, 'two_factor_required' => true], 'carol' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false]]);
    [$status, $body] = $f->request('GET', '/v2/trunks', $session);
    check($status === 403 && $body['code'] === 'two_factor_setup_required', 'a requirement added to the file must restrict the live session: ' . $status);
    [$status, , $seen] = $f->request('GET', '/v2/me', $session);
    check($status === 200 && $seen->getAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE) === true, 'the restricted session can still enroll');
    check($f->admins()->sync() === true && $f->row('alice')['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'the housekeeping aligns the cached sections');

    $f->administrator = 'carol';
    $f->store(['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false]]);
    [$status, $body] = $f->request('GET', '/v2/users', ['user' => 'carol', 'secretkey' => $carol['secretkey']]);
    check($status === 403 && $body['code'] === 'two_factor_setup_required', 'a password-only session of a user who becomes the administrator must enroll first: ' . $status);

    $f->administrator = 'Bob';
    $f->twoFactor->enabled['alice'] = true;
    $verified = signIn($f, 'alice', PASSWORD, '192.0.2.10', '123456')[1];
    $f->store(['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => true]]);
    check($f->request('GET', '/v2/trunks', ['user' => 'alice', 'secretkey' => $verified['secretkey']])[0] === 200, 'a session opened with the second factor stays full');
    check($verified['secretkey'] !== $alice['secretkey'], 'a session verified with the second factor never shares a password-only key');
    $f->cleanup();
};

$tests['a wrong code at the sign-in counts as a failed attempt'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['alice'] = true;
    $f->twoFactor->verify = [400, ['message' => 'invalid_otp'], []];
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        check(signIn($f, 'alice', PASSWORD, '192.0.2.10', '000000')[1]['code'] === 'invalid_otp', 'a wrong code');
    }
    $f->twoFactor->verify = [200, ['status' => true, 'enabled_now' => false], []];
    check(signIn($f, 'alice', PASSWORD, '192.0.2.10', '123456')[0] === 429, 'wrong codes must throttle the account on that address');
    check(signIn($f, 'alice', PASSWORD, '192.0.2.11', '123456')[0] === 200, 'another address is not locked out');
    $f->cleanup();
};

$tests['resetting the second factor ends the sessions and revokes the API keys'] = function () {
    $f = new Fixture();
    $f->twoFactor->enabled['alice'] = true;
    $alice = signIn($f, 'alice', PASSWORD, '192.0.2.10', '123456')[1];
    $f->key('k1', 'alice');
    check($f->admins()->resetTwoFactor('ALICE', 'Bob') === [200, null, []], 'the reset');
    check($f->request('GET', '/v2/trunks', ['user' => 'alice', 'secretkey' => $alice['secretkey']])[0] === 403, 'the session must end');
    $reasons = $f->db->query("SELECT reason FROM rest_api_key_audit WHERE event = 'revoked'")->fetchAll(PDO::FETCH_COLUMN);
    check($f->revoked('k1') !== null && $reasons === ['two_factor_reset'], 'the keys must be revoked: ' . json_encode($reasons));
    $f->cleanup();
};

$tests['the reset from the cluster administration ends the sessions of the administrator and requires a new enrollment'] = function () {
    $f = new Fixture();
    $bob = signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456')[1];
    $alice = signIn($f, 'alice')[1];
    $f->key('k1', 'Bob');
    $f->key('k2', 'alice');
    check($f->admins()->resetTwoFactor('bob', 'alice')[1]['code'] === 'own_account', 'the REST reset still refuses the administrator');
    check($f->twoFactor->enabled['bob'] === true, 'the refused reset must not disable the second factor');

    check($f->admins()->resetAdministratorTwoFactor() === 'reset', 'the reset');
    check($f->twoFactor->enabled['bob'] === false && end($f->twoFactor->calls) === ['disable', 'Bob'], 'the second factor must be disabled');
    check($f->request('GET', '/v2/trunks', ['user' => 'Bob', 'secretkey' => $bob['secretkey']])[0] === 403, 'the session must end');
    $verified = $f->db->query("SELECT two_factor_verified_at FROM rest_domain_admins WHERE username = 'Bob'")->fetchColumn();
    check($verified === null, 'the session must no longer count as verified');
    check($f->revoked('k1') !== null && $f->revoked('k2') === null, 'only the keys of the administrator must be revoked');
    check($f->request('GET', '/v2/trunks', ['user' => 'alice', 'secretkey' => $alice['secretkey']])[0] === 200, 'the other sessions stay');

    $session = signIn($f, 'bob')[1];
    check(isset($session['secretkey']), 'the administrator signs in with the password');
    [$status, $body] = $f->request('GET', '/v2/trunks', ['user' => 'Bob', 'secretkey' => $session['secretkey']]);
    check($status === 403 && $body['code'] === 'two_factor_setup_required', 'and must enroll again: ' . $status);

    check($f->admins()->resetAdministratorTwoFactor() === 'reset', 'a reset without a second factor is done anyway');
    check($f->request('GET', '/v2/me', ['user' => 'Bob', 'secretkey' => $session['secretkey']])[0] === 403, 'and ends the sessions anyway');
    $f->cleanup();
};

$tests['the FreePBX session of the administrator ends with its REST session'] = function () {
    $f = new Fixture();
    $lookup = fn(string $username) => freepbxSessionLookup($f->db, $username);
    $open = function () use ($f, $lookup) {
        $session = signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456')[1];
        $f->freepbx()->ensure('Bob');
        $row = $lookup('Bob');
        return [$session, [FREEPBX_SESSION_BINDING => freepbxSessionBindingOf('Bob', $row['password_sha1'], $row['key_issued_at'])]];
    };
    $allowed = fn(array $session, ?string $administrator = 'Bob', ?int $now = null) => freepbxSessionAllowed($session, $lookup, $administrator, $now ?? $f->now);

    [, $session] = $open();
    check($allowed($session) && $allowed($session, 'BOB'), 'the session opened by the administrator is valid');
    check($allowed(['AMP_user' => 'admin'], ''), 'a session of the previous wizard carries no binding and is not checked');
    check(!$allowed($session, 'Bob', $f->now + NETHVOICE_ADMIN_KEY_LIFETIME), 'it ends when the REST session expires');
    check(!$allowed($session, 'carol') && !$allowed($session, ''), 'it ends when someone else, or nobody, is the administrator');
    check(!freepbxSessionAllowed($session, function () { throw new RuntimeException('down'); }, 'Bob', $f->now), 'it ends when it cannot be checked');
    foreach ([[], ['username' => 'Bob'], 'Bob', null] as $binding) {
        check(!$allowed([FREEPBX_SESSION_BINDING => $binding]), 'a malformed binding ends the session: ' . json_encode($binding));
    }

    $f->admins()->signOut('Bob');
    check(!$allowed($session), 'it ends at the sign-out');

    [, $session] = $open();
    $f->db->exec("UPDATE ampusers SET sections = '' WHERE username = 'Bob'");
    check(!$allowed($session), 'it ends when the session is suspended');
    $f->db->exec("UPDATE ampusers SET sections = 'nethvoice:superadmin' WHERE username = 'Bob'");

    check($f->admins()->resetAdministratorTwoFactor() === 'reset' && !$allowed($session), 'it ends at the two-factor reset');
    $pending = signIn($f, 'bob')[1];
    $row = $lookup('Bob');
    $enrolling = [FREEPBX_SESSION_BINDING => freepbxSessionBindingOf('Bob', $row['password_sha1'], $row['key_issued_at'])];
    check(!$allowed($enrolling), 'a session that must enroll never opens the FreePBX GUI');
    $f->twoFactor->enabled['bob'] = true;
    check($f->admins()->enrollTwoFactor('Bob', $pending['secretkey']) !== null && $lookup('Bob')['password_sha1'] !== $row['password_sha1'], 'the enrollment rotates the key');
    check(!$allowed($enrolling), 'a session bound to the key before the enrollment stays ended');

    [, $session] = $open();
    check($allowed($session), 'a new session after the enrollment is valid');
    $f->administrator = 'carol';
    check($f->admins()->sync() === true && $lookup('Bob') === null && !$allowed($session, 'carol'), 'it ends when the administrator is replaced and the session forgotten');
    check($f->accounts() === ['pbx-carol' => 'carol'] && in_array('Bob', $f->ended, true), 'the FreePBX account moves to the new administrator: ' . json_encode($f->accounts()));
    $f->cleanup();
};

$tests['the administrator and the administrators with full access that is not read-only get their own FreePBX account'] = function () {
    $f = new Fixture();
    $admin = $f->row('admin');
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol', 'dave', 'erin']);
    check($f->admins()->sync() === true && $f->accounts() === ['pbx-bob' => 'Bob'], 'only the administrator at first: ' . json_encode($f->accounts()));
    $row = $f->row('pbx-bob');
    check($row['sections'] === FREEPBX_ACCOUNT_SECTIONS && freepbxAccountPasswordUnusable($row['password_sha1']) && strlen($row['password_sha1']) <= 40, 'a full FreePBX account without a usable password: ' . json_encode($row));
    $full = ['permissions' => ['full_access'], 'read_only' => false, 'two_factor_required' => false];
    check($f->admins()->grant(['username' => 'dave'] + $full)[0] === 201 && isset($f->accounts()['pbx-dave']), 'full access creates the account');
    check($f->admins()->grant(['username' => 'erin', 'read_only' => true] + $full)[0] === 201 && !isset($f->accounts()['pbx-erin']), 'read-only full access does not');
    check($f->admins()->update('carol', $full)[0] === 200 && isset($f->accounts()['pbx-carol']), 'full access that is no longer read-only creates it');
    $f->ended = [];
    check($f->admins()->update('carol', ['read_only' => true] + $full)[0] === 200 && !isset($f->accounts()['pbx-carol']) && $f->row('pbx-carol') === null && $f->ended === ['carol'], 'full access made read-only removes it and its sessions');
    check($f->admins()->update('dave', ['permissions' => ['users', 'trunks']] + $full)[0] === 200 && $f->row('pbx-dave') === null && $f->ended === ['carol', 'dave'], 'limited sections remove it');
    check($f->admins()->update('dave', $full)[0] === 200 && $f->row('pbx-dave') !== null, 'full access again');
    check($f->admins()->remove('dave')[0] === 200 && $f->row('pbx-dave') === null && end($f->ended) === 'dave', 'removing the access removes it');
    check($f->admins()->update('alice', $full)[0] === 200 && $f->row('pbx-alice') !== null, 'alice gets full access');
    check($f->admins()->userDeleted('ALICE') === true && $f->row('pbx-alice') === null && end($f->ended) === 'ALICE', 'a deleted user loses it');
    check($f->admins()->update('erin', $full)[0] === 200 && $f->row('pbx-erin') !== null, 'erin gets full access');
    $f->responses['list-users'] = users(['Bob', 'carol']);
    check($f->admins()->sync() === true && $f->row('pbx-erin') === null && $f->accounts() === ['pbx-bob' => 'Bob'], 'a user missing from the domain loses it at the housekeeping: ' . json_encode($f->accounts()));
    check($f->row('admin') === $admin, 'the local admin account is untouched');
    $f->cleanup();
};

$tests['the housekeeping restores a FreePBX account changed from the FreePBX administrators page'] = function () {
    $f = new Fixture();
    $f->store(['carol' => ['permissions' => ['full_access'], 'read_only' => false, 'two_factor_required' => false]]);
    $f->local('pbx-tech', 'Tech-Password-1', '*');
    $tech = $f->row('pbx-tech');
    check($f->admins()->sync() === true && $f->accounts() === ['pbx-bob' => 'Bob', 'pbx-carol' => 'carol'], 'the accounts: ' . json_encode($f->accounts()));
    $f->db->exec("UPDATE ampusers SET password_sha1 = '" . sha1('Known-Password-1') . "', sections = 'nethvoice:users' WHERE username = 'pbx-carol'");
    $f->db->exec("DELETE FROM ampusers WHERE username = 'pbx-bob'");
    check($f->admins()->sync() === true, 'the housekeeping');
    $carol = $f->row('pbx-carol');
    check($carol['sections'] === '*' && freepbxAccountPasswordUnusable($carol['password_sha1']), 'the password and the sections are restored: ' . json_encode($carol));
    check($f->row('pbx-bob') !== null && freepbxAccountPasswordUnusable($f->row('pbx-bob')['password_sha1']), 'a deleted account is created again');
    check($f->row('pbx-tech') === $tech && !isset($f->accounts()['pbx-tech']), 'a local account with the prefix is not managed');
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol', 'tech']);
    check($f->admins()->grant(['username' => 'tech', 'permissions' => ['full_access'], 'read_only' => false, 'two_factor_required' => false])[0] === 201, 'tech is granted');
    check($f->row('pbx-tech') === $tech && !isset($f->accounts()['pbx-tech']), 'an account is never made over a local account of the same name');
    $f->cleanup();
};

$tests['a FreePBX account is created once, with a name that fits'] = function () {
    $f = new Fixture();
    check($f->freepbx()->ensure('Bob') === 'pbx-bob' && $f->freepbx()->ensure('BOB') === 'pbx-bob' && $f->accounts() === ['pbx-bob' => 'Bob'], 'one account per owner, any case');
    check($f->freepbx()->ensure(str_repeat('a', 187)) === null && $f->freepbx()->ensure('') === null && count($f->accounts()) === 1, 'no account when the name does not fit');
    $f->db->exec("INSERT INTO rest_freepbx_accounts (username, owner, created_at) VALUES ('pbx-old-carol', 'carol', '2026-01-01 00:00:00')");
    check($f->freepbx()->ensure('carol') === 'pbx-carol' && $f->accounts() === ['pbx-bob' => 'Bob', 'pbx-carol' => 'carol'], 'an account of an earlier name is replaced');
    $f->db->exec("CREATE TRIGGER refuse_dave BEFORE INSERT ON ampusers WHEN NEW.username = 'pbx-dave' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    check($f->freepbx()->ensure('dave') === null && !isset($f->accounts()['pbx-dave']), 'an account row that cannot be written leaves no entry behind');
    $f->cleanup();
};

$tests['the FreePBX accounts follow a change of the administrator'] = function () {
    $f = new Fixture();
    $f->store(['carol' => ['permissions' => ['full_access'], 'read_only' => false, 'two_factor_required' => false]]);
    check($f->admins()->sync() === true && array_keys($f->accounts()) === ['pbx-bob', 'pbx-carol'], 'before');
    $f->administrator = '';
    check($f->admins()->revokeAccess('Bob') === false && $f->row('pbx-bob') === null && $f->ended === ['Bob'], 'the revoked administrator loses it at once');
    check($f->admins()->revokeAccess('carol') === false && $f->row('pbx-carol') === null, 'without an administrator nobody keeps one');
    $f->administrator = 'Bob';
    $f->ended = [];
    check($f->admins()->sync() === true && $f->admins()->revokeAccess('carol') === false && $f->row('pbx-carol') !== null && $f->ended === [], 'a full access grant keeps it when its sessions are revoked');
    $f->administrator = 'dave';
    check($f->admins()->sync() === true && array_keys($f->accounts()) === ['pbx-carol', 'pbx-dave'], 'the new administrator gets one, the previous one not: ' . json_encode($f->accounts()));
    $f->administrator = '';
    check($f->admins()->sync() === true && $f->accounts() === [] && $f->row('admin') !== null, 'without an administrator there is none');
    $f->cleanup();
};

$tests['the FreePBX accounts are never credentials'] = function () {
    $f = new Fixture();
    check($f->admins()->sync() === true && $f->row('pbx-bob') !== null, 'the account');
    $hash = $f->row('pbx-bob')['password_sha1'];
    check($f->request('GET', '/trunks', ['user' => 'pbx-bob', 'secretkey' => sha1('pbx-bob' . $hash . SECRET)])[0] === 403, 'not a local account of the REST API, even with its stored hash');
    $f->db->exec("UPDATE ampusers SET password_sha1 = '" . sha1('Known-Password-1') . "' WHERE username = 'pbx-bob'");
    check($f->request('GET', '/trunks', ['user' => 'pbx-bob', 'secretkey' => sha1('pbx-bob' . sha1('Known-Password-1') . SECRET)])[0] === 403, 'nor with a password set from FreePBX');
    check($f->request('GET', '/login', ['user' => 'pbx-bob', 'secretkey' => sha1('pbx-bob' . sha1('Known-Password-1') . SECRET)])[0] === 403, 'nor for the previous wizard');
    check($f->request('GET', '/trunks', ['user' => 'admin', 'secretkey' => sha1('admin' . sha1('Admin-Password-1') . SECRET)])[0] === 200, 'the local admin account still is');
    $f->local('pbx-tech', 'Tech-Password-1', '*');
    check($f->request('GET', '/trunks', ['user' => 'pbx-tech', 'secretkey' => sha1('pbx-tech' . sha1('Tech-Password-1') . SECRET)])[0] === 200, 'and so is a local account that only shares the prefix');
    $f->cleanup();
};

$tests['the FreePBX session of a full access administrator ends with that access or with its account'] = function () {
    $f = new Fixture();
    $full = ['permissions' => ['full_access'], 'read_only' => false, 'two_factor_required' => false];
    $f->store(['alice' => $full]);
    signIn($f, 'alice');
    $f->admins()->sync();
    $row = freepbxSessionLookup($f->db, 'alice');
    check($row['freepbx_account'] === 'pbx-alice' && $row['freepbx_sections'] === '*', 'the lookup returns the account: ' . json_encode($row));
    $session = [FREEPBX_SESSION_BINDING => freepbxSessionBindingOf('alice', $row['password_sha1'], $row['key_issued_at'])];
    check($session[FREEPBX_SESSION_BINDING]['account'] === 'pbx-alice', 'the binding names the account');
    $allowed = fn(array $session) => freepbxSessionAllowed($session, fn($username) => freepbxSessionLookup($f->db, $username), $f->administrator, $f->now, $f->freepbxAccess());
    check($allowed($session), 'a full access administrator keeps the session');
    check(!freepbxSessionAllowed($session, fn($username) => freepbxSessionLookup($f->db, $username), $f->administrator, $f->now), 'the default check reads the real administrators file, missing here');
    $tampered = $session;
    $tampered[FREEPBX_SESSION_BINDING]['account'] = 'pbx-bob';
    check(!$allowed($tampered), 'a binding to another account');
    $f->db->exec("UPDATE ampusers SET sections = 'nethvoice:users' WHERE username = 'pbx-alice'");
    check(!$allowed($session), 'an account whose sections were changed');
    $f->db->exec("DELETE FROM ampusers WHERE username = 'pbx-alice'");
    check(!$allowed($session), 'an account that is gone');
    $f->admins()->sync();
    check($allowed($session), 'restored by the housekeeping');
    $f->store(['alice' => ['read_only' => true] + $full]);
    check(!$allowed($session), 'a grant made read-only ends it at once');
    $f->store(['alice' => ['permissions' => ['users']] + $full]);
    check(!$allowed($session), 'limited sections too');
    $f->store(['alice' => $full]);
    check($allowed($session) && $f->admins()->remove('alice')[0] === 200 && !$allowed($session), 'and the removal');
    $f->store(['alice' => ['two_factor_required' => true] + $full]);
    signIn($f, 'alice');
    $f->db->exec("UPDATE rest_domain_admins SET two_factor_verified_at = NULL WHERE username = 'alice'");
    $f->db->exec("UPDATE ampusers SET sections = 'nethvoice:users' WHERE username = 'alice'");
    $f->admins()->sync();
    $row = freepbxSessionLookup($f->db, 'alice');
    $session = [FREEPBX_SESSION_BINDING => freepbxSessionBindingOf('alice', $row['password_sha1'], $row['key_issued_at'])];
    check(!$allowed($session), 'a mandatory second factor that was not verified');
    $f->db->exec("UPDATE rest_domain_admins SET two_factor_verified_at = '2026-01-01 00:00:00' WHERE username = 'alice'");
    $f->admins()->sync();
    check($allowed($session), 'and once verified');
    $f->cleanup();
};

$tests['a session of the previous wizard that runs as a FreePBX account ends'] = function () {
    $f = new Fixture();
    $f->admins()->sync();
    $owner = fn(string $username) => freepbxAccountOwner($f->db, $username);
    $check = fn($user) => freepbxSessionAllowed(['AMP_user' => $user], fn() => null, 'Bob', $f->now, null, $owner);
    check($check('admin') && $check(null), 'the local admin and a signed-out session are kept');
    check(!$check('pbx-bob') && !$check('PBX-BOB'), 'a FreePBX account signed in from the login form ends');
    $f->local('pbx-tech', 'Tech-Password-1', '*');
    check($check('pbx-tech'), 'a local account that only shares the prefix is kept');
    check(!freepbxSessionAllowed(['AMP_user' => 'pbx-tech'], fn() => null, 'Bob', $f->now), 'without the account check a name with the prefix ends');
    check(!freepbxSessionAllowed(['AMP_user' => 'pbx-tech'], fn() => null, 'Bob', $f->now, null, function () { throw new RuntimeException('down'); }), 'and when it cannot be checked');
    $f->cleanup();
};

$tests['revoking an administrator from the cluster administration ends every access at once'] = function () {
    $f = new Fixture();
    $bob = signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456')[1];
    $alice = signIn($f, 'alice')[1];
    $f->key('k1', 'Bob');
    $f->key('k2', 'alice');
    $row = freepbxSessionLookup($f->db, 'Bob');
    $freepbx = [FREEPBX_SESSION_BINDING => freepbxSessionBindingOf('Bob', $row['password_sha1'], $row['key_issued_at'])];

    check($f->admins()->revokeAccess('BOB') === true, 'the revocation');
    check($f->request('GET', '/v2/trunks', ['user' => 'Bob', 'secretkey' => $bob['secretkey']])[0] === 403, 'the REST session must end');
    check($f->row('Bob')['sections'] === '' && $f->row('Bob')['password_sha1'] !== $row['password_sha1'], 'Tancredi, nethcti-middleware and FreePBX must grant nothing');
    check($f->revoked('k1') !== null && $f->revoked('k2') === null, 'only the keys of the revoked user');
    $reasons = $f->db->query("SELECT reason FROM rest_api_key_audit WHERE event = 'revoked'")->fetchAll(PDO::FETCH_COLUMN);
    check($reasons === ['administrator_revoked'], 'the audit names the reason: ' . json_encode($reasons));
    check(!freepbxSessionAllowed($freepbx, fn($username) => freepbxSessionLookup($f->db, $username), 'Bob', $f->now), 'the FreePBX session must end');
    check($f->request('GET', '/v2/trunks', ['user' => 'alice', 'secretkey' => $alice['secretkey']])[0] === 200, 'the other sessions stay');
    check($f->admins()->revokeAccess('erin') === false, 'a user without a session has nothing to revoke');
    $f->cleanup();
};

$tests['the reset from the cluster administration needs an administrator and the two-factor service'] = function () {
    $f = new Fixture();
    $bob = signIn($f, 'bob', PASSWORD, '192.0.2.10', '123456')[1];
    $f->twoFactor->down = true;
    check($f->admins()->resetAdministratorTwoFactor() === 'two_factor_unavailable', 'an unreachable service fails');
    check($f->request('GET', '/v2/trunks', ['user' => 'Bob', 'secretkey' => $bob['secretkey']])[0] === 200, 'nothing changes when the service is not reachable');
    $f->twoFactor->down = false;
    $f->administrator = '';
    $calls = count($f->twoFactor->calls);
    check($f->admins()->resetAdministratorTwoFactor() === 'no_administrator', 'no administrator');
    check(count($f->twoFactor->calls) === $calls, 'the service must not be called without an administrator');
    $f->cleanup();
};

$tests['the housekeeping removes the grants of missing users and of the administrator, only on a complete answer'] = function () {
    $f = new Fixture();
    $entry = ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false];
    $f->store(['alice' => $entry, 'carol' => $entry, 'bob' => $entry, 'ghost' => $entry]);
    $f->responses['list-users'] = reply(500, null);
    $f->admins()->sync();
    check(array_keys($f->stored()) === ['alice', 'carol', 'ghost'], 'an unreachable domain removes only the entry of the administrator: ' . json_encode(array_keys($f->stored())));
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol']);
    $f->admins()->sync();
    check(array_keys($f->stored()) === ['alice', 'carol'], 'the missing user must be removed: ' . json_encode(array_keys($f->stored())));

    $f->url = '';
    $f->external = new FakeDirectory(['alice' => ['user' => 'alice', 'display_name' => 'Alice', 'locked' => false]]);
    $f->external->down = true;
    $f->admins()->sync();
    check(array_keys($f->stored()) === ['alice', 'carol'], 'an LDAP directory that cannot answer removes nothing');
    $f->external->down = false;
    $f->admins()->sync();
    check(array_keys($f->stored()) === ['alice'], 'an LDAP directory that answers removes the missing user');
    $f->cleanup();
};

$tests['a deleted user whose grant cannot be removed is reported, and loses sessions and keys anyway'] = function () {
    $f = new Fixture();
    signIn($f, 'alice');
    $f->key('k1', 'alice');
    mkdir($f->directory . '/admins/.admins.lock');
    $removed = $f->admins()->userDeleted('alice');
    rmdir($f->directory . '/admins/.admins.lock');
    check($removed === false && $f->row('alice') === null && $f->revoked('k1') !== null, 'the failure must be returned and the access revoked');
    check(isset($f->stored()['alice']) && $f->admins()->userDeleted('alice') === true && !isset($f->stored()['alice']), 'a later attempt removes the grant');
    $f->cleanup();
};

$tests['names the two-factor client cannot represent are never candidates nor grants'] = function () {
    $f = new Fixture();
    $f->responses['list-users'] = users(['alice', 'Bob', 'mario@ad.example.org', 'a..b', 'administrator', 'guest', 'erin']);
    $names = array_column($f->admins()->candidates('')[1]['candidates'], 'username');
    check($names === ['administrator', 'erin'], 'unexpected candidates: ' . json_encode($names));
    $grant = ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false];
    check($f->admins()->grant(['username' => 'mario@ad.example.org'] + $grant)[0] === 400, 'a name with @ cannot be granted');
    check($f->admins()->grant(['username' => 'guest'] + $grant)[1]['code'] === 'protected_account', 'a reserved name cannot be granted');
    check($f->admins()->grant(['username' => 'administrator'] + $grant)[0] === 201, 'the builtin administrator can be granted');
    $f->cleanup();
};

$tests['an unknown two-factor status fails the sign-in closed'] = function () {
    $f = new Fixture();
    check($f->twoFactor->client()->status('a@b') === null, 'a name the two-factor file cannot hold gives an unknown status');
    $f->twoFactor->down = true;
    foreach (['alice', 'bob'] as $user) {
        check(signIn($f, $user) === adminsSignInError(503, 'two_factor_unavailable'), "$user: an unknown status must refuse the sign-in");
    }
    $f->cleanup();
};

// The second factor of the administration interface is local: nethcti-middleware plays no part

$tests['the sign-in with the second factor works while nethcti-middleware is down, and a code is never accepted twice'] = function () {
    $f = new Fixture();
    $_ENV['NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN'] = 'invented-token';
    $_ENV['NETHVOICE_MIDDLEWARE_PORT'] = '1';
    try {
        $f->useLocalTwoFactor();
        $secret = $f->enroll('Bob');
        check(signIn($f, 'bob') === adminsSignInError(401, 'otp_required'), 'the code is asked');
        $code = $f->code($secret);
        $signed = signIn($f, 'bob', PASSWORD, '192.0.2.10', $code);
        check($signed[0] === 200 && $signed[1]['two_factor_setup_required'] === false && $signed[1]['administrator'] === true, 'the administrator signs in without nethcti-middleware: ' . json_encode($signed));
        check(signIn($f, 'bob', PASSWORD, '192.0.2.11', $code) === adminsSignInError(401, 'invalid_otp'), 'the same code is refused the second time');
        check(signIn($f, 'carol')[0] === 200, 'a user without a second factor signs in as before');
    } finally {
        unset($_ENV['NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN'], $_ENV['NETHVOICE_MIDDLEWARE_PORT']);
        $f->cleanup();
    }
};

$tests['locking a user in the user domain leaves the second factor of the administration interface intact'] = function () {
    $f = new Fixture();
    $_ENV['NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN'] = 'invented-token';
    $_ENV['NETHVOICE_MIDDLEWARE_PORT'] = '1';
    try {
        $f->useLocalTwoFactor();
        $f->enroll('alice');
        $before = $f->twoFactorFile();
        // What PATCH /v2/users/{u} with locked does: the housekeeping, then the CTI revocation (DELETE /admin/2fa/{u}).
        $f->responses['list-users'] = users([['user' => 'alice', 'display_name' => 'Alice', 'locked' => true], 'Bob', 'carol']);
        $f->admins()->sync();
        $level = error_reporting(E_ALL & ~E_WARNING);
        revokeMiddlewareUser('alice');
        error_reporting($level);
        check($f->local->status('alice') === true && $f->twoFactorFile() === $before, 'the second factor of the administration interface must be untouched');
    } finally {
        unset($_ENV['NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN'], $_ENV['NETHVOICE_MIDDLEWARE_PORT']);
        $f->cleanup();
    }
};

$tests['the second factor goes with the grant: removed access, deleted user, stale grant, former administrator'] = function () {
    $f = new Fixture();
    $f->store([
        'alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false],
        'carol' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false],
        'dave' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false],
    ]);
    $f->useLocalTwoFactor();
    foreach (['Bob', 'alice', 'carol', 'dave', 'erin'] as $user) {
        $f->enroll($user);
    }
    check($f->admins()->remove('alice')[0] === 200 && $f->local->status('alice') === false, 'a removed grant deletes the second factor');
    $f->admins()->userDeleted('carol');
    check($f->local->status('carol') === false, 'a deleted user loses the second factor');
    $f->responses['list-users'] = users(['alice', 'Bob', 'carol', 'administrator']);
    check($f->admins()->sync() === true, 'the housekeeping runs');
    check($f->local->status('dave') === false && $f->local->status('erin') === false, 'the housekeeping deletes the second factors of users who are not administrators');
    check($f->local->status('bob') === true, 'the administrator keeps it');
    $f->administrator = 'carol';
    $f->admins()->sync();
    check($f->local->status('bob') === false, 'a former administrator loses it');
    $f->cleanup();
};

$tests['a change of the user domain wipes the two-factor file'] = function () {
    $f = new Fixture();
    $f->useLocalTwoFactor('old.example.org');
    $f->enroll('Bob');
    $local = $f->useLocalTwoFactor();
    check($local->status('bob') === false, 'the entries of another user domain are ignored');
    check($f->admins()->sync() === true, 'the housekeeping runs');
    $data = json_decode($f->twoFactorFile(), true);
    check($data['domain'] === DOMAIN && $data['users'] === [], 'the housekeeping rewrites the file for the current user domain: ' . $f->twoFactorFile());
    $f->cleanup();
};

$tests['resetting the second factor of a granted user or of the administrator removes only the local entry'] = function () {
    $f = new Fixture();
    $f->useLocalTwoFactor();
    $f->enroll('alice');
    $f->enroll('Bob');
    check($f->admins()->resetTwoFactor('alice', 'Bob') === [200, null, []] && $f->local->status('alice') === false, 'the reset of a granted user');
    check($f->admins()->resetAdministratorTwoFactor() === 'reset' && $f->local->status('bob') === false, 'the reset of the administrator');
    chmod($f->directory . '/admins/two-factor.json', 0644);
    check($f->admins()->resetAdministratorTwoFactor() === 'two_factor_unavailable', 'a file that cannot be trusted fails the reset');
    check(signIn($f, 'bob') === adminsSignInError(503, 'two_factor_unavailable'), 'and the sign-in');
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
