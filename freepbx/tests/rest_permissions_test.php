<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Check the section permissions of the REST API against an in-memory ampusers table.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/AuthMiddleware.php';

use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;

const AMPUSERS = [
    'admin' => '*',
    'boss' => 'nethvoice:superadmin',
    'dash' => 'nethvoice:dashboard',
    'setter' => 'nethvoice:settings',
    'integrator' => 'nethvoice:integrations',
    'mixed' => 'cdr; nethvoice:users ;nethvoice:bogus;nethvoice:phones',
    'wildcard' => 'nethvoice:*',
    'star' => 'cdr*',
    'legacy' => 'cdr;queues',
    'reader' => 'nethvoice:users:read;nethvoice:phones:read',
    'halfreader' => 'nethvoice:phones:read;nethvoice:users;nethvoice:users:read',
    'readboss' => 'nethvoice:superadmin:read',
];

const MANAGED = ['boss', 'dash', 'setter', 'integrator', 'mixed', 'wildcard', 'star', 'reader', 'halfreader', 'readboss'];

class FreePBX {
    public static function Database() { return new TestDatabase(); }
}

class TestDatabase {
    private $row = false;
    public function prepare($sql) {
        check($sql === 'SELECT a.*, d.username AS nethvoice_managed, d.key_issued_at AS nethvoice_key_issued_at, d.key_used_at AS nethvoice_key_used_at, d.two_factor_verified_at AS nethvoice_two_factor_verified_at FROM ampusers a LEFT JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?', "unexpected query: $sql");
        return $this;
    }
    public function execute($args) {
        $this->row = isset(AMPUSERS[$args[0]])
            ? ['username' => $args[0], 'password_sha1' => sha1($args[0]), 'sections' => AMPUSERS[$args[0]]]
                + (in_array($args[0], MANAGED, true) ? ['nethvoice_managed' => $args[0], 'nethvoice_key_issued_at' => gmdate('Y-m-d H:i:s'), 'nethvoice_two_factor_verified_at' => gmdate('Y-m-d H:i:s')] : ['nethvoice_managed' => null, 'nethvoice_key_issued_at' => null])
            : false;
    }
    public function fetch($mode) { return $this->row; }
}

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function access($method, $pattern) {
    return implode('|', nethvoiceRouteAccess($method, $pattern)['sections']);
}

