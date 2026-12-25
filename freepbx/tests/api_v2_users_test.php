<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the users section through the permission and envelope middleware against recording fakes: envelopes, validation errors, permissions and the changes that reach the PBX.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_users', [], true);
require_once __DIR__ . '/characterization/users.stubs.php';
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
const READ_USERER = ['permissions' => ['users'], 'read_only' => ['users']];

function call(string $method, string $path, $body = null, array $case = [], array $caller = SUPERADMIN): array {
    $GLOBALS['caller'] = $caller;
    Recorder::reset($case);
    foreach ($case['files'] ?? [] as $relative => $contents) {
        file_put_contents($GLOBALS['run'] . "/$relative", $contents);
    }
    $previous = $_ENV;
    $_ENV = array_merge($_ENV, $case['env'] ?? []);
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

function applied(array $effects): bool {
    foreach ($effects as $effect) {
        if ($effect[0] === 'system' && str_contains($effect[1], 'retrieveHelper.sh')) {
            return true;
        }
    }
    return false;
}

$directory = [
    ['id' => 5, 'username' => 'alice', 'displayname' => 'Alice Example', 'default_extension' => '201', 'email' => 'alice@example.org'],
    ['id' => 6, 'username' => 'bob', 'displayname' => null, 'default_extension' => 'none', 'email' => null],
    ['id' => 7, 'username' => 'admin', 'displayname' => 'Administrator', 'default_extension' => 'none', 'email' => ''],
];
$usersCase = [
    'returns' => ['Userman' => ['getAllUsers' => $directory], 'astman' => ['getDBCache' => ['/registrar/contact/92201;@abc' => '1']]],
    'rows' => [
        // Batched reads of the v2 list (getAllUsers with $batched), same data as the per-user queries below.
        ['/SELECT userman_users.username, rest_users.password, rest_users.profile_id/', [['username' => 'alice', 'password' => 'Initial-Secret', 'profile_id' => '3'], ['username' => 'bob', 'password' => 'Initial-Secret', 'profile_id' => null]]],
        ['/nethvoice_owner_extension/', [['nethvoice_owner_extension' => '201', 'id' => '1', 'type' => 'webrtc', 'extension' => '92201', 'secret' => 'sip-secret', 'web_user' => 'admin', 'web_password' => 'web-secret', 'mac' => null, 'line' => null, 'srtp' => '1'], ['nethvoice_owner_extension' => '201', 'id' => '2', 'type' => 'physical', 'extension' => '201', 'mac' => '00:11:22:33:44:55', 'vendor' => 'Acme', 'model' => 'X1', 'line' => '1', 'srtp' => null]]],
        ['/rest_devices_phones/', fn($sql, $params) => $params[0] === '201' ? [['id' => '1', 'type' => 'webrtc', 'extension' => '92201', 'secret' => 'sip-secret', 'web_user' => 'admin', 'web_password' => 'web-secret', 'mac' => null, 'line' => null, 'srtp' => '1'], ['id' => '2', 'type' => 'physical', 'extension' => '201', 'mac' => '00:11:22:33:44:55', 'vendor' => 'Acme', 'model' => 'X1', 'line' => '1', 'srtp' => null]] : []],
        ['/SELECT rest_users.profile_id/', fn($sql, $params) => $params[0] === 'alice' ? [['profile_id' => '3']] : []],
        ['/SELECT rest_users.password/', [['password' => 'Initial-Secret']]],
    ],
];
$groups = [['id' => '1', 'name' => 'Support'], ['id' => '3', 'name' => 'Sales']];
$tests = [];

$tests['the users list is an envelope without secrets, with typed fields and filters'] = function () use ($usersCase) {
    [$status, $json] = call('GET', '/users', null, $usersCase);
    check($status === 200 && $json['message'] === 'users listed', 'unexpected answer: ' . json_encode($json));
    check(array_column($json['data']['users'], 'username') === ['alice', 'bob'], 'the technical accounts must be left out');
    $alice = $json['data']['users'][0];
    check($alice === ['id' => 5, 'username' => 'alice', 'display_name' => 'Alice Example', 'main_extension' => '201', 'email' => 'alice@example.org', 'profile_id' => 3, 'devices' => [
        ['id' => 1, 'type' => 'webrtc', 'extension' => '92201', 'mac' => null, 'vendor' => null, 'model' => null, 'line' => null, 'srtp' => true, 'registered' => true],
        ['id' => 2, 'type' => 'physical', 'extension' => '201', 'mac' => '00:11:22:33:44:55', 'vendor' => 'Acme', 'model' => 'X1', 'line' => 1, 'srtp' => null, 'registered' => false],
    ]], 'unexpected user: ' . json_encode($alice));
    check($json['data']['users'][1]['main_extension'] === null && $json['data']['users'][1]['display_name'] === '', 'a user without extension has a null main extension');
    check(!str_contains(json_encode($json), 'secret') && !str_contains(json_encode($json), 'Initial-Secret'), 'secrets must never be returned');
    check(array_column(call('GET', '/users?configured=true', null, $usersCase)[1]['data']['users'], 'username') === ['alice'], 'configured=true must keep the users with an extension');
    check(array_column(call('GET', '/users?configured=false', null, $usersCase)[1]['data']['users'], 'username') === ['bob'], 'configured=false must keep the users without an extension');
    expectError(call('GET', '/users?configured=maybe', null, $usersCase), 400, 'validation_error', ['configured:invalid_format'], 'invalid filter');
    expectError(call('GET', '/users?page=2', null, $usersCase), 400, 'validation_error', ['page:unknown_field'], 'unknown filter');
    check(call('GET', '/users', null, $usersCase, PHONER)[0] === 200, 'the users list is a lookup for every administrator');
    $macs = fn(array $caller) => array_values(array_filter(array_merge(...array_map(fn($user) => array_column($user['devices'], 'mac'), call('GET', '/users', null, $usersCase, $caller)[1]['data']['users']))));
    check($macs(PHONER) === ['00:11:22:33:44:55'] && $macs(READ_USERER) === ['00:11:22:33:44:55'], 'the users and phones sections keep the MAC addresses');
    [, $json] = call('GET', '/users', null, $usersCase, ['permissions' => ['trunks']]);
    check($macs(['permissions' => ['trunks']]) === [] && $json['data']['users'][0]['devices'][1]['model'] === 'X1' && $json['data']['users'][0]['devices'][1]['extension'] === '201', 'other sections get the devices without their MAC addresses: ' . json_encode($json));
};

$tests['routes keep the section permissions and answer errors in the envelope'] = function () {
    expectError(call('GET', '/users/mobiles', null, [], PHONER), 403, 'forbidden', null, 'another section');
    expectError(call('PUT', '/users/alice/mobile', ['mobile' => '1'], [], READ_USERER), 403, 'forbidden', null, 'read-only section');
    check(call('GET', '/users/mobiles', null, ['rows' => [['/./', []]]], READ_USERER)[0] === 200, 'a read-only section keeps the reads');
    [$status, $json] = call('GET', '/users/mobiles', null, [], PHONER);
    check($json['message'] === 'Forbidden: missing permission', 'the v1 permission message must be kept for the client: ' . $json['message']);
    expectError(call('GET', '/nothing'), 404, 'not_found', null, 'unknown route');
    expectError(call('DELETE', '/users/sync/status'), 405, 'method_not_allowed', null, 'wrong method');
    expectError(call('PUT', '/users/alice/mobile', '{"mobile":', ['rows' => [['/./', [['id' => 5]]]]]), 400, 'bad_request', null, 'malformed body');
    expectError(call('PUT', '/users/alice/mobile', ['1'], ['rows' => [['/./', [['id' => 5]]]]]), 400, 'bad_request', null, 'list body');
};

$tests['synchronization status and start'] = function () {
    [$status, $json] = call('GET', '/users/sync/status', null, ['processes' => ['/syncall/' => 0]]);
    check($status === 200 && $json['data'] === ['running' => true], 'the running synchronization must be reported: ' . json_encode($json));
    [$status, $json] = call('POST', '/users/sync');
    check($status === 202 && is_bool($json['data']['started']), 'the synchronization start must be accepted: ' . json_encode($json));
};

$tests['the export empties the password column for limited administrators'] = function () use ($usersCase) {
    $case = $usersCase;
    $case['returns']['Voicemail'] = ['getVoicemail' => []];
    [$status, $json] = call('GET', '/users/export', null, $case);
    check($status === 200 && $json['data']['content_type'] === 'text/csv' && $json['data']['filename'] === 'users.csv', 'unexpected export: ' . json_encode($json));
    check(str_contains(base64_decode($json['data']['content']), 'Initial-Secret'), 'the superadmin export keeps the password column');
    [, $json] = call('GET', '/users/export', null, $case, USERER);
    check(!str_contains(base64_decode($json['data']['content']), 'Initial-Secret') && str_contains(base64_decode($json['data']['content']), 'alice'), 'limited administrators must not export passwords');
};

$tests['CSV imports start once and report their state'] = function () {
    $managed = ['env' => ['NETHVOICE_USER_PORTAL_URL' => 'https://users-admin.example.org']];
    expectError(call('POST', '/users/imports', [], $managed), 400, 'validation_error', ['file:required'], 'missing file');
    expectError(call('POST', '/users/imports', ['file' => 'eA==', 'rfc4180' => 'yes'], $managed), 400, 'validation_error', ['rfc4180:invalid_format'], 'invalid flag');
    expectError(call('POST', '/users/imports', ['file' => 'eA==', 'create_only' => 'yes'], $managed), 400, 'validation_error', ['create_only:invalid_format'], 'invalid creation flag');
    expectError(call('POST', '/users/imports', ['file' => 'eA==', 'other' => 1], $managed), 400, 'validation_error', ['other:unknown_field'], 'unknown field');
    expectError(call('POST', '/users/imports', ['file' => str_repeat('A', CSV_IMPORT_MAX_BASE64_LENGTH + 4)], $managed), 413, 'payload_too_large', null, 'file too large');
    [$status, $json, $effects] = call('POST', '/users/imports', ['file' => 'data:text/csv;base64,eA==', 'rfc4180' => true], $managed, USERER);
    check($status === 202 && preg_match('/^[a-f0-9]{16}$/D', $json['data']['id'] ?? '') === 1, 'the import must start: ' . json_encode($json));
    $spawn = array_values(array_filter($effects, fn($effect) => $effect[0] === 'system' && str_contains($effect[1], 'csvimport.php')));
    check(count($spawn) === 1 && str_contains($spawn[0][1], "'restricted'") && str_contains($spawn[0][1], "'--caller=boss'") && str_contains($spawn[0][1], "'rfc4180'"), 'the importer must run restricted for limited administrators: ' . json_encode($spawn));
    check(!str_contains($spawn[0][1], 'create-only'), 'an import must update the existing users');
    check(str_contains($spawn[0][1], "'--origin=csv'"), 'the users of an import must be recorded as imported: ' . json_encode($spawn));
    $id = $json['data']['id'];
    expectError(call('POST', '/users/imports', ['file' => 'eA=='], $managed), 409, 'import_running', null, 'second import');
    [$status, $json] = call('GET', "/users/imports/$id");
    check($status === 200 && $json['data']['state'] === 'running' && $json['data']['progress'] === 0 && $json['data']['problems'] === [], 'unexpected state: ' . json_encode($json));
    file_put_contents($GLOBALS['run'] . '/csvimport.code', json_encode(['id' => $id, 'progress' => 100, 'exitcode' => 1, 'errors' => 'Bad file', 'problems' => [['code' => 'weak_password', 'line' => 2]]]));
    [$status, $json] = call('GET', "/users/imports/$id");
    check($status === 200 && $json['data'] === ['id' => $id, 'state' => 'failed', 'progress' => 100, 'error' => 'Bad file', 'problems' => [['code' => 'weak_password', 'line' => 2]]], 'a failed import is a result, not an error: ' . json_encode($json));
    expectError(call('GET', "/users/imports/$id"), 404, 'not_found', null, 'consumed import');
    expectError(call('GET', '/users/imports/zzz'), 404, 'not_found', null, 'invalid import id');
};

$tests['a creation runs the importer in create-only mode'] = function () {
    $managed = ['env' => ['NETHVOICE_USER_PORTAL_URL' => 'https://users-admin.example.org']];
    foreach ([SUPERADMIN, USERER] as $caller) {
        @unlink($GLOBALS['run'] . '/csvimport.code');
        [$status, $json, $effects] = call('POST', '/users/imports', ['file' => 'eA==', 'rfc4180' => true, 'create_only' => true], $managed, $caller);
        $spawn = array_values(array_filter($effects, fn($effect) => $effect[0] === 'system' && str_contains($effect[1], 'csvimport.php')));
        check($status === 202 && count($spawn) === 1 && str_contains($spawn[0][1], "'create-only'"), 'the creation must not update an existing account: ' . json_encode([$json, $spawn]));
        check(str_contains($spawn[0][1], "'--origin=ui'"), 'a user created in the interface must be recorded as such: ' . json_encode($spawn));
    }
    @unlink($GLOBALS['run'] . '/csvimport.code');
};

$tests['a CSV import is refused when the user domain is external'] = function () {
    $files = fn() => array_map(fn($file) => [$file, (string) @file_get_contents($file)], glob($GLOBALS['run'] . '/csvimport.code*') ?: []);
    $before = $files();
    foreach ([SUPERADMIN, USERER] as $caller) {
        [$status, $json, $effects] = call('POST', '/users/imports', ['file' => 'eA=='], ['env' => ['NETHVOICE_USER_PORTAL_URL' => '']], $caller);
        check($status === 409 && $json['message'] === 'The user domain cannot be managed from NethVoice' && $json['data'] === ['type' => 'domain_not_manageable'], 'the import must be refused like the account creation: ' . json_encode($json));
        check(array_filter($effects, fn($effect) => $effect[0] === 'system') === [], 'no importer may run: ' . json_encode($effects));
        check($files() === $before, 'no import state or payload may be written');
    }
    expectError(call('POST', '/users/imports', ['file' => 'eA=='], ['env' => ['NETHVOICE_USER_PORTAL_URL' => '']], READ_USERER), 403, 'forbidden', null, 'read-only section');
};

$tests['mobile numbers are normalized and need an existing user'] = function () {
    [$status, $json, $effects] = call('PUT', '/users/alice/mobile', ['mobile' => '+39 000-1112223'], ['rows' => [['/SELECT `id` FROM `userman_users`/', [['id' => 5]]]]]);
    check($status === 200 && $json['data'] === ['mobile' => '00390001112223'], 'unexpected answer: ' . json_encode($json));
    check(wrote($effects, '/INSERT INTO rest_users/') && applied($effects), 'the number must be stored and applied');
    [$status, $json] = call('PUT', '/users/alice/mobile', ['mobile' => ''], ['rows' => [['/SELECT `id` FROM `userman_users`/', [['id' => 5]]]]]);
    check($json['data'] === ['mobile' => null], 'an empty number clears it');
    expectError(call('PUT', '/users/nobody/mobile', ['mobile' => '1']), 404, 'user_not_found', null, 'unknown user');
    expectError(call('PUT', '/users/alice/mobile', ['mobile' => 5]), 400, 'validation_error', ['mobile:invalid_format'], 'number type');
    expectError(call('PUT', '/users/alice/mobile', []), 400, 'validation_error', ['mobile:required'], 'missing number');
    foreach (['+' . str_repeat('1', 19), str_repeat('3', 21)] as $long) {
        [$status, $json, $effects] = call('PUT', '/users/alice/mobile', ['mobile' => $long], ['rows' => [['/SELECT `id` FROM `userman_users`/', [['id' => 5]]]]]);
        check($status === 400 && array_column($json['data']['errors'] ?? [], 'key') === ['mobile'] && !wrote($effects, '/INSERT INTO rest_users/'), 'a number longer than the column must be refused: ' . json_encode($json));
    }
    [$status, $json] = call('PUT', '/users/alice/mobile', ['mobile' => '+' . str_repeat('1', 18)], ['rows' => [['/SELECT `id` FROM `userman_users`/', [['id' => 5]]]]]);
    check($status === 200 && $json['data'] === ['mobile' => '00' . str_repeat('1', 18)], 'a number of 20 digits must be saved: ' . json_encode($json));
    [$status, $json] = call('GET', '/users/mobiles', null, ['rows' => [['/SELECT rest_users.mobile/', [['mobile' => '00390001112223', 'username' => 'alice'], ['mobile' => '', 'username' => 'bob']]]]]);
    check($json['data']['mobiles'] === [['username' => 'alice', 'mobile' => '00390001112223'], ['username' => 'bob', 'mobile' => null]], 'unexpected mobiles: ' . json_encode($json));
};

$tests['main extensions are validated before any change'] = function () {
    $configured = array_merge(
        array_map(fn($i) => ['id' => 100 + $i, 'username' => "user$i", 'displayname' => "User $i", 'default_extension' => (string) (300 + $i)], range(1, 8)),
        [['id' => 200, 'username' => 'newcomer', 'displayname' => 'Newcomer', 'default_extension' => 'none']]
    );
    $case = ['returns' => ['Userman' => ['getAllUsers' => $configured], 'astman' => ['getDBCache' => []]]];
    [$status, $json, $effects] = call('PUT', '/users/newcomer/main-extension', ['extension' => '400'], $case);
    expectError([$status, $json], 409, 'users_limit', null, 'community limit');
    check(!wrote($effects, '/^(INSERT|UPDATE|DELETE)/'), 'the limit must stop before any change');
    expectError(call('PUT', '/users/newcomer/main-extension', ['extension' => '20a'], $case), 400, 'validation_error', ['extension:invalid_format'], 'invalid extension');
    expectError(call('PUT', '/users/newcomer/main-extension', ['extension' => '4'], $case), 400, 'validation_error', ['extension:invalid_format'], 'extension too short');
    expectError(call('PUT', '/users/newcomer/main-extension', ['extension' => '4000001'], $case), 400, 'validation_error', ['extension:invalid_format'], 'extension too long');
    expectError(call('PUT', '/users/newcomer/main-extension', [], $case), 400, 'validation_error', ['extension:required'], 'missing extension');
    expectError(call('PUT', '/users/newcomer/main-extension', ['extension' => '400', 'outbound_cid' => "1\n2"], $case), 400, 'validation_error', ['outbound_cid:invalid_format'], 'control characters');
    [$status, $json] = call('GET', '/license/user-limits', null, ['returns' => $case['returns']], PHONER);
    check($status === 200 && $json['data'] === ['configured' => 8, 'limit' => 8, 'configurable' => 0], 'unexpected limits: ' . json_encode($json));
    [, $json] = call('GET', '/license/user-limits', null, ['returns' => $case['returns'], 'env' => ['SUBSCRIPTION_SYSTEMID' => 's', 'SUBSCRIPTION_SECRET' => 's']]);
    check($json['data'] === ['configured' => 8, 'limit' => null, 'configurable' => null], 'an enterprise subscription has no limit: ' . json_encode($json));
    expectError(call('PUT', '/main-extensions/2x1/owner', ['username' => 'bob']), 400, 'bad_request', null, 'invalid extension in the path');
    expectError(call('PUT', '/main-extensions/201/owner', []), 400, 'validation_error', ['username:required'], 'missing owner');
    expectError(call('POST', '/main-extensions/orphans/release', ['extensions' => []]), 400, 'validation_error', ['extensions:required'], 'nothing to release');
    expectError(call('POST', '/main-extensions/orphans/release', ['extensions' => ['20a']]), 400, 'validation_error', ['extensions:invalid_format'], 'invalid extension to release');
};

$tests['voicemail and software devices'] = function () {
    $core = ['Core' => ['getAllUsersByDeviceType' => [['extension' => '201', 'name' => 'Alice Example', 'tech' => 'pjsip']]]];
    expectError(call('PUT', '/main-extensions/299/voicemail', null, ['returns' => $core]), 404, 'not_found', null, 'unknown extension');
    [$status, , $effects] = call('DELETE', '/main-extensions/201/voicemail', null, ['returns' => $core]);
    check($status === 200 && wrote($effects, '/UPDATE `users` SET `voicemail` = "novm"/') && applied($effects), 'the voicemail must be removed and applied');
    [$status, $json] = call('GET', '/voicemails', null, ['returns' => ['Voicemail' => ['getVoicemail' => ['default' => ['201' => ['pwd' => '1234', 'name' => 'Alice Example', 'email' => 'a@example.org']]]]]]);
    check($status === 200 && $json['data']['voicemails'] === [['extension' => '201', 'name' => 'Alice Example', 'email' => 'a@example.org']], 'the PIN must never be returned: ' . json_encode($json));
    expectError(call('PUT', '/main-extensions/201/devices/fax'), 404, 'not_found', null, 'unknown device type');
    expectError(call('PUT', '/main-extensions/201/devices/webrtc', null, ['returns' => ['Userman' => ['getUserByDefaultExtension' => false]]]), 404, 'not_found', null, 'extension without user');
    $owned = ['returns' => ['Userman' => ['getUserByDefaultExtension' => ['username' => 'alice']]]];
    [$status, $json, $effects] = call('DELETE', '/main-extensions/201/devices/nethlink', null, $owned);
    check($status === 200 && $json['message'] === 'no device to remove' && !applied($effects), 'removing a missing device is not an error');
};

$tests['bulk settings are validated for every administrator'] = function () {
    expectError(call('GET', '/main-extensions/bulk-settings'), 400, 'validation_error', ['extensions:required'], 'no extensions');
    expectError(call('GET', '/main-extensions/bulk-settings?extensions=201,x'), 400, 'validation_error', ['extensions:invalid_format'], 'invalid extensions');
    expectError(call('PATCH', '/main-extensions/bulk-settings', ['extensions' => ['201'], 'settings' => ['ring_time' => '500', 'colour' => 'x', 'display_name' => "a\nb", 'ringtime' => '5']]), 400, 'validation_error', ['settings.colour:unknown_field', 'settings.display_name:invalid_format', 'settings.ringtime:unknown_field', 'settings.ring_time:out_of_range'], 'invalid settings');
    $case = ['returns' => ['Core' => ['getAllUsers' => [['extension' => '201']]], 'astman' => ['connected' => true]], 'rows' => [['/./', []]]];
    [$status, $json, $effects] = call('PATCH', '/main-extensions/bulk-settings', ['extensions' => ['201'], 'settings' => ['ring_time' => '25']], $case, USERER);
    check($status === 200 && applied($effects), 'valid settings must be applied: ' . json_encode($json));
    check(in_array(['call', 'astman', 'database_put', ['AMPUSER', '201/ringtimer', '25']], $effects, true), 'the ring time must reach the PBX: ' . json_encode($effects));
    $case['returns']['astman'] = ['connected' => true, 'database_get' => fn($family, $key) => $family === 'CW' ? 'ENABLED' : '20'];
    [$status, $json] = call('GET', '/main-extensions/bulk-settings?extensions=201', null, $case);
    check($status === 200 && is_array($json['data']['settings']) && array_key_exists('ring_time', $json['data']['settings']) && array_key_exists('call_waiting', $json['data']['settings']), 'unexpected settings: ' . json_encode($json));
    check(!array_intersect(['ringtime', 'outboundcid', 'callwaiting', 'noanswerdest'], array_keys($json['data']['settings'])), 'database-style names listed: ' . json_encode($json));
    [$status, $json] = call('GET', '/destinations');
    check($status === 200 && isset($json['data']['destinations']['app-blackhole']), 'unexpected destinations: ' . json_encode($json));
};

$tests['groups and their members'] = function () use ($groups) {
    $listed = ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups]]];
    [$status, $json] = call('GET', '/groups', null, $listed, PHONER);
    check($status === 200 && $json['data']['groups'] === [['id' => 1, 'name' => 'Support', 'source' => 'nethvoice'], ['id' => 3, 'name' => 'Sales', 'source' => 'nethvoice']], 'unexpected groups: ' . json_encode($json));
    [$status, $json] = call('GET', '/groups', null, ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups], ['/FROM `rest_cti_domain_groups` WHERE `state` = \\?/', fn($sql, $params) => $params === ['linked'] ? [['group_id' => '3']] : []]]], PHONER);
    check($status === 200 && array_column($json['data']['groups'], 'source', 'id') === [1 => 'nethvoice', 3 => 'user_domain'], 'the imported group must come from the user domain: ' . json_encode($json));
    expectError(call('POST', '/groups', ['name' => ' '], $listed), 400, 'validation_error', ['name:required'], 'empty name');
    expectError(call('POST', '/groups', ['name' => 'sales'], $listed), 400, 'validation_error', ['name:already_exists'], 'name in use');
    expectError(call('POST', '/groups', ['name' => 'a,b'], $listed), 400, 'validation_error', ['name:invalid_format'], 'comma');
    [$status, $json] = call('POST', '/groups', ['name' => 'Sales'], $listed);
    check($json['message'] === 'validation failed' && $json['data']['details'] === ['message' => 'A group with this name already exists'], 'the library sentence must be kept in the details: ' . json_encode($json));
    [$status, $json, $effects] = call('POST', '/groups', ['name' => ' Night '], ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups], ['/presence_panel/', [['id' => 2]]], ['/SELECT id FROM rest_cti_permissions WHERE name = \?/', [['id' => 40]]], ['/SELECT id FROM rest_cti_groups WHERE name = \?/', fn($sql, $params) => count(Recorder::$log) > 5 ? [['id' => 9]] : []]]]);
    check($status === 201 && $json['data'] === ['id' => 9] && wrote($effects, '/INSERT INTO rest_cti_groups/') && applied($effects), 'the group must be created: ' . json_encode($json));
    expectError(call('GET', '/groups/9/members', null, $listed), 404, 'not_found', null, 'missing group');
    expectError(call('GET', '/groups/x/members', null, $listed), 400, 'bad_request', null, 'invalid group id');
    [$status, $json] = call('GET', '/groups/3/members', null, ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups], ['/WHERE rest_cti_users_groups.group_id = \?/', [['user_id' => '5', 'name' => 'Sales'], ['user_id' => '6', 'name' => 'Sales']]]]]);
    check($status === 200 && $json['data'] === ['user_ids' => [5, 6]], 'unexpected members: ' . json_encode($json));
    [$status, $json, $effects] = call('GET', '/groups/members', null, ['rows' => [['/FROM rest_cti_users_groups JOIN rest_cti_groups/', [['group_id' => '1', 'user_id' => '6'], ['group_id' => '3', 'user_id' => '5'], ['group_id' => '3', 'user_id' => '6'], ['group_id' => '3', 'user_id' => '5']]]]]);
    check($status === 200 && $json['data'] === ['members' => [['group_id' => 1, 'user_ids' => [6]], ['group_id' => 3, 'user_ids' => [5, 6]]]], 'unexpected members of all groups: ' . json_encode($json));
    check(count(array_filter($effects, fn($effect) => in_array($effect[0], ['sql', 'prepare'], true))) === 1, 'the members of all groups in one query');
    [, $json] = call('GET', '/groups/members', null, $listed);
    check($json['data'] === ['members' => []], 'no members is an empty list');
    expectError(call('GET', '/groups/members', null, $listed, PHONER), 403, 'forbidden', null, 'members of all groups need the users section');
    expectError(call('GET', '/groups/members?id=3', null, $listed), 400, 'validation_error', ['id:unknown_field'], 'members of all groups take no filter');
    expectError(call('PUT', '/groups/3/members', ['user_ids' => [5, 'x']], $listed), 400, 'validation_error', ['user_ids:invalid_format'], 'invalid member');
    [$status, $json, $effects] = call('PUT', '/groups/3/members', ['user_ids' => [5, 6, 5]], $listed);
    check($status === 200 && $json['data'] === ['user_ids' => [5, 6]] && wrote($effects, '/DELETE FROM rest_cti_users_groups WHERE group_id = \?/') && applied($effects), 'the members must be replaced: ' . json_encode($json));
    expectError(call('DELETE', '/groups/9', null, ['rows' => [['/SELECT name FROM rest_cti_groups WHERE id = \?/', []]]]), 404, 'not_found', null, 'delete missing group');
    $named = ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups], ['/SELECT `id` FROM `userman_users`/', [['id' => 5]]]]];
    expectError(call('PUT', '/users/alice/groups', ['group_ids' => [1, 9]], $named), 400, 'validation_error', ['group_ids:not_found'], 'unknown group');
    [$status, $json, $effects] = call('PUT', '/users/alice/groups', ['group_ids' => [1, 3]], $named);
    check($status === 200 && wrote($effects, '/DELETE FROM rest_cti_users_groups WHERE user_id = \?/') && applied($effects), 'the groups of the user must be replaced: ' . json_encode($json));
};

