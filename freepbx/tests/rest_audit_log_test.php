<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// One audit line per state-changing REST request, login and logout, without secrets, never breaking the request.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/AuthMiddleware.php';
require $rest . '/lib/AuditLog.php';

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;

const SECRET = 'invented-server-secret';
const PASSWORD = 'Invented-Password-42!';
const TOKEN = 'nvk_0123456789abcdef0123456789abcd.0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

class FreePBX {
    public static ?PDO $db = null;
    public static function Database() { return self::$db; }
}

class StubApiKeys {
    public function authenticate(string $token, string $address, string $method, string $path): array {
        return $token === TOKEN
            ? ['status' => 200, 'username' => 'admin', 'permissions' => [NETHVOICE_SUPERADMIN], 'key' => ['id' => 'k3y1d', 'mode' => 'write']]
            : ['status' => 401];
    }
}

$db = new PDO('sqlite::memory:');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec("CREATE TABLE ampusers (username TEXT NOT NULL PRIMARY KEY, password_sha1 TEXT NOT NULL, sections TEXT NOT NULL)");
$db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL PRIMARY KEY, key_issued_at TEXT NULL, key_used_at TEXT NULL, two_factor_verified_at TEXT NULL)");
$fresh = gmdate('Y-m-d H:i:s');
foreach ([['admin', 'aaaa', '*'], ['alice', 'bbbb', '*'], ['bob', 'cccc', 'nethvoice:phones']] as [$name, $hash, $sections]) {
    $db->prepare('INSERT INTO ampusers VALUES (?, ?, ?)')->execute([$name, $hash, $sections]);
}
foreach (['alice', 'bob'] as $name) {
    $db->prepare('INSERT INTO rest_domain_admins (username, key_issued_at, two_factor_verified_at) VALUES (?, ?, ?)')->execute([$name, $fresh, $fresh]);
}
FreePBX::$db = $db;

nethvoiceV2RegisterRoutes('shell', [
    ['DELETE', '/sessions/current', 'nethvoiceV2SignOut', ['access' => 'lookup', 'session_only' => true]],
    ['POST', '/admin-phone/sessions', 'nethvoiceV2OpenAdminPhoneSession', ['access' => 'lookup', 'session_only' => true]],
]);

function buildApp(callable $writer, ?string $moduleId = 'nethvoice3') {
    $app = AppFactory::create();
    $audit = new AuditLogMiddleware($writer, $moduleId);
    $app->setBasePath('/freepbx/rest');
    $app->addBodyParsingMiddleware();
    $json = function (ResponseInterface $response, array $data, int $status): ResponseInterface {
        $response->getBody()->write(json_encode($data));
        return $response->withHeader('Content-Type', 'application/json')->withStatus($status);
    };
    $app->post('/signin', function (ServerRequestInterface $request, ResponseInterface $response) use ($json) {
        $body = (array) $request->getParsedBody();
        return ($body['password'] ?? '') === PASSWORD
            ? $json($response, ['user' => $body['username'], 'secretkey' => 'leaked-domain-key', 'permissions' => ['superadmin']], 200)
            : $json($response, ['code' => 'invalid_credentials', 'message' => 'Invalid credentials'], 401);
    });
    $app->post('/testauth', function (ServerRequestInterface $request, ResponseInterface $response) use ($json) {
        $body = (array) $request->getParsedBody();
        return ($body['password'] ?? '') === PASSWORD ? $json($response, ['result' => SECRET], 200) : $response->withStatus(401);
    });
    $app->get('/logout', fn($request, $response) => $json($response, ['success' => true], 200));
    $app->get('/trunks', fn($request, $response) => $json($response, [], 200));
    $app->map(['PUT', 'PATCH', 'DELETE'], '/trunks/{id}', fn($request, $response) => $response->withStatus(204));
    $app->post('/trunks/{id}/fail', function () { throw new RuntimeException('handler failure'); });
    $app->post('/cti/sources/test', fn($request, $response) => $json($response, ['reachable' => true], 200));
    $app->delete('/v2/sessions/current', fn($request, $response) => $json($response, ['code' => 200, 'message' => 'signed out', 'data' => null], 200));
    foreach (['/v2/db-connections/test', '/v2/video-sources/test', '/v2/video-sources/reachability', '/v2/phonebook-sources/test', '/v2/customer-cards/preview', '/v2/customer-card-templates/preview'] as $probe) {
        $app->post($probe, fn($request, $response) => $json($response, ['code' => 200, 'message' => 'checked', 'data' => null], 200));
    }
    $app->post('/v2/admin-phone/sessions', fn($request, $response) => $json($response, ['code' => 201, 'message' => 'administrator phone session opened', 'data' => ['session' => ['extension' => '770000']]], 201));
    $app->add(new PermissionMiddleware($app->getResponseFactory()));
    $app->add($audit->capture());
    $app->addRoutingMiddleware();
    $access = fn(string $username) => match (strtolower($username)) {
        'alice' => ['administrator' => true, 'permissions' => [NETHVOICE_SUPERADMIN], 'read_only' => [], 'two_factor_required' => true],
        'bob' => ['administrator' => false, 'permissions' => ['phones'], 'read_only' => [], 'two_factor_required' => false],
        default => null,
    };
    $app->add(new AuthMiddleware(SECRET, $app->getResponseFactory(), fn() => new StubApiKeys(), $access, fn() => 'alice'));
    $app->add($audit);
    $app->addErrorMiddleware(false, false, false);
    return $app;
}