check(nethvoiceParseSections('*') === ['superadmin'], '* must grant superadmin');
check(nethvoiceParseSections('cdr;*') === ['superadmin'], '* among other sections must grant superadmin');
check(nethvoiceParseSections(['*']) === ['superadmin'], 'sections may be given as an array');
check(nethvoiceParseSections('nethvoice:superadmin;nethvoice:users') === ['superadmin'], 'nethvoice:superadmin must grant superadmin');
check(nethvoiceParseSections('nethvoice:phones;nethvoice:dashboard') === ['dashboard', 'phones'], 'sections must follow the menu order');
check(nethvoiceParseSections('nethvoice:settings;nethvoice:dashboard') === ['dashboard'], 'the removed settings section must be ignored');
check(nethvoiceParseSections(AMPUSERS['mixed']) === ['users', 'phones'], 'unknown and foreign sections must be ignored');
check(nethvoiceParseSections('nethvoice:*') === [], 'nethvoice:* must not grant anything');
check(nethvoiceParseSections('cdr*') === [], 'a * inside another section must not grant superadmin');
check(nethvoiceParseSections('') === [], 'no sections must grant nothing');
check(nethvoiceParseSections(null) === [], 'missing sections must grant nothing');
check(nethvoicePermissionsFor(['username' => 'dash', 'sections' => 'nethvoice:dashboard']) === ['dashboard'], 'resolver must read ampusers.sections');
check(nethvoiceParseSections(AMPUSERS['reader']) === ['users', 'phones'] && nethvoiceReadOnlySections(AMPUSERS['reader']) === ['users', 'phones'], 'read-only entries must grant the sections read-only');
check(nethvoiceWritableSections(AMPUSERS['reader']) === [], 'read-only entries must not grant writing');
check(nethvoiceSectionLevels(AMPUSERS['halfreader']) === ['users' => 'write', 'phones' => 'read'], 'a section held with both levels must be writable');
check(nethvoiceParseSections('nethvoice:superadmin:read') === [] && nethvoiceParseSections('nethvoice:*:read') === [], 'superadmin and wildcards cannot be read-only');
check(nethvoiceReadOnlySections('*;nethvoice:users:read') === [] && nethvoiceWritableSections('*') === ['superadmin'], 'superadmin must never be read-only');
check(nethvoiceParseSections('nethvoice:users:write') === [] && nethvoiceParseSections('nethvoice:users:READ') === [], 'unknown levels must grant nothing');
check(nethvoiceIsAllowed(['users'], 'GET', '/mainextensions/orphans', ['users']) && nethvoiceIsAllowed(['users'], 'HEAD', '/mainextensions/orphans', ['users']), 'read-only sections must reach their reads');
foreach (['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as $method) {
    check(!nethvoiceIsAllowed(['users'], $method, '/mainextensions', ['users']), "read-only sections must not reach $method");
}
check(nethvoiceIsAllowed(['users', 'phones'], 'POST', '/physicalextensions', ['phones']), 'a route of two sections must stay open to the writable one');
check(!nethvoiceIsAllowed(['users', 'phones'], 'POST', '/physicalextensions/adminpw', ['phones']), 'a read-only section must not write through another one');
check(nethvoiceIsAllowed(['users'], 'GET', '/logout', ['users']) && nethvoiceIsAllowed(['users'], 'GET', '/configuration/wizard', ['users']), 'lookups must stay open to read-only administrators');
$download = '/devices/gateways/download/{name}[/{mac}]';
check(!nethvoiceIsAllowed(['trunks'], 'GET', $download, ['trunks']) && !nethvoiceIsAllowed(['trunks'], 'HEAD', $download, ['trunks']), 'a read-only trunks section must not download a gateway configuration with its passwords');
check(nethvoiceIsAllowed(['trunks'], 'GET', $download) && nethvoiceIsAllowed(['users', 'trunks'], 'GET', $download, ['users']) && nethvoiceIsAllowed(['superadmin'], 'GET', $download), 'a writable trunks section must keep downloading the gateway configuration');
check(nethvoiceIsAllowed(['trunks'], 'GET', '/devices/gateways/list/{id}', ['trunks']), 'a read-only trunks section must keep reading the gateways');
check(NETHVOICE_SECTIONS === ['dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations'], 'the voice agents section must follow the menu order');
check(nethvoiceParseSections('nethvoice:integrations;nethvoice:agents;nethvoice:phones') === ['phones', 'agents', 'integrations'], 'the voice agents section must be granted in the menu order');
check(nethvoiceReadOnlySections('nethvoice:agents:read') === ['agents'] && nethvoiceWritableSections('nethvoice:agents') === ['agents'], 'the voice agents section must have both levels');
foreach (['/agents/access', '/agents/profiles', '/agents/profiles/{id}', '/agents/trunks', '/agents/trunks/{id}/voices', '/agents/runs', '/agents/runs/{id}', '/agents/runs/{id}/trace', '/agents/monitoring/summary'] as $pattern) {
    check(nethvoiceIsAllowed(['agents'], 'GET', $pattern, ['agents']) && nethvoiceIsAllowed(['agents'], 'GET', $pattern), "the voice agents section must read $pattern");
    check(!nethvoiceIsAllowed(['users', 'trunks', 'integrations'], 'GET', $pattern), "other sections must not read $pattern");
}
check(nethvoiceIsAllowed(['agents'], 'POST', '/agents/runs/search', ['agents']), 'searching the voice agents activity is a read');
foreach ([['POST', '/agents/profiles'], ['PUT', '/agents/profiles/{id}'], ['POST', '/agents/profiles/{id}/publish'], ['DELETE', '/agents/profiles/{id}'], ['POST', '/agents/trunks'], ['PUT', '/agents/trunks/{id}'], ['DELETE', '/agents/trunks/{id}'], ['POST', '/agents/trunks/{id}/configure-webhook'], ['POST', '/agents/trunks/models'], ['POST', '/agents/synchronize']] as [$method, $pattern]) {
    check(nethvoiceIsAllowed(['agents'], $method, $pattern), "a writable voice agents section must reach $method $pattern");
    check(!nethvoiceIsAllowed(['agents'], $method, $pattern, ['agents']), "a read-only voice agents section must not reach $method $pattern");
    check(!nethvoiceIsAllowed(['dashboard', 'users', 'trunks', 'routes', 'phones', 'integrations'], $method, $pattern), "the other sections must not reach $method $pattern");
}
check(in_array('agents', nethvoiceApiKeyPermissions(['superadmin']), true), 'the keys of a superadmin must carry every section');
foreach (['read', 'write'] as $mode) {
    foreach ([['GET', '/agents/access'], ['GET', '/agents/profiles'], ['POST', '/agents/runs/search'], ['POST', '/agents/profiles']] as [$method, $pattern]) {
        check(!nethvoiceApiKeyAllows($mode, $method, $pattern), "a $mode API key must not reach $method $pattern");
    }
}

$expected = [
    'GET /me' => 'superadmin',
    'GET /me/avatar' => 'superadmin',
    'GET /logout' => 'lookup',
    'GET /users/{all}' => 'lookup',
    'GET /users/count' => 'lookup',
    'GET /cti/groups' => 'lookup',
    'GET /cti/profiles' => 'lookup',
    'GET /trunks' => 'lookup',
    'GET /providers' => 'lookup',
    'GET /inboundroutes' => 'lookup',
    'GET /outboundroutes' => 'lookup',
    'GET /outboundroutes/supportedLocales' => 'lookup',
    'GET /settings/languages' => 'lookup',
    'GET /mainextensions/userlimits' => 'lookup',
    'GET /physicalextensions' => 'lookup',
    'GET /configuration/wizard' => 'lookup',
    'GET /users/sync' => 'users',
    'GET /users/domain' => 'users',
    'GET /users/domain/accounts' => 'users',
    'PUT /users/{username}/account/password' => 'users',
    'PATCH /users/{username}/account' => 'users',
    'DELETE /users/{username}/account' => 'users',
    'POST /users' => 'superadmin',
    'POST /mainextensions' => 'users',
    'GET /mainextensions/orphans' => 'users',
    'POST /voicemails' => 'users',
    'POST /webrtc' => 'users',
    'DELETE /nethlink/{mainextension}' => 'users',
    'POST /mobileapp' => 'users',
    'POST /bulk/{mainextensions}' => 'users',
    'GET /csv/csvexport' => 'users',
    'GET /destinations' => 'users',
    'POST /cti/groups' => 'users',
    'GET /cti/groups/users/{id}' => 'users',
    'GET /cti/users/groups/{id}' => 'users',
    'POST /cti/profiles/{id}' => 'users',
    'POST /cti/profiles/users/{user_id}' => 'users',
    'POST /physicalextensions' => 'users|phones',
    'PATCH /physicalextensions/{mac}' => 'users|phones',
    'POST /phones/rps/{mac}' => 'phones',
    'POST /phones/reconfigure' => 'users|phones',
    'POST /physicalextensions/adminpw' => 'phones',
    'GET /phones/state' => 'phones',
    'GET /devices/phones/list' => 'phones',
    'POST /devices/phones/model' => 'superadmin',
    'POST /devices/phones/provision' => 'superadmin',
    'POST /devices/gateways/push' => 'superadmin',
    'POST /extension/{mainextension}' => 'superadmin',
    'POST /extensions/{extension}/srtp/{enabled}' => 'users|phones',
    'DELETE /outboundroutes/{route_id}/trunks/{id}' => 'superadmin',
    'PATCH /trunks/{trunkid}' => 'trunks',
    'GET /trunks/{tech}' => 'trunks',
    'GET /devices/gateways/list/{id}' => 'trunks',
    'GET /codecs/voip' => 'trunks',
    'GET /configuration/networks' => 'trunks',
    'POST /inboundroutes/delete' => 'routes',
    'GET /outboundroutes/defaults' => 'routes',
    'POST /outboundroutes' => 'routes',
    'GET /visualplan' => 'routes',
    'POST /visualplan' => 'superadmin',
    'POST /visualplan/recordings' => 'superadmin',
    'POST /visualplan/layout' => 'superadmin',
    'GET /phonebook/config' => 'integrations',
    'POST /cti/sources/test' => 'integrations',
    'PUT /cti/streaming/{descr}' => 'integrations',
    'GET /cti/paramurls' => 'integrations',
    'POST /cti/paramurl/delete' => 'integrations',
    'GET /cti/dbconn/type' => 'integrations',
    'POST /cti/dbconn/test' => 'integrations',
    'PUT /cti/dbconn/{id}' => 'integrations',
    'DELETE /cti/customer_card/template/{name}' => 'superadmin',
    'POST /cti/customer_card/preview' => 'integrations',
    'DELETE /cti/dbconn/{id}' => 'integrations',
    'GET /cti/customer_card/template' => 'integrations',
    'POST /cti/customer_card/template' => 'superadmin',
    'PUT /cti/customer_card/template/{name}' => 'superadmin',
    'POST /phonebook/test' => 'integrations',
    'GET /phonebook/ldap' => 'phones',
    'POST /phonebook/config[/{id}]' => 'integrations',
    'POST /settings/defaultlanguage' => 'superadmin',
    'POST /users/{username}/password' => 'superadmin',
    'GET /users/{username}/password' => 'superadmin',
    'GET /phones/account/{mac}' => 'superadmin',
    'POST /configuration/wizard' => 'superadmin',
    'GET /configuration/mode' => 'superadmin',
    'POST /migration/importusers' => 'superadmin',
    'GET /final' => 'superadmin',
    'GET /login' => 'superadmin',
    'GET /admins' => 'superadmin',
    'GET /unknown' => 'superadmin',
    'GET /dashboard/calls' => 'dashboard',
    'GET /dashboard/live/extensions' => 'dashboard|users|phones',
    'GET /dashboard/live/trunks' => 'dashboard|trunks',
    'GET /dashboard/live/users' => 'dashboard|users',
    'GET /trunksx' => 'superadmin',
    'GET /agents/access' => 'agents',
    'GET /agents/profiles' => 'agents',
    'POST /agents/profiles' => 'agents',
    'POST /agents/runs/search' => 'agents',
    'POST /agents/trunks/models' => 'agents',
    'POST /agents/synchronize' => 'agents',
    'GET /agentsx' => 'superadmin',
];
foreach ($expected as $route => $want) {
    [$method, $pattern] = explode(' ', $route, 2);
    check(access($method, $pattern) === $want, "$route resolves to " . access($method, $pattern) . ", expected $want");
}

$superadminOnly = [];
foreach (glob($rest . '/modules/*.php') as $module) {
    preg_match_all("/\\\$app->(get|post|put|patch|delete)\\('([^']+)'/", file_get_contents($module), $routes, PREG_SET_ORDER);
    foreach ($routes as [, $method, $pattern]) {
        if (access($method, $pattern) === 'superadmin') {
            $superadminOnly[] = strtoupper($method) . ' ' . $pattern;
        }
    }
}
sort($superadminOnly);
$expectedSuperadminOnly = [
    'DELETE /cti/customer_card/template/{name}',
    'DELETE /outboundroutes/{route_id}/trunks/{id}',
    'GET /configuration/allowexternalsips',
    'GET /configuration/externalip',
    'GET /configuration/localnetworks',
    'GET /configuration/mode',
    'GET /configuration/suggestedip',
    'GET /configuration/userprovider',
    'GET /devices/{mac}/brand',
    'GET /final',
    'GET /login',
    'GET /migration/cdr',
    'GET /migration/cdrrowcount',
    'GET /migration/ismigration',
    'GET /migration/migrationstatus',
    'GET /migration/oldusers',
    'GET /migration/report',
    'GET /phones/account/{mac}',
    'GET /settings/conferenceurl',
    'GET /users/{username}/password',
    'POST /configuration/allowexternalsips/{status:enabled|disabled}',
    'POST /configuration/externalip/{ip}',
    'POST /configuration/localnetworks',
    'POST /configuration/wizard',
    'POST /cti/customer_card/template',
    'POST /cti/customer_card/template/preview',
    'POST /devices/gateways/push',
    'POST /devices/phones/model',
    'POST /devices/phones/provision',
    'POST /devices/scan',
    'POST /extension/{mainextension}',
    'POST /migration/announcements',
    'POST /migration/cdr',
    'POST /migration/cqr',
    'POST /migration/daynight',
    'POST /migration/endmigration',
    'POST /migration/gateways',
    'POST /migration/groups',
    'POST /migration/iax',
    'POST /migration/importoldvoiptrunks',
    'POST /migration/importoutboundroutes',
    'POST /migration/importprofiles',
    'POST /migration/importusers',
    'POST /migration/inboundroutes',
    'POST /migration/ivr',
    'POST /migration/migrationstatus',
    'POST /migration/postmigration',
    'POST /migration/queues',
    'POST /migration/recordings',
    'POST /migration/timeconditions',
    'POST /migration/timegroups',
    'POST /migration/trunksroutesassignements',
    'POST /settings/defaultlanguage',
    'POST /settings/language',
    'POST /signin',
    'POST /testauth',
    'POST /users',
    'POST /users/{username}/password',
    'POST /visualplan',
    'POST /visualplan/layout',
    'POST /visualplan/recordings',
    'PUT /cti/customer_card/template/{name}',
];
check($superadminOnly === $expectedSuperadminOnly, "superadmin-only routes changed:\n" . implode("\n", array_diff($superadminOnly, $expectedSuperadminOnly)) . "\n--\n" . implode("\n", array_diff($expectedSuperadminOnly, $superadminOnly)));

$app = AppFactory::create();
$app->setBasePath('/freepbx/rest');
$ok = fn($req, $res) => $res->withStatus(200);
foreach (['/trunks', '/trunks/{trunkid}', '/migration/report', '/settings/defaultlanguage', '/users/domain', '/users/domain/accounts', '/users/{username}/account', '/users/{username}/account/password', '/users/{all}', '/users/{username}/password', '/physicalextensions/{mac}', '/cti/customer_card/template', '/cti/customer_card/template/{name}'] as $pattern) {
    $app->map(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], $pattern, $ok);
}
$app->get('/v2/whoami', function ($request, $response) {
    $response->getBody()->write(json_encode([
        'username' => $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE),
        'permissions' => $request->getAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE),
        'read_only' => $request->getAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE),
    ]));
    return $response;
});
nethvoiceV2RegisterRoutes('whoami', [['GET', '/whoami', 'whoami', ['access' => 'lookup', 'session_only' => true]]]);
require $rest . '/modules/authentication.php';
$app->add(new PermissionMiddleware($app->getResponseFactory()));
$app->addRoutingMiddleware();
// Stands for NETHVOICE_ADMIN_USER (boss) and the administrators file: the access follows the sections of the fixture.
$access = function (string $username): ?array {
    $permissions = nethvoiceParseSections(AMPUSERS[$username] ?? '');
    return $permissions === [] ? null : ['administrator' => $permissions === ['superadmin'], 'permissions' => $permissions, 'read_only' => nethvoiceReadOnlySections(AMPUSERS[$username]), 'two_factor_required' => false];
};
$app->add(new AuthMiddleware('server-secret', $app->getResponseFactory(), null, $access, fn() => 'boss'));
$app->addErrorMiddleware(false, false, false);
$factory = new ServerRequestFactory();