$tests['profiles'] = function () {
    expectError(call('POST', '/profiles', ['name' => ' ']), 400, 'validation_error', ['name:invalid'], 'empty profile name');
    expectError(call('POST', '/profiles', ['name' => 'Base'], ['rows' => [['/SELECT COUNT\(\*\) FROM `rest_cti_profiles`/', [['count' => 1]]]]]), 400, 'validation_error', ['name:already_exists'], 'profile name in use');
    expectError(call('POST', '/profiles', ['name' => 'Base', 'colour' => 1]), 400, 'validation_error', ['colour:unknown_field'], 'unknown profile field');
    [$status, $json] = call('POST', '/profiles', ['name' => 'Night'], ['rows' => [['/SELECT COUNT\(\*\) FROM `rest_cti_profiles`/', [['count' => 0]]], ['/LAST_INSERT_ID/', [['id' => 12]]], ['/rest_cti_macro_permissions`$/', [['id' => 1, 'name' => 'settings']]]]], USERER);
    check($status === 201 && $json['data'] === ['id' => 12], 'the profile must be created: ' . json_encode($json));
    expectError(call('PUT', '/profiles/7', ['name' => 'Other']), 404, 'not_found', null, 'missing profile');
    expectError(call('DELETE', '/profiles/99', null, ['rows' => [['/SELECT COUNT\(\*\) FROM `rest_cti_profiles` WHERE `id`/', [['count' => 0]]]]]), 404, 'not_found', null, 'delete missing profile');
    expectError(call('GET', '/profiles/0'), 400, 'bad_request', null, 'invalid profile id');
    $named = ['rows' => [['/SELECT `id` FROM `userman_users`/', [['id' => 5]]], ['/SELECT COUNT\(\*\) FROM `rest_cti_profiles` WHERE `id`/', [['count' => 0]]]]];
    expectError(call('PUT', '/users/alice/profile', ['profile_id' => 4], $named), 400, 'validation_error', ['profile_id:not_found'], 'unknown profile');
    expectError(call('PUT', '/users/alice/profile', ['profile_id' => '4'], $named), 400, 'validation_error', ['profile_id:invalid_format'], 'profile id type');
};

