<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the routes section (outbound and inbound routes, visual plan, recordings, PBX language, FreePBX session) through the permission and envelope middleware against recording fakes.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_routes', [], true);
require_once __DIR__ . '/characterization/routes.stubs.php';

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
        ->withAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE, $as['kind'] ?? 'domain_admin')
        ->withAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE, $as['setup'] ?? false)
        ->withAttribute(NETHVOICE_FREEPBX_ATTRIBUTE, $as['freepbx'] ?? in_array('superadmin', $as['permissions'], true))
        ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, 'boss'));
});
$app->addErrorMiddleware(false, false, false);
nethvoiceV2Mount($app, "$sandbox/rest/api-v2");
$app->add(new NethvoiceV2EnvelopeMiddleware($app->getResponseFactory()));

const SUPERADMIN = ['permissions' => ['superadmin']];
const TRUNKER = ['permissions' => ['trunks']];
const ROUTER = ['permissions' => ['routes']];
const READ_ROUTER = ['permissions' => ['routes'], 'read_only' => ['routes']];
const FULL = ['permissions' => NETHVOICE_SECTIONS, 'freepbx' => true];
const READ_FULL = ['permissions' => NETHVOICE_SECTIONS, 'read_only' => NETHVOICE_SECTIONS];
const INVALID = 400;

function call(string $method, string $path, $body = null, array $case = [], array $caller = SUPERADMIN, ?callable $build = null): array {
    $GLOBALS['caller'] = $caller;
    Recorder::reset($case);
    $previous = $_ENV;
    $_ENV = array_merge($_ENV, ['PROXY_IP' => '192.0.2.1', 'PROXY_PORT' => '5060', 'NETHVOICE_HOST' => 'pbx.example.org'], $case['env'] ?? []);
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/v2' . $path);
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', 'application/json')
            ->withBody((new StreamFactory())->createStream(is_string($body) ? $body : json_encode($body)));
    }
    if ($build !== null) {
        $request = $build($request);
    }
    $response = $GLOBALS['app']->handle($request);
    $_ENV = $previous;
    $json = json_decode((string) $response->getBody(), true);
    check(is_array($json) && array_keys($json) === ['code', 'message', 'data'] && $json['code'] === $response->getStatusCode(), "$method $path: not an envelope: " . $response->getBody());
    check(str_starts_with($response->getHeaderLine('Content-Type'), 'application/json'), "$method $path: not JSON");
    return [$response->getStatusCode(), $json, Recorder::$log];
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

function wrote(array $effects, string $pattern): bool {
    foreach ($effects as $effect) {
        if (in_array($effect[0], ['prepare', 'execute', 'sql', 'exec'], true) && preg_match($pattern, (string) $effect[1]) === 1) {
            return true;
        }
    }
    return false;
}

function changed(array $effects): bool {
    foreach ($effects as $effect) {
        if (($effect[0] === 'prepare' && preg_match('/^\s*(INSERT|UPDATE|DELETE|REPLACE)/i', $effect[1]) === 1) || ($effect[0] === 'call' && preg_match('/^(add|del|delete|set|update)/', $effect[2]) === 1)) {
            return true;
        }
    }
    return false;
}

function applied(array $effects): bool {
    foreach ($effects as $effect) {
        if ($effect[0] === 'system' && str_contains($effect[1], 'retrieveHelper.sh')) {
            return true;
        }
    }
    return false;
}

function called(array $effects, string $module, string $method): array {
    return array_values(array_map(fn($effect) => $effect[3], array_filter($effects, fn($effect) => $effect[0] === 'call' && $effect[1] === $module && $effect[2] === $method)));
}

class ampuser {
    public function __construct(public string $username) {}
}

$routing = [
    'Core' => [
        'getAllRoutes' => [['route_id' => '1', 'name' => 'national_it', 'seq' => '0'], ['route_id' => '2', 'name' => 'Custom', 'seq' => '1']],
        'listTrunks' => [
            ['trunkid' => '1', 'name' => 'DAHDI/g0', 'tech' => 'dahdi', 'channelid' => 'g0'],
            ['trunkid' => '3', 'name' => 'Main-Line', 'tech' => 'pjsip', 'channelid' => 'Main-Line'],
            ['trunkid' => '4', 'name' => 'Backup', 'tech' => 'pjsip', 'channelid' => 'Backup'],
        ],
    ],
    'Outboundrouting' => ['getRouteTrunksById' => fn($id) => $id === '1' ? ['3', '4'] : []],
    'core' => ['trunks_getDetails' => fn($id) => ['trunkid' => $id, 'name' => "Trunk-$id"]],
];
$templates = [
    ['/SELECT DISTINCT `locale`/', [['locale' => 'it'], ['locale' => 'en']]],
    ['/SELECT DISTINCT `key`/', [['key' => 'national'], ['key' => 'cellphone']]],
    ['/SELECT \* FROM `outbound_routes_locales` where locale=\?/', [['locale' => 'it', 'key' => 'national', 'prefix_value' => '', 'pattern_value' => '0ZXXX.']]],
];
$tests = [];