function call($app, $factory, $user, $method, $path) {
    $request = $factory->createServerRequest($method, '/freepbx/rest' . $path);
    if ($user !== null) {
        $request = $request->withHeader('User', $user)->withHeader('Secretkey', sha1($user . sha1($user) . 'server-secret'));
    }
    return $app->handle($request);
}

function status($app, $factory, $user, $method, $path) {
    return call($app, $factory, $user, $method, $path)->getStatusCode();
}

foreach ([['GET', '/migration/report'], ['PATCH', '/trunks/1'], ['GET', '/users/bob/password'], ['POST', '/users/bob/password'], ['POST', '/settings/defaultlanguage']] as [$method, $path]) {
    check(status($app, $factory, 'admin', $method, $path) === 200, "admin must bypass section checks on $method $path");
}

// Version 1 serves only the local account of the previous interface: every domain session, the
// NethVoice administrator included, is refused there whatever its sections, except the sign-out.
$v1 = [['GET', '/migration/report'], ['PATCH', '/trunks/1'], ['GET', '/trunks'], ['GET', '/users/false'], ['GET', '/users/bob/password'], ['POST', '/users/bob/password'],
    ['POST', '/settings/defaultlanguage'], ['GET', '/users/domain'], ['GET', '/users/domain/accounts'],
    ['PUT', '/users/bob/account/password'], ['PATCH', '/users/bob/account'], ['DELETE', '/users/bob/account'], ['PATCH', '/physicalextensions/AA-BB'], ['GET', '/login'],
    ['GET', '/cti/customer_card/template'], ['POST', '/cti/customer_card/template'], ['PUT', '/cti/customer_card/template/base'], ['DELETE', '/cti/customer_card/template/base']];
