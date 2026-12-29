<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// API keys of the administrators: creation, limits, revocation, authentication, rate limit, audit and the bearer path of the REST authenticator, against SQLite.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/AuthMiddleware.php';

use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;

const SERVER_SECRET = 'invented-server-secret';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

class FreePBX {
    public static ?PDO $db = null;
    public static function Database() { return self::$db; }
}

class KeyFixture {
    public PDO $db;
    public int $now = 1800000000;
    public float $rateNow = 1800000000.0;
    public int $bytes = 0;
    public string $directory;
    public array $passwordChecks = [];
    public ?array $passwordAnswer = null;

    public function __construct() {
        $this->db = new PDO('sqlite::memory:');
        $this->db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->db->exec("CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, password_sha1 TEXT NOT NULL, sections TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, domain TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NULL, key_issued_at TEXT NULL, key_used_at TEXT NULL, two_factor_verified_at TEXT NULL)");
        $this->db->exec("CREATE TABLE rest_api_keys (id TEXT PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL, key_public TEXT NOT NULL UNIQUE, key_secret_sha256 TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('read', 'write')), expires_at TEXT NOT NULL, last_used_at TEXT NULL, last_used_ip TEXT NULL, revoked_at TEXT NULL, created_at TEXT NOT NULL)");
        $this->db->exec("CREATE TABLE rest_api_key_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, api_key_id TEXT NULL, username TEXT NULL, event TEXT NOT NULL, reason TEXT NULL, key_name TEXT NULL, key_mode TEXT NULL, ip TEXT NULL, method TEXT NULL, path TEXT NULL, created_at TEXT NOT NULL)");
        $this->admin('alice', 'nethvoice:users;nethvoice:phones');
        $this->admin('boss', 'nethvoice:superadmin');
        $this->db->exec("INSERT INTO ampusers (username, password_sha1, sections) VALUES ('admin', 'x', '*')");
        $this->directory = sys_get_temp_dir() . '/api-keys-' . bin2hex(random_bytes(6));
        mkdir($this->directory);
        FreePBX::$db = $this->db;
    }

    public function admin(string $username, string $sections): void {
        $this->db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute([$username, 'session', $sections]);
        // Sessions opened with the second factor: the administrator must have one.
        $this->db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at, key_issued_at, two_factor_verified_at) VALUES (?, ?, ?, ?, ?)')->execute([$username, 'ns8.example.org', '2026-01-01 00:00:00', gmdate('Y-m-d H:i:s'), gmdate('Y-m-d H:i:s')]);
    }

    public function keys(): ApiKeys {
        return new ApiKeys(
            $this->db,
            $this->directory . '/api-keys.lock',
            new ApiKeyRateLimiter($this->directory . '/rate.json', fn() => $this->rateNow),
            fn() => $this->now,
            function (int $length) { $this->bytes++; return random_bytes($length); },
            fn(string $username) => $this->access($username)
        );
    }

    // Stands for NETHVOICE_ADMIN_USER and the administrators file: the access follows the cached sections of the owner.
    public function access(string $username): ?array {
        $sections = $this->rows('SELECT sections FROM ampusers WHERE username = ?', [$username])[0]['sections'] ?? '';
        // A session restricted to the enrollment keeps the grant of the file: here, the administrator.
        $sections = $sections === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS ? 'nethvoice:superadmin' : $sections;
        $permissions = nethvoiceParseSections($sections);
        if ($permissions === []) {
            return null;
        }
        $administrator = $permissions === [NETHVOICE_SUPERADMIN];
        return ['administrator' => $administrator, 'permissions' => $permissions, 'read_only' => nethvoiceReadOnlySections($sections), 'two_factor_required' => $administrator];
    }

    public function create(string $username, array $body): array {
        return $this->keys()->create($username, $body, function ($password) use ($username) {
            $this->passwordChecks[] = [$username, $password];
            return $this->passwordAnswer;
        });
    }

    public function rows(string $sql, array $args = []): array {
        $stmt = $this->db->prepare($sql);
        $stmt->execute($args);
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    public function audit(): array {
        return array_map(fn($row) => [$row['event'], $row['reason']], $this->rows('SELECT event, reason FROM rest_api_key_audit ORDER BY id'));
    }

    public function cleanup(): void {
        foreach (glob($this->directory . '/*') as $file) {
            unlink($file);
        }
        rmdir($this->directory);
    }
}

