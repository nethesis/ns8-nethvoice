<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Fakes of the user domain, of the two-factor service and of the account tables (SQLite) for the v2 tests of the account, admins and shell sections.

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

function domainAdminsSandbox(string $sandbox): void
{
    foreach ([
        'libDomainAdmins.php' => 'function domainAdminsDefault(): DomainAdmins',
        'libTwoFactor.php' => 'function twoFactorDefault(): TwoFactorClient',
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
    public static array $twoFactorCalls = [];
    public static array $domainCalls = [];
    public static array $responses = [];
    public static array $accounts = [];

    public static function reset(): void
    {
        self::$db = new PDO('sqlite::memory:');
        self::$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        self::$db->exec("CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, password_sha1 TEXT NOT NULL, extension_low TEXT NOT NULL DEFAULT '', extension_high TEXT NOT NULL DEFAULT '', deptname TEXT NOT NULL DEFAULT '', sections BLOB NOT NULL, email TEXT DEFAULT '', extension TEXT DEFAULT '')");
        self::$db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, domain TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NULL, key_issued_at TEXT NULL)");
        self::$db->exec("CREATE TABLE rest_admin_avatars (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL, updated_at TEXT NOT NULL)");
        self::$db->exec("CREATE TABLE rest_api_keys (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, key_public TEXT NOT NULL UNIQUE, key_secret_sha256 TEXT NOT NULL, mode TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT NULL, last_used_ip TEXT NULL, revoked_at TEXT NULL, created_at TEXT NOT NULL)");
        self::$db->exec("CREATE TABLE rest_api_key_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, api_key_id TEXT NULL, username TEXT NULL, event TEXT NOT NULL, reason TEXT NULL, key_name TEXT NULL, key_mode TEXT NULL, ip TEXT NULL, method TEXT NULL, path TEXT NULL, created_at TEXT NOT NULL)");
        self::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute(['admin', sha1('admin-password'), '*']);
        self::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute(['qa_trunks', sha1('qa-password'), 'nethvoice:trunks']);
        self::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute(['boss', str_repeat('a', 40), 'nethvoice:superadmin']);
        self::$db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at, synced_at, key_issued_at) VALUES (?, ?, ?, ?, ?)')->execute(['boss', 'example.org', '2026-01-01 00:00:00', gmdate('Y-m-d H:i:s', self::$now), gmdate('Y-m-d H:i:s', self::$now)]);
        self::$directory = sys_get_temp_dir() . '/v2-world-' . bin2hex(random_bytes(6));
        @mkdir(self::$directory);
        self::$now = 1800000000;
        self::$randoms = 0;
        self::$twoFactor = [];
        self::$twoFactorDown = false;
        self::$twoFactorCalls = [];
        self::$domainCalls = [];
        self::$accounts = [
            'boss' => ['uid' => 'boss', 'groups' => ['domain admins']],
            'alice' => ['uid' => 'alice', 'groups' => ['nethvoice3-trunks']],
        ];
        self::$responses = [
            'list-users' => self::reply(['status' => 'success', 'message' => 'users_listed', 'users' => [
                ['user' => 'boss', 'display_name' => 'Boss', 'locked' => false],
                ['user' => 'alice', 'display_name' => 'Alice', 'locked' => false],
                ['user' => 'dave', 'display_name' => 'Dave', 'locked' => false],
            ]]),
            'list-groups' => self::reply(['status' => 'success', 'message' => 'groups_listed', 'groups' => [
                ['group' => 'domain admins', 'description' => '', 'users' => ['boss']],
                ['group' => 'nethvoice3-trunks', 'description' => '', 'users' => ['alice']],
                ['group' => 'nethvoice3-members', 'description' => '', 'users' => ['alice', 'dave']],
            ]]),
        ];
    }

    public static function reply(array $data, int $status = 200): array
    {
        return ['status' => $status, 'body' => json_encode($data)];
    }

    public static function cleanup(): void
    {
        foreach (glob(self::$directory . '/*') ?: [] as $file) {
            unlink($file);
        }
        @rmdir(self::$directory);
    }

    public static function twoFactorCall(string $method, string $path, ?array $body): array
    {
        self::$twoFactorCalls[] = [$method, $path, $body];
        if (self::$twoFactorDown) {
            return ['status' => 0, 'data' => null, 'headers' => []];
        }
        if (preg_match('#^/admin/2fa/([^/]+)(/.*)?$#', $path, $match) !== 1) {
            return ['status' => 404, 'data' => null, 'headers' => []];
        }
        $user = rawurldecode($match[1]);
        $state = self::$twoFactor[$user] ?? ['enabled' => false, 'pending' => false];
        $action = $match[2] ?? '';
        if ($method === 'GET' && $action === '') {
            return ['status' => 200, 'data' => ['status' => $state['enabled']], 'headers' => []];
        }
        if ($method === 'POST' && $action === '/qr-code') {
            if ($state['enabled']) {
                return ['status' => 409, 'data' => null, 'headers' => []];
            }
            self::$twoFactor[$user] = ['enabled' => false, 'pending' => true];
            return ['status' => 200, 'data' => ['url' => 'otpauth://totp/NethVoice:' . $user . '?secret=JBSWY3DPEHPK3PXP', 'key' => 'JBSWY3DPEHPK3PXP'], 'headers' => []];
        }
        if ($method === 'POST' && $action === '/verify-otp') {
            if (!$state['enabled'] && !$state['pending']) {
                return ['status' => 404, 'data' => null, 'headers' => []];
            }
            if (($body['otp'] ?? null) === '999999') {
                return ['status' => 429, 'data' => null, 'headers' => ['retry-after' => '30']];
            }
            if (($body['otp'] ?? null) !== WORLD_OTP) {
                return ['status' => 400, 'data' => null, 'headers' => []];
            }
            self::$twoFactor[$user] = ['enabled' => true, 'pending' => false];
            return ['status' => 200, 'data' => ['enabled_now' => !$state['enabled']], 'headers' => []];
        }
        if ($method === 'POST' && $action === '/recovery-codes') {
            return ['status' => 200, 'data' => ['codes' => ['111111', '222222']], 'headers' => []];
        }
        if ($method === 'DELETE' && $action === '') {
            self::$twoFactor[$user] = ['enabled' => false, 'pending' => false];
            return ['status' => 204, 'data' => null, 'headers' => []];
        }
        return ['status' => 404, 'data' => null, 'headers' => []];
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

function domainAdminsDefault(): DomainAdmins
{
    $send = function (string $url, array $payload, string $token) {
        $handler = substr($url, strrpos($url, '/') + 1);
        World::$domainCalls[] = [$handler, $payload];
        return World::$responses[$handler] ?? World::reply(['status' => 'success', 'message' => 'ok']);
    };
    $client = new UsersAdminClient('https://users-admin.example.org/api', fn() => 'invented-token', $send);
    $portal = function (string $handler, array $payload, string $token) {
        World::$domainCalls[] = ['portal:' . $handler, array_diff_key($payload, ['password' => true, 'current_password' => true, 'new_password' => true])];
        if ($handler === 'login') {
            $account = World::$accounts[strtolower($payload['username'])] ?? null;
            if ($account === null || $payload['password'] !== WORLD_PASSWORD) {
                return ['status' => 401, 'data' => ['code' => 401]];
            }
            return ['status' => 200, 'data' => ['code' => 200, 'token' => 'user-token', 'claims' => ['uid' => $account['uid'], 'groups' => $account['groups']]]];
        }
        if ($handler === 'change-password') {
            return ['status' => 200, 'data' => ['status' => 'success']];
        }
        return ['status' => 200, 'data' => ['status' => 'success', 'expired' => false, 'must_change' => false]];
    };

    return new DomainAdmins(
        World::$db, WORLD_SECRET, $client, $portal, 'nethvoice3', 'example.org', 'voice.example.org',
        World::$directory . '/domain-admins.lock', World::$directory . '/signin-failures.json',
        fn() => World::$now,
        function () { World::$randoms++; return str_repeat(dechex(World::$randoms % 16), 40); },
        null,
        twoFactorDefault()
    );
}

function twoFactorDefault(): TwoFactorClient
{
    return new TwoFactorClient(fn(string $method, string $path, ?array $body) => World::twoFactorCall($method, $path, $body));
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

function domainAdminsTestApp(string $sandbox)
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
            ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $as['username'] ?? 'boss');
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
