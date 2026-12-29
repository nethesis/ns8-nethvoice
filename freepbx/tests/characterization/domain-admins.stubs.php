<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Fakes of the user domain, of the second factor of the administrators and of the account tables (SQLite) for the v2 tests of the account, admins and shell sections.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

const WORLD_SECRET = 'invented-shared-secret';
const WORLD_PASSWORD = 'Invented-Secret-42!';
const WORLD_OTP = '123456';

function adminsSandbox(string $sandbox): void
{
    foreach ([
        'libAdmins.php' => 'function adminsDefault(): Admins',
        'libAdminStore.php' => 'function adminStoreDefault(): AdminStore',
        'libTwoFactor.php' => 'function twoFactorDefault(): AdminTwoFactor',
        'libApiKeys.php' => 'function apiKeysDefault(): ApiKeys',
        'libAdminAvatars.php' => 'function adminAvatarsDefault(): AdminAvatars',
    ] as $file => $signature) {
        $path = "$sandbox/rest/lib/$file";
        $source = (string) file_get_contents($path);
        check(substr_count($source, $signature) === 1, "$file: cannot replace $signature");
        file_put_contents($path, str_replace($signature, str_replace('Default(', 'DefaultOfThePbx(', $signature), $source));
    }
}

final class World
{
    public static PDO $db;
    public static string $directory;
    public static int $now = 1800000000;
    public static int $randoms = 0;
    public static array $twoFactor = [];
    public static bool $twoFactorDown = false;
    public static bool $localTwoFactor = false;
    public static array $twoFactorCalls = [];
    public static array $domainCalls = [];
    public static array $responses = [];
    public static array $accounts = [];
    public static array $directoryUsers = [];
    public static ?array $directorySearch = null;

