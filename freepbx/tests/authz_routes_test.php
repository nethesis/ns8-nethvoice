<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/AuthMiddleware.php';
require __DIR__ . '/../../tancredi/usr/share/tancredi/src/Entity/NethVoiceAuth.php';

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Psr7\Response;
use Tancredi\Entity\NethVoiceAuth;

const SECRET = 'server-secret';
const TANCREDI_SECRET = 'tancredi-secret';
const INTENTS = ['public', 'superadmin', 'freepbx', 'lookup', 'dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations'];
const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'any', 'map', 'group', 'redirect'];

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function loadJson(string $file): array {
    $data = json_decode((string) file_get_contents($file), true);
    check(is_array($data), "$file is not valid JSON: " . json_last_error_msg());
    return $data;
}

function loadFragments(array $base, string $directory, string $key): array {
    $files = glob($directory . '/*.json') ?: [];
    sort($files);
    foreach ($files as $file) {
        $fragment = loadJson($file);
        check(array_keys($fragment) === [$key] || array_keys($fragment) === ['about', $key], basename($file) . ": a fragment holds only $key");
        if (array_is_list($fragment[$key])) {
            $base[$key] = array_merge($base[$key], $fragment[$key]);
            continue;
        }
        foreach ($fragment[$key] as $name => $entry) {
            check(!array_key_exists($name, $base[$key]), basename($file) . ": $name is declared twice");
            $base[$key][$name] = $entry;
        }
    }
    return $base;
}

$spec = loadFragments(loadJson(__DIR__ . '/authz/routes.json'), __DIR__ . '/authz/routes.d', 'routes');
$scenarios = loadFragments(loadJson(__DIR__ . '/authz/scenarios.json'), __DIR__ . '/authz/scenarios.d', 'rest');
$personas = $spec['personas'];

class FreePBX {
    public static array $users = [];
    public static array $managed = [];
    public static function Database() { return new TestDatabase(); }
}

class TestDatabase {
    private $row = false;
    public function prepare($sql) {
        check($sql === 'SELECT a.*, d.username AS nethvoice_managed, d.key_issued_at AS nethvoice_key_issued_at, d.key_used_at AS nethvoice_key_used_at, d.two_factor_verified_at AS nethvoice_two_factor_verified_at FROM ampusers a LEFT JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?', "unexpected query: $sql");
        return $this;
    }
    public function execute($args) {
        $sections = FreePBX::$users[$args[0]] ?? null;
        $this->row = $sections === null ? false : ['username' => $args[0], 'password_sha1' => sha1($args[0]), 'sections' => $sections] + managedColumns($args[0]);
    }
    public function fetch($mode) { return $this->row; }
}

class FixtureLookup implements NethvoiceLimitedAdminLookup
{
    public function __construct(private array $fixture) {}

    public function builtinDbConnections(): array {
        return array_values(array_filter(array_values($this->fixture['db_connections'] ?? []), 'nethvoiceIsBuiltinDbConnection'));
    }

    public function dbConnection(int $id): ?array {
        return $this->fixture['db_connections'][(string) $id] ?? null;
    }

    public function customerCard(int $id): ?array {
        return $this->fixture['customer_cards'][(string) $id] ?? null;
    }

    public function phonebookSource(string $id): ?array {
        return $this->fixture['phonebook_sources'][$id] ?? null;
    }

    public function cardTemplateExists(string $name): bool {
        return in_array($name, $this->fixture['card_templates'] ?? [], true);
    }
}

class TestTancrediAuth extends NethVoiceAuth
{
    protected function findUser(string $username): array {
        $sections = FreePBX::$users[$username] ?? null;
        return $sections === null ? [] : [['username' => $username, 'password_sha1' => sha1($username), 'sections' => $sections] + managedColumns($username)];
    }
}

class FixedHandler implements RequestHandlerInterface
{
    public function __construct(private ?string $body) {}

    public function handle(ServerRequestInterface $request): ResponseInterface {
        $response = new Response(200);
        $response->getBody()->write($this->body ?? '{}');
        return $response->withHeader('Content-Type', 'application/json');
    }
}

