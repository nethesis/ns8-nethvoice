<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the trunks section through the permission and envelope middleware against recording fakes: envelopes, validation errors, permissions, secrets and the changes that reach the PBX.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_trunks', [], true);
require_once __DIR__ . '/characterization/trunks.stubs.php';
$gatewayLibrary = "$sandbox/rest/lib/gateway/functions.inc.php";
file_put_contents($gatewayLibrary, preg_replace('/(?<![\w>$:\\\\])system\s*\(/', "characterizationProcess('system', ", file_get_contents($gatewayLibrary)));

function core_trunks_list(...$args) { return Recorder::call('core', 'trunks_list', $args); }
function core_trunks_add(...$args) { return Recorder::call('core', 'trunks_add', $args); }
function core_trunks_update_dialrules(...$args) { return Recorder::call('core', 'trunks_update_dialrules', $args); }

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
const TRUNKER = ['permissions' => ['trunks']];
const ROUTER = ['permissions' => ['routes']];
const READ_TRUNKER = ['permissions' => ['trunks'], 'read_only' => ['trunks']];
const INVALID = 400;

function call(string $method, string $path, $body = null, array $case = [], array $caller = SUPERADMIN): array {
    $GLOBALS['caller'] = $caller;
    Recorder::reset($case);
    $previous = $_ENV;
    $_ENV = array_merge($_ENV, ['PROXY_IP' => '192.0.2.1', 'PROXY_PORT' => '5060', 'NETHVOICE_HOST' => 'pbx.example.org'], $case['env'] ?? []);
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/v2' . $path);
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', 'application/json')
            ->withBody((new StreamFactory())->createStream(is_string($body) ? $body : json_encode($body)));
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

$trunkList = [
    ['trunkid' => '1', 'name' => 'Main-Line', 'tech' => 'pjsip', 'outcid' => '0000000001', 'provider' => 'acme', 'disabled' => 'off'],
    ['trunkid' => '2', 'name' => 'Agents', 'tech' => 'pjsip', 'outcid' => '', 'provider' => 'satellite-agent', 'disabled' => 'off'],
    ['trunkid' => '3', 'name' => 'Old', 'tech' => 'SIP', 'outcid' => '', 'provider' => '', 'disabled' => 'on'],
];
$details = fn($id) => match ((string) $id) {
    '1' => ['username' => 'u100', 'secret' => 'Trunk-Secret-1', 'auth_username' => 'auth', 'md5_cred' => 'hash', 'sip_server' => 'sip.example.org', 'codecs' => 'alaw,g729', 'context' => 'from-pstn'],
    '2' => ['username' => '', 'secret' => 'Agent-Secret', 'context' => 'voice-agent-trunk-hangup'],
    default => [],
};
$trunksCase = fn(array $rows = []) => [
    'returns' => ['Core' => [
        'listTrunks' => $trunkList,
        'getTrunkDetails' => $details,
        'getTrunkByID' => fn($id) => current(array_filter($trunkList, fn($trunk) => $trunk['trunkid'] === (string) $id)) ?: false,
    ]],
    'rows' => array_merge($rows, [
        ['/FROM `rest_pjsip_providers` AS `providers`/', [['id' => 1, 'provider' => 'acme', 'description' => 'Acme Telecom', 'codecs' => 'alaw,g729', 'sip_server' => 'sip.example.org'], ['id' => 2, 'provider' => 'other', 'description' => '', 'codecs' => null, 'sip_server' => null]]],
        ['/SELECT `trunk` FROM `gateway_config_fxo` UNION SELECT `trunk` FROM `gateway_config_isdn`/', [['trunk' => '7']]],
        ['/SELECT COUNT\(\*\) AS n FROM `trunks`/', fn($sql, $params) => [['n' => in_array($params[0], [1, 7], true) ? 1 : 0]]],
        ['/SELECT trunkid FROM trunks/', [['trunkid' => '1'], ['trunkid' => '2'], ['trunkid' => '3']]],
    ]),
];
$trunk = ['provider' => 'acme', 'name' => 'Backup-Line', 'username' => 'u200', 'password' => 'Trunk-Secret-2', 'phone_number' => '+390000000002', 'codecs' => ['ulaw'], 'force_codecs' => false];
$tests = [];

$tests['the trunks list is an envelope without secrets'] = function () use ($trunksCase) {
    [$status, $json] = call('GET', '/trunks', null, $trunksCase(), ROUTER);
    check($status === 200 && $json['message'] === 'trunks listed', 'unexpected answer: ' . json_encode($json));
    check($json['data']['trunks'][0] === ['id' => 1, 'name' => 'Main-Line', 'technology' => 'pjsip', 'provider' => 'acme', 'phone_number' => '0000000001', 'username' => 'u100', 'sip_server' => 'sip.example.org', 'codecs' => ['alaw', 'g729'], 'context' => 'from-pstn', 'disabled' => false], 'unexpected trunk: ' . json_encode($json['data']['trunks'][0]));
    check($json['data']['trunks'][2]['technology'] === 'sip' && $json['data']['trunks'][2]['disabled'] === true && $json['data']['trunks'][2]['provider'] === null, 'unexpected legacy trunk: ' . json_encode($json['data']['trunks'][2]));
    $encoded = json_encode($json);
    check(!str_contains($encoded, 'Secret') && !str_contains($encoded, 'hash') && !str_contains($encoded, 'auth'), 'secrets must never be returned, not even to a superadmin');
    check(!str_contains(json_encode(call('GET', '/trunks', null, $trunksCase())[1]), 'Secret'), 'the superadmin gets no secret either');
    expectError(call('GET', '/trunks?tech=pjsip', null, $trunksCase()), INVALID, 'validation_error', ['tech:unknown_field'], 'unknown filter');
};

$tests['a trunk is created after every field is validated'] = function () use ($trunksCase, $trunk) {
    $case = $trunksCase();
    [$status, $json, $effects] = call('POST', '/trunks', $trunk, $case, TRUNKER);
    check($status === 201 && $json['data'] === ['id' => 4], 'the trunk must be created: ' . json_encode($json));
    check(wrote($effects, '/^INSERT INTO `trunks`/') && wrote($effects, '/^INSERT INTO `pjsip`/') && applied($effects), 'the trunk must reach the PBX and be applied');
    $insert = array_values(array_filter($effects, fn($effect) => $effect[0] === 'execute' && str_starts_with($effect[1], 'INSERT INTO `trunks`')))[0][2];
    check($insert[0] === 4 && $insert[3] === 'Backup-Line' && $insert[4] === '+390000000002' && $insert[10] === 'acme', 'unexpected trunk row: ' . json_encode($insert));
    $missing = call('POST', '/trunks', [], $case);
    expectError($missing, INVALID, 'validation_error', ['provider:required', 'name:required', 'username:required', 'password:required', 'phone_number:required'], 'empty body');
    check(!changed($missing[2]), 'an invalid trunk must not reach the PBX');
    expectError(call('POST', '/trunks', ['provider' => 'nobody'] + $trunk, $case), INVALID, 'validation_error', ['provider:not_found'], 'unknown provider');
    expectError(call('POST', '/trunks', ['name' => 'main-line'] + $trunk, $case), INVALID, 'validation_error', ['name:already_exists'], 'name in use');
    expectError(call('POST', '/trunks', ['name' => 'Main line'] + $trunk, $case), INVALID, 'validation_error', ['name:invalid_format'], 'invalid name');
    expectError(call('POST', '/trunks', ['name' => str_repeat('a', 51)] + $trunk, $case), INVALID, 'validation_error', ['name:too_long'], 'long name');
    expectError(call('POST', '/trunks', ['password' => '   '] + $trunk, $case), INVALID, 'validation_error', ['password:required'], 'blank password');
    expectError(call('POST', '/trunks', ['username' => "u\n1"] + $trunk, $case), INVALID, 'validation_error', ['username:invalid_format'], 'control character');
    expectError(call('POST', '/trunks', ['phone_number' => '000 111'] + $trunk, $case), INVALID, 'validation_error', ['phone_number:invalid_format'], 'invalid phone');
    expectError(call('POST', '/trunks', ['codecs' => ["g729\n#exec"]] + $trunk, $case), INVALID, 'validation_error', ['codecs:invalid_format'], 'invalid codec');
    expectError(call('POST', '/trunks', ['codecs' => [], 'force_codecs' => true] + $trunk, $case), INVALID, 'validation_error', ['codecs:required'], 'forced without codecs');
    expectError(call('POST', '/trunks', ['forceCodec' => true] + $trunk, $case), INVALID, 'validation_error', ['forceCodec:unknown_field'], 'v1 field name');
    expectError(call('POST', '/trunks', $trunk, $case, ROUTER), 403, 'forbidden', null, 'another section');
    expectError(call('POST', '/trunks', $trunk, $case, READ_TRUNKER), 403, 'forbidden', null, 'read-only section');
};

$tests['a trunk change keeps the secret unless a new one is sent'] = function () use ($trunksCase) {
    $case = $trunksCase([['/SELECT `data` FROM `rest_pjsip_trunks_defaults`/', [['data' => 'alaw,g729']]]]);
    [$status, $json, $effects] = call('PATCH', '/trunks/1', ['phone_number' => '0000000005'], $case, TRUNKER);
    check($status === 200 && $json['message'] === 'trunk updated' && applied($effects), 'the trunk must be changed: ' . json_encode($json));
    check(!wrote($effects, "/`keyword` = \\?$/") && !str_contains(json_encode($effects), 'secret'), 'an omitted password must keep the secret');
    [, , $effects] = call('PATCH', '/trunks/1', ['password' => 'Trunk-Secret-3', 'codecs' => ['ulaw'], 'force_codecs' => true], $case);
    $secret = array_values(array_filter($effects, fn($effect) => $effect[0] === 'execute' && ($effect[2][2] ?? null) === 'secret'));
    check(count($secret) === 1 && $secret[0][2][0] === 'Trunk-Secret-3', 'a new password must replace the secret');
    check(in_array(['ulaw', 1], array_map(fn($effect) => $effect[2], array_filter($effects, fn($effect) => $effect[0] === 'execute' && str_contains($effect[1], '`keyword` = "codecs"'))), true), 'forced codecs must be saved as sent');
    [$status, $json, $effects] = call('PATCH', '/trunks/1', [], $case);
    check($status === 200 && $json['message'] === 'trunk unchanged' && !changed($effects) && !applied($effects), 'an empty change must not touch the PBX');
    expectError(call('PATCH', '/trunks/1', ['password' => ''], $case), INVALID, 'validation_error', ['password:required'], 'empty password');
    expectError(call('PATCH', '/trunks/1', ['force_codecs' => true], $case), INVALID, 'validation_error', ['codecs:required'], 'force without codecs');
    expectError(call('PATCH', '/trunks/9', ['phone_number' => '1'], $case), 404, 'trunk_not_found', null, 'missing trunk');
    expectError(call('PATCH', '/trunks/2', ['phone_number' => '1'], $case), 409, 'managed_by_agents', null, 'voice agents trunk');
    expectError(call('PATCH', '/trunks/7', ['phone_number' => '1'], ['returns' => ['Core' => ['getTrunkByID' => ['trunkid' => '7', 'provider' => null], 'getTrunkDetails' => []]]] + $case), 409, 'managed_by_gateway', null, 'gateway trunk');
    expectError(call('PATCH', '/trunks/3', ['phone_number' => '1'], $case), 409, 'unsupported_technology', null, 'chan_sip trunk');
    expectError(call('PATCH', '/trunks/x', ['phone_number' => '1'], $case), 400, 'bad_request', null, 'invalid id');
    expectError(call('PATCH', '/trunks/1', ['phone_number' => '1'], $case, READ_TRUNKER), 403, 'forbidden', null, 'read-only section');
};

$tests['a trunk is deleted unless the voice agents or a gateway manage it'] = function () use ($trunksCase) {
    $case = $trunksCase();
    [$status, , $effects] = call('DELETE', '/trunks/1', null, $case, TRUNKER);
    check($status === 200 && called($effects, 'Core', 'deleteTrunk') === [[1]] && count(called($effects, 'Nethcti3', 'delConfig')) === 2 && applied($effects), 'the trunk must be deleted with its flags');
    $refused = call('DELETE', '/trunks/2', null, $case);
    expectError($refused, 409, 'managed_by_agents', null, 'voice agents trunk');
    check(called($refused[2], 'Core', 'deleteTrunk') === [], 'a refused deletion must not touch the PBX');
    expectError(call('DELETE', '/trunks/9', null, $case), 404, 'trunk_not_found', null, 'missing trunk');
};

$tests['providers, codecs and host networks'] = function () use ($trunksCase) {
    [$status, $json] = call('GET', '/providers', null, $trunksCase(), ROUTER);
    check($status === 200 && $json['data']['providers'] === [
        ['provider' => 'acme', 'description' => 'Acme Telecom', 'codecs' => ['alaw', 'g729'], 'sip_server' => 'sip.example.org'],
        ['provider' => 'other', 'description' => null, 'codecs' => [], 'sip_server' => null],
    ], 'unexpected providers: ' . json_encode($json));
    [$status, $json] = call('GET', '/codecs', null, [], TRUNKER);
    check($status === 200 && $json['data'] === ['codecs' => ['alaw', 'ulaw', 'g729']], 'unexpected codecs: ' . json_encode($json));
    expectError(call('GET', '/codecs', null, [], ROUTER), 403, 'forbidden', null, 'codecs of another section');
    [$status, $json] = call('GET', '/host-networks', null, ['env' => ['NETHVOICE_HOST_LOCAL_NETWORKS' => '[{"network":"192.0.2.0","ip":"192.0.2.5","netmask":"255.255.255.0","gateway":""},"x"]']]);
    check($status === 200 && $json['data']['networks'] === [['network' => '192.0.2.0', 'ip' => '192.0.2.5', 'netmask' => '255.255.255.0', 'gateway' => null]], 'unexpected networks: ' . json_encode($json));
    check(call('GET', '/host-networks', null, ['env' => ['NETHVOICE_HOST_LOCAL_NETWORKS' => '']])[1]['data'] === ['networks' => []], 'no networks must be an empty list');
};

$models = [
    ['id' => '12', 'model' => 'TRI_FXO_2', 'manufacturer' => 'Patton', 'n_pri_trunks' => '0', 'n_isdn_trunks' => '0', 'n_fxo_trunks' => '2', 'n_fxs_ext' => '0', 'description' => 'Trinity FXO 2'],
    ['id' => '20', 'model' => 'ht802', 'manufacturer' => 'Grandstream', 'n_pri_trunks' => '0', 'n_isdn_trunks' => '0', 'n_fxo_trunks' => '0', 'n_fxs_ext' => '2', 'description' => ''],
];
$gatewayRows = [
    ['/LEFT JOIN `gateway_models`/', [['id' => '4', 'model_id' => '12', 'name' => 'Patton-Trinity FXO 2', 'mac' => '00:a0:ba:00:00:01', 'ipv4' => '', 'ipv4_new' => '192.0.2.50', 'gateway' => '192.0.2.1', 'ipv4_green' => '192.0.2.5', 'netmask_green' => '255.255.255.0', 'proxy' => '', 'model' => '12', 'manufacturer' => 'Patton']]],
    ['/gateway_config_fxo`\.trunk AS linked_trunk/', [['linked_trunk' => '7', 'number' => '0000000002'], ['linked_trunk' => '8', 'number' => '']]],
    ['/gateway_config_(fxs|isdn|pri)`/', []],
];

$tests['gateway models and gateways are listed without secrets'] = function () use ($models, $gatewayRows) {
    [$status, $json] = call('GET', '/gateway-models', null, ['rows' => [['/SELECT \* FROM gateway_models/', $models]]], TRUNKER);
    check($status === 200 && $json['data']['pbx_address'] === 'pbx.example.org' && $json['data']['models'][0] === ['id' => 12, 'manufacturer' => 'Patton', 'model' => 'TRI_FXO_2', 'description' => 'Trinity FXO 2', 'isdn_ports' => 0, 'pri_ports' => 0, 'fxo_ports' => 2, 'fxs_ports' => 0] && $json['data']['models'][1]['description'] === null, 'unexpected models: ' . json_encode($json));
    [$status, $json] = call('GET', '/gateways', null, ['rows' => $gatewayRows], TRUNKER);
    check($status === 200 && $json['data']['gateways'] === [[
        'id' => 4, 'name' => 'Patton-Trinity FXO 2', 'model_id' => 12, 'manufacturer' => 'Patton', 'mac' => '00:A0:BA:00:00:01', 'ip_address' => '192.0.2.50', 'netmask' => '255.255.255.0', 'network_gateway' => '192.0.2.1', 'pbx_address' => '192.0.2.5',
        'isdn_ports' => [], 'pri_ports' => [], 'fxo_ports' => [['trunk_id' => 7, 'number' => '0000000002'], ['trunk_id' => 8, 'number' => null]], 'fxs_ports' => [],
    ]], 'unexpected gateways: ' . json_encode($json));
    expectError(call('GET', '/gateways', null, [], ROUTER), 403, 'forbidden', null, 'gateways of another section');
};

$gateway = ['model_id' => 12, 'mac' => '00-a0-ba-00-00-02', 'ip_address' => '192.0.2.60', 'netmask' => '255.255.255.0', 'network_gateway' => '192.0.2.1', 'pbx_address' => '192.0.2.5', 'isdn_ports' => [], 'fxo_ports' => [['number' => '0000000003'], ['number' => '']], 'fxs_ports' => []];
$saveCase = fn(array $rows = []) => [
    'rows' => array_merge($rows, [
        ['/SELECT \* FROM `gateway_models` WHERE `id` = \?/', fn($sql, $params) => array_values(array_filter($GLOBALS['models'], fn($model) => (string) $model['id'] === (string) $params[0]))],
        ['/SELECT `manufacturer` FROM `gateway_models`/', [['manufacturer' => 'Patton']]],
        ['/SELECT `id` FROM `gateway_config` WHERE `name` = \? ORDER BY/', [['id' => '9']]],
    ]),
    'returns' => ['core' => ['trunks_list' => [], 'trunks_add' => fn(...$args) => 30 + count(Recorder::$log)]],
];

$tests['a gateway is created after its ports are validated against the model'] = function () use ($gateway, $saveCase) {
    [$status, $json, $effects] = call('POST', '/gateways', $gateway, $saveCase(), TRUNKER);
    check($status === 201 && $json['data'] === ['id' => 9], 'the gateway must be created: ' . json_encode($json));
    $insert = array_values(array_filter($effects, fn($effect) => $effect[0] === 'execute' && str_starts_with($effect[1], 'INSERT INTO `gateway_config`')))[0][2] ?? null;
    check($insert !== null && $insert[1] === 'Patton-Trinity FXO 2' && $insert[3] === '192.0.2.60' && $insert[7] === '00:A0:BA:00:00:02' && $insert[8] === 'sip:192.0.2.1:5060;lr', 'unexpected gateway row: ' . json_encode($insert));
    $added = called($effects, 'core', 'trunks_add');
    check(count($added) === 2 && $added[0][11] === 'off' && $added[0][1] === 'Patton_000002_fxo_0' && applied($effects), 'the gateway must create one trunk per FXO port and be applied: ' . json_encode($added));
    $inUse = call('POST', '/gateways', $gateway, $saveCase([['/WHERE UPPER\(`mac`\) = \?/', [['id' => '4']]]]));
    expectError($inUse, INVALID, 'validation_error', ['mac:already_exists'], 'MAC in use');
    check(isset($inUse[1]['data']['errors'][0]['value']), 'the MAC in use must be in the error: ' . json_encode($inUse[1]));
    check(called($inUse[2], 'core', 'trunks_add') === [] && !changed($inUse[2]), 'a gateway with a MAC in use must not create trunks');
    expectError(call('POST', '/gateways', ['model_id' => 99] + $gateway, $saveCase()), INVALID, 'validation_error', ['model_id:not_found'], 'unknown model');
    expectError(call('POST', '/gateways', ['fxo_ports' => [['number' => '1']]] + $gateway, $saveCase()), INVALID, 'validation_error', ['fxo_ports:invalid_format'], 'wrong port count');
    expectError(call('POST', '/gateways', ['fxo_ports' => [['number' => '1 2'], ['number' => '']]] + $gateway, $saveCase()), INVALID, 'validation_error', ['fxo_ports.0.number:invalid_format'], 'invalid line number');
    expectError(call('POST', '/gateways', ['mac' => '01:00:5E:00:00:01', 'netmask' => '255.0.255.0', 'ip_address' => '192.0.2', 'pbx_address' => '1.2.3'] + $gateway, $saveCase()), INVALID, 'validation_error', ['mac:invalid_format', 'ip_address:invalid_format', 'netmask:invalid_format', 'pbx_address:invalid_format'], 'invalid network');
    expectError(call('POST', '/gateways', ['model_id' => 20, 'fxo_ports' => [], 'fxs_ports' => [['extension' => '201'], ['extension' => '201']]] + $gateway, $saveCase([['/FROM `userman_users` WHERE `default_extension`/', [['username' => 'alice']]]])), INVALID, 'validation_error', ['fxs_ports.1.extension:already_exists'], 'duplicated FXS user');
    expectError(call('POST', '/gateways', ['model_id' => 20, 'fxo_ports' => [], 'fxs_ports' => [['extension' => '299']]] + $gateway, $saveCase()), INVALID, 'validation_error', ['fxs_ports.0.extension:not_found'], 'unknown FXS user');
    expectError(call('POST', '/gateways', ['name' => 'x'] + $gateway, $saveCase()), INVALID, 'validation_error', ['name:unknown_field'], 'the name is chosen by the server');
};

$tests['a gateway is changed in place and deleted with its trunks'] = function () use ($gateway, $saveCase, $gatewayRows) {
    $config = [['/SELECT \* FROM `gateway_config` WHERE `id` = \?/', fn($sql, $params) => (string) $params[0] === '4' ? [['id' => '4', 'model_id' => '12', 'name' => 'Patton-Trinity FXO 2', 'mac' => '00:A0:BA:00:00:01', 'proxy' => '']] : []]];
    $ports = [['/SELECT `id`, `trunk` FROM `gateway_config_fxo`|SELECT `id`,`trunk` FROM `gateway_config_fxo`/', [['id' => '1', 'trunk' => '7'], ['id' => '2', 'trunk' => '8']]]];
    $update = array_diff_key($gateway, ['model_id' => true]);
    [$status, $json, $effects] = call('PUT', '/gateways/4', ['mac' => '00:A0:BA:00:00:01'] + $update, $saveCase(array_merge($config, $ports, $gatewayRows)), TRUNKER);
    check($status === 200 && $json['message'] === 'gateway updated', 'the gateway must be updated: ' . json_encode($json));
    check(called($effects, 'core', 'trunks_add') === [] && !wrote($effects, '/^DELETE IGNORE FROM `gateway_config`/') && wrote($effects, '/^UPDATE `gateway_config` SET/') && applied($effects), 'an update must keep the trunks of the gateway');
    expectError(call('PUT', '/gateways/5', $update, $saveCase($config)), 404, 'gateway_not_found', null, 'missing gateway');
    expectError(call('PUT', '/gateways/4', $gateway, $saveCase($config)), INVALID, 'validation_error', ['model_id:unknown_field'], 'the model cannot change');
    $deleteRows = [['/SELECT `name`,`mac` FROM `gateway_config`/', fn($sql, $params) => (string) $params[0] === '4' ? [['name' => 'Patton-Trinity FXO 2', 'mac' => '00:A0:BA:00:00:01']] : []], ['/SELECT `trunk` FROM `gateway_config_fxo` WHERE/', [['trunk' => '7']]]];
    [$status, , $effects] = call('DELETE', '/gateways/4', null, ['rows' => $deleteRows], TRUNKER);
    check($status === 200 && called($effects, 'Core', 'deleteTrunk') === [['7']] && wrote($effects, '/^DELETE IGNORE FROM `gateway_config`/') && applied($effects), 'the gateway must be deleted with its trunks');
    expectError(call('DELETE', '/gateways/5', null, ['rows' => $deleteRows]), 404, 'gateway_not_found', null, 'missing gateway');
};

$tests['the gateway configuration needs the writable section'] = function () {
    $rows = [
        ['/SELECT \* FROM `gateway_config` WHERE `id` = \?/', [['id' => '6', 'model_id' => '20', 'name' => 'Grandstream-ht802 TLS', 'mac' => '00:0B:82:00:00:02', 'ipv4_new' => '192.0.2.51', 'gateway' => '192.0.2.1', 'netmask_green' => '255.255.255.0', 'ipv4_green' => '192.0.2.5', 'proxy' => 'pbx.example.org']]],
        ['/SELECT \* FROM `gateway_config` WHERE `name` = \?/', [['id' => '6', 'model_id' => '20', 'name' => 'Grandstream-ht802 TLS', 'mac' => '00:0B:82:00:00:02', 'ipv4_new' => '192.0.2.51', 'gateway' => '192.0.2.1', 'netmask_green' => '255.255.255.0', 'ipv4_green' => '192.0.2.5', 'proxy' => 'pbx.example.org']]],
        ['/SELECT `model`,`manufacturer` FROM `gateway_models`/', [['model' => 'ht802', 'manufacturer' => 'Grandstream']]],
        ['/SELECT \* FROM `gateway_models` WHERE `id` = \?/', [['id' => '20', 'model' => 'ht802', 'manufacturer' => 'Grandstream']]],
        ['/FROM `gateway_config_fxs`/', [['physical_extension' => '91201', 'secret' => 'Fxs-Secret']]],
    ];
    [$status, $json] = call('GET', '/gateways/6/configuration', null, ['rows' => $rows], TRUNKER);
    check($status === 200 && $json['data']['filename'] === 'Grandstream-ht802.xml' && $json['data']['content_type'] === 'application/octet-stream', 'unexpected configuration: ' . json_encode($json['data'] ?? $json));
    check(str_contains((string) base64_decode($json['data']['content']), '192.0.2.51'), 'the configuration must be rendered from the template');
    expectError(call('GET', '/gateways/6/configuration', null, ['rows' => $rows], READ_TRUNKER), 403, 'forbidden', null, 'read-only section');
    expectError(call('GET', '/gateways/8/configuration'), 404, 'gateway_not_found', null, 'missing gateway');
};

$GLOBALS['models'] = $models;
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
check(!$failures, count($failures) . " API v2 trunks tests failed:\n  " . implode("\n  ", $failures));
printf("PASS: API v2 trunks section, %d tests\n", count($tests));
