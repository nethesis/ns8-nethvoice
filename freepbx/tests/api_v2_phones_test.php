<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the phones section through the permission and envelope middleware against recording fakes: envelopes, validation errors, permissions and the changes that reach the PBX, Tancredi and the redirect service.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_phones', [], true);

$patch = function (string $file, string $from, string $to, int $count) {
    $source = str_replace($from, $to, file_get_contents($file), $found);
    check($found === $count, basename($file) . ": expected $count occurrences of $from, found $found");
    file_put_contents($file, $source);
};
$patch("$sandbox/rest/lib/libExtensions.php", 'new TancrediKeyLabelsClient()', 'new FakeTancredi()', 1);
$patch("$sandbox/rest/api-v2/modules/phones.php", 'new TancrediKeyLabelsClient()', 'new FakeTancredi()', 1);
$patch("$sandbox/rest/api-v2/modules/phones.php", 'setFalconieriRPS(', 'fakeRps(', 1);

final class FakeTancredi {
    public static ?array $defaults = ['adminpw' => 'Default-Web-1'];
    public static ?string $url = 'https://pbx.example.org/provisioning/token/$mac.cfg';
    public static bool $down = false;
    public function get($path) {
        Recorder::$log[] = ['tancredi', 'get', $path];
        if (self::$down || self::$defaults === null) {
            throw new RuntimeException('Cannot read ' . $path . ' from Tancredi');
        }
        return self::$defaults;
    }
    public function getMany(array $paths) {
        Recorder::$log[] = ['tancredi', 'getMany', $paths];
        if (self::$down) {
            throw new RuntimeException('Tancredi is down');
        }
        return [$paths[0] => ['provisioning_url1' => self::$url]];
    }
}