function body(string $name = 'CRM', string $mode = 'read', $days = 30): array {
    return ['name' => $name, 'mode' => $mode, 'expires_in_days' => $days, 'password' => 'Invented-Secret-42!'];
}

function app(KeyFixture $f) {
    $app = AppFactory::create();
    $app->setBasePath('/freepbx/rest');
    $app->map(['GET', 'POST', 'DELETE'], '/trunks', function ($request, $response) {
        $response->getBody()->write(json_encode([
            'user' => $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE),
            'permissions' => $request->getAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE),
            'key' => $request->getAttribute(NETHVOICE_API_KEY_ATTRIBUTE),
        ]));
        return $response->withHeader('Content-Type', 'application/json');
    });
    $app->addRoutingMiddleware();
    $app->add(new AuthMiddleware(SERVER_SECRET, $app->getResponseFactory(), fn() => $f->keys(), fn($username) => $f->access($username), fn() => 'boss'));
    $app->addErrorMiddleware(false, false, false);
    return $app;
}

function call($app, string $method, array $headers) {
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/trunks', ['REMOTE_ADDR' => '192.0.2.50']);
    foreach ($headers as $name => $value) {
        $request = $request->withHeader($name, $value);
    }
    $response = $app->handle($request);
    return [$response->getStatusCode(), json_decode((string) $response->getBody(), true), $response];
}

$tests = [];

$tests['the key format is nvk_ with a public and a secret part, and only the salted hash of the secret is kept'] = function () {
    check(apiKeysParse('nvk_' . str_repeat('a', 30) . '.' . str_repeat('b', 60)) === [str_repeat('a', 30), str_repeat('b', 60)], 'a valid key must be parsed');
    foreach (['', 'nvk_', 'myk_' . str_repeat('a', 30) . '.' . str_repeat('b', 60), 'nvk_' . str_repeat('a', 29) . '.' . str_repeat('b', 60), 'nvk_' . str_repeat('A', 30) . '.' . str_repeat('b', 60), 'nvk_' . str_repeat('a', 30) . '.' . str_repeat('b', 60) . "\n"] as $token) {
        check(apiKeysParse($token) === null, 'a malformed key was parsed: ' . json_encode($token));
    }
    check(apiKeysBearer('Bearer nvk_x') === 'nvk_x' && apiKeysBearer('bearer   nvk_x ') === 'nvk_x', 'the bearer scheme is case-insensitive');
    foreach (['', 'Bearer abc', 'Basic nvk_x', 'nvk_x', 'Bearer'] as $header) {
        check(apiKeysBearer($header) === null, 'not an API key bearer: ' . json_encode($header));
    }
    $hash = apiKeysHash('secret', str_repeat("\x01", 16));
    check(preg_match('/^0{1}1(01){15}:[0-9a-f]{64}$/D', $hash) === 1, 'unexpected hash format: ' . $hash);
    check(apiKeysVerify('secret', $hash) && !apiKeysVerify('secreT', $hash) && !apiKeysVerify('secret', 'garbage') && !apiKeysVerify('secret', ''), 'the hash must verify only the same secret');
};

