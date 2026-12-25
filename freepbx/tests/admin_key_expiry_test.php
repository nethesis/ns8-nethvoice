<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Idle time, maximum lifetime, rotation and fail-closed re-read of the keys of the administrators from the user domain.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/libAdmins.php';
require $rest . '/lib/AuthMiddleware.php';
require $rest . '/api-v2/lib/Middleware.php';
require __DIR__ . '/../../tancredi/usr/share/tancredi/src/Entity/NethVoiceAuth.php';

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Response;
use Tancredi\Entity\NethVoiceAuth;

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

class FreePBX {
    public static ?PDO $db = null;
    public static function Database() { return self::$db; }
}

class Fixture {
    public PDO $db;
    public array $responses = [];
    public array $accounts = [];
    public array $expiration = ['status' => 'success', 'expired' => false, 'must_change' => false];
    public string $url = 'https://users-admin.example.org/api';
    public int $now;
    public int $randoms = 0;
    public string $directory;

    public function __construct() {
        $this->now = time();
        $this->db = new PDO('sqlite::memory:');
        $this->db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->db->exec("CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, password_sha1 TEXT NOT NULL, extension_low TEXT NOT NULL DEFAULT '', extension_high TEXT NOT NULL DEFAULT '', deptname TEXT NOT NULL DEFAULT '', sections BLOB NOT NULL, email TEXT DEFAULT '', extension TEXT DEFAULT '')");
        $this->db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, domain TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NULL, key_issued_at TEXT NULL, key_used_at TEXT NULL, two_factor_verified_at TEXT NULL)");
        $this->db->exec("CREATE TABLE rest_freepbx_accounts (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE UNIQUE, created_at TEXT NOT NULL)");
        $this->local('admin', 'Admin-Password-1', '*');
        $this->local('qa_trunks', 'Trunks-Password-1', 'nethvoice:trunks');
        $this->directory = sys_get_temp_dir() . '/admin-key-' . bin2hex(random_bytes(6));
        mkdir($this->directory . '/admins', 0700, true);
        $this->grant();
        $this->responses['list-users'] = users(['alice', 'Bob']);
        $this->accounts = ['alice' => 'alice', 'bob' => 'Bob'];
        FreePBX::$db = $this->db;
        $GLOBALS['store'] = $this->store();
    }

    public function local(string $username, string $password, string $sections): void {
        $this->db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute([$username, sha1($password), $sections]);
    }

    public function store(): AdminStore {
        return new AdminStore($this->directory . '/admins/admins.json', false, DOMAIN);
    }

    public function grant(string $raw = '{"version":1,"domain":"' . DOMAIN . '","admins":{"alice":{"permissions":["phones"],"read_only":false,"two_factor_required":false}}}'): void {
        file_put_contents($this->directory . '/admins/admins.json', $raw);
        chmod($this->directory . '/admins/admins.json', 0600);
    }

    public function admins(): Admins {
        $client = new UsersAdminClient($this->url, fn() => 'invented-token', function (string $url, array $payload, string $token) {
            $handler = substr($url, strrpos($url, '/') + 1);
            return $this->responses[$handler] ?? reply(200, ['status' => 'success', 'message' => 'ok']);
        });
        $portal = $this->url === '' ? null : function (string $handler, array $payload, string $token) {
            if ($handler === 'login') {
                $uid = $this->accounts[strtolower($payload['username'])] ?? null;
                if ($uid === null || $payload['password'] !== PASSWORD) {
                    return ['status' => 401, 'data' => ['code' => 401, 'message' => 'incorrect Username or Password']];
                }
                return ['status' => 200, 'data' => ['code' => 200, 'token' => 'user-token-' . $uid, 'claims' => ['uid' => $uid, 'scope' => []]]];
            }
            return ['status' => 200, 'data' => $this->expiration];
        };
        return new Admins(
            $this->db, SECRET, $client, $portal, $this->store(), 'Bob', DOMAIN,
            $this->directory . '/domain-admins.lock', $this->directory . '/signin-failures.json',
            fn() => $this->now,
            function () { $this->randoms++; return str_repeat(dechex($this->randoms % 16), 40); },
            null,
            new LocalTwoFactor($this->directory . '/admins/two-factor.json', 'invented-two-factor-key-0123456789', DOMAIN, fn() => $this->now)
        );
    }

    public function signIn(string $username): array {
        return $this->admins()->signIn(['username' => $username, 'password' => PASSWORD], '192.0.2.10');
    }

    public function column(string $sql, string $username) {
        $stmt = $this->db->prepare($sql);
        $stmt->execute([$username]);
        return $stmt->fetchColumn();
    }

    public function hash(string $username): string {
        return (string) $this->column('SELECT password_sha1 FROM ampusers WHERE username = ?', $username);
    }

    public function sections(string $username): string {
        return (string) $this->column('SELECT sections FROM ampusers WHERE username = ?', $username);
    }

    public function issuedAt(string $username) {
        return $this->column('SELECT key_issued_at FROM rest_domain_admins WHERE username = ?', $username);
    }

    public function age(string $username, int $seconds): void {
        $this->db->prepare('UPDATE rest_domain_admins SET key_issued_at = ? WHERE username = ?')->execute([gmdate('Y-m-d H:i:s', time() - $seconds), $username]);
    }

    // Sign-in and last use $issued and $used seconds ago (null: NULL, a string: stored as is).
    public function times(string $username, $issued, $used): void {
        $at = fn($value) => is_int($value) ? gmdate('Y-m-d H:i:s', time() - $value) : $value;
        $this->db->prepare('UPDATE rest_domain_admins SET key_issued_at = ?, key_used_at = ? WHERE username = ?')->execute([$at($issued), $at($used), $username]);
    }

    public function usedAt(string $username) {
        return $this->column('SELECT key_used_at FROM rest_domain_admins WHERE username = ?', $username);
    }

    public function cleanup(): void {
        foreach ([...(glob($this->directory . '/admins/*') ?: []), ...(glob($this->directory . '/admins/.*') ?: []), ...(glob($this->directory . '/*') ?: [])] as $file) {
            if (is_file($file)) { unlink($file); }
        }
        rmdir($this->directory . '/admins');
        rmdir($this->directory);
    }
}

