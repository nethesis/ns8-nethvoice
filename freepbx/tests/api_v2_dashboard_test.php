<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the dashboard section through the permission and envelope middleware against recording fakes: envelopes, query validation, permissions, the live data of the CTI server reduced to allow-listed snake_case fields.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_dashboard', [], true);

$caches = array_map(fn($name) => sys_get_temp_dir() . "/nethvoice-dashboard-$name.json", ['phones', 'calls-24h', 'calls-7d', 'calls-15d', 'queue-calls-24h', 'queue-calls-7d', 'queue-calls-15d']);
$clean = function () use ($caches) {
    foreach ($caches as $cache) {
        @unlink($cache);
        @unlink("$cache.lock");
    }
};
$clean();
register_shutdown_function($clean);

$patched = str_replace('return ctiServerRequest($path, null, DASHBOARD_LIVE_TIMEOUT);', 'return fakeCtiServerRequest($path, DASHBOARD_LIVE_TIMEOUT);', file_get_contents("$sandbox/rest/lib/libDashboard.php"), $count);
check($count === 1, 'the CTI request of the live data must be patched once');
file_put_contents("$sandbox/rest/lib/libDashboard.php", $patched);

function fakeCtiServerRequest(string $path, int $timeout): ?array
{
    Recorder::$log[] = ['cti', $path, $timeout];
    return $GLOBALS['cti'][$path] ?? null;
}

require_once "$sandbox/rest/api-v2/bootstrap.php";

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
    return $handler->handle($request
        ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $as['permissions'])
        ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, $as['read_only'] ?? [])
        ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, 'boss'));
});
$app->addErrorMiddleware(false, false, false);
nethvoiceV2Mount($app, "$sandbox/rest/api-v2");
$app->add(new NethvoiceV2EnvelopeMiddleware($app->getResponseFactory()));

const SUPERADMIN = ['permissions' => ['superadmin']];
const DASH = ['permissions' => ['dashboard']];
const READ_DASH = ['permissions' => ['dashboard'], 'read_only' => ['dashboard']];
const USERER = ['permissions' => ['users']];
const PHONER = ['permissions' => ['phones']];
const TRUNKER = ['permissions' => ['trunks']];