$tests['outbound routes and their templates are listed'] = function () use ($routing, $templates) {
    [$status, $json] = call('GET', '/outbound-routes', null, ['returns' => $routing], TRUNKER);
    check($status === 200 && $json['data']['routes'] === [
        ['id' => 1, 'name' => 'national_it', 'trunks' => [['id' => 3, 'name' => 'Trunk-3'], ['id' => 4, 'name' => 'Trunk-4']]],
        ['id' => 2, 'name' => 'Custom', 'trunks' => []],
    ], 'unexpected outbound routes: ' . json_encode($json));
    [$status, $json] = call('GET', '/outbound-routes/templates', null, ['returns' => $routing, 'rows' => $templates], TRUNKER);
    check($status === 200 && $json['data'] === [
        'templates' => [['locale' => 'it', 'routes' => ['national_it', 'cellphone_it']], ['locale' => 'en', 'routes' => ['national_en', 'cellphone_en']]],
        'trunks' => [['id' => 3, 'name' => 'Main-Line'], ['id' => 4, 'name' => 'Backup']],
    ], 'unexpected templates: ' . json_encode($json));
    check(call('GET', '/outbound-routes/templates', null, ['returns' => $routing])[1]['data'] === ['templates' => [], 'trunks' => []], 'no templates must be empty lists');
};

$tests['default outbound routes are created only when there are none'] = function () use ($routing, $templates) {
    $locales = ['returns' => ['Core' => ['getAllRoutes' => []] + $routing['Core']] + $routing, 'rows' => $templates];
    [$status, $json, $effects] = call('POST', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => [3, 4]], $locales, ROUTER);
    check($status === 201 && $json['data'] === ['names' => ['national_it', 'cellphone_it']], 'the default routes must be created: ' . json_encode($json));
    $added = called($effects, 'Outboundrouting', 'add');
    check(count($added) === 2 && $added[0][0] === 'national_it' && $added[0][9] === [3, 4] && count($added[0][8]) === 1 && $added[1][8] === [] && applied($effects), 'unexpected routes: ' . json_encode($added));
    check(array_column($added, 10) === ['bottom', 'bottom'], 'each default route must be appended after the previous one: ' . json_encode($added));
    $reversed = ['/SELECT DISTINCT `key`/', [['key' => 'toll'], ['key' => 'international'], ['key' => 'cellphone'], ['key' => 'national']]];
    [$status, $json, $effects] = call('POST', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => []], ['rows' => [$templates[0], $reversed, $templates[2]]] + $locales, ROUTER);
    check($status === 201 && $json['data']['names'] === ['national_it', 'cellphone_it', 'international_it', 'toll_it'], 'the default routes must be in the designed order: ' . json_encode($json));
    check(array_column(called($effects, 'Outboundrouting', 'add'), 0) === ['national_it', 'cellphone_it', 'international_it', 'toll_it'], 'the routes must be created from the highest priority');
    $existing = call('POST', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => [3]], ['returns' => $routing, 'rows' => $locales['rows']]);
    expectError($existing, 409, 'routes_already_exist', null, 'routes already exist');
    check(called($existing[2], 'Outboundrouting', 'add') === [], 'existing routes must not be duplicated');
    expectError(call('POST', '/outbound-routes/defaults', ['locale' => 'xx', 'trunk_ids' => [9]], $locales), INVALID, 'validation_error', ['locale:not_found', 'trunk_ids:not_found'], 'unknown locale and trunk');
    expectError(call('POST', '/outbound-routes/defaults', ['trunk_ids' => ['3']], $locales), INVALID, 'validation_error', ['locale:required', 'trunk_ids:invalid_format'], 'missing locale');
    expectError(call('POST', '/outbound-routes/defaults', ['it' => []], $locales), INVALID, 'validation_error', ['it:unknown_field'], 'v1 body');
    expectError(call('POST', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => [3]], $locales, TRUNKER), 403, 'forbidden', null, 'another section');
    expectError(call('POST', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => [3]], $locales, READ_ROUTER), 403, 'forbidden', null, 'read-only section');
};