function routeInventory(string $modules): array {
    $routes = [];
    foreach (glob($modules . '/*.php') as $module) {
        $tokens = array_values(array_filter(token_get_all(file_get_contents($module)), fn($t) => !is_array($t) || !in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)));
        foreach ($tokens as $i => $token) {
            if (is_array($token) && $token[0] === T_VARIABLE && $token[1] === '$agentsRoute' && ($tokens[$i + 1] ?? null) === '(') {
                $verb = $tokens[$i + 2] ?? null;
                $pattern = $tokens[$i + 4] ?? null;
                check(is_array($verb) && $verb[0] === T_CONSTANT_ENCAPSED_STRING && is_array($pattern) && $pattern[0] === T_CONSTANT_ENCAPSED_STRING, basename($module) . ': $agentsRoute registers a route whose method or pattern is not a string literal');
                $key = strtoupper(substr($verb[1], 1, -1)) . ' /agents' . stripslashes(substr($pattern[1], 1, -1));
                check(!isset($routes[$key]), "$key is registered twice");
                $routes[$key] = basename($module);
                continue;
            }
            if (!is_array($token) || $token[0] !== T_VARIABLE || $token[1] !== '$app' || !is_array($tokens[$i + 1] ?? null) || $tokens[$i + 1][0] !== T_OBJECT_OPERATOR) {
                continue;
            }
            $verb = strtolower($tokens[$i + 2][1] ?? '');
            if ($verb === 'map' && basename($module) === 'agents.php' && implode('', array_map(fn($t) => is_array($t) ? $t[1] : $t, array_slice($tokens, $i + 3, 9))) === "([\$method],'/agents'.\$path,") {
                continue;
            }
            if (!in_array($verb, VERBS, true)) {
                continue;
            }
            $pattern = $tokens[$i + 4] ?? null;
            check($tokens[$i + 3] === '(' && in_array($verb, ['get', 'post', 'put', 'patch', 'delete'], true), basename($module) . ': $app->' . $verb . ' cannot be read as a single route');
            check(is_array($pattern) && $pattern[0] === T_CONSTANT_ENCAPSED_STRING && ($tokens[$i + 5] ?? null) === ',', basename($module) . ': $app->' . $verb . ' registers a route whose pattern is not a string literal');
            $key = strtoupper($verb) . ' ' . stripslashes(substr($pattern[1], 1, -1));
            check(!isset($routes[$key]), "$key is registered twice");
            $routes[$key] = basename($module);
        }
    }
    foreach (nethvoiceV2LoadRouteTables(dirname($modules) . '/api-v2/routes') as $section => $table) {
        foreach (array_keys($table) as $key) {
            check(!isset($routes[$key]), "$key is registered twice");
            $routes[$key] = "api-v2/routes/$section.php";
        }
    }
    ksort($routes);
    return $routes;
}

function samplePath(string $pattern): string {
    $path = preg_replace('#\[/\{[^}]*\}\]$#', '', $pattern);
    return preg_replace_callback('#\{(\w+)(?::([^}]*))?\}#', function ($m) {
        $regex = $m[2] ?? '';
        if ($regex === '') {
            return $m[1] === 'all' ? 'false' : 'x' . $m[1];
        }
        foreach (array_merge(explode('|', $regex), ['201']) as $candidate) {
            if (preg_match('#^(?:' . $regex . ')$#', $candidate)) {
                return $candidate;
            }
        }
        throw new RuntimeException("no sample value for {$m[0]}");
    }, $path);
}

// Stands for NETHVOICE_ADMIN_USER and the administrators file: the access of a persona follows its sections.
function personaAccess(string $username): ?array {
    $sections = FreePBX::$users[$username] ?? '';
    $permissions = nethvoiceParseSections($sections);
    if ($permissions === []) {
        return null;
    }
    $administrator = $permissions === [NETHVOICE_SUPERADMIN];
    return ['administrator' => $administrator, 'permissions' => $permissions, 'read_only' => nethvoiceReadOnlySections($sections), 'two_factor_required' => $administrator, 'freepbx' => $administrator || !empty($GLOBALS['personas'][$username]['freepbx'])];
}

function managedColumns(string $username): array {
    $managed = isset(FreePBX::$managed[$username]);
    return ['nethvoice_managed' => $managed ? $username : null, 'nethvoice_key_issued_at' => $managed ? gmdate('Y-m-d H:i:s') : null, 'nethvoice_two_factor_verified_at' => $managed ? gmdate('Y-m-d H:i:s') : null];
}