function call(string $method, string $path, array $case = [], array $caller = SUPERADMIN): array {
    $GLOBALS['caller'] = $caller;
    $GLOBALS['cti'] = $case['cti'] ?? [];
    Recorder::reset($case);
    $previous = $_ENV;
    $_ENV = array_merge($_ENV, $case['env'] ?? []);
    $response = $GLOBALS['app']->handle((new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/v2' . $path));
    $_ENV = $previous;
    $json = json_decode((string) $response->getBody(), true);
    check(is_array($json) && array_keys($json) === ['code', 'message', 'data'] && $json['code'] === $response->getStatusCode(), "$method $path: not an envelope: " . $response->getBody());
    check(str_starts_with($response->getHeaderLine('Content-Type'), 'application/json'), "$method $path: not JSON");
    return [$response->getStatusCode(), $json, Recorder::$log, (string) $response->getBody()];
}

function expectError(array $result, int $status, string $type, ?array $fields = null, string $label = ''): void {
    [$code, $json] = $result;
    check($code === $status, "$label: expected $status, got $code " . json_encode($json));
    check(($json['data']['type'] ?? null) === $type, "$label: expected type $type, got " . json_encode($json['data']));
    if ($fields !== null) {
        $got = array_map(fn($error) => $error['key'] . ':' . $error['message'], $json['data']['errors'] ?? []);
        check($got === $fields, "$label: expected fields " . json_encode($fields) . ', got ' . json_encode($got));
    }
}

function answer($body, int $status = 200): array {
    return ['status' => $status, 'body' => is_string($body) ? $body : json_encode($body)];
}

$calls = ['/HAVING MAX\(accountcode = \? OR peeraccount = \?\) = 0$/', [
    ['answered' => '1', 'missed' => '0', 'hour' => '0'],
    ['answered' => '0', 'missed' => '1', 'hour' => '0'],
    ['answered' => '0', 'missed' => '0', 'hour' => '0'],
]];
$tests = [];

$tests['the counters of the dashboard come in one answer'] = function () {
    $case = ['returns' => [
        'Userman' => ['getAllUsers' => [['username' => 'alice'], ['username' => 'admin'], ['username' => 'bob']]],
        'Core' => ['listTrunks' => [['trunkid' => 1], ['trunkid' => 2]], 'getAllDIDs' => [['extension' => '0123']], 'getAllRoutes' => []],
    ]];
    [$status, $json, $effects] = call('GET', '/dashboard/counters', $case, DASH);
    check($status === 200 && $json['data'] === ['counters' => ['users' => 2, 'trunks' => 2, 'inbound_routes' => 1, 'outbound_routes' => 0]], 'unexpected counters: ' . json_encode($json));
    check(in_array(['call', 'Core', 'getAllDIDs', ['extension']], $effects, true), 'the inbound routes are the DIDs, like in v1');
    check(call('GET', '/dashboard/counters', $case, READ_DASH)[0] === 200, 'a read-only dashboard reads the counters');
    expectError(call('GET', '/dashboard/counters', $case, PHONER), 403, 'forbidden', null, 'another section');
    expectError(call('GET', '/dashboard/counters?users=1', $case), 400, 'validation_error', ['users:unknown_field'], 'unknown filter');
};

$tests['the calls of today and the history of a range are typed and validated'] = function () use ($calls) {
    [$status, $json, $effects] = call('GET', '/dashboard/calls', ['rows' => [$calls]], DASH);
    $today = $json['data']['calls'] ?? null;
    check($status === 200 && is_array($today) && array_slice($today, 0, 4) === ['total' => 3, 'answered' => 1, 'missed' => 1, 'invalid' => 1], 'unexpected calls: ' . json_encode($json));
    check(array_keys($today) === ['total', 'answered', 'missed', 'invalid', 'calls_by_hour'] && $today['calls_by_hour'][0] === 3 && count($today['calls_by_hour']) === (int) date('G') + 1, 'the calls per hour must cover today up to now');
    $queues = [
        ['/^SELECT extension, descr FROM asterisk\.queues_config$/', [['extension' => '401', 'descr' => 'Sales'], ['extension' => '402', 'descr' => 'Support']]],
        ['/GROUP BY local_hour, queue$/', fn($sql, $params) => $params[1] > date('Y-m-d H:i:s') ? [
            ['local_hour' => date('Y-m-d H'), 'queue' => '402', 'calls' => '3'],
            ['local_hour' => date('Y-m-d H'), 'queue' => '409', 'calls' => '1'],
        ] : []],
    ];
    [$status, $json, $effects] = call('GET', '/dashboard/calls?range=7d', ['rows' => [$calls, ...$queues]], READ_DASH);
    $history = $json['data']['calls'];
    check($status === 200 && $history['range'] === '7d' && $history['history_start'] === null && $history['queue_count'] === 2, 'unexpected history: ' . json_encode(array_diff_key($history, ['queues' => 1])));
    check(array_keys($history) === ['total', 'answered', 'missed', 'invalid', 'calls_by_hour', 'range', 'history_start', 'queue_count', 'series_start', 'queues'], 'the range adds the queues, not the total series');
    check(array_column($history['queues'], 'id') === ['402', '409'] && array_column($history['queues'], 'name') === ['Support', null] && array_column($history['queues'], 'total') === [3, 1], 'the queues with calls, by calls, with their names');
    $hour = (int) (floor(time() / 3600) * 3600);
    check(is_int($history['series_start']) && ($hour - $history['series_start']) % 3600 === 0 && intdiv($hour - $history['series_start'], 3600) === 167, 'the period starts 167 hours before the current one');
    check($history['queues'][0]['series'] === [['time' => end($history['queues'][1]['series'])['time'], 'calls' => 3]] && count($history['queues'][1]['series']) === 1, 'a queue lists only its hours with calls');
    check(array_keys($history['queues'][0]) === ['id', 'name', 'total', 'series'] && $history['queues'][0]['series'][0]['time'] >= $history['series_start'], 'the hours with calls are in the period');
    [, $empty] = call('GET', '/dashboard/calls?range=24h', ['rows' => [$calls, $queues[0]]], READ_DASH);
    check($empty['data']['calls']['queues'] === [] && $empty['data']['calls']['series_start'] === null, 'without calls there is no queue and no start');
    $reads = array_filter($effects, fn($effect) => $effect[0] === 'execute' && str_contains($effect[1], 'queue_log'));
    check(count($reads) === 8 && !array_filter($reads, fn($effect) => count($effect[2]) !== 4), 'the queue log is read one day per query, both tables in the same query');
    check(!array_filter($effects, fn($effect) => $effect[0] === 'execute' && str_contains($effect[1], 'GROUP BY local_hour') && !str_contains($effect[1], 'queue')), 'the total calls per hour are not read any more');
    expectError(call('GET', '/dashboard/calls?range=1y'), 400, 'validation_error', ['range:out_of_range'], 'unknown range');
    expectError(call('GET', '/dashboard/calls?from=today'), 400, 'validation_error', ['from:unknown_field'], 'unknown parameter');
    expectError(call('GET', '/dashboard/calls', [], USERER), 403, 'forbidden', null, 'another section');
};

$tests['the system card reports the release and the machine load'] = function () {
    [$status, $json] = call('GET', '/dashboard/system', ['env' => ['IMAGE_URL' => 'ghcr.io/nethesis/nethvoice-freepbx:1.2.3']], DASH);
    $system = $json['data']['system'] ?? [];
    check($status === 200 && array_keys($system) === ['release', 'uptime_seconds', 'load_average', 'memory_used_percent'] && $system['release'] === '1.2.3', 'unexpected system: ' . json_encode($json));
    check(is_int($system['uptime_seconds']) && is_numeric($system['load_average']) && is_numeric($system['memory_used_percent']), 'the system values must be numbers');
};

$tests['the phone summary comes from the cache and degrades without Tancredi'] = function () use ($caches, $clean) {
    $summary = ['provisioned' => 2, 'pending' => 1, 'unassigned' => 0, 'failed' => 0, 'unknown' => 0, 'total' => 3];
    file_put_contents($caches[0], json_encode(['time' => time(), 'summary' => $summary]));
    try {
        [$status, $json] = call('GET', '/dashboard/phones', [], DASH);
        check($status === 200 && $json['data'] === ['phones' => $summary], 'unexpected phones: ' . json_encode($json));
    } finally {
        $clean();
    }
    [$status, $json] = call('GET', '/dashboard/phones');
    check($status === 200 && $json['data']['phones'] === ['provisioned' => 0, 'pending' => 0, 'unassigned' => 0, 'failed' => 0, 'unknown' => 0, 'total' => 0], 'Tancredi not configured: a partial summary, not an error: ' . json_encode($json));
};

$tests['the live extensions keep only allowed fields, in snake_case, under the same keys'] = function () {
    $cti = ['/astproxy/extensions' => answer([
        '201' => [
            'exten' => '201', 'name' => 'Alice Example', 'status' => 'busy', 'secret' => 'sip-secret', 'chanType' => 'pjsip', 'sipuseragent' => 'Phone 1.0', 'ip' => '192.0.2.20', 'port' => '5060', 'context' => 'from-internal',
            'conversations' => ['PJSIP/201-0001>PJSIP/202-0002' => ['id' => 'PJSIP/201-0001>PJSIP/202-0002', 'linkedId' => '1700000000.1', 'duration' => 12, 'direction' => 'out', 'connected' => true, 'throughQueue' => false, 'throughTrunk' => false, 'counterpartNum' => '202', 'counterpartName' => 'Bob Example', 'chSource' => ['secret' => 'x']]],
        ],
    ])];
    [$status, $json, $effects, $raw] = call('GET', '/live/extensions', ['cti' => $cti], PHONER);
    check($status === 200 && $json['message'] === 'live extensions', 'unexpected answer: ' . $raw);
    $extension = $json['data']['extensions']['201'];
    check(array_keys($extension) === ['exten', 'name', 'status', 'conversations', 'ip', 'port', 'sipuseragent', 'chan_type'], 'unexpected fields: ' . json_encode(array_keys($extension)));
    $conversation = $extension['conversations']['PJSIP/201-0001>PJSIP/202-0002'];
    check($conversation === ['id' => 'PJSIP/201-0001>PJSIP/202-0002', 'linked_id' => '1700000000.1', 'duration' => 12, 'direction' => 'out', 'connected' => true, 'through_queue' => false, 'through_trunk' => false, 'counterpart_num' => '202', 'counterpart_name' => 'Bob Example'], 'unexpected conversation: ' . json_encode($conversation));
    check(!str_contains($raw, 'secret') && !str_contains($raw, 'from-internal'), 'credentials and contexts must never be returned');
    check(in_array(['cti', '/astproxy/extensions', 4], $effects, true), 'the CTI server must be asked with the live timeout');
    [, $json, , $raw] = call('GET', '/live/extensions', ['cti' => ['/astproxy/extensions' => answer('{}')]], USERER);
    check($json['data'] === ['extensions' => []] && str_contains($raw, '"extensions":{}'), 'no extensions is an empty object: ' . $raw);
    expectError(call('GET', '/live/extensions', ['cti' => ['/astproxy/extensions' => answer(['a' => 1], 500)]]), 502, 'bad_gateway', null, 'CTI error');
    expectError(call('GET', '/live/extensions'), 503, 'service_unavailable', null, 'CTI unreachable');
    expectError(call('GET', '/live/extensions', [], TRUNKER), 403, 'forbidden', null, 'trunks section');
};

$tests['the live trunks and users are reduced to the allowed fields'] = function () {
    $cti = [
        '/astproxy/trunks' => answer(['1' => ['name' => 'Provider', 'status' => 'online', 'registration' => 'registered', 'password' => 'trunk-secret', 'conversations' => ['c1' => ['id' => 'c1', 'duration' => 5, 'direction' => 'in', 'chSource' => ['channelStatus' => 'up', 'secret' => 'x'], 'chDest' => null, 'internalNum' => '201', 'externalNum' => '0000111', 'throughQueue' => true]]]]),
        '/user/endpoints/all' => answer(['alice' => ['name' => 'Alice Example', 'username' => 'alice', 'mainPresence' => 'online', 'endpoints' => ['mainextension' => [['id' => '201']], 'extension' => [['id' => '92201', 'type' => 'webrtc', 'secret' => 'webrtc-secret', 'username' => 'endpoint-user']]]]]),
    ];
    [$status, $json, , $raw] = call('GET', '/live/trunks', ['cti' => $cti], TRUNKER);
    check($status === 200 && $json['data']['trunks']['1']['conversations']['c1'] === ['id' => 'c1', 'duration' => 5, 'direction' => 'in', 'ch_source' => ['channel_status' => 'up'], 'ch_dest' => null, 'internal_num' => '201', 'external_num' => '0000111', 'through_queue' => true], 'unexpected trunks: ' . $raw);
    check(!str_contains($raw, 'secret'), 'trunk credentials must never be returned');
    [$status, $json, , $raw] = call('GET', '/live/users', ['cti' => $cti], USERER);
    check($status === 200 && $json['data']['users']['alice'] === ['name' => 'Alice Example', 'username' => 'alice', 'main_presence' => 'online', 'endpoints' => ['mainextension' => [['id' => '201']], 'extension' => [['id' => '92201', 'type' => 'webrtc']]]], 'unexpected users: ' . $raw);
    check(!str_contains($raw, 'secret') && !str_contains($raw, 'endpoint-user'), 'endpoint credentials must never be returned');
    expectError(call('GET', '/live/users', ['cti' => $cti], PHONER), 403, 'forbidden', null, 'phones section');
    expectError(call('GET', '/live/trunks', ['cti' => $cti], USERER), 403, 'forbidden', null, 'users section');
};

$tests['the overview of the first load answers like the single routes and degrades by part'] = function () use ($calls) {
    $case = [
        'returns' => [
            'Userman' => ['getAllUsers' => [['username' => 'alice'], ['username' => 'admin'], ['username' => 'bob']]],
            'Core' => ['listTrunks' => [['trunkid' => 1], ['trunkid' => 2]], 'getAllDIDs' => [['extension' => '0123']], 'getAllRoutes' => []],
        ],
        'rows' => [$calls, ['/FROM .rest_cti_groups.$/', [['id' => '1', 'name' => 'Support'], ['id' => '3', 'name' => 'Sales']]]],
        'cti' => [
            '/astproxy/extensions' => answer(['201' => ['exten' => '201', 'name' => 'Alice Example', 'status' => 'online', 'secret' => 'sip-secret', 'conversations' => []]]),
            '/astproxy/trunks' => answer('{}'),
            '/user/endpoints/all' => answer(['alice' => ['name' => 'Alice Example', 'username' => 'alice', 'mainPresence' => 'online', 'endpoints' => []]]),
        ],
    ];
    [$status, $json, $effects, $raw] = call('GET', '/dashboard/overview', $case, READ_DASH);
    $overview = $json['data']['overview'] ?? [];
    check($status === 200 && array_keys($overview) === ['counters', 'groups', 'calls', 'system', 'phones', 'live_extensions', 'live_trunks', 'live_users'], 'unexpected overview: ' . $raw);
    foreach (['/dashboard/counters' => 'counters', '/dashboard/calls' => 'calls', '/dashboard/phones' => 'phones'] as $path => $part) {
        check($overview[$part] === call('GET', $path, $case, DASH)[1]['data'][$part], "$part must be the answer of $path");
    }
    check(array_keys($overview['system']) === ['release', 'uptime_seconds', 'load_average', 'memory_used_percent'], 'system like /dashboard/system');
    check($overview['groups'] === 2, 'the number of groups');
    check($overview['live_extensions'] === call('GET', '/live/extensions', $case, DASH)[1]['data']['extensions'] && $overview['live_users'] === call('GET', '/live/users', $case, DASH)[1]['data']['users'], 'live parts like the live routes');
    check(str_contains($raw, '"live_trunks":{}') && !str_contains($raw, 'secret'), 'no trunks is an empty object, never credentials: ' . $raw);

    // The CTI server down: the live parts are null and asked once, the rest is answered.
    [$status, $json, $effects] = call('GET', '/dashboard/overview', ['returns' => $case['returns'], 'rows' => $case['rows']], DASH);
    check($status === 200 && $json['data']['overview']['live_extensions'] === null && $json['data']['overview']['live_trunks'] === null && $json['data']['overview']['live_users'] === null, 'live parts null without the CTI server');
    check(count(array_filter($effects, fn($effect) => $effect[0] === 'cti')) === 1, 'the CTI server is not asked again once unreachable');
    check($json['data']['overview']['counters']['trunks'] === 2, 'the other parts are answered');
    // An error of the CTI server leaves the other live parts to try.
    [, $json] = call('GET', '/dashboard/overview', ['returns' => $case['returns'], 'rows' => $case['rows'], 'cti' => ['/astproxy/extensions' => answer(['a' => 1], 500)] + $case['cti']], DASH);
    check($json['data']['overview']['live_extensions'] === null && $json['data']['overview']['live_users'] !== null, 'a CTI error nulls only its part');

    expectError(call('GET', '/dashboard/overview', $case, PHONER), 403, 'forbidden', null, 'another section');
    expectError(call('GET', '/dashboard/overview?live=1', $case), 400, 'validation_error', ['live:unknown_field'], 'unknown filter');
};

$failures = [];
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures[] = "$name: " . $e->getMessage();
        echo "not ok - $name\n";
    }
}
check(!$failures, count($failures) . " API v2 dashboard tests failed:\n  " . implode("\n  ", $failures));
printf("PASS: API v2 dashboard section, %d tests\n", count($tests));