$tests['the default outbound routes are replaced with the ones of another country'] = function () use ($routing, $templates) {
    $patterns = ['national_it' => [['match_pattern_prefix' => '', 'match_pattern_pass' => '0ZXXX.', 'match_cid' => '', 'prepend_digits' => '']]];
    $routes = [
        ['route_id' => '1', 'name' => 'national_it', 'seq' => '0', 'outcid' => '', 'password' => '', 'emergency_route' => '', 'intracompany_route' => '', 'dest' => ''],
        ['route_id' => '2', 'name' => 'cellphone_it', 'seq' => '1', 'outcid' => '', 'password' => '', 'emergency_route' => '', 'intracompany_route' => '', 'dest' => ''],
    ];
    $byId = ['1' => 'national_it', '2' => 'cellphone_it'];
    $case = fn(array $routes, array $patterns) => [
        'returns' => ['Core' => ['getAllRoutes' => $routes] + $routing['Core'], 'Outboundrouting' => [
            'getRouteTrunksById' => fn($id) => $id === '1' ? ['4', '3'] : [],
            'getRoutePatternsById' => fn($id) => $patterns[$byId[$id] ?? ''] ?? [],
        ]] + $routing,
        'rows' => [$templates[0], $templates[1], ['/SELECT \* FROM `outbound_routes_locales` where locale=\?/', []]],
    ];
    $twoKinds = fn($sql, $params) => $params[0] === 'it'
        ? [['locale' => 'it', 'key' => 'national', 'prefix_value' => '', 'pattern_value' => '0ZXXX.'], ['locale' => 'it', 'key' => 'cellphone', 'prefix_value' => '', 'pattern_value' => '3XXXXXX.']]
        : [['locale' => 'en', 'key' => 'national', 'prefix_value' => '', 'pattern_value' => '0[1235]XXX.']];
    $cellphone = [['match_pattern_prefix' => '', 'match_pattern_pass' => '3XXXXXX.', 'match_cid' => '', 'prepend_digits' => '']];
    $defaults = $case($routes, ['national_it' => $patterns['national_it'], 'cellphone_it' => $cellphone]);
    $defaults['rows'][2][1] = $twoKinds;

    [$status, $json, $effects] = call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3]], $defaults, ROUTER);
    check($status === 200 && $json['data'] === ['names' => ['national_en', 'cellphone_en'], 'replaced' => true], 'the routes must be replaced: ' . json_encode($json));
    check(called($effects, 'Outboundrouting', 'deleteById') === [['1'], ['2']] && applied($effects), 'the routes of the previous country must be deleted: ' . json_encode($effects));
    $added = called($effects, 'Outboundrouting', 'add');
    check(array_column($added, 0) === ['national_en', 'cellphone_en'] && $added[0][9] === [4, 3] && $added[1][9] === [] && array_column($added, 10) === ['bottom', 'bottom'], 'each kind must keep its trunks in order: ' . json_encode($added));

    [$status, $json, $effects] = call('PUT', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => [3]], $defaults, ROUTER);
    check($status === 200 && $json['data']['replaced'] === false && called($effects, 'Outboundrouting', 'add') === [] && !applied($effects), 'the defaults of the same country must stay: ' . json_encode($json));

    $edited = $case($routes, ['national_it' => [['match_pattern_prefix' => '0', 'match_pattern_pass' => '0ZXXX.', 'match_cid' => '', 'prepend_digits' => '']], 'cellphone_it' => $cellphone]);
    $edited['rows'][2][1] = $twoKinds;
    $modified = call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3]], $edited, ROUTER);
    expectError($modified, 409, 'routes_modified', null, 'edited pattern');
    check(called($modified[2], 'Outboundrouting', 'deleteById') === [] && !applied($modified[2]), 'modified routes must not be touched');
    $withCid = $routes;
    $withCid[1]['outcid'] = '0000000000';
    $custom = $case($withCid, ['national_it' => $patterns['national_it'], 'cellphone_it' => $cellphone]);
    $custom['rows'][2][1] = $twoKinds;
    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3]], $custom, ROUTER), 409, 'routes_modified', null, 'caller id set');
    $extra = $case(array_merge($routes, [['route_id' => '9', 'name' => 'Custom', 'seq' => '2']]), []);
    $extra['rows'][2][1] = $twoKinds;
    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3]], $extra, ROUTER), 409, 'routes_modified', null, 'extra route');

    [$status, $json, $effects] = call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3], 'force' => true], $extra, ROUTER);
    check($status === 200 && $json['data']['replaced'] === true && called($effects, 'Outboundrouting', 'deleteById') === [['1'], ['2'], ['9']], 'forced replacement must remove every route: ' . json_encode($effects));
    check(array_column(called($effects, 'Outboundrouting', 'add'), 9) === [[4, 3], []], 'each kind must keep its trunks also when forced');

    $none = $case([], []);
    [$status, $json, $effects] = call('PUT', '/outbound-routes/defaults', ['locale' => 'it', 'trunk_ids' => [3]], $none, ROUTER);
    check($status === 200 && $json['data']['replaced'] === true && array_column(called($effects, 'Outboundrouting', 'add'), 9) === [[3], [3]], 'without routes the defaults must be created with the trunks of the request: ' . json_encode($json));

    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3], 'force' => 'yes'], $defaults), INVALID, 'validation_error', ['force:invalid_format'], 'force not boolean');
    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'xx', 'trunk_ids' => [3]], $defaults), INVALID, 'validation_error', ['locale:not_found'], 'unknown locale');
    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'en'], $defaults), INVALID, 'validation_error', ['trunk_ids:required'], 'missing trunks');
    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3]], $defaults, TRUNKER), 403, 'forbidden', null, 'another section');
    expectError(call('PUT', '/outbound-routes/defaults', ['locale' => 'en', 'trunk_ids' => [3]], $defaults, READ_ROUTER), 403, 'forbidden', null, 'read-only section');
};