function authMiddleware(\Slim\App $app): AuthMiddleware {
    return new AuthMiddleware(SECRET, $app->getResponseFactory(), null, fn($username) => adminAccess($username, $GLOBALS['store'], 'Bob'), fn() => 'Bob');
}

function restApp(): \Slim\App {
    $app = AppFactory::create();
    $app->setBasePath('/freepbx/rest');
    $app->get('/v2/me', fn($req, $res) => $res->withStatus(200));
    $app->get('/trunks', fn($req, $res) => $res->withStatus(200));
    $app->addRoutingMiddleware();
    $app->add(authMiddleware($app));
    $app->addErrorMiddleware(false, false, false);
    return $app;
}

function restCall(string $user, string $key, string $path = '/v2/me'): ResponseInterface {
    $request = (new ServerRequestFactory())->createServerRequest('GET', '/freepbx/rest' . $path)->withHeader('User', $user)->withHeader('Secretkey', $key);
    return restApp()->handle($request);
}

function v2AuthCall(?string $user, ?string $key, string $path = '/v2/me'): array {
    $app = AppFactory::create();
    $app->setBasePath('/freepbx/rest');
    $app->get('/me', fn($req, $res) => $res->withStatus(200));
    $app->get('/v2/me', function ($req, $res) {
        $res->getBody()->write(json_encode(['code' => 200, 'message' => 'me', 'data' => null]));
        return $res->withHeader('Content-Type', 'application/json');
    });
    $app->addRoutingMiddleware();
    $app->add(authMiddleware($app));
    $app->addErrorMiddleware(false, false, false);
    $app->add(new NethvoiceV2EnvelopeMiddleware($app->getResponseFactory()));
    $request = (new ServerRequestFactory())->createServerRequest('GET', '/freepbx/rest' . $path);
    if ($user !== null) {
        $request = $request->withHeader('User', $user);
    }
    if ($key !== null) {
        $request = $request->withHeader('Secretkey', $key);
    }
    $response = $app->handle($request);
    return [$response->getStatusCode(), json_decode((string) $response->getBody(), true)];
}