$tests['the user domain is reported without credentials'] = function () {
    [$status, $json] = call('GET', '/user-domain');
    check($status === 200 && array_keys($json['data']) === ['manageable', 'reason'], 'unexpected domain status: ' . json_encode($json));
};

function logged(callable $operation): string {
    $file = tempnam(sys_get_temp_dir(), 'v2log');
    $previous = ini_set('error_log', $file);
    try {
        $operation();
    } finally {
        ini_set('error_log', $previous === false ? '' : $previous);
    }
    $log = (string) file_get_contents($file);
    unlink($file);
    return $log;
}

$tests['unknown routes and methods answer lowercase messages'] = function () {
    [, $json] = call('GET', '/nothing');
    check($json['message'] === 'not found', 'unexpected message: ' . json_encode($json));
    [, $json] = call('DELETE', '/users/sync/status');
    check($json['message'] === 'method not allowed', 'unexpected message: ' . json_encode($json));    foreach ([[404, 'Not found', 'not found'], [405, 'Method not allowed', 'method not allowed'], [500, 'Internal server error', 'internal server error'], [404, 'user not found', 'user not found']] as [$status, $legacy, $expected]) {
        $handler = new class($status, $legacy) implements RequestHandlerInterface {
            public function __construct(private int $status, private string $legacy) {}
            public function handle(Request $request): Response {
                $response = (new \Slim\Psr7\Response())->withStatus($this->status);
                $response->getBody()->write(json_encode(['error' => $this->legacy]));
                return $response;
            }
        };
        $wrapped = (new NethvoiceV2EnvelopeMiddleware(new \Slim\Psr7\Factory\ResponseFactory()))->process((new ServerRequestFactory())->createServerRequest('GET', '/freepbx/rest/v2/nothing'), $handler);
        $json = json_decode((string) $wrapped->getBody(), true);
        check($json['message'] === $expected, "the default answer $legacy must become $expected: " . json_encode($json));
    }
};