$tests['the trunks of one outbound route are replaced'] = function () use ($routing) {
    [$status, , $effects] = call('PUT', '/outbound-routes/2/trunks', ['trunk_ids' => [4, 3]], ['returns' => $routing], ROUTER);
    check($status === 200 && called($effects, 'Outboundrouting', 'updateTrunks') === [[2, [4, 3], true]] && called($effects, 'Outboundrouting', 'setOrder') === [] && applied($effects), 'the trunks must be replaced without touching the order');
    expectError(call('PUT', '/outbound-routes/9/trunks', ['trunk_ids' => []], ['returns' => $routing]), 404, 'route_not_found', null, 'missing route');
    expectError(call('PUT', '/outbound-routes/2/trunks', ['trunk_ids' => [3, 3]], ['returns' => $routing]), INVALID, 'validation_error', ['trunk_ids:invalid_format'], 'duplicated trunk');
    expectError(call('PUT', '/outbound-routes/2/trunks', ['trunk_ids' => [8]], ['returns' => $routing]), INVALID, 'validation_error', ['trunk_ids:not_found'], 'unknown trunk');
    expectError(call('PUT', '/outbound-routes/2/trunks', [], ['returns' => $routing]), INVALID, 'validation_error', ['trunk_ids:required'], 'missing trunks');
};

$tests['inbound routes are listed with their destinations'] = function () {
    $case = ['returns' => [
        'Core' => ['getAllDIDs' => [['extension' => '0000000001', 'cidnum' => '', 'description' => 'Main', 'destination' => 'ext-queues,401,1', 'grppre' => ''], ['extension' => '', 'cidnum' => null, 'description' => null, 'destination' => '']]],
        'Modules' => [
            'getActiveModules' => ['queues' => [], 'core' => [], 'disabled' => []],
            'checkStatus' => fn($module) => $module !== 'disabled',
            'getInfo' => fn($module) => [$module => ['displayname' => ['queues' => 'Queues', 'core' => 'Extensions & Users'][$module]]],
        ],
        'Destinations' => ['getModuleDestinations' => fn($module) => [
            'queues' => [['destination' => 'ext-queues,401,1', 'description' => '401 Support', 'category' => 'Queues']],
            'core' => [['destination' => 'from-did-direct,201,1', 'description' => 'Alice']],
        ][$module]],
    ]];
    [$status, $json] = call('GET', '/inbound-routes', null, $case, TRUNKER);
    check($status === 200 && $json['data'] === [
        'routes' => [['did' => '0000000001', 'cid' => '', 'description' => 'Main', 'destination' => 'ext-queues,401,1'], ['did' => '', 'cid' => '', 'description' => '', 'destination' => '']],
        'destinations' => [['destination' => 'ext-queues,401,1', 'description' => '401 Support', 'category' => 'Queues'], ['destination' => 'from-did-direct,201,1', 'description' => 'Alice', 'category' => 'Extensions and Users']],
    ], 'unexpected inbound routes: ' . json_encode($json));
};