$tests['an administrator creates a key that is shown once and listed without secrets'] = function () {
    $f = new KeyFixture();
    $created = $f->create('alice', body('  CRM integration  ', 'write', 30));
    check($created[0] === 201, 'unexpected status: ' . json_encode($created));
    $key = $created[1];
    check($f->passwordChecks === [['alice', 'Invented-Secret-42!']], 'the password must be checked once');
    check(preg_match('/^nvk_([0-9a-f]{30})\.[0-9a-f]{60}$/D', $key['token'], $m) === 1 && $m[1] === $key['key_public'], 'unexpected token: ' . $key['token']);
    check($key['name'] === 'CRM integration' && $key['mode'] === 'write' && $key['expires_at'] === gmdate('Y-m-d\TH:i:s\Z', $f->now + 30 * 86400) && $key['created_at'] === gmdate('Y-m-d\TH:i:s\Z', $f->now), 'unexpected key: ' . json_encode($key));
    check($key['last_used_at'] === null && $key['revoked_at'] === null && preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/D', $key['id']) === 1, 'unexpected key: ' . json_encode($key));
    $stored = $f->rows('SELECT * FROM rest_api_keys')[0];
    $secret = substr($key['token'], 35);
    check(!str_contains(json_encode($stored), $secret) && apiKeysVerify($secret, $stored['key_secret_sha256']), 'only the hash of the secret must be stored');
    $f->now += 10;
    $f->create('alice', body('Second'));
    $f->create('boss', body('Other owner'));
    $list = $f->keys()->list('alice');
    check($list[0] === 200 && array_column($list[1]['api_keys'], 'name') === ['Second', 'CRM integration'], 'the list must hold only own keys, newest first: ' . json_encode($list));
    check(!str_contains(json_encode($list), 'token') && !str_contains(json_encode($list), 'sha256'), 'the list must not return secrets');
    check(array_keys($list[1]['api_keys'][0]) === ['id', 'name', 'key_public', 'mode', 'expires_at', 'last_used_at', 'last_used_ip', 'revoked_at', 'created_at'], 'unexpected fields');
    check($f->audit() === [['created', null], ['created', null], ['created', null]], 'creations must be audited: ' . json_encode($f->audit()));
    $default = $f->create('alice', ['name' => 'Default', 'mode' => 'read', 'password' => 'x']);
    check($default[1]['expires_at'] === gmdate('Y-m-d\TH:i:s\Z', $f->now + 90 * 86400), 'the default expiry is 90 days');
    $f->cleanup();
};

$tests['invalid requests are refused field by field before the password is checked'] = function () {
    $f = new KeyFixture();
    $cases = [
        [null, 'invalid_request', null],
        [body() + ['scopes' => []], 'invalid_request', null],
        [['mode' => 'read', 'expires_in_days' => 1, 'password' => 'x'], 'name_required', 'name'],
        [body('   '), 'name_required', 'name'],
        [body(str_repeat('a', 101)), 'name_too_long', 'name'],
        [body("CRM\nkey"), 'name_too_long', 'name'],
        [body('CRM', 'delete'), 'mode_required', 'mode'],
        [['name' => 'CRM', 'expires_in_days' => 1, 'password' => 'x'], 'mode_required', 'mode'],
        [body('CRM', 'read', 0), 'expires_in_days_invalid', 'expires_in_days'],
        [body('CRM', 'read', 366), 'expires_in_days_invalid', 'expires_in_days'],
        [body('CRM', 'read', '30'), 'expires_in_days_invalid', 'expires_in_days'],
        [body('CRM', 'read', 1.5), 'expires_in_days_invalid', 'expires_in_days'],
        [['name' => 'CRM', 'mode' => 'read', 'expires_in_days' => 1], 'password_required', 'password'],
        [['name' => 'CRM', 'mode' => 'read', 'expires_in_days' => 1, 'password' => ''], 'password_required', 'password'],
    ];
    foreach ($cases as [$request, $code, $field]) {
        $result = $f->create('alice', $request ?? []);
        if ($request === null) {
            $result = $f->keys()->create('alice', 'not an object', fn() => null);
        }
        check($result[0] === 400 && $result[1]['code'] === $code && ($result[1]['field'] ?? null) === $field, json_encode($request) . ' gave ' . json_encode($result));
    }
    check($f->passwordChecks === [] && $f->rows('SELECT * FROM rest_api_keys') === [], 'nothing must be checked or stored');
    $edge = $f->create('alice', body(str_repeat('é', 100), 'read', 365));
    check($edge[0] === 201, 'a name of 100 characters and 365 days must be accepted: ' . json_encode($edge));
    $f->cleanup();
};

$tests['an administrator whose every section is read-only creates only read keys'] = function () {
    $f = new KeyFixture();
    $verify = function () use ($f) {
        $f->passwordChecks[] = 'checked';
        return null;
    };
    $refused = $f->keys()->create('alice', body('Monitor', 'write'), $verify, false);
    check($refused === apiKeysError(400, 'write_not_allowed', 'mode'), 'a write key must be refused: ' . json_encode($refused));
    check($f->passwordChecks === [] && $f->rows('SELECT * FROM rest_api_keys') === [] && $f->audit() === [], 'a refused key must check nothing and store nothing');
    $read = $f->keys()->create('alice', body('Monitor', 'read'), $verify, false);
    check($read[0] === 201 && $read[1]['mode'] === 'read', 'a read key must be created: ' . json_encode($read));
    $write = $f->keys()->create('alice', body('CRM', 'write'), $verify, true);
    check($write[0] === 201 && $write[1]['mode'] === 'write', 'an administrator who can write must keep creating write keys: ' . json_encode($write));
    $f->cleanup();
};

$tests['a refused password check is returned as is and creates nothing'] = function () {
    $f = new KeyFixture();
    foreach ([
        [400, ['code' => 'incorrect_password', 'message' => 'Incorrect password', 'field' => 'password'], []],
        [429, ['code' => 'too_many_attempts', 'message' => 'Too many failed attempts, try again later'], ['Retry-After' => '120']],
        [503, ['code' => 'domain_unavailable', 'message' => 'The user domain is not reachable'], []],
    ] as $answer) {
        $f->passwordAnswer = $answer;
        check($f->create('alice', body()) === $answer, 'the password answer must be returned: ' . json_encode($answer));
    }
    check($f->rows('SELECT * FROM rest_api_keys') === [] && $f->audit() === [], 'nothing must be stored');
    $f->cleanup();
};

$tests['at most five active keys, revoked and expired keys do not count and stay listed'] = function () {
    $f = new KeyFixture();
    $ids = [];
    for ($i = 1; $i <= API_KEYS_MAX_ACTIVE; $i++) {
        $ids[] = $f->create('alice', body("Key $i", 'read', 1))[1]['id'];
    }
    $full = $f->create('alice', body('Sixth'));
    check($full === [409, ['code' => 'max_keys_reached', 'message' => 'You have reached the maximum number of API keys', 'field' => 'limit', 'value' => '5'], []], 'the sixth key must be refused: ' . json_encode($full));
    check($f->create('boss', body('Other owner'))[0] === 201, 'the limit is per administrator');
    check($f->keys()->revoke('alice', $ids[0])[0] === 204, 'revoking must succeed');
    check($f->create('alice', body('Replacement', 'read', 2))[0] === 201, 'a revoked key must free a place');
    check($f->create('alice', body('Seventh'))[0] === 409, 'five active keys again');
    $f->now += 86400;
    check($f->create('alice', body('After expiry'))[0] === 201, 'expired keys must free their places');
    $list = $f->keys()->list('alice')[1]['api_keys'];
    check(count($list) === 7 && count(array_filter($list, fn($key) => $key['revoked_at'] !== null)) === 1, 'revoked and expired keys must stay listed: ' . count($list));
    $f->cleanup();
};

$tests['only the owner revokes an active key'] = function () {
    $f = new KeyFixture();
    $id = $f->create('alice', body())[1]['id'];
    $notFound = [404, ['code' => 'not_found', 'message' => 'API key not found'], []];
    check($f->keys()->revoke('boss', $id) === $notFound, 'another administrator must not revoke the key');
    check($f->keys()->revoke('alice', 'not-a-uuid') === $notFound && $f->keys()->revoke('alice', '00000000-0000-4000-8000-000000000000') === $notFound, 'unknown keys must not be found');
    $f->now += 5;
    check($f->keys()->revoke('alice', $id) === [204, null, []], 'the owner must revoke the key');
    check($f->keys()->revoke('alice', $id) === $notFound, 'a revoked key cannot be revoked again');
    check($f->keys()->list('alice')[1]['api_keys'][0]['revoked_at'] === gmdate('Y-m-d\TH:i:s\Z', $f->now), 'the revocation time must be listed');
    check($f->audit() === [['created', null], ['revoked', null]], 'unexpected audit: ' . json_encode($f->audit()));
    $f->cleanup();
};

$tests['a key acts as its owner with the owner live sections, a superadmin key as full access'] = function () {
    $f = new KeyFixture();
    $alice = $f->create('alice', body('A', 'write'))[1]['token'];
    $boss = $f->create('boss', body('B', 'read'))[1]['token'];
    $result = $f->keys()->authenticate($alice, '192.0.2.50', 'GET', '/freepbx/rest/trunks');
    check($result['status'] === 200 && $result['username'] === 'alice' && $result['permissions'] === ['users', 'phones'] && $result['key']['mode'] === 'write', 'unexpected result: ' . json_encode($result));
    $result = $f->keys()->authenticate($boss, '192.0.2.50', 'GET', '/freepbx/rest/trunks');
    check($result['permissions'] === NETHVOICE_SECTIONS && $result['key']['mode'] === 'read', 'a superadmin key must act with every section but not as superadmin: ' . json_encode($result));
    $f->db->exec("UPDATE ampusers SET sections = 'nethvoice:trunks' WHERE username = 'alice'");
    check($f->keys()->authenticate($alice, '192.0.2.50', 'GET', '/x')['permissions'] === ['trunks'], 'the key must follow the current sections of the owner');
    $f->cleanup();
};

$tests['an owner who must enroll a mandatory second factor cannot use the keys'] = function () {
    $f = new KeyFixture();
    $boss = $f->create('boss', body('B', 'read'))[1]['token'];
    $f->db->exec("UPDATE rest_domain_admins SET two_factor_verified_at = NULL WHERE username = 'boss'");
    check($f->keys()->authenticate($boss, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'a mandatory second factor not verified must refuse the key');
    $f->db->exec("UPDATE rest_domain_admins SET two_factor_verified_at = '2026-01-01 00:00:00' WHERE username = 'boss'");
    $f->db->exec("UPDATE ampusers SET sections = '" . NETHVOICE_TWO_FACTOR_SETUP_SECTIONS . "' WHERE username = 'alice'");
    $alice = $f->create('boss', body('C', 'read'))[1]['token'];
    check($f->keys()->authenticate($alice, '192.0.2.50', 'GET', '/x')['status'] === 200, 'a verified owner keeps the keys');
    $f->db->exec("UPDATE ampusers SET sections = '" . NETHVOICE_TWO_FACTOR_SETUP_SECTIONS . "' WHERE username = 'boss'");
    check($f->keys()->authenticate($alice, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'an owner whose session must enroll cannot use the keys');
    $reasons = array_column(array_filter($f->audit(), fn($row) => $row[0] === 'auth_failed'), 1);
    check($reasons === ['two_factor_setup_required', 'two_factor_setup_required'], 'unexpected audit: ' . json_encode($reasons));
    $f->cleanup();
};

$tests['every failure gives the same answer and attributable failures are audited'] = function () {
    $f = new KeyFixture();
    $valid = $f->create('alice', body('Valid', 'write', 10))[1]['token'];
    $revoked = $f->create('alice', body('Revoked'))[1];
    $f->keys()->revoke('alice', $revoked['id']);
    $expired = $f->create('alice', body('Expired', 'read', 1))[1]['token'];
    $wrongSecret = substr($valid, 0, 35) . str_repeat('0', 60);
    $f->now += 86400;
    $before = count($f->audit());
    foreach (['nvk_garbage', 'nvk_' . str_repeat('c', 30) . '.' . str_repeat('d', 60), $wrongSecret, $revoked['token'], $expired] as $token) {
        check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/freepbx/rest/trunks') === ['status' => 401], 'must be refused: ' . substr($token, 0, 12));
    }
    check(array_slice($f->audit(), $before) === [['auth_failed', 'invalid_secret'], ['auth_failed', 'revoked'], ['auth_failed', 'expired']], 'unexpected audit: ' . json_encode($f->audit()));
    $row = $f->rows("SELECT * FROM rest_api_key_audit WHERE reason = 'expired'")[0];
    check($row['username'] === 'alice' && $row['key_name'] === 'Expired' && $row['key_mode'] === 'read' && $row['ip'] === '192.0.2.50' && $row['method'] === 'GET' && $row['path'] === '/freepbx/rest/trunks', 'unexpected audit row: ' . json_encode($row));
    check($f->keys()->authenticate($valid, '192.0.2.50', 'GET', '/x')['status'] === 200, 'the valid key must still work');
    $f->cleanup();
};

$tests['the keys of a locked or out of sync owner stop and come back when the owner is restored, not when a removed owner is added again'] = function () {
    $f = new KeyFixture();
    $token = $f->create('alice', body())[1]['token'];
    $f->db->exec("UPDATE ampusers SET sections = '' WHERE username = 'alice'");
    check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'an owner withdrawn by the sync must stop the key');
    $f->db->exec("UPDATE ampusers SET sections = 'nethvoice:users' WHERE username = 'alice'");
    check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/x')['status'] === 200, 'the restored owner must restore the key');
    $f->db->exec("DELETE FROM rest_domain_admins WHERE username = 'alice'");
    $f->db->exec("DELETE FROM ampusers WHERE username = 'alice'");
    check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'a removed owner must stop the key');
    $f->db->exec("UPDATE ampusers SET sections = 'nethvoice:users' WHERE username = 'admin'");
    $f->db->exec("INSERT INTO ampusers (username, password_sha1, sections) VALUES ('alice', 'local', 'nethvoice:superadmin')");
    check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'a local account with the same name must not revive the key');
    $f->admin('carol', 'nethvoice:users');
    $f->db->exec("DELETE FROM ampusers WHERE username = 'alice'");
    $f->admin('alice', 'nethvoice:users');
    $f->db->prepare('UPDATE rest_domain_admins SET created_at = ? WHERE username = ?')->execute([gmdate('Y-m-d H:i:s', $f->now + 60), 'alice']);
    check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/x') === ['status' => 401], 'an administrator added again after the key was created must not get the key back');
    $f->db->prepare('UPDATE rest_domain_admins SET created_at = ? WHERE username = ?')->execute([gmdate('Y-m-d H:i:s', $f->now), 'alice']);
    check($f->keys()->authenticate($token, '192.0.2.50', 'GET', '/x')['status'] === 200, 'an administrator added in the same second as the key keeps it');
    check(array_column($f->audit(), 1) === [null, 'user_inactive', 'user_inactive', 'user_inactive', 'owner_replaced'], 'unexpected audit: ' . json_encode($f->audit()));
    $f->cleanup();
};