    public static function reset(): void
    {
        self::$db = new PDO('sqlite::memory:');
        self::$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        self::$db->exec("CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, password_sha1 TEXT NOT NULL, extension_low TEXT NOT NULL DEFAULT '', extension_high TEXT NOT NULL DEFAULT '', deptname TEXT NOT NULL DEFAULT '', sections BLOB NOT NULL, email TEXT DEFAULT '', extension TEXT DEFAULT '')");
        self::$db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, domain TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NULL, key_issued_at TEXT NULL, key_used_at TEXT NULL, two_factor_verified_at TEXT NULL)");
        self::$db->exec("CREATE TABLE rest_admin_avatars (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL, updated_at TEXT NOT NULL)");
        self::$db->exec("CREATE TABLE rest_freepbx_accounts (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, owner TEXT NOT NULL COLLATE NOCASE UNIQUE, created_at TEXT NOT NULL)");
        self::$db->exec("CREATE TABLE rest_api_keys (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, key_public TEXT NOT NULL UNIQUE, key_secret_sha256 TEXT NOT NULL, mode TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT NULL, last_used_ip TEXT NULL, revoked_at TEXT NULL, created_at TEXT NOT NULL)");
        self::$db->exec("CREATE TABLE rest_api_key_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, api_key_id TEXT NULL, username TEXT NULL, event TEXT NOT NULL, reason TEXT NULL, key_name TEXT NULL, key_mode TEXT NULL, ip TEXT NULL, method TEXT NULL, path TEXT NULL, created_at TEXT NOT NULL)");
        self::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute(['admin', sha1('admin-password'), '*']);
        self::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute(['qa_trunks', sha1('qa-password'), 'nethvoice:trunks']);
        self::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute(['boss', str_repeat('a', 40), 'nethvoice:superadmin']);
        self::$db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at, synced_at, key_issued_at) VALUES (?, ?, ?, ?, ?)')->execute(['boss', 'example.org', '2026-01-01 00:00:00', gmdate('Y-m-d H:i:s', self::$now), gmdate('Y-m-d H:i:s', self::$now)]);
        self::$directory = sys_get_temp_dir() . '/v2-world-' . bin2hex(random_bytes(6));
        @mkdir(self::$directory);
        @mkdir(self::$directory . '/admins', 0700);
        $_ENV['NETHVOICE_ADMIN_USER'] = 'boss';
        self::store(['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false]]);
        self::$now = 1800000000;
        self::$randoms = 0;
        self::$twoFactor = [];
        self::$twoFactorDown = false;
        self::$localTwoFactor = false;
        self::$twoFactorCalls = [];
        self::$domainCalls = [];
        self::$accounts = [
            'boss' => ['uid' => 'boss'],
            'alice' => ['uid' => 'alice'],
            'dave' => ['uid' => 'dave'],
        ];
        self::$directoryUsers = [];
        self::$directorySearch = null;
        self::$responses = [
            'list-users' => self::reply(['status' => 'success', 'message' => 'users_listed', 'users' => [
                ['user' => 'boss', 'display_name' => 'Boss', 'locked' => false],
                ['user' => 'alice', 'display_name' => 'Alice', 'locked' => false],
                ['user' => 'dave', 'display_name' => 'Dave', 'locked' => false],
            ]]),
            'list-groups' => self::reply(['status' => 'success', 'message' => 'groups_listed', 'groups' => [
                ['group' => 'domain admins', 'description' => '', 'users' => ['boss']],
            ]]),
        ];
    }

    public static function reply(array $data, int $status = 200): array
    {
        return ['status' => $status, 'body' => json_encode($data)];
    }

    public static function store(?array $admins): void
    {
        $file = self::$directory . '/admins/admins.json';
        if ($admins === null) {
            @unlink($file);
            return;
        }
        file_put_contents($file, json_encode(['version' => 1, 'domain' => adminStoreDomain(), 'admins' => (object) $admins]));
        chmod($file, 0600);
    }

    public static function stored(): ?array
    {
        $raw = @file_get_contents(self::$directory . '/admins/admins.json');
        return is_string($raw) ? json_decode($raw, true)['admins'] : null;
    }

    public static function cleanup(): void
    {
        foreach ([...(glob(self::$directory . '/admins/*') ?: []), ...(glob(self::$directory . '/admins/.*') ?: []), ...(glob(self::$directory . '/*') ?: [])] as $file) {
            if (is_file($file)) {
                unlink($file);
            }
        }
        @rmdir(self::$directory . '/admins');
        @rmdir(self::$directory);
        unset($_ENV['NETHVOICE_ADMIN_USER']);
    }

    public static function key(string $username, string $name, string $mode, string $expiresAt, ?string $revokedAt = null): string
    {
        $id = sprintf('%08x-0000-4000-8000-%012x', crc32($username . $name), crc32($name));
        self::$db->prepare('INSERT INTO rest_api_keys (id, username, name, key_public, key_secret_sha256, mode, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$id, $username, $name, substr(sha1($id), 0, 30), apiKeysHash(str_repeat('0', 60), str_repeat('s', 16)), $mode, $expiresAt, $revokedAt, '2026-01-01 00:00:00']);
        return $id;
    }

    public static function rows(string $sql, array $parameters = []): array
    {
        $stmt = self::$db->prepare($sql);
        $stmt->execute($parameters);
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }
}

function adminStoreDefault(): AdminStore
{
    return new AdminStore(World::$directory . '/admins/admins.json');
}

function adminsDefault(): Admins
{
    $send = function (string $url, array $payload, string $token) {
        $handler = substr($url, strrpos($url, '/') + 1);
        World::$domainCalls[] = [$handler, $payload];
        $response = World::$responses[$handler] ?? World::reply(['status' => 'success', 'message' => 'ok']);
        // A closure answers from the request, as a provider whose state changes.
        return $response instanceof Closure ? $response($payload) : $response;
    };
    $client = new UsersAdminClient('https://users-admin.example.org/api', fn() => 'invented-token', $send);
    $portal = function (string $handler, array $payload, string $token) {
        World::$domainCalls[] = ['portal:' . $handler, array_diff_key($payload, ['password' => true, 'current_password' => true, 'new_password' => true])];
        if ($handler === 'login') {
            $account = World::$accounts[strtolower($payload['username'])] ?? null;
            if ($account === null || $payload['password'] !== WORLD_PASSWORD) {
                return ['status' => 401, 'data' => ['code' => 401]];
            }
            return ['status' => 200, 'data' => ['code' => 200, 'token' => 'user-token', 'claims' => ['uid' => $account['uid']]]];
        }
        if ($handler === 'change-password') {
            return ['status' => 200, 'data' => ['status' => 'success']];
        }
        return ['status' => 200, 'data' => ['status' => 'success', 'expired' => false, 'must_change' => false]];
    };

    return new Admins(
        World::$db, WORLD_SECRET, $client, $portal, adminStoreDefault(), nethvoiceAdministrator(), 'example.org',
        World::$directory . '/domain-admins.lock', World::$directory . '/signin-failures.json',
        fn() => World::$now,
        function () { World::$randoms++; return str_repeat(dechex(World::$randoms % 16), 40); },
        null,
        twoFactorDefault()
    );
}

// The tests that need the real file (World::$localTwoFactor) get LocalTwoFactor with a test key and the clock of the World.
function twoFactorDefault(): AdminTwoFactor
{
    if (World::$localTwoFactor) {
        return new LocalTwoFactor(World::$directory . '/admins/two-factor.json', 'invented-two-factor-key-0123456789', adminStoreDomain(), fn() => World::$now, TWO_FACTOR_ISSUER, 'pbx.example.org');
    }
    return worldTwoFactor();
}

// In-memory second factor: WORLD_OTP is the right code, 999999 the code of a locked factor. An anonymous
// class: the stubs load before libTwoFactor.php declares the interface.
function worldTwoFactor(): AdminTwoFactor
{
    return new class implements AdminTwoFactor
    {
        public function status(string $username): ?bool
        {
            World::$twoFactorCalls[] = ['status', $username];
            return World::$twoFactorDown ? null : (World::$twoFactor[strtolower($username)]['enabled'] ?? false);
        }

        public function setup(string $username): array
        {
            World::$twoFactorCalls[] = ['setup', $username];
            $user = strtolower($username);
            if (World::$twoFactorDown) {
                return twoFactorError(503, 'two_factor_unavailable');
            }
            if (World::$twoFactor[$user]['enabled'] ?? false) {
                return twoFactorError(409, 'already_enabled');
            }
            World::$twoFactor[$user] = ['enabled' => false, 'pending' => true];
            return [200, ['url' => 'otpauth://totp/NethVoice%20PBX:' . $user . '?secret=JBSWY3DPEHPK3PXP', 'key' => 'JBSWY3DPEHPK3PXP'], []];
        }

        public function enable(string $username, string $otp): array
        {
            World::$twoFactorCalls[] = ['enable', $username];
            $user = strtolower($username);
            $state = World::$twoFactor[$user] ?? ['enabled' => false, 'pending' => false];
            if ($state['enabled'] && !World::$twoFactorDown) {
                return ['result' => 'already_enabled'];
            }
            $refused = $this->refused($state['pending'], $otp);
            if ($refused !== null) {
                return $refused;
            }
            World::$twoFactor[$user] = ['enabled' => true, 'pending' => false];
            return ['result' => 'ok', 'recovery_codes' => ['aaaaa-11111', 'bbbbb-22222']];
        }

        public function verify(string $username, string $otp): array
        {
            World::$twoFactorCalls[] = ['verify', $username];
            return $this->refused(World::$twoFactor[strtolower($username)]['enabled'] ?? false, $otp) ?? ['result' => 'ok'];
        }

        public function disable(string $username): bool
        {
            World::$twoFactorCalls[] = ['disable', $username];
            if (World::$twoFactorDown) {
                return false;
            }
            World::$twoFactor[strtolower($username)] = ['enabled' => false, 'pending' => false];
            return true;
        }

        public function adoptDomain(): bool
        {
            return !World::$twoFactorDown;
        }

        public function retain(array $usernames): bool
        {
            World::$twoFactorCalls[] = ['retain', $usernames];
            if (World::$twoFactorDown) {
                return false;
            }
            World::$twoFactor = array_intersect_key(World::$twoFactor, array_flip(array_map('strtolower', $usernames)));
            return true;
        }

        private function refused(bool $configured, string $otp): ?array
        {
            if (World::$twoFactorDown) {
                return ['result' => 'unavailable'];
            }
            if (!$configured) {
                return ['result' => 'not_configured'];
            }
            if ($otp === '999999') {
                return ['result' => 'locked', 'retry' => 30];
            }
            return $otp === WORLD_OTP ? null : ['result' => 'invalid'];
        }
    };
}

function apiKeysDefault(): ApiKeys
{
    static $tick = 0;
    $limiter = new ApiKeyRateLimiter(World::$directory . '/api-keys-rate.json', function () use (&$tick) {
        $tick += 1.0;
        return (float) World::$now + $tick;
    });

    return new ApiKeys(World::$db, World::$directory . '/api-keys.lock', $limiter, fn() => World::$now, fn(int $length) => random_bytes($length));
}

function adminAvatarsDefault(): AdminAvatars
{
    return new AdminAvatars(World::$db);
}

function adminsTestApp(string $sandbox)
{
    $app = AppFactory::create();
    $app->setBasePath('/freepbx/rest');
    $app->addBodyParsingMiddleware();
    $app->add(function (Request $request, RequestHandlerInterface $handler): Response {
        $route = $request->getAttribute(RouteContext::ROUTE);
        if ($route !== null && $request->getAttribute('route') === null) {
            $request = $request->withAttribute('route', $route);
        }
        return $handler->handle($request);
    });
    $app->add(new PermissionMiddleware($app->getResponseFactory()));
    $app->addRoutingMiddleware();
    $app->add(function (Request $request, RequestHandlerInterface $handler): Response {
        $as = $GLOBALS['caller'];
        $request = $request
            ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $as['permissions'])
            ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, $as['read_only'] ?? [])
            ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $as['username'] ?? 'boss')
            ->withAttribute(NETHVOICE_ADMINISTRATOR_ATTRIBUTE, $as['administrator'] ?? in_array('superadmin', $as['permissions'], true))
            ->withAttribute(NETHVOICE_TWO_FACTOR_REQUIRED_ATTRIBUTE, $as['two_factor_required'] ?? in_array('superadmin', $as['permissions'], true))
            ->withAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE, $as['two_factor_setup'] ?? false)
            ->withAttribute(NETHVOICE_FREEPBX_ATTRIBUTE, $as['freepbx'] ?? in_array('superadmin', $as['permissions'], true));
        if (isset($as['api_key'])) {
            $request = $request->withAttribute(NETHVOICE_API_KEY_ATTRIBUTE, ['id' => 'key', 'mode' => $as['api_key']]);
        }
        return $handler->handle($request);
    });
    $app->addErrorMiddleware(false, false, false);
    nethvoiceV2Mount($app, "$sandbox/rest/api-v2");
    $app->add(new NethvoiceV2EnvelopeMiddleware($app->getResponseFactory()));

    return $app;
}