function expectedAllowed(array $entry, array $persona, string $method, string $pattern): bool {
    $intent = (array) $entry['intent'];
    $write = ($method !== 'GET' && empty($entry['read_access'])) || !empty($entry['write_access']);
    if ($intent === ['public']) {
        return true;
    }
    if (isset($persona['api_key'])) {
        $mode = $persona['api_key']['mode'];
        if (!empty($entry['session_only']) || ($mode === 'read' && $write) || ($mode === 'write' && $method === 'DELETE')) {
            return false;
        }
    }
    if (!empty($entry['domain_only']) && !empty($persona['local'])) {
        return false;
    }
    // Version 1 serves only the local account of the previous interface: domain sessions reach only
    // the routes marked domain_v1, API keys none.
    if (!str_starts_with($pattern, '/v2/') && (!empty($persona['managed']) || isset($persona['api_key']))
        && (isset($persona['api_key']) || empty($entry['domain_v1']))) {
        return false;
    }
    $grants = $persona['grants'];
    if (!$grants) {
        return false;
    }
    if (in_array('superadmin', $grants, true)) {
        return true;
    }
    if ($intent === ['superadmin']) {
        return false;
    }
    if ($intent === ['freepbx']) {
        return !empty($persona['freepbx']);
    }
    if ($write) {
        $grants = array_diff($grants, $persona['read_only'] ?? []);
    }
    return $intent === ['lookup'] || (bool) array_intersect($intent, $grants);
}

function buildApp(array $routes, NethvoiceLimitedAdminLookup $lookup, array &$handlerJson) {
    $app = AppFactory::create();
    $app->setBasePath('/freepbx/rest');
    $app->addBodyParsingMiddleware();
    foreach (array_keys($routes) as $key) {
        [$method, $pattern] = explode(' ', $key, 2);
        $app->map([$method], $pattern, function ($request, $response) use ($key, &$handlerJson) {
            $payload = array_key_exists('value', $handlerJson)
                ? $handlerJson['value']
                : ['route' => $key, 'body' => $request->getParsedBody(), 'query' => $request->getQueryParams()];
            $response->getBody()->write(json_encode($payload));
            return $response->withHeader('Content-Type', 'application/json;charset=utf-8');
        });
    }
    $app->add(new PermissionMiddleware($app->getResponseFactory(), $lookup));
    $app->addRoutingMiddleware();
    $app->add(new AuthMiddleware(SECRET, $app->getResponseFactory(), fn() => apiKeyStore(), 'personaAccess', fn() => 'boss'));
    $app->addErrorMiddleware(false, false, false);
    return $app;
}

function apiKeyStore(): ApiKeys {
    static $db = null, $tick = 0.0;
    global $personas;
    if ($db === null) {
        $db = new PDO('sqlite::memory:');
        $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $db->exec('CREATE TABLE ampusers (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, sections TEXT NOT NULL)');
        $db->exec("CREATE TABLE rest_domain_admins (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, created_at TEXT NOT NULL DEFAULT '2020-01-01 00:00:00', two_factor_verified_at TEXT NULL)");
        $db->exec('CREATE TABLE rest_api_keys (id TEXT PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL, key_public TEXT NOT NULL UNIQUE, key_secret_sha256 TEXT NOT NULL, mode TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT NULL, last_used_ip TEXT NULL, revoked_at TEXT NULL, created_at TEXT NOT NULL)');
        $db->exec('CREATE TABLE rest_api_key_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, api_key_id TEXT, username TEXT, event TEXT NOT NULL, reason TEXT, key_name TEXT, key_mode TEXT, ip TEXT, method TEXT, path TEXT, created_at TEXT NOT NULL)');
        foreach (FreePBX::$users as $name => $sections) {
            $db->prepare('INSERT INTO ampusers (username, sections) VALUES (?, ?)')->execute([$name, $sections]);
        }
        foreach (array_keys(FreePBX::$managed) as $name) {
            $db->prepare('INSERT INTO rest_domain_admins (username, two_factor_verified_at) VALUES (?, ?)')->execute([$name, '2020-01-01 00:00:00']);
        }
        foreach ($personas as $name => $persona) {
            if (!isset($persona['api_key'])) {
                continue;
            }
            $key = $persona['api_key'];
            [$public, $secret] = apiKeysParse(personaToken($name));
            $stored = ($key['state'] ?? '') === 'wrong_secret' ? str_repeat('0', 60) : $secret;
            $db->prepare('INSERT INTO rest_api_keys (id, username, name, key_public, key_secret_sha256, mode, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')->execute([
                substr(sha1($name), 0, 8) . '-0000-4000-8000-000000000000',
                $key['owner'],
                $name,
                $public,
                apiKeysHash($stored, str_repeat('s', 16)),
                $key['mode'],
                ($key['state'] ?? '') === 'expired' ? '2020-01-01 00:00:00' : '2999-01-01 00:00:00',
                ($key['state'] ?? '') === 'revoked' ? '2026-01-01 00:00:00' : null,
                '2026-01-01 00:00:00',
            ]);
        }
    }
    $limiter = new ApiKeyRateLimiter(sys_get_temp_dir() . '/authz-api-keys-rate-' . getmypid() . '.json', function () use (&$tick) {
        $tick += 1.0;
        return 1800000000.0 + $tick;
    });
    return new ApiKeys($db, sys_get_temp_dir() . '/authz-api-keys-' . getmypid() . '.lock', $limiter, null, null, 'personaAccess');
}