$tests['the last use is recorded at most once a minute'] = function () {
    $f = new KeyFixture();
    $created = $f->create('alice', body())[1];
    $f->keys()->authenticate($created['token'], '192.0.2.50', 'GET', '/x');
    $f->now += 30;
    $f->keys()->authenticate($created['token'], '192.0.2.51', 'GET', '/x');
    $key = $f->keys()->list('alice')[1]['api_keys'][0];
    check($key['last_used_at'] === gmdate('Y-m-d\TH:i:s\Z', $f->now - 30) && $key['last_used_ip'] === '192.0.2.50', 'a use within the minute must not be written: ' . json_encode($key));
    $f->now += 31;
    $f->keys()->authenticate($created['token'], '192.0.2.52', 'GET', '/x');
    $key = $f->keys()->list('alice')[1]['api_keys'][0];
    check($key['last_used_at'] === gmdate('Y-m-d\TH:i:s\Z', $f->now) && $key['last_used_ip'] === '192.0.2.52', 'a use after a minute must be written: ' . json_encode($key));
    $f->cleanup();
};

$tests['each key gets 10 requests per second with bursts of 20'] = function () {
    $f = new KeyFixture();
    $a = $f->create('alice', body('A'))[1]['token'];
    $b = $f->create('alice', body('B'))[1]['token'];
    for ($i = 0; $i < API_KEYS_BURST; $i++) {
        check($f->keys()->authenticate($a, '192.0.2.50', 'GET', '/x')['status'] === 200, "request $i of the burst must pass");
    }
    check($f->keys()->authenticate($a, '192.0.2.50', 'GET', '/x') === ['status' => 429, 'retry' => 1], 'the request after the burst must be limited');
    check($f->keys()->authenticate($b, '192.0.2.50', 'GET', '/x')['status'] === 200, 'the limit is per key');
    $f->rateNow += 0.11;
    check($f->keys()->authenticate($a, '192.0.2.50', 'GET', '/x')['status'] === 200, 'a token is back after 110 ms');
    check($f->keys()->authenticate($a, '192.0.2.50', 'GET', '/x')['status'] === 429, 'only one token is back after 110 ms');
    $f->rateNow += 2;
    for ($i = 0; $i < API_KEYS_BURST; $i++) {
        check($f->keys()->authenticate($a, '192.0.2.50', 'GET', '/x')['status'] === 200, "request $i of the refilled burst must pass");
    }
    check(array_count_values(array_column($f->audit(), 0))['rate_limited'] === 2, 'rate limited requests must be audited');
    $f->cleanup();
};