function fakeRps($mac, $url) {
    Recorder::$log[] = ['rps', $mac, $url];
    return $GLOBALS['rps'];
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
const USERER = ['permissions' => ['users']];
const PHONER = ['permissions' => ['phones']];
const READ_PHONER = ['permissions' => ['phones'], 'read_only' => ['phones']];
const MAC = '00-15-65-0A-0B-0C';
const DB_MAC = '00:15:65:0A:0B:0C';

function call(string $method, string $path, $body = null, array $case = [], array $caller = SUPERADMIN): array {
    $GLOBALS['caller'] = $caller;
    $GLOBALS['rps'] = $case['rps'] ?? ['httpCode' => 200];
    FakeTancredi::$defaults = array_key_exists('defaults', $case) ? $case['defaults'] : ['adminpw' => 'Default-Web-1'];
    FakeTancredi::$url = array_key_exists('url', $case) ? $case['url'] : 'https://pbx.example.org/provisioning/token/$mac.cfg';
    FakeTancredi::$down = $case['tancredi_down'] ?? false;
    Recorder::reset($case);
    $previous = $_ENV;
    $_ENV = array_merge($_ENV, ['PROXY_IP' => '192.0.2.10', 'PROXY_PORT' => '5060'], $case['env'] ?? []);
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
    [$code, $json, $effects] = $result;
    check($code === $status, "$label: expected $status, got $code " . json_encode($json));
    check(($json['data']['type'] ?? null) === $type, "$label: expected type $type, got " . json_encode($json['data']));
    if ($fields !== null) {
        $got = array_map(fn($error) => $error['key'] . ':' . $error['message'], $json['data']['errors'] ?? []);
        check($got === $fields, "$label: expected fields " . json_encode($fields) . ', got ' . json_encode($got));
    }
}

function wrote(array $effects, string $pattern, ?array $params = null): bool {
    foreach ($effects as $effect) {
        if ($effect[0] === 'execute' && preg_match($pattern, (string) $effect[1]) === 1 && ($params === null || $effect[2] === $params)) {
            return true;
        }
    }
    return false;
}

function changed(array $effects): bool {
    foreach ($effects as $effect) {
        if ($effect[0] === 'execute' && preg_match('/^\s*(INSERT|UPDATE|DELETE)/i', (string) $effect[1]) === 1) {
            return true;
        }
        if (in_array($effect[0], ['system', 'rps'], true) || ($effect[0] === 'call' && $effect[1] === 'astman')) {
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

function inventory(array $rows): array {
    return ['/SELECT `model`, `extension` FROM `rest_devices_phones` WHERE `mac` = \?/', $rows];
}

$core = ['Core' => [
    'getAllUsers' => [['extension' => '201', 'name' => 'Alice Example'], ['extension' => '202', 'name' => 'Bob Example']],
    'getAllUsersByDeviceType' => [['extension' => '201'], ['extension' => '202']],
    'getUser' => ['outboundcid' => ''],
    'processQuickCreate' => ['status' => true],
]];
$mainExtensions = ['/SELECT `username` FROM `userman_users` WHERE `default_extension` = \?/', fn($sql, $params) => in_array($params[0], ['201', '202'], true) ? [['username' => 'alice']] : []];
$secret = ['/keyword = "secret"/', [['data' => 'sip-secret-value']]];
$unassigned = inventory([['model' => 'yealink-T46', 'extension' => null]]);
$assigned = inventory([['model' => 'yealink-T46', 'extension' => '91202']]);
$tests = [];

$tests['a phone is added to the inventory with its vendor, after a full validation'] = function () {
    [$status, $json, $effects] = call('POST', '/phones', ['mac' => '00:15:65:0a:0b:0c', 'model' => 'yealink-T46'], [], PHONER);
    check($status === 201 && $json['message'] === 'phone added' && $json['data'] === ['mac' => MAC], 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^INSERT INTO `rest_devices_phones` \(`mac`,`vendor`, `model`\)/', [DB_MAC, 'Yealink/Dreamwave', 'yealink-T46']), 'the phone must be stored with the vendor of its MAC');
    expectError(call('POST', '/phones', ['mac' => '00-15-65-0A-0B', 'model' => 'yealink-T46']), 400, 'validation_error', ['mac:invalid_format'], 'short MAC');
    expectError(call('POST', '/phones', ['mac' => '00-15:65-0A-0B-0C', 'model' => 'yealink-T46']), 400, 'validation_error', ['mac:invalid_format'], 'mixed separators');
    expectError(call('POST', '/phones', ['mac' => '01-15-65-0A-0B-0C', 'model' => 'yealink-T46']), 400, 'validation_error', ['mac:not_unicast'], 'multicast MAC');
    expectError(call('POST', '/phones', ['mac' => '00-00-00-00-00-00', 'model' => 'yealink-T46']), 400, 'validation_error', ['mac:not_unicast'], 'empty MAC');
    expectError(call('POST', '/phones', ['model' => ' ']), 400, 'validation_error', ['mac:required', 'model:required'], 'missing fields');
    expectError(call('POST', '/phones', ['mac' => MAC, 'model' => "yealink\nT46"]), 400, 'validation_error', ['model:invalid_format'], 'control characters in the model');
    expectError(call('POST', '/phones', ['mac' => MAC, 'model' => str_repeat('m', 101)]), 400, 'validation_error', ['model:too_long'], 'long model');
    $result = call('POST', '/phones', ['mac' => MAC, 'model' => 'yealink-T46', 'line' => 1]);
    expectError($result, 400, 'validation_error', ['line:unknown_field'], 'unknown field');
    check(!changed($result[2]), 'a refused request must not change anything');
};

$tests['a phone assigned to a user is not replaced in the inventory'] = function () use ($assigned, $unassigned) {
    $result = call('POST', '/phones', ['mac' => MAC, 'model' => 'yealink-T46'], ['rows' => [$assigned]]);
    expectError($result, 409, 'phone_assigned', null, 'assigned phone');
    check(!changed($result[2]), 'an assigned phone must keep its row');
    [$status, , $effects] = call('POST', '/phones', ['mac' => MAC, 'model' => 'yealink-T48'], ['rows' => [$unassigned]]);
    check($status === 201 && wrote($effects, '/^DELETE IGNORE FROM `rest_devices_phones`/', [DB_MAC]), 'an unassigned phone is replaced like in v1');
};

$tests['the phone routes keep the section permissions'] = function () use ($unassigned) {
    expectError(call('POST', '/phones', ['mac' => MAC, 'model' => 'yealink-T46'], [], USERER), 403, 'forbidden', null, 'users section adds phones');
    expectError(call('POST', '/phones', ['mac' => MAC, 'model' => 'yealink-T46'], [], READ_PHONER), 403, 'forbidden', null, 'read-only phones section');
    expectError(call('PATCH', '/phones/' . MAC, ['model' => 'yealink-T48'], [], USERER), 403, 'forbidden', null, 'users section changes models');
    expectError(call('DELETE', '/phones/' . MAC, null, [], USERER), 403, 'forbidden', null, 'users section deletes phones');
    expectError(call('POST', '/phones/' . MAC . '/reconfigure', null, [], USERER), 403, 'forbidden', null, 'users section reconfigures phones');
    expectError(call('PUT', '/phones/admin-password', ['password' => 'Invented-1'], [], USERER), 403, 'forbidden', null, 'users section sets the password');
    expectError(call('DELETE', '/phones/' . MAC . '/assignment', null, ['rows' => [$unassigned]], READ_PHONER), 403, 'forbidden', null, 'read-only phones section releases phones');
    check(call('DELETE', '/phones/' . MAC . '/assignment', null, ['rows' => [$unassigned]], USERER)[0] === 200, 'the users section releases phones');
    expectError(call('GET', '/phones'), 405, 'method_not_allowed', null, 'no phone list');
    expectError(call('PATCH', '/phones/not-a-mac', ['model' => 'x']), 400, 'bad_request', null, 'invalid MAC in the path');
};

$tests['a phone changes model and encryption'] = function () use ($assigned, $unassigned) {
    [$status, $json, $effects] = call('PATCH', '/phones/' . strtolower(MAC), ['model' => 'yealink-T48'], ['rows' => [$unassigned]], PHONER);
    check($status === 200 && $json['message'] === 'phone updated' && $json['data'] === null, 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^UPDATE `rest_devices_phones` SET `model`/', ['yealink-T48', DB_MAC]) && !applied($effects), 'the model must change like in v1, without a reload');
    [, , $effects] = call('PATCH', '/phones/' . MAC, ['encrypted' => true], ['rows' => [$assigned]]);
    check(wrote($effects, '/^UPDATE rest_devices_phones SET srtp/', [1, '91202']) && applied($effects), 'the encryption must change on the extension of the phone');
    [, , $effects] = call('PATCH', '/phones/' . MAC, ['model' => null, 'encrypted' => false], ['rows' => [$assigned]]);
    check(wrote($effects, '/SET `model`/', [null, DB_MAC]) && wrote($effects, '/SET srtp/', [0, '91202']), 'a null model clears it');
    expectError(call('PATCH', '/phones/' . MAC, ['encrypted' => true], ['rows' => [$unassigned]]), 409, 'phone_not_assigned', null, 'encryption without extension');
    expectError(call('PATCH', '/phones/' . MAC, ['encrypted' => 'yes'], ['rows' => [$assigned]]), 400, 'validation_error', ['encrypted:invalid_format'], 'encryption type');
    expectError(call('PATCH', '/phones/' . MAC, ['model' => ''], ['rows' => [$assigned]]), 400, 'validation_error', ['model:required'], 'empty model');
    expectError(call('PATCH', '/phones/' . MAC, [], ['rows' => [$assigned]]), 400, 'validation_error', ['model:required'], 'empty change');
    $result = call('PATCH', '/phones/' . MAC, ['model' => 'yealink-T48']);
    expectError($result, 404, 'phone_not_found', null, 'unknown phone');
    check(!changed($result[2]), 'an unknown phone must not be changed');
};

$tests['a phone is removed with its extension, and removing an unknown phone succeeds'] = function () use ($assigned) {
    [$status, $json, $effects] = call('DELETE', '/phones/' . MAC, null, ['rows' => [$assigned]], PHONER);
    check($status === 200 && $json['message'] === 'phone removed', 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^DELETE FROM `rest_devices_phones` WHERE `mac` = \?/', [DB_MAC]), 'the phone must leave the inventory');
    check(wrote($effects, '/^UPDATE rest_devices_phones SET user_id = NULL, extension = NULL/', ['91202']) && applied($effects), 'the extension of the phone must be deleted');
    [$status, $json, $effects] = call('DELETE', '/phones/' . MAC);
    check($status === 200 && $json['message'] === 'phone not found' && !changed($effects), 'removing an unknown phone must answer 200 without changes');
};

$tests['a phone is assigned to a main extension with the default web password and its encryption'] = function () use ($core, $mainExtensions, $secret, $unassigned) {
    $case = ['returns' => $core, 'rows' => [$unassigned, $secret, $mainExtensions]];
    [$status, $json, $effects] = call('PUT', '/phones/' . MAC . '/assignment', ['main_extension' => '201', 'encrypted' => true], $case, USERER);
    check($status === 200 && $json['message'] === 'phone assigned' && $json['data'] === ['extension' => '201'], 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^UPDATE `rest_devices_phones` SET user_id/', ['201', '201', 'sip-secret-value', 'admin', 'Default-Web-1', DB_MAC]), 'the phone must be associated with the default web credentials');
    check(wrote($effects, '/^UPDATE rest_devices_phones SET srtp/', [1, '201']) && applied($effects), 'the encryption must be set on the new extension');
    check(!str_contains(json_encode($json), 'secret') && !str_contains(json_encode($json), 'Default-Web-1'), 'secrets must never be returned');
};

$tests['a phone moves to another user and the previous extension is released'] = function () use ($core, $mainExtensions, $secret) {
    $case = ['returns' => $core, 'rows' => [inventory([['model' => 'yealink-T46', 'extension' => '202']]), $secret, $mainExtensions]];
    [$status, $json, $effects] = call('PUT', '/phones/' . MAC . '/assignment', ['main_extension' => '201', 'encrypted' => false], $case);
    check($status === 200 && $json['data'] === ['extension' => '201'], 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^UPDATE rest_devices_phones SET user_id = NULL, extension = NULL/', ['202']), 'the previous extension must be released');
    [$status, $json, $effects] = call('PUT', '/phones/' . MAC . '/assignment', ['main_extension' => '202', 'encrypted' => true], $case);
    check($status === 200 && $json['message'] === 'phone already assigned' && $json['data'] === ['extension' => '202'], 'assigning the same user again must be idempotent: ' . json_encode($json));
    check(!wrote($effects, '/SET user_id = \(/') && wrote($effects, '/SET srtp/', [1, '202']), 'an idempotent assignment only sets the encryption');
};

$tests['a phone assignment is validated before any change'] = function () use ($core, $mainExtensions, $unassigned) {
    $case = ['returns' => $core, 'rows' => [$unassigned, $mainExtensions]];
    foreach ([
        [['main_extension' => 201, 'encrypted' => true], ['main_extension:invalid_format']],
        [['main_extension' => '20a', 'encrypted' => true], ['main_extension:invalid_format']],
        [['encrypted' => 1], ['main_extension:required', 'encrypted:invalid_format']],
        [['main_extension' => '201'], ['encrypted:required']],
        [['main_extension' => '201', 'encrypted' => true, 'web_password' => 'x'], ['web_password:unknown_field']],
        [['main_extension' => '299', 'encrypted' => true], ['main_extension:not_found']],
    ] as [$body, $fields]) {
        $result = call('PUT', '/phones/' . MAC . '/assignment', $body, $case);
        expectError($result, 400, 'validation_error', $fields, json_encode($body));
        check(!changed($result[2]), json_encode($body) . ': a refused assignment must not change anything');
    }
    $result = call('PUT', '/phones/' . MAC . '/assignment', ['main_extension' => '201', 'encrypted' => true], ['returns' => $core, 'rows' => [$mainExtensions]]);
    expectError($result, 404, 'phone_not_found', null, 'phone outside the inventory');
    $result = call('PUT', '/phones/' . MAC . '/assignment', ['main_extension' => '201', 'encrypted' => true], $case + ['defaults' => null]);
    expectError($result, 503, 'phone_defaults_unavailable', null, 'missing phone defaults');
    check(!changed($result[2]), 'no extension without the default web password');
};

$tests['a failed assignment answers 500 and logs the reason'] = function () use ($core, $mainExtensions, $unassigned) {
    $case = ['returns' => ['Core' => ['getAllUsersByDeviceType' => array_map(fn($i) => ['extension' => "{$i}201"], range(91, 98))] + $core['Core']], 'rows' => [$unassigned, $mainExtensions, ['/SELECT \* FROM `rest_devices_phones` WHERE `extension` = \?/', [['id' => 1]]]]];
    expectError(call('PUT', '/phones/' . MAC . '/assignment', ['main_extension' => '201', 'encrypted' => true], $case), 500, 'internal_error', null, 'no free extension');
};

$tests['a phone is released from its user'] = function () use ($assigned, $unassigned) {
    [$status, $json, $effects] = call('DELETE', '/phones/' . MAC . '/assignment', null, ['rows' => [$assigned]], PHONER);
    check($status === 200 && $json['message'] === 'phone unassigned', 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^UPDATE rest_devices_phones SET user_id = NULL, extension = NULL/', ['91202']) && !wrote($effects, '/^DELETE FROM `rest_devices_phones` WHERE `mac`/') && applied($effects), 'the extension must be deleted and the phone kept');
    [$status, $json, $effects] = call('DELETE', '/phones/' . MAC . '/assignment', null, ['rows' => [$unassigned]]);
    check($status === 200 && $json['message'] === 'phone not assigned' && !changed($effects), 'releasing a free phone must be idempotent');
    expectError(call('DELETE', '/phones/' . MAC . '/assignment'), 404, 'phone_not_found', null, 'unknown phone');
};

$tests['a phone is reconfigured through its extensions'] = function () use ($assigned, $unassigned) {
    $ok = ['astman' => ['send_request' => ['Response' => 'Success', 'data' => "Sending NOTIFY\n"]]];
    [$status, $json, $effects] = call('POST', '/phones/' . MAC . '/reconfigure', null, ['rows' => [$assigned], 'returns' => $ok], PHONER);
    check($status === 200 && $json['message'] === 'reconfiguration sent', 'unexpected answer: ' . json_encode($json));
    check(in_array(['call', 'astman', 'send_request', ['Command', ['Command' => 'pjsip send notify generic-reload endpoint 91202']]], $effects, true), 'the notify must reach the extension of the phone');
    expectError(call('POST', '/phones/' . MAC . '/reconfigure', null, ['rows' => [$assigned], 'returns' => ['astman' => ['send_request' => ['Response' => 'Error']]]]), 502, 'bad_gateway', null, 'refused notify');
    expectError(call('POST', '/phones/' . MAC . '/reconfigure', null, ['rows' => [$unassigned]]), 409, 'phone_not_assigned', null, 'free phone');
    expectError(call('POST', '/phones/' . MAC . '/reconfigure', ['extension' => '201'], ['rows' => [$assigned]]), 400, 'validation_error', ['extension:unknown_field'], 'body');
    expectError(call('POST', '/phones/' . MAC . '/reconfigure'), 404, 'phone_not_found', null, 'unknown phone');
};

$tests['a phone is registered to the redirect service with the URL of Tancredi'] = function () use ($unassigned) {
    [$status, $json, $effects] = call('PUT', '/phones/' . MAC . '/remote-provisioning', null, ['rows' => [$unassigned]], PHONER);
    check($status === 200 && $json['data'] === null, 'unexpected answer: ' . json_encode($json));
    check(in_array(['tancredi', 'getMany', ['phones/' . MAC]], $effects, true) && in_array(['rps', MAC, 'https://pbx.example.org/provisioning/token/$mac.cfg'], $effects, true), 'the first access URL must be sent to the redirect service');
    $result = call('PUT', '/phones/' . MAC . '/remote-provisioning', ['url' => 'https://attacker.example.org/'], ['rows' => [$unassigned]]);
    expectError($result, 400, 'validation_error', ['url:unknown_field'], 'chosen URL');
    check(!changed($result[2]), 'no caller chooses the URL');
    expectError(call('PUT', '/phones/' . MAC . '/remote-provisioning', null, ['rows' => [$unassigned], 'rps' => ['httpCode' => 400, 'error' => 'provider_not_supported']]), 400, 'validation_error', ['mac:vendor_not_supported'], 'unsupported vendor');
    expectError(call('PUT', '/phones/' . MAC . '/remote-provisioning', null, ['rows' => [$unassigned], 'rps' => ['httpCode' => 401]]), 502, 'bad_gateway', null, 'refused by the service');
    expectError(call('PUT', '/phones/' . MAC . '/remote-provisioning', null, ['rows' => [$unassigned], 'url' => null]), 409, 'provisioning_url_missing', null, 'no URL');
    expectError(call('PUT', '/phones/' . MAC . '/remote-provisioning', null, ['rows' => [$unassigned], 'tancredi_down' => true]), 503, 'service_unavailable', null, 'Tancredi down');
    expectError(call('PUT', '/phones/' . MAC . '/remote-provisioning'), 404, 'phone_not_found', null, 'unknown phone');
};

$tests['the web administrator password of the phones is set and never returned'] = function () {
    [$status, $json, $effects] = call('PUT', '/phones/admin-password', ['password' => 'New-Web-Secret-2'], [], PHONER);
    check($status === 200 && $json['data'] === null && !str_contains(json_encode($json), 'New-Web-Secret-2'), 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/^UPDATE rest_devices_phones SET web_user = "admin", web_password = \?/', ['New-Web-Secret-2']) && applied($effects), 'the password must reach the provisioned phones');
    foreach ([[[], 'password:required'], [['password' => ''], 'password:required'], [['password' => 12], 'password:invalid_format'], [['password' => "a\tb"], 'password:invalid_format'], [['password' => str_repeat('p', 256)], 'password:too_long']] as [$body, $field]) {
        $result = call('PUT', '/phones/admin-password', $body);
        expectError($result, 400, 'validation_error', [$field], json_encode($body));
        check(!changed($result[2]), 'a refused password must not change anything');
        check(!isset($result[1]['data']['errors'][0]['value']), 'a refused password must not be echoed');
    }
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
check(!$failures, count($failures) . " API v2 phones tests failed:\n  " . implode("\n  ", $failures));
printf("PASS: API v2 phones section, %d tests\n", count($tests));