foreach (['boss', 'dash', 'setter', 'integrator', 'mixed', 'reader', 'halfreader'] as $user) {
    foreach ($v1 as [$method, $path]) {
        check(status($app, $factory, $user, $method, $path) === 403, "the domain session $user must not reach $method $path of version 1");
    }
}
check(status($app, $factory, 'admin', 'GET', '/trunks') === 200 && status($app, $factory, 'admin', 'POST', '/settings/defaultlanguage') === 200, 'the local account keeps version 1');
foreach ([['session', true], ['domain_admin', false], ['api_key', false], [null, false], ['', false]] as [$kind, $allowed]) {
    check(nethvoiceV1Allows($kind, 'GET', '/trunks') === $allowed, 'version 1 must follow the kind of authentication: ' . json_encode($kind));
    check(nethvoiceV1Allows($kind, 'GET', '/v2/trunks'), 'version 2 is decided by its own table: ' . json_encode($kind));
}
check(nethvoiceV1Allows('domain_admin', 'GET', '/logout') && nethvoiceV1Allows('domain_admin', 'HEAD', '/logout') && !nethvoiceV1Allows('api_key', 'GET', '/logout'), 'only domain sessions sign out through version 1');

// The section tables of version 1 stay as they are for the record; the local account bypasses them.
check(nethvoiceIsAllowed(['users', 'phones'], 'GET', '/users/domain', ['users', 'phones']), 'a read-only administrator must read the section');
check(!nethvoiceIsAllowed(['users', 'phones'], 'PATCH', '/physicalextensions/{mac}', ['users', 'phones']), 'a read-only administrator must not change the section');
check(nethvoiceIsAllowed(['dashboard'], 'GET', '/trunks') && !nethvoiceIsAllowed(['dashboard'], 'PATCH', '/trunks/{trunkid}'), 'lookups are open, sections are not');
check(!nethvoiceIsAllowed(['dashboard'], 'GET', '/migration/report') && !nethvoiceIsAllowed(['dashboard'], 'GET', '/login'), 'unmapped routes are reserved to superadmin');
check(!nethvoiceIsAllowed(['integrations'], 'DELETE', '/cti/customer_card/template/{name}') && nethvoiceIsAllowed(['integrations'], 'GET', '/cti/customer_card/template'), 'customer card templates: reading is integrations, writing superadmin');