function request(string $method, string $path, array $headers = [], ?array $body = null, string $remote = '127.0.0.1'): ServerRequestInterface {
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest' . $path, ['REMOTE_ADDR' => $remote]);
    foreach ($headers as $name => $value) {
        $request = $request->withHeader($name, $value);
    }
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', 'application/json')->withBody((new StreamFactory())->createStream(json_encode($body)));
    }
    return $request;
}

function session(string $user, string $hash): array {
    return ['User' => $user, 'Secretkey' => sha1($user . $hash . SECRET)];
}

$lines = [];
$app = buildApp(function (string $line) use (&$lines) { $lines[] = $line; });

function run($app, array &$lines, ServerRequestInterface $request, int $expected): ?array {
    $lines = [];
    $status = $app->handle($request)->getStatusCode();
    check($status === $expected, $request->getMethod() . ' ' . $request->getUri() . " returned $status instead of $expected");
    check(count($lines) <= 1, 'more than one audit line for a request');
    if (!$lines) {
        return null;
    }
    check(str_starts_with($lines[0], 'nethvoice-audit: {'), 'audit line without the fixed prefix: ' . $lines[0]);
    check(!str_contains($lines[0], "\n"), 'audit line spans more lines');
    foreach ([PASSWORD, SECRET, TOKEN, 'leaked-domain-key', 'aaaa', 'bbbb', 'cccc', 'Secretkey', 'Bearer', 'query-secret'] as $secret) {
        check(!str_contains($lines[0], $secret), "audit line leaks $secret: " . $lines[0]);
    }
    foreach ([['admin', 'aaaa'], ['alice', 'bbbb'], ['bob', 'cccc']] as [$user, $hash]) {
        check(!str_contains($lines[0], session($user, $hash)['Secretkey']), 'audit line leaks a session key');
    }
    $entry = json_decode(substr($lines[0], strlen('nethvoice-audit: ')), true);
    check(is_array($entry), 'audit payload is not JSON: ' . $lines[0]);
    return $entry;
}

$entry = run($app, $lines, request('PUT', '/trunks/7?token=query-secret', session('admin', 'aaaa') + ['X-Real-Ip' => '192.0.2.10'], ['secret' => PASSWORD, 'password' => PASSWORD]), 204);
check($entry === [
    'event' => 'request', 'user' => 'admin', 'auth' => 'session', 'method' => 'PUT', 'route' => '/trunks/{id}',
    'path' => '/freepbx/rest/trunks/7', 'status' => 204, 'ip' => '192.0.2.10', 'module' => 'nethvoice3',
], 'unexpected local session entry: ' . json_encode($entry));

// Version 1 refuses domain sessions and API keys: the refusal is recorded with the caller.
$entry = run($app, $lines, request('DELETE', '/trunks/7', session('alice', 'bbbb') + ['X-Real-Ip' => '192.0.2.10'], null, '198.51.100.7'), 403);
check($entry['user'] === 'alice' && $entry['auth'] === 'domain_admin' && $entry['method'] === 'DELETE' && $entry['status'] === 403, 'domain admin not recorded: ' . json_encode($entry));
check($entry['ip'] === '198.51.100.7', 'X-Real-Ip trusted from a non-loopback peer');

$entry = run($app, $lines, request('PATCH', '/trunks/7', ['Authorization' => 'Bearer ' . TOKEN]), 403);
check($entry['user'] === 'admin' && $entry['auth'] === 'api_key' && $entry['api_key_id'] === 'k3y1d' && $entry['status'] === 403, 'API key not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('PUT', '/trunks/7', session('bob', 'cccc')), 403);
check($entry['user'] === 'bob' && $entry['auth'] === 'domain_admin' && $entry['route'] === '/trunks/{id}' && $entry['status'] === 403, 'permission denial not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('DELETE', '/trunks/7', ['User' => 'admin', 'Secretkey' => 'wrong-invented-key']), 403);
check($entry['user'] === null && $entry['auth'] === null && $entry['route'] === null && $entry['status'] === 403, 'authentication failure not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/trunks/7/fail', session('admin', 'aaaa')), 500);
check($entry['status'] === 500 && $entry['route'] === '/trunks/{id}/fail' && $entry['user'] === 'admin', 'handler exception not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/missing', session('admin', 'aaaa')), 404);
check($entry['status'] === 404 && $entry['route'] === null, 'unknown route not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/signin', [], ['username' => 'alice', 'password' => 'wrong-' . PASSWORD]), 401);
check($entry['event'] === 'login' && $entry['result'] === 'failure' && $entry['reason'] === 'invalid_credentials'
    && $entry['user'] === 'alice' && $entry['auth'] === 'domain_admin' && $entry['route'] === '/signin', 'failed sign-in not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/signin', ['X-Real-Ip' => '192.0.2.20'], ['username' => 'alice', 'password' => PASSWORD]), 200);