$tests['an inbound route is deleted by number and caller id'] = function () {
    $found = ['returns' => ['Core' => ['getDID' => fn($did, $cid) => $did === '0000000001' && $cid === '' ? ['extension' => $did] : false, 'getConfig' => ['n1' => ['x' => 1, 'y' => 2]]]]];
    [$status, , $effects] = call('DELETE', '/inbound-routes?did=0000000001&cid=', null, $found, ROUTER);
    check($status === 200 && called($effects, 'Core', 'delDID') === [['0000000001', '']] && called($effects, 'Core', 'delConfig') === [['0000000001/', 'visualplanLayout']] && applied($effects), 'the route and its layout must be deleted: ' . json_encode($effects));
    check(call('DELETE', '/inbound-routes?did=0000000001', null, $found)[0] === 200, 'the caller id defaults to any');
    $missing = call('DELETE', '/inbound-routes?did=0000000009&cid=1', null, $found);
    expectError($missing, 404, 'route_not_found', null, 'missing route');
    check(called($missing[2], 'Core', 'delDID') === [] && !applied($missing[2]), 'a missing route must not reload the PBX');
    expectError(call('DELETE', '/inbound-routes?cid=1', null, $found), INVALID, 'validation_error', ['did:required'], 'missing number');
    expectError(call('DELETE', '/inbound-routes?did=1&extension=1', null, $found), INVALID, 'validation_error', ['extension:unknown_field'], 'v1 field');
    expectError(call('DELETE', '/inbound-routes?did=' . rawurlencode("1\n2"), null, $found), INVALID, 'validation_error', ['did:invalid_format'], 'control character');
    expectError(call('DELETE', '/inbound-routes?did=1', null, $found, TRUNKER), 403, 'forbidden', null, 'another section');
};