$me = call($app, $factory, 'boss', 'GET', '/v2/whoami');
check($me->getStatusCode() === 200, 'the session must answer the administrator');
check(json_decode((string) $me->getBody(), true) === ['username' => 'boss', 'permissions' => ['superadmin'], 'read_only' => []], 'the session must carry the administrator permissions');
foreach ([['GET', '/v2/whoami'], ['GET', '/v2/admins'], ['PUT', '/v2/admins/bob'], ['DELETE', '/v2/admins/bob']] as [$method, $path]) {
    $refused = call($app, $factory, 'admin', $method, $path);
    check($refused->getStatusCode() === 403 && json_decode((string) $refused->getBody(), true) === ['error' => 'Forbidden: invalid user'], "the FreePBX admin account must not reach $method $path of the new UI");
}
$me = call($app, $factory, 'mixed', 'GET', '/v2/whoami');
check(json_decode((string) $me->getBody(), true) === ['username' => 'mixed', 'permissions' => ['users', 'phones'], 'read_only' => []], 'the session must carry the granted sections');

$me = call($app, $factory, 'reader', 'GET', '/v2/whoami');
check(json_decode((string) $me->getBody(), true) === ['username' => 'reader', 'permissions' => ['users', 'phones'], 'read_only' => ['users', 'phones']], 'the session must carry the read-only sections');
$me = call($app, $factory, 'halfreader', 'GET', '/v2/whoami');
check(json_decode((string) $me->getBody(), true) === ['username' => 'halfreader', 'permissions' => ['users', 'phones'], 'read_only' => ['phones']], 'the session must count a section held with both levels as writable');
check(status($app, $factory, 'readboss', 'GET', '/v2/whoami') === 403, 'a read-only superadmin entry must grant nothing');