$tests['a name in use carries the rejected value'] = function () use ($groups) {
    $listed = ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups]]];
    [, $json] = call('POST', '/groups', ['name' => ' sales '], $listed);
    check($json['data']['errors'] === [['key' => 'name', 'message' => 'already_exists', 'value' => 'sales']], 'unexpected group error: ' . json_encode($json));
    [, $json] = call('POST', '/profiles', ['name' => 'Base'], ['rows' => [['/SELECT COUNT\(\*\) FROM `rest_cti_profiles`/', [['count' => 1]]]]]);
    check($json['data']['errors'] === [['key' => 'name', 'message' => 'already_exists', 'value' => 'Base']], 'unexpected profile error: ' . json_encode($json));
};

$tests['every change is logged with the resource and its outcome'] = function () use ($groups) {
    $listed = ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups], ['/SELECT `id` FROM `userman_users`/', [['id' => 5]]]]];
    $log = logged(function () use ($listed) {
        call('PUT', '/groups/3/members', ['user_ids' => [5, 6]], $listed);
        call('PUT', '/groups/3/members', ['user_ids' => []], $listed);
        call('PUT', '/users/alice/groups', ['group_ids' => [1, 3]], $listed);
        call('PUT', '/users/alice/mobile', ['mobile' => '+39 000 1112223'], $listed);
        call('PUT', '/users/alice/mobile', ['mobile' => ''], $listed);
        call('PATCH', '/users/alice/account', ['display_name' => 'Alice', 'locked' => false]);
        call('PUT', '/users/alice/account/password', ['password' => 'Never-Logged-9']);
    });
    foreach ([
        '[INFO][USERS] members of group 3 set to the users 5,6',
        '[INFO][USERS] members of group 3 set to none',
        '[INFO][USERS] groups of alice set to [1,3]',
        '[INFO][USERS] mobile number of alice saved',
        '[INFO][USERS] mobile number of alice removed',
        '[WARNING][USERS] account alice not updated: domain_not_manageable',
        '[WARNING][USERS] password of alice not changed: domain_not_manageable',
    ] as $line) {
        check(str_contains($log, $line), "missing log line $line in: $log");
    }
    check(!str_contains($log, 'Never-Logged-9') && !str_contains($log, '1112223'), 'passwords and numbers must never be logged: ' . $log);
    check(preg_match('/: (200|204|409)\b/', $log) !== 1, 'no HTTP status code in the log: ' . $log);
};

$tests['the outcome of a CSV import is logged once'] = function () {
    [, $json] = call('POST', '/users/imports', ['file' => 'eA=='], ['env' => ['NETHVOICE_USER_PORTAL_URL' => 'https://users-admin.example.org']]);
    $id = $json['data']['id'];
    file_put_contents($GLOBALS['run'] . '/csvimport.code', json_encode(['id' => $id, 'progress' => 100, 'exitcode' => 0]));
    $log = logged(function () use ($id) {
        call('GET', "/users/imports/$id");
        call('GET', "/users/imports/$id");
    });
    check(substr_count($log, "[INFO][USERS] CSV import $id completed") === 1, 'the completed import must be logged once: ' . $log);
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
check(!$failures, count($failures) . " API v2 users tests failed:\n  " . implode("\n  ", $failures));
printf("PASS: API v2 users section, %d tests\n", count($tests));