$tests['the visual plan is read by the routes section and saved by its writable section'] = function () {
    $case = ['returns' => [
        'Core' => ['getAllDIDs' => [['extension' => '0000000001', 'cidnum' => '', 'description' => 'Main', 'destination' => 'app-blackhole,hangup,1']], 'getAll' => ['0000000001/' => ['ringGroup-600' => ['x' => 1, 'y' => 2]]]],
        'Ringgroups' => ['getAllGroups' => [['grpnum' => '600', 'description' => 'Support', 'grplist' => '201-202', 'strategy' => 'ringall', 'grptime' => '20', 'postdest' => '']]],
    ]];
    [$status, $json] = call('GET', '/visual-plan', null, $case, READ_ROUTER);
    $plan = $json['data']['visual_plan'] ?? [];
    check($status === 200 && $plan['inbound_routes'][0]['extension'] === '0000000001' && is_array($plan['unavailable']), 'unexpected visual plan: ' . json_encode($json));
    check($plan['ring_groups'][0] === ['id' => '600', 'description' => 'Support', 'members' => ['201', '202'], 'strategy' => 'ringall', 'ring_time' => 20, 'destination' => ''], 'the objects must use snake_case: ' . json_encode($plan['ring_groups']));
    check($plan['layouts'] === ['0000000001/' => ['ringGroup-600' => ['x' => 1, 'y' => 2]]], 'the layouts keep their route and node ids: ' . json_encode($plan['layouts']));
    check(in_array('call_flow_controls', $plan['unavailable'], true) && !preg_grep('/[A-Z]/', $plan['unavailable']), 'the unavailable lists must use the snake_case names: ' . json_encode($plan['unavailable']));
    $camel = [];
    $walk = function ($value, string $path) use (&$walk, &$camel) {
        if (!is_array($value)) {
            return;
        }
        foreach ($value as $key => $item) {
            if ($path === '' && $key === 'layouts') {
                continue;
            }
            if (is_string($key) && preg_match('/[A-Z]/', $key)) {
                $camel[] = $path . $key;
            }
            $walk($item, $path . $key . '.');
        }
    };
    $walk($plan, '');
    check($camel === [], 'no camelCase key may be returned: ' . json_encode($camel));
    expectError(call('GET', '/visual-plan', null, $case, TRUNKER), 403, 'forbidden', null, 'another section');
    [$status, $json, $effects] = call('POST', '/visual-plan/changes', ['changes' => []], $case, ROUTER);
    check($status === 200 && $json['data'] === ['refs' => []] && !applied($effects), 'a routes administrator must save the visual plan: ' . json_encode($json));
    expectError(call('POST', '/visual-plan/changes', ['changes' => []], $case, READ_ROUTER), 403, 'forbidden', null, 'read-only routes administrator');
    expectError(call('POST', '/visual-plan/changes', ['changes' => []], $case, TRUNKER), 403, 'forbidden', null, 'another section');
    [$status, $json, $effects] = call('POST', '/visual-plan/changes', ['changes' => []], $case);
    check($status === 200 && $json['data'] === ['refs' => []] && !applied($effects), 'an empty save must not reload: ' . json_encode($json));
    [$status, $json] = call('POST', '/visual-plan/changes', ['changes' => [['type' => 'nothing', 'ref' => 'new:1', 'is_new' => true, 'data' => ['x' => 1]], ['type' => 'queue', 'ref' => '401', 'isNew' => false, 'data' => []]]], $case);
    check($status === INVALID && $json['message'] === 'validation failed' && $json['data']['type'] === 'validation_error' && $json['data']['errors'] === [['key' => 'isNew', 'message' => 'unknown_field', 'ref' => '401', 'object_type' => 'queue']], 'unknown change fields must be refused: ' . json_encode($json));
    [$status, $json] = call('POST', '/visual-plan/changes', ['changes' => [['type' => 'nothing', 'ref' => 'new:1', 'is_new' => true, 'data' => ['x' => 1]], ['type' => 'queue', 'ref' => '401', 'data' => []]]], $case);
    check($status === INVALID && $json['data']['errors'] === [
        ['key' => 'type', 'message' => 'invalid', 'ref' => 'new:1', 'object_type' => 'nothing'],
        ['key' => 'is_new', 'message' => 'required', 'ref' => '401', 'object_type' => 'queue'],
    ], 'the errors of the visual plan must name the object: ' . json_encode($json));
    [$status, $json, $effects] = call('POST', '/visual-plan/changes', ['changes' => [
        ['type' => 'ringGroup', 'ref' => 'new:1', 'is_new' => true, 'data' => []],
        ['type' => 'ring_group', 'ref' => 'new:2', 'is_new' => true, 'data' => ['description' => 'Sales', 'members' => ['201'], 'strategy' => 'ringall', 'ringTime' => 20, 'destination' => '']],
    ]], $case);
    check($status === INVALID && $json['data']['errors'] === [
        ['key' => 'type', 'message' => 'invalid', 'ref' => 'new:1', 'object_type' => 'ringGroup'],
        ['key' => 'ringTime', 'message' => 'unknown_field', 'ref' => 'new:2', 'object_type' => 'ring_group'],
    ] && !changed($effects), 'camelCase types and fields must be refused before any change: ' . json_encode($json));
    [$status, $json, $effects] = call('POST', '/visual-plan/changes', ['changes' => [
        ['type' => 'ring_group', 'ref' => 'new:1', 'is_new' => true, 'data' => ['id' => '601', 'description' => 'Sales', 'members' => ['201'], 'strategy' => 'ringall', 'ring_time' => 'twenty', 'destination' => '']],
        ['type' => 'queue', 'ref' => 'new:2', 'is_new' => true, 'data' => ['id' => '402', 'name' => 'Queue', 'static_members' => [['extension' => 'x', 'penalty' => 0]]]],
    ]], $case);
    $errors = array_map(fn($error) => $error['object_type'] . ' ' . $error['key'] . ':' . $error['message'], $json['data']['errors'] ?? []);
    check($status === INVALID && in_array('ring_group ring_time:invalid', $errors, true) && in_array('queue static_members.0.extension:invalid', $errors, true) && !preg_grep('/[A-Z]/', $errors) && !changed($effects), 'snake_case data must reach the validation and come back with snake_case keys: ' . json_encode($errors));
    expectError(call('POST', '/visual-plan/changes', [], $case), INVALID, 'validation_error', ['changes:required'], 'missing changes');
};

$tests['every field name of the visual plan library survives the snake_case round trip'] = function () {
    preg_match_all("/'([a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+)'/", file_get_contents($GLOBALS['sandbox'] . '/rest/lib/libVisualPlan.php'), $matches);
    $broken = array_values(array_filter(array_unique($matches[1]), fn($key) => nethvoiceV2VisualPlanCamel(nethvoiceV2VisualPlanSnake($key)) !== $key || !nethvoiceV2VisualPlanIsSnake(nethvoiceV2VisualPlanSnake($key))));
    check(count($matches[1]) > 40 && $broken === [], 'keys that do not round trip: ' . json_encode($broken));
};