class TancrediAuth extends NethVoiceAuth {
    protected function findUser(string $username): array {
        $stmt = FreePBX::$db->prepare('SELECT a.*, d.username AS nethvoice_managed, d.key_issued_at AS nethvoice_key_issued_at, d.key_used_at AS nethvoice_key_used_at FROM ampusers a LEFT JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?');
        $stmt->execute([$username]);
        return $stmt->fetchAll();
    }
}

class OkHandler implements RequestHandlerInterface {
    public function handle(ServerRequestInterface $request): ResponseInterface {
        $response = new Response(200);
        $response->getBody()->write('[]');
        return $response->withHeader('Content-Type', 'application/json');
    }
}

function tancrediCall(string $user, string $key): int {
    $request = (new ServerRequestFactory())->createServerRequest('GET', 'http://localhost/tancredi/api/v1/phones')->withHeader('User', $user)->withHeader('Secretkey', $key);
    return (new TancrediAuth(['secret' => SECRET, 'static_token' => 'static-token']))->process($request, new OkHandler())->getStatusCode();
}

$tests = [];

$tests['the session is renewed by its use and ends after the idle time'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    check($f->usedAt('alice') === gmdate('Y-m-d H:i:s', $f->now), 'sign-in must count as a use: ' . json_encode($f->usedAt('alice')));

    // A session opened before the update has no last use: it counts from the sign-in.
    $f->times('alice', 11 * 3600, null);
    check(restCall('alice', $key)->getStatusCode() === 200 && tancrediCall('alice', $key) === 200, 'a session without last use, signed in 11 hours ago, must be accepted');
    check(time() - strtotime($f->usedAt('alice') . ' UTC') <= 5, 'the request must save the use: ' . json_encode($f->usedAt('alice')));

    $f->times('alice', 10 * 86400, NETHVOICE_ADMIN_KEY_IDLE - 60);
    check(restCall('alice', $key)->getStatusCode() === 200 && tancrediCall('alice', $key) === 200, 'a session used just before the idle time must be accepted');
    check(time() - strtotime($f->usedAt('alice') . ' UTC') <= 5, 'the use must be renewed');
    check(restCall('alice', $key)->getStatusCode() === 200, 'the renewed session must keep working');

    $f->times('alice', 10 * 86400, NETHVOICE_ADMIN_KEY_IDLE + 1);
    $expired = restCall('alice', $key);
    check($expired->getStatusCode() === 401 && json_decode((string) $expired->getBody(), true)['code'] === 'session_expired', 'an idle session must be refused with 401 session_expired: ' . $expired->getBody());
    check(tancrediCall('alice', $key) === 403, 'Tancredi must refuse an idle session');
    check(v2AuthCall('alice', $key) === [401, ['code' => 401, 'message' => 'session expired', 'data' => ['type' => 'session_expired']]], 'an idle session must be 401 session_expired on v2');
    check(strtotime($f->usedAt('alice') . ' UTC') < time() - NETHVOICE_ADMIN_KEY_IDLE, 'a refused request must not renew the session');

    $f->times('alice', NETHVOICE_ADMIN_KEY_IDLE + 1, null);
    check(restCall('alice', $key)->getStatusCode() === 401 && tancrediCall('alice', $key) === 403, 'a session without last use counts from the sign-in');
    $f->cleanup();
};