$tests['the mode and the session-only routes limit what a key reaches'] = function () {
    $cases = [
        ['read', 'GET', '/trunks', true], ['read', 'HEAD', '/trunks', true], ['read', 'POST', '/trunks', false], ['read', 'PUT', '/trunks/{id}', false], ['read', 'PATCH', '/trunks/{id}', false], ['read', 'DELETE', '/trunks/{id}', false],
        ['write', 'GET', '/trunks', true], ['write', 'POST', '/trunks', true], ['write', 'PUT', '/trunks/{id}', true], ['write', 'PATCH', '/trunks/{id}', true], ['write', 'DELETE', '/trunks/{id}', false],
        ['write', 'GET', '/me', false], ['write', 'GET', '/me/api-keys', false], ['write', 'POST', '/me/api-keys', false], ['write', 'DELETE', '/me/api-keys/{id}', false], ['write', 'POST', '/me/2fa/disable', false],
        ['write', 'GET', '/logout', false], ['read', 'GET', '/login', false], ['read', 'GET', '/admins', false], ['write', 'PUT', '/admins/{username}', false],
        ['write', 'GET', '/mainextensions', true], ['read', 'GET', '/mediafiles', true], ['other', 'GET', '/trunks', false],
        ['read', 'GET', '/devices/gateways/download/{name}[/{mac}]', false], ['read', 'HEAD', '/devices/gateways/download/{name}[/{mac}]', false], ['write', 'GET', '/devices/gateways/download/{name}[/{mac}]', true], ['read', 'GET', '/devices/gateways/list/{id}', true],
    ];
    foreach ($cases as [$mode, $method, $pattern, $expected]) {
        check(nethvoiceApiKeyAllows($mode, $method, $pattern) === $expected, "$mode $method $pattern must be " . ($expected ? 'allowed' : 'refused'));
    }
};