$tests['the canvas layout of an inbound route'] = function () {
    $case = ['returns' => ['Core' => ['getAllDIDs' => [['extension' => '0000000001', 'cidnum' => '']], 'getConfig' => false]]];
    [$status, $json, $effects] = call('PUT', '/visual-plan/layout', ['route' => '0000000001/', 'positions' => ['n1' => ['x' => 10, 'y' => -5]]], $case);
    check($status === 200 && $json['data'] === null && called($effects, 'Core', 'setConfig') !== [], 'the layout must be saved: ' . json_encode($json));
    expectError(call('PUT', '/visual-plan/layout', ['route' => '0000000009/', 'positions' => []], $case), INVALID, 'validation_error', ['route:not_found'], 'unknown route');
    expectError(call('PUT', '/visual-plan/layout', ['route' => '0000000001/', 'positions' => ['n1' => ['x' => 'a', 'y' => 1]]], $case), INVALID, 'validation_error', ['positions.n1.x:invalid'], 'invalid coordinate');
    [$status, $json, $effects] = call('PUT', '/visual-plan/layout', ['route' => '0000000001/', 'positions' => ['n1' => ['x' => 4, 'y' => 8]]], $case, ROUTER);
    check($status === 200 && $json['data'] === null && called($effects, 'Core', 'setConfig') !== [], 'a routes administrator must save the layout: ' . json_encode($json));
    expectError(call('PUT', '/visual-plan/layout', ['route' => '0000000001/', 'positions' => []], $case, READ_ROUTER), 403, 'forbidden', null, 'read-only routes administrator');
};

$tests['a recording is uploaded as multipart form data'] = function () {
    $spool = $GLOBALS['run'] . '/spool';
    @mkdir("$spool/tmp", 0700, true);
    $upload = function (?string $name, bool $withFile) {
        return function ($request) use ($name, $withFile) {
            $request = $request->withHeader('Content-Type', 'multipart/form-data; boundary=x')->withParsedBody($name === null ? [] : ['name' => $name]);
            if ($withFile) {
                $path = tempnam($GLOBALS['run'], 'wav');
                file_put_contents($path, 'RIFF' . pack('V', 4) . 'WAVEfmt ');
                $request = $request->withUploadedFiles(['file' => new \Slim\Psr7\UploadedFile($path, 'hello.wav', 'audio/wav', filesize($path), UPLOAD_ERR_OK)]);
            }
            return $request;
        };
    };
    $case = ['returns' => ['Config' => ['get' => $spool], 'Soundlang' => ['getLanguage' => 'it'], 'Recordings' => ['convertFiles' => ['status' => true, 'name' => 'custom/hello'], 'addRecording' => 15]]];
    [$status, $json, $effects] = call('POST', '/recordings', null, $case, SUPERADMIN, $upload('Hello', true));
    check($status === 201 && $json['data'] === ['recording' => ['id' => 15, 'name' => 'Hello', 'description' => '']], 'the recording must be created: ' . json_encode($json));
    check(called($effects, 'Recordings', 'addRecording')[0][2] === 'custom/hello', 'the converted file must be added');
    expectError(call('POST', '/recordings', null, $case, SUPERADMIN, $upload(null, false)), INVALID, 'validation_error', ['name:required', 'file:required'], 'missing fields');
    expectError(call('POST', '/recordings', null, $case, SUPERADMIN, fn($request) => $upload('Hello', false)($request)->withParsedBody(['name' => 'Hello', 'lang' => 'en'])), INVALID, 'validation_error', ['lang:unknown_field'], 'unknown field');
    expectError(call('POST', '/recordings', ['name' => 'Hello'], $case), 400, 'bad_request', null, 'JSON body');
    [$status, $json] = call('POST', '/recordings', null, $case, ROUTER, $upload('Hello', true));
    check($status === 201 && $json['data']['recording']['id'] === 15, 'a routes administrator must upload a recording: ' . json_encode($json));
    expectError(call('POST', '/recordings', null, $case, READ_ROUTER, $upload('Hello', true)), 403, 'forbidden', null, 'read-only routes administrator');
    expectError(call('POST', '/recordings', null, $case, TRUNKER, $upload('Hello', true)), 403, 'forbidden', null, 'another section');
};

$tests['the PBX language is a lookup'] = function () {
    [$status, $json] = call('GET', '/settings/language', null, ['returns' => ['Soundlang' => ['getLanguage' => 'it']]], TRUNKER);
    check($status === 200 && $json['data'] === ['language' => 'it', 'languages' => ['it', 'en']], 'unexpected language: ' . json_encode($json));
    check(call('GET', '/settings/language', null, ['returns' => ['Soundlang' => ['getLanguage' => 'de']]])[1]['data']['language'] === null, 'an unsupported default is not reported');
};