$tests['a session in continuous use ends 14 days after the sign-in'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    check(NETHVOICE_ADMIN_KEY_LIFETIME === 14 * 86400, 'the absolute maximum must be 14 days');
    $f->times('alice', 13 * 86400, 600);
    check(restCall('alice', $key)->getStatusCode() === 200 && tancrediCall('alice', $key) === 200, 'a session used at day 13 must be accepted');
    $f->times('alice', NETHVOICE_ADMIN_KEY_LIFETIME - 60, 0);
    check(restCall('alice', $key)->getStatusCode() === 200, 'a session just before the maximum must be accepted');
    $f->times('alice', NETHVOICE_ADMIN_KEY_LIFETIME + 1, 0);
    $expired = restCall('alice', $key);
    check($expired->getStatusCode() === 401 && json_decode((string) $expired->getBody(), true)['code'] === 'session_expired', 'a session at day 14 must be refused even when in use: ' . $expired->getBody());
    check(tancrediCall('alice', $key) === 403, 'Tancredi must refuse it too');
    $f->times('alice', NETHVOICE_ADMIN_KEY_LIFETIME + 1, -86400);
    check(restCall('alice', $key)->getStatusCode() === 401, 'a last use in the future must not extend the maximum');
    $f->cleanup();
};

$tests['the last use is saved at most every few minutes'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    $f->times('alice', 3600, NETHVOICE_ADMIN_KEY_TOUCH_AFTER - 30);
    $before = $f->usedAt('alice');
    check(restCall('alice', $key)->getStatusCode() === 200 && $f->usedAt('alice') === $before, 'a recent use must not be written again');
    $f->times('alice', 3600, NETHVOICE_ADMIN_KEY_TOUCH_AFTER + 1);
    check(restCall('alice', $key)->getStatusCode() === 200 && time() - strtotime($f->usedAt('alice') . ' UTC') <= 5, 'an older use must be renewed');
    $f->times('alice', 3600, null);
    $f->db->exec('CREATE TRIGGER no_touch BEFORE UPDATE OF key_used_at ON rest_domain_admins BEGIN SELECT RAISE(ABORT, \'read-only\'); END');
    check(restCall('alice', $key)->getStatusCode() === 200, 'a failed write must not refuse the request');
    $f->cleanup();
};

$tests['a session without a valid sign-in time stays expired'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    foreach ([null, '', 'not a date'] as $issued) {
        $f->times('alice', $issued, 0);
        $used = $f->usedAt('alice');
        check(restCall('alice', $key)->getStatusCode() === 401 && tancrediCall('alice', $key) === 403, 'a sign-in time ' . json_encode($issued) . ' must be refused');
        check($f->usedAt('alice') === $used, 'a refused session must not be renewed');
    }
    $f->times('alice', 3600, 'not a date');
    check(restCall('alice', $key)->getStatusCode() === 200, 'a malformed last use counts from the sign-in');
    $f->cleanup();
};

$tests['the key of a domain administrator is refused with 401 when the session is over'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    check(is_string($f->issuedAt('alice')) && $f->issuedAt('alice') === gmdate('Y-m-d H:i:s', $f->now), 'sign-in must store when the key was issued: ' . json_encode($f->issuedAt('alice')));
    check(restCall('alice', $key)->getStatusCode() === 200, 'a fresh key must be accepted');
    check(tancrediCall('alice', $key) === 200, 'Tancredi must accept a fresh key');

    $f->age('alice', NETHVOICE_ADMIN_KEY_LIFETIME - 60);
    check(restCall('alice', $key)->getStatusCode() === 200, 'a key just before the lifetime must be accepted');

    $f->age('alice', NETHVOICE_ADMIN_KEY_LIFETIME + 1);
    $expired = restCall('alice', $key);
    check($expired->getStatusCode() === 401, 'an old key must be refused with 401, got ' . $expired->getStatusCode());
    check(json_decode((string) $expired->getBody(), true)['code'] === 'session_expired', 'the refusal must say the session expired: ' . $expired->getBody());
    check(tancrediCall('alice', $key) === 403, 'Tancredi must refuse an old key');

    $f->db->prepare('UPDATE rest_domain_admins SET key_issued_at = NULL WHERE username = ?')->execute(['alice']);
    check(restCall('alice', $key)->getStatusCode() === 401, 'a key without issue time must be refused');
    check(restCall('alice', 'wrong')->getStatusCode() === 403, 'a wrong key must keep its 403');
    $f->cleanup();
};