check($entry['event'] === 'login' && $entry['result'] === 'success' && !array_key_exists('reason', $entry) && $entry['user'] === 'alice' && $entry['ip'] === '192.0.2.20', 'sign-in not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/testauth', [], ['username' => 'admin', 'password' => PASSWORD]), 200);
check($entry['event'] === 'login' && $entry['result'] === 'success' && $entry['user'] === 'admin' && $entry['auth'] === 'session', 'legacy login not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/testauth', [], ['username' => str_repeat('x', 400) . "\nforged", 'password' => 'bad']), 401);
check($entry['result'] === 'failure' && $entry['reason'] === null && $entry['user'] === null, 'failed legacy login not recorded or an invalid username logged: ' . json_encode($entry));

$entry = run($app, $lines, request('POST', '/signin', [], ['username' => 'Secret,Pass 1!', 'password' => 'bad']), 401);
check($entry['result'] === 'failure' && $entry['user'] === null, 'a password typed as username must not be logged: ' . json_encode($entry));

$entry = run($app, $lines, request('GET', '/logout', session('alice', 'bbbb')), 200);
check($entry['event'] === 'logout' && $entry['user'] === 'alice' && $entry['auth'] === 'domain_admin', 'logout not recorded: ' . json_encode($entry));

$entry = run($app, $lines, request('DELETE', '/v2/sessions/current', session('alice', 'bbbb')), 200);
check($entry['event'] === 'logout' && $entry['user'] === 'alice' && $entry['auth'] === 'domain_admin' && $entry['route'] === '/v2/sessions/current', 'v2 logout not recorded as a logout: ' . json_encode($entry));
check(run($app, $lines, request('POST', '/v2/admin-phone/sessions', session('alice', 'bbbb')), 201) === null, 'the automatic admin phone session of v2 must not be recorded');

check(run($app, $lines, request('GET', '/trunks', session('admin', 'aaaa')), 200) === null, 'read request recorded');
check(run($app, $lines, request('POST', '/cti/sources/test', session('admin', 'aaaa'), ['url' => 'rtsp://192.0.2.30/live']), 200) === null, 'a connection test changes nothing and must not be recorded');
foreach (['/v2/db-connections/test', '/v2/video-sources/test', '/v2/video-sources/reachability', '/v2/phonebook-sources/test', '/v2/customer-cards/preview', '/v2/customer-card-templates/preview'] as $probe) {
    $lines = [];
    $app->handle(request('POST', $probe, session('alice', 'bbbb'), ['url' => 'rtsp://192.0.2.30/live']));
    check($lines === [], "the v2 check $probe changes nothing and must not be recorded");
}
check(run($app, $lines, request('OPTIONS', '/trunks/7'), 204) === null, 'preflight recorded');

$broken = buildApp(function (string $line) { throw new RuntimeException('writer down'); });
check($broken->handle(request('PUT', '/trunks/7', session('admin', 'aaaa')))->getStatusCode() === 204, 'failing writer broke the request');
check($broken->handle(request('POST', '/signin', [], ['username' => 'alice', 'password' => PASSWORD]))->getStatusCode() === 200, 'failing writer broke the sign-in');

putenv('MODULE_ID=nethvoice9');
$fromEnv = [];
$envApp = buildApp(function (string $line) use (&$fromEnv) { $fromEnv[] = $line; }, null);
$envApp->handle(request('PUT', '/trunks/7', session('admin', 'aaaa')));
check(str_contains($fromEnv[0] ?? '', '"module":"nethvoice9"'), 'module id not read from MODULE_ID');
putenv('MODULE_ID');
$noModule = [];
buildApp(function (string $line) use (&$noModule) { $noModule[] = $line; }, null)->handle(request('PUT', '/trunks/7', session('admin', 'aaaa')));
check(str_contains($noModule[0] ?? '', '"module":null'), 'missing MODULE_ID not recorded as null');

echo "PASS: REST audit log records writes, logins and logouts without secrets and never breaks the request\n";