function personaToken(string $persona): string {
    return API_KEYS_PREFIX . substr(hash('sha256', 'public' . $persona), 0, 30) . '.' . substr(hash('sha256', 'secret' . $persona), 0, 60);
}

function sendRequest($app, array $personas, string $persona, string $method, string $path, $body = null, string $type = 'application/json', ?string $session = null) {
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest' . $path);
    if (isset($personas[$persona]['api_key'])) {
        $request = $request->withHeader('Authorization', 'Bearer ' . personaToken($persona));
        $persona = $session ?? $persona;
    }
    if (empty($personas[$persona]['anonymous']) && !isset($personas[$persona]['api_key'])) {
        $request = $request->withHeader('User', $persona)->withHeader('Secretkey', sha1($persona . sha1($persona) . SECRET));
    }
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', $type)
            ->withBody((new StreamFactory())->createStream(is_string($body) ? $body : json_encode($body)));
    }
    return $app->handle($request);
}

function checkResponse(array $scenario, ResponseInterface $response, string $label) {
    $status = $response->getStatusCode();
    $body = (string) $response->getBody();
    check($status === $scenario['expect'], "$label: answered $status, expected {$scenario['expect']}: $body");
    if (array_key_exists('json_equals', $scenario)) {
        check(json_decode($body, true) === $scenario['json_equals'], "$label: unexpected body $body");
    }
    foreach ($scenario['body_contains'] ?? [] as $needle) {
        check(str_contains($body, $needle), "$label: the body lacks $needle: $body");
    }
}

foreach ($personas as $name => $persona) {
    check(array_key_exists('grants', $persona) && is_array($persona['grants']), "persona $name has no grants");
    check(empty($persona['managed']) || empty($persona['local']), "persona $name cannot be both managed and local");
    check(!array_diff($persona['read_only'] ?? [], $persona['grants']), "persona $name holds read-only sections it is not granted");
    check(!isset($persona['api_key']) || (in_array($persona['api_key']['mode'] ?? null, ['read', 'write'], true) && is_string($persona['api_key']['owner'] ?? null) && $persona['sections'] === null), "persona $name has an invalid api_key");
    if ($persona['sections'] !== null) {
        FreePBX::$users[$name] = $persona['sections'];
    }
    if (!empty($persona['managed'])) {
        FreePBX::$managed[$name] = true;
    }
}

$routes = routeInventory($rest . '/modules');
check(count($routes) > 150, 'the route inventory looks incomplete: ' . count($routes) . ' routes');
$missing = array_diff(array_keys($routes), array_keys($spec['routes']));
$stale = array_diff(array_keys($spec['routes']), array_keys($routes));
check(!$missing, "routes with no declared intent in authz/routes.json:\n  " . implode("\n  ", $missing));
check(!$stale, "authz/routes.json names routes that are not registered:\n  " . implode("\n  ", $stale));

foreach ($spec['routes'] as $key => $entry) {
    $intent = (array) ($entry['intent'] ?? []);
    check($intent && !array_diff($intent, INTENTS), "$key: invalid intent " . json_encode($entry['intent'] ?? null));
    check(count($intent) === 1 || !array_intersect($intent, ['public', 'superadmin', 'freepbx', 'lookup']), "$key: public, superadmin, freepbx and lookup cannot be combined with sections");
    check(is_string($entry['reason'] ?? null) && $entry['reason'] !== '', "$key: every intent needs a reason");
    check(!array_key_exists('known_finding', $entry) || (is_string($entry['known_finding']) && $entry['known_finding'] !== ''), "$key: a known finding must be described");
    check(!array_key_exists('domain_only', $entry) || $entry['domain_only'] === true, "$key: domain_only can only be true");
    check(!array_key_exists('domain_v1', $entry) || ($entry['domain_v1'] === true && !str_contains($key, ' /v2/')), "$key: domain_v1 can only be true, on a version 1 route");
    check(!array_key_exists('session_only', $entry) || $entry['session_only'] === true, "$key: session_only can only be true");
    check(!array_key_exists('write_access', $entry) || ($entry['write_access'] === true && str_starts_with($key, 'GET ')), "$key: write_access can only be true, on a GET route");
    check(!array_key_exists('read_access', $entry) || ($entry['read_access'] === true && str_starts_with($key, 'POST ')), "$key: read_access can only be true, on a POST route");
}