$tests['a FreePBX session is opened only for a superadmin or a full access administrator that is not read-only, as its own FreePBX account'] = function () {
    ini_set('session.save_path', $GLOBALS['run']);
    ini_set('session.use_cookies', '0');
    expectError(call('POST', '/freepbx-sessions', null, [], ROUTER), 403, 'forbidden', null, 'routes administrator');
    check(session_status() !== PHP_SESSION_ACTIVE, 'a refused request must not start a session');
    expectError(call('POST', '/freepbx-sessions', null, [], READ_FULL), 403, 'forbidden', null, 'read-only full access');
    expectError(call('POST', '/freepbx-sessions', null, [], ['permissions' => NETHVOICE_SECTIONS]), 403, 'forbidden', null, 'every section without full access');
    $row = ['password_sha1' => 'k3y', 'sections' => 'nethvoice:superadmin', 'key_issued_at' => '2026-12-10 08:00:00', 'two_factor_verified_at' => '2026-12-10 08:00:00'];
    $owner = ['rows' => [['/FROM ampusers a JOIN rest_domain_admins d/', [$row]]]];
    $account = ['rows' => [
        ['/FROM ampusers a JOIN rest_domain_admins d/', [$row]],
        ['/SELECT username, owner FROM rest_freepbx_accounts WHERE username/', [['username' => 'pbx-boss', 'owner' => 'boss']]],
        ['/SELECT password_sha1, sections FROM ampusers/', [['password_sha1' => '!' . str_repeat('a', 38), 'sections' => '*']]],
    ]];
    // The handler checks again what the route rules require: an own, complete session with that access.
    foreach (['an API key' => ['kind' => 'api_key'], 'the local account' => ['kind' => 'session'], 'a pending enrollment' => ['setup' => true], 'no FreePBX access' => ['freepbx' => false]] as $label => $extra) {
        expectError(call('POST', '/freepbx-sessions', null, $account, SUPERADMIN + $extra), 403, 'forbidden', null, $label);
        check(session_status() !== PHP_SESSION_ACTIVE, "$label: a refused request must not start a session");
    }
    $conflict = ['rows' => [['/FROM ampusers a JOIN rest_domain_admins d/', [$row]], ['/SELECT password_sha1, sections FROM ampusers/', [['password_sha1' => sha1('x'), 'sections' => '*']]]]];
    expectError(call('POST', '/freepbx-sessions', null, $conflict, SUPERADMIN), 403, 'forbidden', null, 'a local account holds the name');
    expectError(call('POST', '/freepbx-sessions', null, ['rows' => array_slice($account['rows'], 1)], SUPERADMIN), 403, 'forbidden', null, 'a session without its row');
    foreach (['the administrator' => SUPERADMIN, 'a full access administrator' => FULL] as $label => $caller) {
        [$status, $json, $log] = @call('POST', '/freepbx-sessions', null, $owner, $caller);
        check($status === 201 && $json['data'] === null && ($_SESSION['AMP_user'] ?? null) instanceof ampuser && $_SESSION['AMP_user']->username === 'pbx-boss', "$label: the FreePBX session must be opened as the own account: " . json_encode($json));
        check(($_SESSION[FREEPBX_SESSION_BINDING] ?? null) === ['username' => 'boss', 'key' => hash('sha256', 'k3y'), 'issued_at' => '2026-12-10 08:00:00', 'account' => 'pbx-boss'], "$label: the session must be bound to the REST session that opened it: " . json_encode($_SESSION[FREEPBX_SESSION_BINDING] ?? null));
        $inserts = array_values(array_filter($log, fn($effect) => $effect[0] === 'execute' && str_starts_with($effect[1], 'INSERT INTO ampusers')));
        check(count($inserts) === 1 && $inserts[0][2][0] === 'pbx-boss' && freepbxAccountPasswordUnusable($inserts[0][2][1]) && $inserts[0][2][2] === '*', "$label: the account is created when missing: " . json_encode($inserts));
        session_destroy();
    }
    $_SESSION = ['AMP_user' => new ampuser('admin')];
    [$status, $json, $log] = @call('POST', '/freepbx-sessions', null, $account, SUPERADMIN);
    check($status === 201 && $_SESSION['AMP_user']->username === 'pbx-boss' && !array_filter($log, fn($effect) => $effect[0] === 'execute' && str_starts_with($effect[1], 'INSERT')), 'a session of the previous wizard is taken over by the own account, an existing account is kept: ' . json_encode($log));
    @freepbxOpenSession();
    check($_SESSION['AMP_user']->username === 'admin' && !isset($_SESSION[FREEPBX_SESSION_BINDING]), 'the previous wizard takes a bound session over as admin, as before');
    session_destroy();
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
check(!$failures, count($failures) . " API v2 routes tests failed:\n  " . implode("\n  ", $failures));
printf("PASS: API v2 routes section, %d tests\n", count($tests));