$request = (new ServerRequestFactory())->createServerRequest('GET', '/');
check(!nethvoiceRequestIsSuperadmin($request) && !nethvoiceRequestHasSection($request, 'users'), 'a request without permissions must grant nothing');
$sectioned = $request->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, ['dashboard', 'users']);
check(!nethvoiceRequestIsSuperadmin($sectioned), 'sections must not grant superadmin');
check(nethvoiceRequestHasSection($sectioned, 'users') && !nethvoiceRequestHasSection($sectioned, 'phones'), 'only the granted sections must be reported');
$reading = $sectioned->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, ['users']);
check(!nethvoiceRequestHasSection($reading, 'users') && nethvoiceRequestHasSection($reading, 'dashboard') && nethvoiceRequestReadOnly($reading) === ['users'], 'a read-only section must not count as writable in the handlers');
$superadmin = $request->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, ['superadmin']);
check(nethvoiceRequestIsSuperadmin($superadmin) && nethvoiceRequestHasSection($superadmin, 'phones'), 'superadmin must have every section');
$forbidden = nethvoiceForbidden((new Slim\Psr7\Factory\ResponseFactory())->createResponse());
check($forbidden->getStatusCode() === 403 && json_decode((string) $forbidden->getBody(), true) === ['message' => 'Forbidden: missing permission'], 'handlers must deny like the middleware');