$tests['the key of the local admin never expires on the routes of the previous wizard and opens no session of the new UI'] = function () {
    $f = new Fixture();
    $admin = sha1('admin' . sha1('Admin-Password-1') . SECRET);
    check(restCall('admin', $admin, '/trunks')->getStatusCode() === 200, 'the local admin must keep working for the previous wizard');
    check(restCall('admin', $admin)->getStatusCode() === 403, 'the local admin must not open a session of the new UI');
    check(tancrediCall('admin', $admin) === 200, 'Tancredi must keep accepting the local admin');
    $f->local('qa_phones', 'Phones-Password-1', 'nethvoice:phones');
    foreach (['qa_trunks' => 'Trunks-Password-1', 'qa_phones' => 'Phones-Password-1'] as $user => $password) {
        $key = sha1($user . sha1($password) . SECRET);
        check(restCall($user, $key, '/trunks')->getStatusCode() === 403 && restCall($user, $key)->getStatusCode() === 403, "the local limited admin $user must be refused");
        check(tancrediCall($user, $key) === 403, "Tancredi must refuse the local limited admin $user");
    }
    $f->cleanup();
};

$tests['a new sign-in reuses a recent key and renews an old one'] = function () {
    $f = new Fixture();
    $first = $f->signIn('alice')[1]['secretkey'];
    $f->now += ADMINS_KEY_RENEW_AFTER - 1;
    $f->db->prepare('UPDATE rest_domain_admins SET key_issued_at = ? WHERE username = ?')->execute([gmdate('Y-m-d H:i:s', $f->now - ADMINS_KEY_RENEW_AFTER + 1), 'alice']);
    $again = $f->signIn('alice')[1]['secretkey'];
    check($again === $first && $f->randoms === 1, 'a recent key must be reused so other open sessions keep working');

    $f->db->prepare('UPDATE rest_domain_admins SET key_issued_at = ? WHERE username = ?')->execute([gmdate('Y-m-d H:i:s', $f->now - ADMINS_KEY_RENEW_AFTER), 'alice']);
    $renewed = $f->signIn('alice')[1]['secretkey'];
    check($renewed !== $first && $f->randoms === 2, 'an old key must be replaced');
    check($renewed === sha1('alice' . $f->hash('alice') . SECRET), 'the new key must match the stored hash');
    check($f->issuedAt('alice') === gmdate('Y-m-d H:i:s', $f->now), 'the issue time must be renewed');

    $f->db->prepare('UPDATE rest_domain_admins SET key_issued_at = NULL WHERE username = ?')->execute(['alice']);
    $upgraded = $f->signIn('alice')[1]['secretkey'];
    check($upgraded !== $renewed && $f->issuedAt('alice') !== null, 'a row without issue time must get a new key');
    $f->cleanup();
};

$tests['sign-out replaces the key of a domain administrator only'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    $f->admins()->signOut('ALICE');
    check(sha1('alice' . $f->hash('alice') . SECRET) !== $key, 'sign-out must replace the key');
    check($f->issuedAt('alice') === null, 'sign-out must clear the issue time');
    check($f->usedAt('alice') === null, 'sign-out must clear the last use');
    check(restCall('alice', $key)->getStatusCode() === 403, 'the old key must stop working');
    $again = $f->signIn('alice')[1]['secretkey'];
    check($again !== $key && restCall('alice', $again)->getStatusCode() === 200, 'a new sign-in must work after sign-out');

    $admin = $f->hash('admin');
    $trunks = $f->hash('qa_trunks');
    $f->admins()->signOut('admin');
    $f->admins()->signOut('qa_trunks');
    $f->admins()->signOut('nobody');
    check($f->hash('admin') === $admin && $f->hash('qa_trunks') === $trunks, 'sign-out must never touch local administrators');
    $f->cleanup();
};