$noJson = [];
$app = buildApp($routes, new FixtureLookup([]), $noJson);
$failures = [];
$findings = [];
$checks = 0;
foreach ($spec['routes'] as $key => $entry) {
    [$method, $pattern] = explode(' ', $key, 2);
    $path = samplePath($pattern);
    $reached = json_decode((string) sendRequest($app, $personas, str_starts_with($pattern, '/v2/') ? 'boss' : 'admin', $method, $path)->getBody(), true);
    check(($reached['route'] ?? null) === $key, "$key: the sample path $path reaches " . json_encode($reached['route'] ?? null));
    $mismatches = [];
    foreach ($personas as $name => $persona) {
        $response = sendRequest($app, $personas, $name, $method, $path);
        $allowed = !in_array($response->getStatusCode(), [401, 403], true);
        $checks++;
        if ($allowed !== expectedAllowed($entry, $persona, $method, $pattern)) {
            $mismatches[] = ($allowed ? 'FAIL-OPEN ' : 'FAIL-CLOSED ') . $name;
        }
    }
    if (isset($entry['known_finding'])) {
        if (!$mismatches) {
            $failures[] = "$key: marked as a known finding but the code now matches the intent; remove known_finding";
        } else {
            $findings[] = "$key [" . implode(', ', $mismatches) . "]: {$entry['known_finding']}";
        }
    } elseif ($mismatches) {
        $failures[] = "$key (intent " . json_encode($entry['intent']) . "): " . implode(', ', $mismatches);
    }
}

$handlerJson = [];
$lookup = new FixtureLookup($scenarios['fixture']);
$scenarioApp = buildApp($routes, $lookup, $handlerJson);
foreach ($scenarios['rest'] as $scenario) {
    $label = 'scenario "' . $scenario['name'] . '"';
    $handlerJson = array_key_exists('handler_json', $scenario) ? ['value' => $scenario['handler_json']] : [];
    try {
        checkResponse($scenario, sendRequest($scenarioApp, $personas, $scenario['as'], $scenario['method'], $scenario['path'], $scenario['body'] ?? null, $scenario['content_type'] ?? 'application/json', $scenario['with_session_of'] ?? null), $label);
    } catch (RuntimeException $e) {
        $failures[] = $e->getMessage();
    }
    $checks++;
}

$tancredi = new TestTancrediAuth(['secret' => TANCREDI_SECRET, 'static_token' => 'static-token']);
foreach ($scenarios['tancredi'] as $scenario) {
    $label = 'Tancredi scenario "' . $scenario['name'] . '"';
    $request = (new ServerRequestFactory())->createServerRequest($scenario['method'], 'http://localhost/tancredi/api/v1' . $scenario['path'])
        ->withHeader('User', $scenario['as'])
        ->withHeader('Secretkey', sha1($scenario['as'] . sha1($scenario['as']) . TANCREDI_SECRET));
    if (array_key_exists('body', $scenario)) {
        $request = $request->withHeader('Content-Type', 'application/json')->withBody((new StreamFactory())->createStream(json_encode($scenario['body'])));
    }
    $handler = new FixedHandler(array_key_exists('handler_json', $scenario) ? json_encode($scenario['handler_json']) : null);
    try {
        checkResponse($scenario, $tancredi->process($request, $handler), $label);
    } catch (RuntimeException $e) {
        $failures[] = $e->getMessage();
    }
    $checks++;
}

foreach ($findings as $finding) {
    echo "KNOWN FINDING $finding\n";
}
check(!$failures, count($failures) . " authorization expectations failed:\n  " . implode("\n  ", $failures));

printf("PASS: authorization spec, %d routes x %d personas, %d scenarios, %d checks, %d known findings\n",
    count($routes), count($personas), count($scenarios['rest']) + count($scenarios['tancredi']), $checks, count($findings));