function v2Call(string $method, string $path, $body = null, array $caller = ['permissions' => ['superadmin']], array $headers = [], array $case = []): array
{
    $GLOBALS['caller'] = $caller;
    Recorder::reset($case);
    $previous = $_ENV;
    $_ENV = array_merge($_ENV, $case['env'] ?? []);
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/v2' . $path, ['REMOTE_ADDR' => '192.0.2.10']);
    foreach ($headers as $name => $value) {
        $request = $request->withHeader($name, $value);
    }
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', 'application/json')
            ->withBody((new StreamFactory())->createStream(is_string($body) ? $body : json_encode($body)));
    }
    try {
        $response = $GLOBALS['app']->handle($request);
    } finally {
        $_ENV = $previous;
    }
    $json = json_decode((string) $response->getBody(), true);
    check(is_array($json) && array_keys($json) === ['code', 'message', 'data'] && $json['code'] === $response->getStatusCode(), "$method $path: not an envelope: " . $response->getBody());
    return [$response->getStatusCode(), $json, $response, Recorder::$log];
}

function expectV2Error(array $result, int $status, string $type, ?array $fields = null, string $label = ''): void
{
    [$code, $json] = $result;
    check($code === $status, "$label: expected $status, got $code " . json_encode($json));
    check(($json['data']['type'] ?? null) === $type, "$label: expected type $type, got " . json_encode($json['data']));
    if ($fields !== null) {
        $got = array_map(fn($error) => $error['key'] . ':' . $error['message'], $json['data']['errors'] ?? []);
        check($got === $fields, "$label: expected fields " . json_encode($fields) . ', got ' . json_encode($got));
    }
}

function runV2Tests(string $title, array $tests): void
{
    $failed = 0;
    foreach ($tests as $name => $test) {
        World::reset();
        try {
            $test();
            echo "ok - $name\n";
        } catch (Throwable $e) {
            $failed++;
            echo "not ok - $name: " . $e->getMessage() . "\n";
        } finally {
            World::cleanup();
        }
    }
    if ($failed) {
        fwrite(STDERR, "FAIL: $failed of " . count($tests) . " tests\n");
        exit(1);
    }
    printf("PASS: %s, %d tests\n", $title, count($tests));
}