foreach (['wildcard', 'star', 'legacy', 'ghost'] as $user) {
    $response = call($app, $factory, $user, 'GET', '/v2/whoami');
    check($response->getStatusCode() === 403, "$user must not authenticate");
    check(json_decode((string) $response->getBody(), true) === ['error' => 'Forbidden: invalid user'], "$user must be rejected as an invalid user");
}
check(status($app, $factory, null, 'GET', '/v2/whoami') === 403, 'the session requires credentials');

nethvoiceV2ResetRoutes();
check(!nethvoiceIsAllowed(['superadmin'], 'GET', '/v2/users') && nethvoiceRouteAccess('GET', '/v2/users')['sections'] === [], 'an undeclared v2 route must be refused to everyone, the superadmin too');
check(!nethvoiceApiKeyAllows('write', 'GET', '/v2/users'), 'an undeclared v2 route must refuse every API key');
nethvoiceV2RegisterRoutes('probe', [
    ['GET', '/probe', 'probeList', ['access' => 'lookup']],
    ['POST', '/probe/search', 'probeSearch', ['access' => 'users', 'read_access' => true]],
    ['GET', '/probe/secret', 'probeSecret', ['access' => 'users', 'write_access' => true]],
    ['PUT', '/probe/{id}', 'probeUpdate', ['access' => ['users', 'phones']]],
    ['DELETE', '/probe/{id}', 'probeDelete', ['access' => 'superadmin', 'session_only' => true]],
]);
check(nethvoiceIsAllowed(['trunks'], 'GET', '/v2/probe') && nethvoiceIsAllowed(['users'], 'HEAD', '/v2/probe', ['users']), 'a v2 lookup must stay open to every administrator');
check(nethvoiceIsAllowed(['users'], 'POST', '/v2/probe/search', ['users']) && !nethvoiceIsAllowed(['phones'], 'POST', '/v2/probe/search'), 'a v2 read POST must stay open to read-only sections and closed to the others');
check(!nethvoiceIsAllowed(['users'], 'GET', '/v2/probe/secret', ['users']) && nethvoiceIsAllowed(['users'], 'GET', '/v2/probe/secret'), 'a v2 GET that needs writing must refuse read-only sections');
check(nethvoiceIsAllowed(['phones'], 'PUT', '/v2/probe/{id}') && !nethvoiceIsAllowed(['phones'], 'PUT', '/v2/probe/{id}', ['phones']) && !nethvoiceIsAllowed(['trunks'], 'PUT', '/v2/probe/{id}'), 'a v2 route of two sections must follow the section rules');
check(!nethvoiceIsAllowed(['users'], 'DELETE', '/v2/probe/{id}') && nethvoiceIsAllowed(['superadmin'], 'DELETE', '/v2/probe/{id}'), 'a v2 superadmin route must be reserved');
check(!nethvoiceApiKeyAllows('write', 'DELETE', '/v2/probe/{id}') && nethvoiceApiKeyAllows('read', 'POST', '/v2/probe/search') && !nethvoiceApiKeyAllows('read', 'PUT', '/v2/probe/{id}'), 'API keys must follow the v2 route options');
check(!nethvoiceIsAllowed(['superadmin'], 'PATCH', '/v2/probe/{id}'), 'a method that is not declared must be refused');
check(nethvoiceIsDomainOnlyPath('/freepbx/rest/v2/probe') && nethvoiceIsDomainOnlyPath('/v2') && !nethvoiceIsDomainOnlyPath('/v2probe'), 'every v2 path serves only the new UI');
foreach ([
    [['GET', '/probe', 'probeList', ['access' => 'lookup']], 'registered twice'],
    [['GET', '/v2/other', 'h', ['access' => 'users']], 'invalid path'],
    [['GET', '/other/', 'h', ['access' => 'users']], 'invalid path'],
    [['HEAD', '/other', 'h', ['access' => 'users']], 'invalid method'],
    [['GET', '/other', 'h', ['access' => 'settings']], 'invalid access'],
    [['GET', '/other', 'h', ['access' => ['lookup', 'users']]], 'invalid access'],
    [['GET', '/other', 'h', []], 'invalid access'],
    [['GET', '/other', 'h', ['access' => 'users', 'color' => 1]], 'unknown options'],
    [['GET', '/other', 'h', ['access' => 'users', 'read_access' => true]], 'read_access is only for POST'],
    [['POST', '/other', 'h', ['access' => 'users', 'write_access' => true]], 'write_access is only for GET'],
    [['GET', '/other', 'not a function', ['access' => 'users']], 'function name'],
] as [$entry, $expected]) {
    try {
        nethvoiceV2RegisterRoutes('probe', [$entry]);
        check(false, 'the v2 route ' . json_encode($entry) . ' must be refused');
    } catch (InvalidArgumentException $e) {
        check(str_contains($e->getMessage(), $expected), "unexpected refusal of " . json_encode($entry) . ': ' . $e->getMessage());
    }
}
nethvoiceV2ResetRoutes();
$tables = nethvoiceV2LoadRouteTables($rest . '/api-v2/routes');
check(isset($tables['users']) && count(nethvoiceV2Routes()) === array_sum(array_map('count', $tables)), 'every v2 route table must load');
foreach (nethvoiceV2Routes() as $key => $route) {
    check(preg_match('/^nethvoiceV2[A-Z]\w+$/', $route['handler']) === 1, "$key: v2 handlers are named nethvoiceV2<Name>");
}

echo "PASS: REST section permissions, lookups, superadmin bypass and default deny\n";