$tests['an expired password replaces the key of a domain administrator'] = function () {
    foreach ([['expired' => true], ['must_change' => true]] as $expiration) {
        $f = new Fixture();
        $key = $f->signIn('alice')[1]['secretkey'];
        $f->expiration = $expiration + ['status' => 'success'];
        check($f->signIn('alice')[1]['code'] === 'password_expired', 'the expired password must be told: ' . json_encode($expiration));
        check(restCall('alice', $key)->getStatusCode() !== 200, 'the old key must stop working: ' . json_encode($expiration));
        check($f->issuedAt('alice') === null, 'the issue time must be cleared');
        $f->cleanup();
    }
};

$tests['an unreadable administrators file suspends the granted users until it is fixed'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    $f->signIn('Bob');
    $f->grant('{"version":1,"admins":');
    check(restCall('alice', $key)->getStatusCode() === 403, 'an unreadable file must refuse the granted users at once');
    check($f->admins()->sync() === false, 'the housekeeping must report the failure');
    check($f->sections('alice') === '' && nethvoicePermissionsFor(['sections' => $f->sections('alice')]) === [] && tancrediCall('alice', $key) === 403, 'the cached sections must give nothing to the other readers');
    check($f->sections('Bob') === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'the administrator keeps its session');
    $f->grant();
    check($f->admins()->sync() === true && $f->sections('alice') === 'nethvoice:phones', 'a readable file gives the sections back');
    $again = $f->signIn('alice')[1]['secretkey'];
    check(restCall('alice', $again)->getStatusCode() === 200, 'a new sign-in works after the suspension');
    check($f->sections('admin') === '*' && $f->sections('qa_trunks') === 'nethvoice:trunks', 'local rows must never be touched');
    $f->cleanup();
};

$tests['v2 answers 401 for missing or wrong credentials and keeps 403 for local accounts, v1 keeps its answers'] = function () {
    $f = new Fixture();
    $key = $f->signIn('alice')[1]['secretkey'];
    check(v2AuthCall('alice', $key) === [200, ['code' => 200, 'message' => 'me', 'data' => null]], 'a valid key must reach v2');
    check(v2AuthCall(null, null) === [401, ['code' => 401, 'message' => 'credentials required', 'data' => ['type' => 'unauthorized']]], 'missing credentials must be 401 on v2: ' . json_encode(v2AuthCall(null, null)));
    check(v2AuthCall('alice', null)[0] === 401, 'a missing key must be 401 on v2');
    check(v2AuthCall('alice', 'wrong') === [401, ['code' => 401, 'message' => 'invalid credentials', 'data' => ['type' => 'unauthorized']]], 'a wrong key must be 401 on v2');
    $admin = sha1('admin' . sha1('Admin-Password-1') . SECRET);
    check(v2AuthCall('admin', $admin) === [403, ['code' => 403, 'message' => 'Forbidden: invalid user', 'data' => ['type' => 'forbidden']]], 'a local account must keep 403 invalid user on v2');
    check(v2AuthCall('nobody', 'wrong')[0] === 403, 'an unknown user must keep 403 invalid user on v2');
    $f->age('alice', NETHVOICE_ADMIN_KEY_LIFETIME + 1);
    check(v2AuthCall('alice', $key) === [401, ['code' => 401, 'message' => 'session expired', 'data' => ['type' => 'session_expired']]], 'an expired key must be 401 session_expired on v2');
    check(v2AuthCall(null, null, '/me') === [403, ['error' => 'Forbidden: no credentials']], 'v1 must keep 403 for missing credentials');
    check(v2AuthCall('alice', 'wrong', '/me') === [403, ['error' => 'Forbidden: wrong secret key']], 'v1 must keep 403 for a wrong key');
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
