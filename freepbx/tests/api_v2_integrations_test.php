<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the integrations section through the permission and envelope middleware against recording fakes and SQLite: envelopes, validation errors, permissions, secrets and the changes that reach the PBX.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Psr7\UploadedFile;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_integrations', [], true);
$templatesDir = "$run/templates";
$sourcesDir = "$run/sources.d";
$uploadsDir = "$run/uploads/";
foreach ([$templatesDir, $sourcesDir, $uploadsDir] as $directory) {
    mkdir($directory, 0700, true);
}
$patches = [
    "$sandbox/rest/lib/libCTIIntegrations.php" => ["'/var/lib/nethserver/nethcti/templates/customer_card'" => var_export($templatesDir, true)],
    "$sandbox/rest/lib/libPhonebook.php" => ["'/etc/phonebook/sources.d'" => var_export($sourcesDir, true), "'/var/lib/nethvoice/phonebook/uploads/'" => var_export($uploadsDir, true)],
    "$sandbox/rest/api-v2/modules/integrations.php" => [
        "function nethvoiceV2IntegrationsStreamingDb(): \\PDO\n{\n    return FreePBX::Database();" => "function nethvoiceV2IntegrationsStreamingDb(): \\PDO\n{\n    return \$GLOBALS['streamingDb'];",
        "function nethvoiceV2IntegrationsPhonebookDb(): \\PDO\n{\n    return phonebookDatabase();" => "function nethvoiceV2IntegrationsPhonebookDb(): \\PDO\n{\n    return \$GLOBALS['phonebookDb'];",
        "function nethvoiceV2IntegrationsImportsDb(): \\PDO\n{\n    return FreePBX::Database();" => "function nethvoiceV2IntegrationsImportsDb(): \\PDO\n{\n    return \$GLOBALS['importsDb'];",
        "function nethvoiceV2IntegrationsTextToSpeechDb()\n{\n    return textToSpeechDatabase();" => "function nethvoiceV2IntegrationsTextToSpeechDb()\n{\n    return \$GLOBALS['ttsDb'];",
    ],
];
foreach ($patches as $file => $replacements) {
    $source = file_get_contents($file);
    foreach ($replacements as $from => $to) {
        check(substr_count($source, $from) === 1, "cannot patch $from in $file");
        $source = str_replace($from, $to, $source);
    }
    file_put_contents($file, $source);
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
(new ReflectionProperty(NethCTI::class, 'db'))->setValue(null, new FakeDatabase());

const SUPERADMIN = ['permissions' => ['superadmin']];
const INTEGRATOR = ['permissions' => ['integrations']];
const USERER = ['permissions' => ['users']];
const READ_INTEGRATOR = ['permissions' => ['integrations'], 'read_only' => ['integrations']];

function sqlite(array $statements): PDO {
    $db = new PDO('sqlite::memory:');
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    foreach ($statements as $statement) {
        $db->exec($statement);
    }
    return $db;
}

function call(string $method, string $path, $body = null, array $case = [], array $caller = SUPERADMIN, array $files = []): array {
    $GLOBALS['caller'] = $caller;
    Recorder::reset($case);
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/v2' . $path);
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', 'application/json')
            ->withBody((new StreamFactory())->createStream(is_string($body) ? $body : json_encode($body)));
    }
    if ($files) {
        $request = $request->withUploadedFiles($files);
    }
    $response = $GLOBALS['app']->handle($request);
    $json = json_decode((string) $response->getBody(), true);
    check(is_array($json) && array_keys($json) === ['code', 'message', 'data'] && $json['code'] === $response->getStatusCode(), "$method $path: not an envelope: " . $response->getBody());
    return [$response->getStatusCode(), $json, Recorder::$log, $response];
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

function executed(array $effects, string $pattern): array {
    foreach ($effects as $effect) {
        if ($effect[0] === 'execute' && preg_match($pattern, (string) $effect[1]) === 1) {
            return $effect[2];
        }
    }
    return [];
}

function applied(array $effects): bool {
    foreach ($effects as $effect) {
        if ($effect[0] === 'system' && str_contains($effect[1], 'retrieveHelper.sh')) {
            return true;
        }
    }
    return false;
}

$connections = [
    ['id' => '1', 'host' => 'localhost', 'port' => '3306', 'type' => 'mysql', 'user' => 'pbx', 'pass' => 'Builtin-Pass', 'name' => 'asteriskcdrdb', 'creation' => '2026-01-01 10:00:00'],
    ['id' => '3', 'host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'pass' => 'Crm-Pass', 'name' => 'crm', 'creation' => '2026-02-01 10:00:00'],
];
$connectionRows = fn(int $duplicates = 0) => [
    ['/SELECT \* FROM user_dbconn WHERE id = \?/', fn($sql, $params) => array_values(array_filter($connections, fn($row) => $row['id'] === (string) $params[0]))],
    ['/SELECT \* FROM user_dbconn$/', $connections],
    ['/SELECT COUNT\(\*\) FROM user_dbconn/', [['count' => $duplicates]]],
];
$cardRows = fn(array $extra = []) => array_merge($extra, [
    ['/SELECT name, permission_id FROM customer_card WHERE id = \?/', fn($sql, $params) => (int) $params[0] === 5 ? [['name' => 'Orders', 'permission_id' => '40']] : []],
    ['/SELECT COUNT\(\*\) FROM customer_card/', [['count' => 0]]],
    ['/SELECT \* FROM customer_card/', [['id' => '5', 'name' => 'Orders', 'creation' => '2026-04-01', 'query' => 'SELECT 1', 'template' => 'orders_custom', 'dbconn_id' => '3', 'permission_id' => '40']]],
    ['/SELECT pp.profile_id/', [['profile_id' => '1'], ['profile_id' => '3']]],
    ['/SELECT id FROM rest_cti_profiles/', [['id' => 1], ['id' => 3]]],
    ['/SELECT \* FROM user_dbconn WHERE id = \?/', fn($sql, $params) => (int) $params[0] === 3 ? [$GLOBALS['connections'][1]] : []],
    ['/SELECT COUNT\(\*\) FROM rest_cti_permissions/', [['count' => 0]]],
    ['/SELECT id FROM rest_cti_permissions/', [['id' => 42]]],
]);
file_put_contents("$templatesDir/identity.ejs", "<!-- color: blue -->\n<p></p>\n");
file_put_contents("$templatesDir/orders_custom.ejs", "<p>orders</p>\n");
$tests = [];

$tests['database connections never return passwords and refuse invalid fields'] = function () use ($connectionRows) {
    [$status, $json] = call('GET', '/db-connections', null, ['rows' => $connectionRows()]);
    check($status === 200 && $json['data']['db_connections'][1] === ['id' => 3, 'name' => 'crm', 'type' => 'mysql', 'host' => '192.0.2.10', 'port' => '3306', 'username' => 'crm', 'has_password' => true, 'builtin' => false, 'pbx_server' => false], 'unexpected connection: ' . json_encode($json));
    check($json['data']['db_connections'][0]['builtin'] === true && $json['data']['db_connections'][0]['pbx_server'] === true, 'the built-in connection is not marked');
    check(!str_contains(json_encode($json), 'Pass'), 'a password was returned');
    check(call('GET', '/db-connections/types')[1]['data']['types'][0] === ['id' => 'mysql', 'label' => 'MySQL'], 'types are not a list of id and label');
    $invalid = call('POST', '/db-connections', ['name' => '', 'type' => 'oracle', 'host' => 'db', 'port' => '70000', 'username' => 'crm'], ['rows' => $connectionRows()]);
    expectError($invalid, 400, 'validation_error', ['name:required', 'type:invalid_format', 'port:out_of_range', 'password:required'], 'invalid connection');
    expectError(call('POST', '/db-connections', ['name' => 'crm', 'type' => 'mysql', 'host' => '192.0.2.10', 'port' => '3306', 'user' => 'crm', 'pass' => 'x']), 400, 'validation_error', ['user:unknown_field', 'pass:unknown_field'], 'database-style names');
    check(!wrote($invalid[2], '/INSERT/'), 'an invalid connection was stored');
    expectError(call('POST', '/db-connections', ['name' => 'crm', 'type' => 'mysql', 'host' => '192.0.2.10', 'port' => '3306', 'username' => 'crm', 'password' => 'x', 'extra' => 1]), 400, 'validation_error', ['extra:unknown_field'], 'unknown field');
};

$tests['database connections are created, changed and deleted with the PBX database reserved to the superadmin'] = function () use ($connectionRows) {
    $body = ['name' => 'leads', 'type' => 'postgres', 'host' => '192.0.2.12', 'port' => 5432, 'username' => 'crm', 'password' => 'New-Pass'];
    [$status, $json, $effects] = call('POST', '/db-connections', $body, ['rows' => $connectionRows()], INTEGRATOR);
    check($status === 201 && $json['data'] === ['id' => 1], 'unexpected creation: ' . json_encode($json));
    check(executed($effects, '/INSERT INTO user_dbconn/') === ['192.0.2.12', '5432', 'postgres', 'crm', 'New-Pass', 'leads'] && applied($effects), 'the connection was not stored and applied');
    $local = call('POST', '/db-connections', ['host' => '127.0.0.1'] + $body, ['rows' => $connectionRows()], INTEGRATOR);
    expectError($local, 403, 'forbidden', ['host:forbidden'], 'PBX database');
    check(!wrote($local[2], '/INSERT/'), 'a connection to the PBX was stored');
    check(call('POST', '/db-connections', ['host' => '127.0.0.1'] + $body, ['rows' => $connectionRows()])[0] === 201, 'the superadmin cannot use the PBX database');
    $duplicate = call('POST', '/db-connections', $body, ['rows' => $connectionRows(1)]);
    expectError($duplicate, 400, 'validation_error', ['name:already_exists'], 'duplicate');
    check($duplicate[1]['data']['errors'][0]['value'] === $body['name'], 'the duplicate must carry the rejected name: ' . json_encode($duplicate[1]));
    check($duplicate[1]['message'] === 'validation failed' && $duplicate[1]['data']['details'] === ['message' => CTI_DBCONN_DUPLICATE], 'the duplicate must keep the library sentence in the details: ' . json_encode($duplicate[1]));
    expectError(call('PATCH', '/db-connections/9', ['name' => 'x'], ['rows' => $connectionRows()]), 404, 'not_found', null, 'missing connection');
    expectError(call('PATCH', '/db-connections/x', ['name' => 'x']), 400, 'bad_request', null, 'invalid id');
    [$status, , $effects] = call('PATCH', '/db-connections/3', ['name' => 'crm2'], ['rows' => $connectionRows()], INTEGRATOR);
    check($status === 200 && executed($effects, '/UPDATE user_dbconn/') === ['crm2', 'Crm-Pass', 3], 'the stored password was not kept: ' . json_encode(executed($effects, '/UPDATE user_dbconn/')));
    expectError(call('PATCH', '/db-connections/3', ['host' => '192.0.2.20'], ['rows' => $connectionRows()], INTEGRATOR), 400, 'validation_error', ['password:required'], 'moved without a password');
    expectError(call('PATCH', '/db-connections/1', ['name' => 'cdr'], ['rows' => $connectionRows()], INTEGRATOR), 403, 'forbidden', ['host:forbidden'], 'built-in changed');
    expectError(call('DELETE', '/db-connections/1', null, ['rows' => $connectionRows()], INTEGRATOR), 403, 'forbidden', ['host:forbidden'], 'built-in deleted');
    [$status, , $effects] = call('DELETE', '/db-connections/3', null, ['rows' => $connectionRows()], INTEGRATOR);
    check($status === 200 && executed($effects, '/DELETE FROM user_dbconn/') === [3], 'the connection was not deleted');
    expectError(call('DELETE', '/db-connections/3', null, ['rows' => $connectionRows()], READ_INTEGRATOR), 403, 'forbidden', null, 'read-only delete');
    expectError(call('POST', '/db-connections/test', ['id' => 3, 'name' => 'crm', 'type' => 'mysql', 'host' => '192.0.2.10', 'port' => '3306', 'username' => 'crm'], ['rows' => $connectionRows()]), 502, 'bad_gateway', null, 'CTI server down');
    expectError(call('POST', '/db-connections/test', ['id' => 3, 'name' => 'crm', 'type' => 'mysql', 'host' => '192.0.2.20', 'port' => '3306', 'username' => 'crm'], ['rows' => $connectionRows()]), 400, 'validation_error', ['password:required'], 'test moved without a password');
    expectError(call('POST', '/db-connections/test', ['id' => 9, 'name' => 'crm', 'type' => 'mysql', 'host' => '192.0.2.20', 'port' => '3306'], ['rows' => $connectionRows()]), 404, 'not_found', null, 'test of a missing connection');
    expectError(call('POST', '/db-connections/test', ['name' => 'cdr', 'type' => 'mysql', 'host' => 'localhost', 'port' => '3306', 'username' => 'pbx', 'password' => 'x'], ['rows' => $connectionRows()], INTEGRATOR), 403, 'forbidden', ['host:forbidden'], 'test of the PBX database');
};

$tests['customer cards are typed, validated before any change and keep the card permission'] = function () use ($cardRows) {
    [$status, $json] = call('GET', '/customer-cards', null, ['rows' => $cardRows()]);
    check($status === 200 && $json['data']['customer_cards'] === [['id' => 5, 'name' => 'Orders', 'query' => base64_encode('SELECT 1'), 'template' => 'orders_custom', 'dbconn_id' => 3, 'profiles' => [1, 3]]], 'unexpected cards: ' . json_encode($json));
    $invalid = call('POST', '/customer-cards', ['name' => 'Leads', 'query' => 'not base64!', 'template' => 'missing', 'dbconn_id' => 9, 'profiles' => [1, 7]], ['rows' => $cardRows()]);
    expectError($invalid, 400, 'validation_error', ['query:invalid_format', 'template:not_found', 'dbconn_id:not_found', 'profiles:not_found'], 'invalid card');
    check(!wrote($invalid[2], '/INSERT/'), 'an invalid card changed the database');
    $card = ['name' => 'Leads', 'query' => base64_encode('SELECT 2'), 'template' => 'identity', 'dbconn_id' => 3, 'profiles' => [3, 1]];
    [$status, $json, $effects] = call('POST', '/customer-cards', $card, ['rows' => $cardRows()], INTEGRATOR);
    check($status === 201 && is_int($json['data']['id']), 'unexpected creation: ' . json_encode($json));
    check(executed($effects, '/INSERT INTO customer_card/') === ['Leads', 'SELECT 2', 'identity', 3, 42] && applied($effects), 'the card was not stored: ' . json_encode($effects));
    check(executed($effects, '/INSERT INTO rest_cti_permissions/') === ['cc_leads', 'Leads', 'Enable the customer card for this profile'], 'the card permission was not created');
    expectError(call('POST', '/customer-cards', $card, ['rows' => $cardRows([['/SELECT COUNT\(\*\) FROM customer_card/', [['count' => 1]]]])]), 400, 'validation_error', ['name:already_exists'], 'name in use');
    [$status, , $effects] = call('PATCH', '/customer-cards/5', ['profiles' => [3]], ['rows' => $cardRows()]);
    check($status === 200 && executed($effects, '/UPDATE customer_card SET/') === ['Orders', 5], 'a profiles change does not keep a valid update: ' . json_encode($effects));
    check(executed($effects, '/INSERT INTO rest_cti_profiles_permissions/') === [3, '40'], 'the profiles were not changed');
    [$status, , $effects] = call('PATCH', '/customer-cards/5', ['name' => 'Orders 2026'], ['rows' => $cardRows()]);
    check($status === 200 && executed($effects, '/UPDATE rest_cti_permissions SET displayname/') === ['Orders 2026', '40'], 'the permission did not follow the new name');
    expectError(call('PATCH', '/customer-cards/9', ['name' => 'x'], ['rows' => $cardRows()]), 404, 'not_found', null, 'missing card');
    expectError(call('DELETE', '/customer-cards/9', null, ['rows' => $cardRows()]), 404, 'not_found', null, 'missing card deleted');
    [$status, , $effects] = call('DELETE', '/customer-cards/5', null, ['rows' => $cardRows()]);
    check($status === 200 && executed($effects, '/DELETE FROM customer_card/') === [5] && executed($effects, '/DELETE FROM rest_cti_permissions/') === ['40'], 'the card was not deleted');
    expectError(call('POST', '/customer-cards/preview', ['dbconn_id' => 3, 'template' => 'identity', 'query' => base64_encode('SELECT 1')], ['rows' => $cardRows()]), 503, 'service_unavailable', null, 'preview without the CTI server');
    expectError(call('POST', '/customer-cards/preview', ['dbconn_id' => 'x', 'template' => 'nope', 'query' => ''], ['rows' => $cardRows()]), 400, 'validation_error', ['dbconn_id:invalid_format', 'template:not_found', 'query:required'], 'invalid preview');
    expectError(call('GET', '/customer-cards', null, [], USERER), 403, 'forbidden', null, 'another section');
};

$tests['card templates are written only by the superadmin and only as custom templates'] = function () use ($templatesDir) {
    [$status, $json] = call('GET', '/customer-card-templates', null, [], INTEGRATOR);
    check($status === 200 && array_column($json['data']['templates'], 'id') === ['identity', 'orders_custom'] && $json['data']['templates'][0]['color'] === 'blue', 'unexpected templates: ' . json_encode($json));
    expectError(call('POST', '/customer-card-templates', ['name' => 'sales', 'html' => base64_encode('<p></p>')], [], INTEGRATOR), 403, 'forbidden', null, 'limited administrator');
    expectError(call('POST', '/customer-card-templates', ['name' => 'Sales!', 'html' => '']), 400, 'validation_error', ['name:invalid_format'], 'invalid name');
    [$status, $json, $effects] = call('POST', '/customer-card-templates', ['name' => 'sales', 'html' => base64_encode('<p>sales</p>')]);
    check($status === 201 && $json['data'] === ['id' => 'sales_custom'] && file_get_contents("$templatesDir/sales_custom.ejs") === '<p>sales</p>' && applied($effects), 'the template was not written');
    expectError(call('POST', '/customer-card-templates', ['name' => 'identity', 'html' => base64_encode('<p></p>')]), 400, 'validation_error', ['name:already_exists'], 'built-in name');
    check(call('PUT', '/customer-card-templates/sales_custom', ['html' => base64_encode('<p>2</p>')])[0] === 200 && file_get_contents("$templatesDir/sales_custom.ejs") === '<p>2</p>', 'the template was not replaced');
    check(call('PUT', '/customer-card-templates/identity', ['html' => base64_encode("<!-- color: red -->\n<p></p>")])[0] === 200 && str_contains(file_get_contents("$templatesDir/identity.ejs"), 'color: red'), 'the color of a built-in template was not changed');
    expectError(call('PUT', '/customer-card-templates/missing_custom', ['html' => base64_encode('<p></p>')]), 404, 'not_found', null, 'missing template');
    expectError(call('DELETE', '/customer-card-templates/sales_custom', null, ['rows' => [['/SELECT COUNT/', [['count' => 2]]]]]), 409, 'template_in_use', null, 'template in use');
    expectError(call('DELETE', '/customer-card-templates/identity'), 409, 'built_in_template', null, 'built-in deleted');
    check(call('DELETE', '/customer-card-templates/sales_custom', null, ['rows' => [['/SELECT COUNT/', [['count' => 0]]]]])[0] === 200 && !file_exists("$templatesDir/sales_custom.ejs"), 'the template was not deleted');
    expectError(call('DELETE', '/customer-card-templates/sales_custom'), 404, 'not_found', null, 'missing template deleted');
    expectError(call('DELETE', '/customer-card-templates/Bad.Name'), 400, 'bad_request', null, 'invalid template name');
    expectError(call('POST', '/customer-card-templates/preview', ['html' => base64_encode('<p></p>'), 'results' => [[1]]]), 400, 'validation_error', ['results:invalid_format'], 'invalid sample results');
    expectError(call('POST', '/customer-card-templates/preview', ['html' => base64_encode('<p></p>'), 'results' => [['name' => 'Anna']]]), 503, 'service_unavailable', null, 'template preview without the CTI server');
};

$tests['parameterized URLs are one per profile'] = function () {
    $rows = [
        ['/SELECT id, profile_id, url, only_queues, name FROM rest_cti_profiles_paramurl/', [['id' => '4', 'profile_id' => '1', 'url' => 'https://crm.example.org/?n=$CALLER_NUMBER', 'only_queues' => '1', 'name' => 'CRM']]],
        ['/SELECT id FROM rest_cti_profiles/', [['id' => 1], ['id' => 3]]],
    ];
    [$status, $json] = call('GET', '/parameterized-urls', null, ['rows' => $rows], INTEGRATOR);
    check($status === 200 && $json['data']['parameterized_urls'] === [['id' => 4, 'profile_id' => 1, 'url' => 'https://crm.example.org/?n=$CALLER_NUMBER', 'only_queues' => true, 'name' => 'CRM']], 'unexpected list: ' . json_encode($json));
    expectError(call('POST', '/parameterized-urls', ['name' => '', 'url' => 'ftp://x', 'profile_id' => 7, 'only_queues' => 'yes'], ['rows' => $rows]), 400, 'validation_error', ['name:required', 'url:invalid_format', 'profile_id:not_found', 'only_queues:invalid_format'], 'invalid URL');
    expectError(call('POST', '/parameterized-urls', ['name' => 'ERP', 'url' => 'https://erp.example.org', 'profile_id' => 1], ['rows' => $rows]), 400, 'validation_error', ['profile_id:already_exists'], 'profile with a URL');
    expectError(call('POST', '/parameterized-urls', ['name' => 'crm ', 'url' => 'https://erp.example.org', 'profile_id' => 3], ['rows' => $rows]), 400, 'validation_error', ['name:already_exists'], 'name in use');
    [$status, $json, $effects] = call('POST', '/parameterized-urls', ['name' => 'ERP', 'url' => 'https://erp.example.org/?c=$CALLED', 'profile_id' => 3, 'only_queues' => false], ['rows' => $rows]);
    check($status === 201 && executed($effects, '/INSERT INTO rest_cti_profiles_paramurl/') === [3, 'https://erp.example.org/?c=$CALLED', 0, 'ERP'] && applied($effects), 'the URL was not stored');
    [$status, , $effects] = call('PUT', '/parameterized-urls/4', ['name' => 'CRM', 'url' => 'https://crm.example.org/', 'profile_id' => 1, 'only_queues' => false], ['rows' => $rows]);
    check($status === 200 && executed($effects, '/UPDATE rest_cti_profiles_paramurl/') === [1, 'https://crm.example.org/', 0, 'CRM', 4], 'the URL was not replaced');
    expectError(call('PUT', '/parameterized-urls/5', ['name' => 'x', 'url' => 'https://x.example.org', 'profile_id' => 3], ['rows' => $rows]), 404, 'not_found', null, 'missing URL');
    [$status, , $effects] = call('DELETE', '/parameterized-urls/4', null, ['rows' => $rows]);
    check($status === 200 && executed($effects, '/DELETE FROM rest_cti_profiles_paramurl/') === [4], 'the URL was not deleted');
};

$tests['video sources keep their secrets and refuse invalid sources'] = function () {
    $GLOBALS['streamingDb'] = sqlite([
        "CREATE TABLE rest_cti_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '' UNIQUE, displayname TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '')",
        'CREATE TABLE rest_cti_profiles_permissions (profile_id INTEGER NOT NULL, permission_id INTEGER NOT NULL)',
        "CREATE TABLE rest_cti_streaming (descr TEXT PRIMARY KEY, type TEXT, url TEXT, user TEXT, secret TEXT, `frame-rate` INTEGER, exten INTEGER, open TEXT, guard_addresses INTEGER NOT NULL DEFAULT 0, tls_skip_verify INTEGER NOT NULL DEFAULT 0, tls_fingerprint TEXT, door_phone TEXT)",
        'CREATE TABLE rest_cti_streaming_gates (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, position INTEGER, name TEXT, type TEXT, code TEXT, url TEXT, method TEXT, username TEXT, password TEXT, tls_fingerprint TEXT)',
        "INSERT INTO rest_cti_permissions (id, name, displayname) VALUES (4003, 'vs_gate', 'Gate')",
        'INSERT INTO rest_cti_profiles_permissions VALUES (3, 4003)',
        "ATTACH DATABASE ':memory:' AS information_schema",
        'CREATE TABLE information_schema.TABLES (TABLE_SCHEMA TEXT, TABLE_NAME TEXT)',
        "INSERT INTO information_schema.TABLES VALUES ('main', 'rest_cti_streaming_gates')",
        "INSERT INTO rest_cti_streaming (descr, type, url, user, secret, `frame-rate`, exten, open) VALUES ('Gate', 'image', 'http://192.0.2.20/gate.jpg', 'cam', 'Cam-Secret', 1000, 201, '')",
    ]);
    $GLOBALS['streamingDb']->sqliteCreateFunction('DATABASE', fn() => 'main', 0);
    $profiles = ['rows' => [['/SELECT id FROM rest_cti_profiles/', [['id' => 1], ['id' => 3]]]]];
    [$status, $json] = call('GET', '/video-sources', null, [], INTEGRATOR);
    $source = $json['data']['video_sources'][0] ?? [];
    check($status === 200 && $source['name'] === 'Gate' && $source['username'] === 'cam' && $source['has_password'] === true && $source['profiles'] === [3] && $source['pbx_server'] === false && $source['extension'] === '201', 'unexpected source: ' . json_encode($json));
    check(!array_intersect(['descr', 'user', 'has_secret', 'exten'], array_keys($source)), 'database-style names listed: ' . json_encode($source));
    check(!array_key_exists('frame-rate', $source) && !array_key_exists('open', $source) && !str_contains(json_encode($json), 'Cam-Secret'), 'legacy fields or secrets listed');
    expectError(call('POST', '/video-sources', ['name' => '', 'url' => 5, 'tls_skip_verify' => 'no', 'profiles' => [9]], $profiles), 400, 'validation_error', ['name:required', 'url:invalid_format', 'tls_skip_verify:invalid_format', 'profiles:not_found'], 'invalid source');
    expectError(call('POST', '/video-sources', ['name' => 'Cam', 'url' => 'http://127.0.0.1/a.jpg'], $profiles), 400, 'validation_error', ['url:invalid_format'], 'loopback device');
    $taken = call('POST', '/video-sources', ['name' => 'Gate', 'url' => 'http://192.0.2.21/a.jpg'], $profiles);
    expectError($taken, 400, 'validation_error', ['name:already_exists'], 'name in use');
    check($taken[1]['data']['errors'][0]['value'] === 'Gate', 'the name in use must be in the error: ' . json_encode($taken[1]));
    expectError(call('POST', '/video-sources', ['descr' => 'Cam', 'url' => 'http://192.0.2.21/a.jpg', 'user' => 'x', 'secret' => 'y', 'exten' => '201'], $profiles), 400, 'validation_error', ['descr:unknown_field', 'user:unknown_field', 'secret:unknown_field', 'exten:unknown_field'], 'database-style names');
    [$status, , $effects] = call('PUT', '/video-sources/Gate', ['name' => 'Front gate', 'url' => 'http://192.0.2.20/gate.jpg', 'username' => 'cam', 'extension' => '201', 'profiles' => [1]], $profiles, INTEGRATOR);
    check($status === 200 && applied($effects), 'the source was not replaced');
    $row = $GLOBALS['streamingDb']->query('SELECT descr, secret FROM rest_cti_streaming')->fetch(PDO::FETCH_ASSOC);
    check($row === ['descr' => 'Front gate', 'secret' => 'Cam-Secret'], 'the stored password was not kept: ' . json_encode($row));
    expectError(call('PUT', '/video-sources/Missing', ['name' => 'Missing', 'url' => 'http://192.0.2.20/a.jpg'], $profiles), 404, 'not_found', null, 'missing source');
    expectError(call('POST', '/video-sources/test', ['username' => 'x']), 400, 'validation_error', ['url:required'], 'test without URL');
    expectError(call('POST', '/video-sources/test', ['url' => 'ftp://192.0.2.20/a']), 400, 'validation_error', ['url:invalid_format'], 'test with an invalid URL');
    [$status, $json] = call('POST', '/video-sources/test', ['url' => 'http://127.0.0.1/a.jpg']);
    check($status === 200 && $json['data']['check']['success'] === false && $json['data']['check']['reason'] === 'address_not_allowed', 'a loopback device was contacted: ' . json_encode($json));
    expectError(call('POST', '/video-sources/test', ['url' => 'http://192.0.2.20/a.jpg', 'preview' => 'no']), 400, 'validation_error', ['preview:invalid_format'], 'preview not a boolean');
    [$status, $json] = call('POST', '/video-sources/test', ['url' => 'http://127.0.0.1/a.jpg', 'preview' => false]);
    check($status === 200 && $json['data']['check']['image'] === null, 'a check without preview must not return an image: ' . json_encode($json));
    expectError(call('POST', '/video-sources/reachability', ['url' => 'rtsp://192.0.2.20/x', 'door_phone' => 'nope']), 400, 'validation_error', ['door_phone:invalid_format'], 'invalid door phone');
    $limits = sys_get_temp_dir() . '/nethvoice-streaming-reachability.json';
    $previous = is_file($limits) ? file_get_contents($limits) : null;
    file_put_contents($limits, json_encode(array_fill(0, STREAMING_REACHABILITY_LIMIT, time())));
    $limited = call('POST', '/video-sources/reachability', ['url' => 'rtsp://192.0.2.20/x']);
    $previous === null ? unlink($limits) : file_put_contents($limits, $previous);
    expectError($limited, 429, 'too_many_requests', null, 'reachability over the limit');
    check($limited[3]->getHeaderLine('Retry-After') === (string) STREAMING_REACHABILITY_WINDOW, 'a limited check must say when to retry: ' . json_encode($limited[3]->getHeaders()));
    $GLOBALS['config'] = ['streaming_gateway' => ['MEDIAMTX_PUBLIC_IP' => '198.51.100.7']];
    [$status, $json] = call('GET', '/video-sources/gateway');
    check($status === 200 && $json['data']['gateway']['public_ip'] === '198.51.100.7' && $json['data']['gateway']['path_prefix'] === '/streaming-gw/', 'unexpected gateway: ' . json_encode($json));
    expectError(call('POST', '/video-sources/door-phones/zz/credentials'), 400, 'bad_request', null, 'invalid MAC');
};

$tests['phonebook sources hide passwords and URL secrets, guard limited administrators and remove their contacts'] = function () use ($sourcesDir, $uploadsDir) {
    $GLOBALS['phonebookDb'] = sqlite([
        'CREATE TABLE phonebook (id INTEGER PRIMARY KEY, sid_imported TEXT)',
        'CREATE TABLE sync_status (sid TEXT PRIMARY KEY, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, imported INTEGER, message TEXT)',
        "INSERT INTO phonebook (sid_imported) VALUES ('custom_1'), ('custom_1'), ('other')",
        "INSERT INTO sync_status VALUES ('custom_1', 'ok', '2026-11-30 10:00:00', '2026-11-30 10:00:05', 2, NULL)",
    ]);
    $groups = ['rows' => [['/SELECT id, name FROM `rest_cti_groups`/', [['id' => 1, 'name' => 'Support'], ['id' => 3, 'name' => 'Sales']]]]];
    $erp = ['name' => 'ERP', 'db_type' => 'infinity', 'url' => 'https://qa:Url-Pass@erp.example.invalid/api?token=Qa-Token', 'username' => 'qa', 'password' => 'Erp-Pass', 'access' => 'group:Sales', 'interval' => 60, 'enabled' => true];
    [$status, $json] = call('POST', '/phonebook-sources', $erp, $groups);
    check($status === 201 && $json['data'] === ['id' => 'custom_1'], 'unexpected creation: ' . json_encode($json));
    $stored = json_decode(file_get_contents("$sourcesDir/custom_1.json"), true)['custom_1'];
    check($stored['password'] === 'Erp-Pass' && $stored['access'] === 'group:Sales' && $stored['interval'] === 60, 'unexpected stored source: ' . json_encode($stored));
    [$status, $json] = call('GET', '/phonebook-sources', null, [], INTEGRATOR);
    $listed = $json['data']['phonebook_sources'][0];
    check($status === 200 && $listed['id'] === 'custom_1' && $listed['name'] === 'ERP' && $listed['db_type'] === 'infinity' && $listed['username'] === 'qa' && !array_intersect(['type', 'dbtype', 'dbname', 'user'], array_keys($listed)) && $listed['has_password'] === true && $listed['url'] === 'https://***@erp.example.invalid/api?token=***' && $listed['enabled'] === true, 'unexpected source: ' . json_encode($listed));
    check(!str_contains(json_encode($json), 'Erp-Pass') && !str_contains(json_encode($json), 'Qa-Token'), 'a secret was listed');
    [$status] = call('PUT', '/phonebook-sources/custom_1', ['url' => $listed['url'], 'password' => ''] + $erp, $groups);
    $stored = json_decode(file_get_contents("$sourcesDir/custom_1.json"), true)['custom_1'];
    check($status === 200 && $stored['url'] === $erp['url'] && $stored['password'] === 'Erp-Pass', 'the masked URL or the password were not kept: ' . json_encode($stored));
    expectError(call('PUT', '/phonebook-sources/custom_1', ['url' => 'https://other.example.invalid', 'password' => ''] + $erp, $groups), 400, 'validation_error', ['password:required'], 'moved without a password');
    expectError(call('POST', '/phonebook-sources', ['access' => 'group:Gone'] + $erp, $groups), 400, 'validation_error', ['access:not_found'], 'missing sharing group');
    expectError(call('POST', '/phonebook-sources', ['name' => '', 'db_type' => 'mysql', 'host' => '192.0.2.10', 'interval' => 0], $groups), 400, 'validation_error', ['port:required', 'username:required', 'password:required', 'db_name:required', 'query:required'], 'database source without fields');
    expectError(call('POST', '/phonebook-sources', ['type' => 'x', 'dbtype' => 'mysql', 'dbname' => 'x', 'user' => 'x'], $groups), 400, 'validation_error', ['type:unknown_field', 'dbtype:unknown_field', 'dbname:unknown_field', 'user:unknown_field'], 'database-style names');
    $local = ['name' => 'PBX', 'db_type' => 'mysql', 'host' => '127.0.0.1', 'port' => '3306', 'username' => 'root', 'password' => 'x', 'db_name' => 'asterisk', 'query' => 'SELECT 1', 'mapping' => ['name' => 'name']];
    expectError(call('POST', '/phonebook-sources', $local, $groups, INTEGRATOR), 403, 'forbidden', ['host:forbidden'], 'PBX database');
    expectError(call('POST', '/phonebook-sources', ['mapping' => ['name' => 'password']] + $local, $groups), 400, 'validation_error', ['mapping:invalid_format'], 'invalid mapping');
    [$status, $json] = call('POST', '/phonebook-sources', ['host' => '192.0.2.10'] + $local, $groups);
    $stored = json_decode(file_get_contents("$sourcesDir/{$json['data']['id']}.json"), true)[$json['data']['id']];
    check($status === 201 && $stored['type'] === 'PBX' && $stored['dbtype'] === 'mysql' && $stored['user'] === 'root' && $stored['dbname'] === 'asterisk' && !isset($stored['username']), 'the database source was not stored with the library names: ' . json_encode($stored));
    unlink("$sourcesDir/{$json['data']['id']}.json");
    check(count(glob("$sourcesDir/*.json")) === 1, 'an invalid source was written');
    expectError(call('POST', '/phonebook-sources/custom_1/sync', null, ['processes' => ['/phonebook-import/' => 1]]), 502, 'sync_failed', null, 'failed synchronization');
    [$status, , $effects] = call('POST', '/phonebook-sources/custom_1/sync');
    check($status === 200 && str_contains($effects[0][1], "--force '/etc/phonebook/sources.d/custom_1.json'"), 'the source was not synchronized: ' . json_encode($effects));
    expectError(call('POST', '/phonebook-sources/custom_9/sync'), 404, 'not_found', null, 'missing source synchronized');
    [$status, $json] = call('GET', '/phonebook-sources/sync/status');
    check($status === 200 && $json['data']['statuses'][0]['id'] === 'custom_1' && $json['data']['statuses'][0]['imported'] === 2, 'unexpected statuses: ' . json_encode($json));
    [$status, $json, $effects] = call('POST', '/phonebook-sources/test', ['id' => 'custom_1', 'url' => $listed['url'], 'with_total' => true] + array_diff_key($erp, ['password' => 1]), ['processes' => ['/phonebook-import/' => 2]]);
    check($status === 200 && $json['data']['result']['success'] === false && str_contains($effects[0][1], '--with-total'), 'unexpected test: ' . json_encode($json));
    expectError(call('POST', '/phonebook-sources/test', ['id' => 'custom_9', 'db_type' => 'csv', 'url' => 'https://x.example.invalid/a.csv']), 404, 'not_found', null, 'test of a missing source');
    check(call('DELETE', '/phonebook-sources/custom_1')[0] === 200, 'the source was not deleted');
    check(!file_exists("$sourcesDir/custom_1.json") && $GLOBALS['phonebookDb']->query("SELECT COUNT(*) FROM phonebook WHERE sid_imported = 'custom_1'")->fetchColumn() == 0 && $GLOBALS['phonebookDb']->query('SELECT COUNT(*) FROM phonebook')->fetchColumn() == 1, 'the source or its contacts were not removed');
    expectError(call('DELETE', '/phonebook-sources/custom_1'), 404, 'not_found', null, 'missing source deleted');
    expectError(call('DELETE', '/phonebook-sources/bad.id'), 400, 'bad_request', null, 'invalid id');
};

$tests['phonebook files, fields and one-shot imports'] = function () use ($uploadsDir, $sourcesDir) {
    [$status, $json] = call('GET', '/phonebook-fields');
    check($status === 200 && in_array('workphone', $json['data']['fields'], true) && $json['data']['fields'] === array_values(array_unique($json['data']['fields'])), 'unexpected fields');
    $tmp = tempnam(sys_get_temp_dir(), 'upload');
    file_put_contents($tmp, "name,phone\nAnna,0000000001\n");
    [$status, $json] = call('POST', '/phonebook-uploads', null, [], INTEGRATOR, ['file' => new UploadedFile($tmp, 'contacts.csv', 'text/csv', filesize($tmp), UPLOAD_ERR_OK)]);
    check($status === 201 && is_file($uploadsDir . $json['data']['name']) && $json['data']['uri'] === 'file://' . $uploadsDir . $json['data']['name'], 'the file was not stored: ' . json_encode($json));
    $name = $json['data']['name'];
    expectError(call('POST', '/phonebook-uploads', null, [], INTEGRATOR), 400, 'validation_error', ['file:required'], 'upload without file');
    $users = ['returns' => ['Userman' => ['getUserByUsername' => fn($username) => $username === 'alice' ? ['default_extension' => '201'] : null]], 'rows' => [['/SELECT id, name FROM `rest_cti_groups`/', [['id' => 3, 'name' => 'Sales']]]]];
    expectError(call('POST', '/phonebook-imports', ['owner' => 'nobody', 'mapping' => [], 'url' => 'file:///etc/passwd'], $users), 400, 'validation_error', ['owner:not_found', 'mapping:required', 'url:not_found'], 'invalid import');
    expectError(call('POST', '/phonebook-imports', ['owner' => 'alice', 'mapping' => ['phone' => 'workphone'], 'url' => 'file://' . $uploadsDir . $name], $users), 400, 'validation_error', ['mapping.name:required'], 'import without names');
    expectError(call('POST', '/phonebook-imports', ['owner' => 'alice', 'mapping' => ['name' => 'name'], 'access' => 'group:Sales', 'url' => 'file://' . $uploadsDir . $name], $users), 503, 'service_unavailable', null, 'middleware down');
    check(is_file($uploadsDir . $name), 'a failed import removed the file');
    $GLOBALS['importsDb'] = sqlite(['CREATE TABLE rest_phonebook_imports (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, owner TEXT NOT NULL, filename TEXT, type TEXT NOT NULL, total INTEGER NOT NULL, imported INTEGER NOT NULL, skipped INTEGER NOT NULL, failed INTEGER NOT NULL)', "INSERT INTO rest_phonebook_imports VALUES (1, 1764500000, 'alice', 'contacts.csv', 'public', 3, 2, 1, 0)"]);
    [$status, $json] = call('GET', '/phonebook-imports');
    check($status === 200 && $json['data']['imports'][0]['owner'] === 'alice' && $json['data']['imports'][0]['imported'] === 2, 'unexpected imports: ' . json_encode($json));
    file_put_contents("$sourcesDir/custom_4.json", json_encode(['custom_4' => ['dbtype' => 'csv', 'url' => 'file://' . $uploadsDir . $name]]));
    expectError(call('DELETE', '/phonebook-uploads/' . $name), 409, 'file_in_use', null, 'file used by a source');
    unlink("$sourcesDir/custom_4.json");
    check(call('DELETE', '/phonebook-uploads/' . $name)[0] === 200 && !is_file($uploadsDir . $name), 'the file was not deleted');
    expectError(call('DELETE', '/phonebook-uploads/' . $name), 404, 'not_found', null, 'missing file');
    expectError(call('DELETE', '/phonebook-uploads/contacts.txt'), 400, 'bad_request', null, 'invalid file name');
};

$tests['the extensions lookup returns only numbers and names to every administrator'] = function () {
    $case = ['returns' => ['Core' => ['getAllUsersByDeviceType' => [['extension' => '202', 'name' => 'Bob', 'secret' => 'Sip-Secret'], ['extension' => '201', 'name' => 'Alice']]]]];
    [$status, $json] = call('GET', '/extensions', null, $case, USERER);
    check($status === 200 && $json['data']['extensions'] === [['extension' => '201', 'name' => 'Alice'], ['extension' => '202', 'name' => 'Bob']], 'unexpected extensions: ' . json_encode($json));
    expectError(call('GET', '/extensions?all=1', null, $case), 400, 'validation_error', ['all:unknown_field'], 'unknown filter');
    $case['returns']['Core']['getAllUsersByDeviceType'][] = ['extension' => '770001', 'name' => 'dash (test)'];
    $case['returns']['Nethcti3'] = ['getAll' => fn($id) => $id === 'adminphones' ? ['dash' => ['extension' => '770001']] : [], 'getConfig' => false];
    [$status, $json] = call('GET', '/extensions', null, $case, USERER);
    check($status === 200 && array_column($json['data']['extensions'], 'extension') === ['201', '202'], 'the test phones of the administrators must not be listed: ' . json_encode($json));
};

class TextToSpeechFailingDatabase extends FakeDatabase {
    public function __construct(private string $sqlState) {}
    public function prepare($sql, $options = []) {
        if (!str_contains($sql, 'ai_')) {
            return parent::prepare($sql, $options);
        }
        Recorder::$log[] = ['prepare', $sql];
        $error = new PDOException("SQLSTATE[{$this->sqlState}]: database error");
        $error->errorInfo = [$this->sqlState, 1146, 'database error'];
        throw $error;
    }
}

$tests['the text to speech limits are read and set with the usage of the month'] = function () {
    $GLOBALS['ttsDb'] = new FakeDatabase();
    $rows = ['rows' => [
        ["/SELECT DATE_FORMAT\(NOW\(\), '%Y-%m'\)/", [['month' => '2026-12']]],
        ['/FROM ai_limits WHERE feature = \?/', fn($sql, $params) => $params === ['text_to_speech'] ? [['monthly_limit' => '500000', 'user_monthly_limit' => null]] : []],
        ["/SELECT amount FROM ai_usage WHERE feature = \? AND month = \? AND username = ''/", fn($sql, $params) => $params === ['text_to_speech', '2026-12'] ? [['amount' => '1234']] : []],
    ]];
    [$status, $json] = call('GET', '/text-to-speech/limits', null, $rows, INTEGRATOR);
    check($status === 200 && $json['message'] === 'text to speech limits read' && $json['data'] === ['limits' => ['monthly_characters' => 500000, 'user_monthly_characters' => null], 'usage' => ['month' => '2026-12', 'characters' => 1234]], 'unexpected limits: ' . json_encode($json));
    [$status, $json] = call('GET', '/text-to-speech/limits', null, ['rows' => [$rows['rows'][0]]], READ_INTEGRATOR);
    check($status === 200 && $json['data'] === ['limits' => ['monthly_characters' => null, 'user_monthly_characters' => null], 'usage' => ['month' => '2026-12', 'characters' => 0]], 'unexpected empty limits: ' . json_encode($json));
    [$status, $json] = call('GET', '/text-to-speech/limits', null, ['rows' => []]);
    check($status === 200 && $json['data']['usage'] === ['month' => date('Y-m'), 'characters' => 0], 'the month does not fall back to PHP: ' . json_encode($json));
    expectError(call('GET', '/text-to-speech/limits?month=2026-11', null, $rows), 400, 'validation_error', ['month:unknown_field'], 'unknown filter');
    expectError(call('GET', '/text-to-speech/limits', null, $rows, USERER), 403, 'forbidden', null, 'without the section');

    [$status, $json, $effects] = call('PUT', '/text-to-speech/limits', ['monthly_characters' => 100000000, 'user_monthly_characters' => null], [], INTEGRATOR);
    check($status === 200 && $json['message'] === 'text to speech limits updated' && $json['data'] === ['limits' => ['monthly_characters' => 100000000, 'user_monthly_characters' => null]], 'unexpected update: ' . json_encode($json));
    check(executed($effects, '/^INSERT INTO ai_limits \(feature, monthly_limit, user_monthly_limit\) VALUES \(\?, \?, \?\) ON DUPLICATE KEY UPDATE/') === ['text_to_speech', 100000000, null], 'the limits were not stored: ' . json_encode($effects));
    [$status, , $effects] = call('PUT', '/text-to-speech/limits', ['monthly_characters' => null, 'user_monthly_characters' => 1], [], INTEGRATOR);
    check($status === 200 && executed($effects, '/^INSERT INTO ai_limits/') === ['text_to_speech', null, 1], 'the limits were not removed: ' . json_encode($effects));
    expectError(call('PUT', '/text-to-speech/limits', ['monthly_characters' => null, 'user_monthly_characters' => null], [], READ_INTEGRATOR), 403, 'forbidden', null, 'read-only section');
};

$tests['the text to speech limits refuse invalid values before any change'] = function () {
    $GLOBALS['ttsDb'] = new FakeDatabase();
    $invalid = [
        [[], ['monthly_characters:required', 'user_monthly_characters:required']],
        [['monthly_characters' => null], ['user_monthly_characters:required']],
        [['monthly_characters' => '1000', 'user_monthly_characters' => 1.5], ['monthly_characters:invalid_format', 'user_monthly_characters:invalid_format']],
        [['monthly_characters' => true, 'user_monthly_characters' => [1]], ['monthly_characters:invalid_format', 'user_monthly_characters:invalid_format']],
        [['monthly_characters' => 0, 'user_monthly_characters' => 100000001], ['monthly_characters:out_of_range', 'user_monthly_characters:out_of_range']],
        [['monthly_characters' => -5, 'user_monthly_characters' => null], ['monthly_characters:out_of_range']],
        [['monthly_characters' => 1000, 'user_monthly_characters' => null, 'daily_characters' => 10], ['daily_characters:unknown_field']],
    ];
    foreach ($invalid as [$body, $fields]) {
        $result = call('PUT', '/text-to-speech/limits', $body);
        expectError($result, 400, 'validation_error', $fields, 'invalid limits ' . json_encode($body));
        check($result[2] === [], 'an invalid request changed something: ' . json_encode($result[2]));
    }
    [, $json] = call('PUT', '/text-to-speech/limits', ['monthly_characters' => 0, 'user_monthly_characters' => null]);
    check(($json['data']['errors'][0]['value'] ?? null) === '0', 'the rejected value is missing: ' . json_encode($json));
    expectError(call('PUT', '/text-to-speech/limits', '[1, 2]'), 400, 'bad_request', null, 'not an object');
};

$tests['the text to speech limits wait for the tables of the CTI middleware'] = function () {
    $GLOBALS['ttsDb'] = new TextToSpeechFailingDatabase('42S02');
    $month = ['rows' => [["/SELECT DATE_FORMAT\(NOW\(\), '%Y-%m'\)/", [['month' => '2026-12']]]]];
    [$status, $json] = call('GET', '/text-to-speech/limits', null, $month);
    check($status === 200 && $json['data'] === ['limits' => ['monthly_characters' => null, 'user_monthly_characters' => null], 'usage' => ['month' => '2026-12', 'characters' => 0]], 'unexpected limits without tables: ' . json_encode($json));
    expectError(call('PUT', '/text-to-speech/limits', ['monthly_characters' => 1000, 'user_monthly_characters' => 10]), 503, 'service_unavailable', null, 'set without tables');
    $GLOBALS['ttsDb'] = new TextToSpeechFailingDatabase('HY000');
    expectError(call('GET', '/text-to-speech/limits', null, $month), 500, 'internal_error', null, 'read with a database error');
    expectError(call('PUT', '/text-to-speech/limits', ['monthly_characters' => 1000, 'user_monthly_characters' => 10]), 500, 'internal_error', null, 'set with a database error');
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: " . $e->getMessage() . ' (' . basename($e->getFile()) . ':' . $e->getLine() . ")\n";
    }
}
if ($failures) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
printf("PASS: API v2 integrations section, %d tests\n", count($tests));