$tests['a bearer API key takes only the key path of the authenticator'] = function () {
    $f = new KeyFixture();
    $app = app($f);
    $token = $f->create('alice', body('A', 'write'))[1]['token'];
    $boss = ['User' => 'boss', 'Secretkey' => sha1('boss' . 'session' . SERVER_SECRET)];
    [$status, $body] = call($app, 'GET', $boss);
    check($status === 200 && $body['user'] === 'boss' && $body['key'] === null, 'the session headers must keep working: ' . json_encode($body));
    [$status, $body] = call($app, 'GET', ['Authorization' => 'Bearer ' . $token]);
    check($status === 200 && $body['user'] === 'alice' && $body['permissions'] === ['users', 'phones'] && $body['key']['mode'] === 'write', 'unexpected key request: ' . json_encode($body));
    [$status, $body] = call($app, 'GET', ['Authorization' => 'Bearer ' . $token] + $boss);
    check($status === 200 && $body['user'] === 'alice', 'the key must win over the session headers: ' . json_encode($body));
    $invalid = [401, ['error' => 'Unauthorized: invalid api key']];
    $wrong = substr($token, 0, -1) . (substr($token, -1) === '0' ? '1' : '0');
    foreach (['Bearer nvk_garbage', 'Bearer ' . $wrong, 'Bearer nvk_'] as $header) {
        [$status, $body] = call($app, 'GET', ['Authorization' => $header] + $boss);
        check([$status, $body] === $invalid, 'a bad key must not fall back to the session headers: ' . json_encode([$status, $body]));
    }
    [$status, $body] = call($app, 'GET', ['Authorization' => 'Bearer some-other-token'] + $boss);
    check($status === 200 && $body['user'] === 'boss', 'another bearer scheme must not change the session path');
    for ($i = 0; $i < API_KEYS_BURST; $i++) {
        call($app, 'GET', ['Authorization' => 'Bearer ' . $token]);
    }
    [$status, $body, $response] = call($app, 'GET', ['Authorization' => 'Bearer ' . $token]);
    check($status === 429 && $response->getHeaderLine('Retry-After') === '1' && $body === ['error' => 'Too many requests'], 'the rate limit must answer 429: ' . $status);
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
