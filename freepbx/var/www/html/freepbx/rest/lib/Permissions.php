<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Interfaces\RouteInterface;
use Slim\Routing\RouteContext;

require_once __DIR__ . '/libSecurity.php';
require_once __DIR__ . '/ApiV2Routes.php';
require_once __DIR__ . '/libSections.php';

const NETHVOICE_LOOKUP = 'lookup';
const NETHVOICE_READ_ONLY_ATTRIBUTE = 'nethvoice_read_only';
const NETHVOICE_USERNAME_ATTRIBUTE = 'nethvoice_username';
const NETHVOICE_PERMISSIONS_ATTRIBUTE = 'nethvoice_permissions';
// How AuthMiddleware authenticated the request: 'session' (local account of the previous interface),
// 'domain_admin' or 'api_key'.
const NETHVOICE_AUTH_KIND_ATTRIBUTE = 'nethvoice_auth_kind';
const NETHVOICE_DOMAIN_ONLY_PATHS = ['/signin'];
const NETHVOICE_ADMINISTRATOR_ATTRIBUTE = 'nethvoice_administrator';
const NETHVOICE_TWO_FACTOR_REQUIRED_ATTRIBUTE = 'nethvoice_two_factor_required';
const NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE = 'nethvoice_two_factor_setup';
const NETHVOICE_FREEPBX_ATTRIBUTE = 'nethvoice_freepbx';
const NETHVOICE_TWO_FACTOR_SETUP_ROUTES = [
    'GET /freepbx/rest/v2/me',
    'GET /freepbx/rest/v2/me/two-factor',
    'POST /freepbx/rest/v2/me/two-factor/setup',
    'PUT /freepbx/rest/v2/me/two-factor',
    'DELETE /freepbx/rest/v2/sessions/current',
    'GET /freepbx/rest/logout',
];
const NETHVOICE_API_KEY_ATTRIBUTE = 'nethvoice_api_key';
const NETHVOICE_API_KEY_SESSION_ONLY_PATHS = ['/me', '/logout', '/login', '/admins', '/agents'];
// Version 1 of the REST API serves only the previous interface and its local account (admin): the
// sessions of the user domain administrators, the NethVoice administrator included, and the API keys
// use version 2. The public routes (POST /signin, POST /testauth) are outside this check. Only these
// version 1 routes stay open to a domain session, with their own section rule:
// - GET /logout: sign-out of the previous interface, also allowed during the two-factor enrollment
//   (NETHVOICE_TWO_FACTOR_SETUP_ROUTES); it only revokes the caller's own key.
// API keys reach no version 1 route.
const NETHVOICE_V1_DOMAIN_SESSION_ROUTES = ['GET /logout'];

const NETHVOICE_ROUTE_RULES = [
    'GET /logout' => NETHVOICE_LOOKUP,
    'GET /tasks/{task}' => NETHVOICE_LOOKUP,
    'GET /configuration/wizard' => NETHVOICE_LOOKUP,
    'GET /users/{all}' => NETHVOICE_LOOKUP,
    'GET /users/count' => NETHVOICE_LOOKUP,
    'GET /mainextensions/userlimits' => NETHVOICE_LOOKUP,
    'GET /physicalextensions' => NETHVOICE_LOOKUP,
    'GET /cti/groups' => NETHVOICE_LOOKUP,
    'GET /cti/profiles' => NETHVOICE_LOOKUP,
    'GET /trunks' => NETHVOICE_LOOKUP,
    'GET /trunks/count' => NETHVOICE_LOOKUP,
    'GET /providers' => NETHVOICE_LOOKUP,
    'GET /inboundroutes' => NETHVOICE_LOOKUP,
    'GET /inboundroutes/count' => NETHVOICE_LOOKUP,
    'GET /outboundroutes' => NETHVOICE_LOOKUP,
    'GET /visualplan' => 'routes',
    'GET /outboundroutes/count' => NETHVOICE_LOOKUP,
    'GET /outboundroutes/supportedLocales' => NETHVOICE_LOOKUP,
    'GET /settings/languages' => NETHVOICE_LOOKUP,
    'GET /dashboard/live/extensions' => ['dashboard', 'users', 'phones'],
    'GET /dashboard/live/trunks' => ['dashboard', 'trunks'],
    'GET /dashboard/live/users' => ['dashboard', 'users'],
    'GET /users/{username}/password' => NETHVOICE_SUPERADMIN,
    'GET /phones/account/{mac}' => NETHVOICE_SUPERADMIN,
    'POST /users/{username}/password' => NETHVOICE_SUPERADMIN,
    'POST /physicalextensions/adminpw' => 'phones',
    'POST /cti/customer_card/template' => NETHVOICE_SUPERADMIN,
    'PUT /cti/customer_card/template/{name}' => NETHVOICE_SUPERADMIN,
    'DELETE /cti/customer_card/template/{name}' => NETHVOICE_SUPERADMIN,
    'POST /cti/customer_card/template/preview' => NETHVOICE_SUPERADMIN,
    'GET /phonebook/ldap' => 'phones',
    'POST /extensions/{extension}/srtp/{enabled}' => ['users', 'phones'],
    'DELETE /outboundroutes/{route_id}/trunks/{id}' => NETHVOICE_SUPERADMIN,
    'POST /devices/phones/model' => NETHVOICE_SUPERADMIN,
    'POST /devices/phones/provision' => NETHVOICE_SUPERADMIN,
    'POST /devices/gateways/push' => NETHVOICE_SUPERADMIN,
    'POST /extension/{mainextension}' => NETHVOICE_SUPERADMIN,
    'POST /users' => NETHVOICE_SUPERADMIN,
];

const NETHVOICE_WRITE_ACCESS_ROUTES = [
    'GET /devices/gateways/download/{name}[/{mac}]',
];

const NETHVOICE_READ_ACCESS_ROUTES = [
    'POST /agents/runs/search',
];

const NETHVOICE_CUSTOMER_CARD_FILTERS = ['id', 'name', 'dbconn_id', 'template'];
const NETHVOICE_CUSTOMER_CARD_FIELDS = ['name', 'query', 'template', 'dbconn_id'];
const NETHVOICE_CSV_PASSWORD_COLUMN = 3;
const NETHVOICE_SECRET_FIELDS = ['/voicemails' => 'pwd', '/phonebook/ldap' => 'password'];

const NETHVOICE_PREFIX_RULES = [
    '/dashboard' => 'dashboard',
    '/users' => 'users',
    '/mainextensions' => 'users',
    '/voicemails' => 'users',
    '/mobiles' => 'users',
    '/webrtc' => 'users',
    '/nethlink' => 'users',
    '/mobileapp' => 'users',
    '/bulk' => 'users',
    '/csv' => 'users',
    '/destinations' => 'users',
    '/contexts' => 'users',
    '/extension' => 'users',
    '/cti/groups' => 'users',
    '/cti/users' => 'users',
    '/cti/profiles' => 'users',
    '/cti/permissions' => 'users',
    '/physicalextensions' => ['users', 'phones'],
    '/phones/reconfigure' => ['users', 'phones'],
    '/phones' => 'phones',
    '/extensions' => 'phones',
    '/provisioning' => 'phones',
    '/devices/phones' => 'phones',
    '/trunks' => 'trunks',
    '/devices/gateways' => 'trunks',
    '/providers' => 'trunks',
    '/codecs' => 'trunks',
    '/configuration/networks' => 'trunks',
    '/inboundroutes' => 'routes',
    '/outboundroutes' => 'routes',
    '/phonebook' => 'integrations',
    '/cti/streaming' => 'integrations',
    '/cti/sources' => 'integrations',
    '/cti/paramurl' => 'integrations',
    '/cti/paramurls' => 'integrations',
    '/cti/dbconn' => 'integrations',
    '/cti/customer_card' => 'integrations',
    '/agents' => 'agents',
];

function nethvoiceSectionLevels($sections): array
{
    $entries = is_array($sections) ? $sections : explode(';', (string) $sections);
    $entries = array_map(fn($entry) => trim((string) $entry), $entries);

    if (in_array('*', $entries, true) || in_array(NETHVOICE_SECTION_PREFIX . NETHVOICE_SUPERADMIN, $entries, true)) {
        return [NETHVOICE_SUPERADMIN => 'write'];
    }

    $levels = [];
    foreach (NETHVOICE_SECTIONS as $section) {
        if (in_array(NETHVOICE_SECTION_PREFIX . $section, $entries, true)) {
            $levels[$section] = 'write';
        } elseif (in_array(NETHVOICE_SECTION_PREFIX . $section . NETHVOICE_READ_SUFFIX, $entries, true)) {
            $levels[$section] = 'read';
        }
    }

    return $levels;
}

function nethvoiceParseSections($sections): array
{
    return array_keys(nethvoiceSectionLevels($sections));
}

function nethvoiceReadOnlySections($sections): array
{
    return array_keys(array_filter(nethvoiceSectionLevels($sections), fn($level) => $level === 'read'));
}

function nethvoiceWritableSections($sections): array
{
    return array_keys(array_filter(nethvoiceSectionLevels($sections), fn($level) => $level === 'write'));
}

function nethvoicePermissionsFor(array $user): array
{
    return nethvoiceParseSections($user['sections'] ?? '');
}

function nethvoiceIsDomainOnlyPath(string $path): bool
{
    $path = rawurldecode($path);
    $path = str_starts_with($path, '/freepbx/rest/') ? substr($path, strlen('/freepbx/rest')) : $path;
    if ($path === NETHVOICE_V2_PREFIX || str_starts_with($path, NETHVOICE_V2_PREFIX . '/')) {
        return true;
    }
    foreach (NETHVOICE_DOMAIN_ONLY_PATHS as $prefix) {
        if ($path === $prefix || str_starts_with($path, $prefix . '/')) {
            return true;
        }
    }

    return false;
}

function nethvoiceLocalAccountAllowed(array $permissions, string $path): bool
{
    return $permissions === [NETHVOICE_SUPERADMIN] && !nethvoiceIsDomainOnlyPath($path);
}

function nethvoiceTwoFactorSetupAllows(string $method, string $path): bool
{
    return in_array(nethvoiceRuleMethod($method) . ' ' . $path, NETHVOICE_TWO_FACTOR_SETUP_ROUTES, true);
}

function nethvoiceApiKeyPermissions(array $ownerPermissions): array
{
    return $ownerPermissions === [NETHVOICE_SUPERADMIN] ? NETHVOICE_SECTIONS : $ownerPermissions;
}

function nethvoiceIsV2Pattern(string $pattern): bool
{
    return str_starts_with($pattern, NETHVOICE_V2_PREFIX . '/');
}

function nethvoiceApiKeyAllows(string $mode, string $method, string $pattern): bool
{
    if (nethvoiceIsV2Pattern($pattern)) {
        $route = nethvoiceV2RouteFor($method, $pattern);
        if ($route === null || !empty($route['session_only'])) {
            return false;
        }
    }
    $prefixed = nethvoiceIsV2Pattern($pattern) ? substr($pattern, strlen(NETHVOICE_V2_PREFIX)) : $pattern;
    foreach (NETHVOICE_API_KEY_SESSION_ONLY_PATHS as $prefix) {
        if ($prefixed === $prefix || str_starts_with($prefixed, $prefix . '/')) {
            return false;
        }
    }
    $method = nethvoiceRuleMethod($method);
    if ($mode === 'read') {
        return !nethvoiceNeedsWriteAccess($method, $pattern);
    }

    return $mode === 'write' && $method !== 'DELETE';
}

/**
 * Whether a caller authenticated as $kind (AuthMiddleware: 'session' for a local account of the previous
 * interface, 'domain_admin', 'api_key') may reach the route $pattern. Version 2 is decided elsewhere.
 * Fails closed: only a local account reaches version 1, apart from the short list above.
 */
function nethvoiceV1Allows($kind, string $method, string $pattern): bool
{
    if (nethvoiceIsV2Pattern($pattern) || $kind === 'session') {
        return true;
    }

    return $kind === 'domain_admin'
        && in_array(nethvoiceRuleMethod($method) . ' ' . $pattern, NETHVOICE_V1_DOMAIN_SESSION_ROUTES, true);
}

function nethvoiceNeedsWriteAccess(string $method, string $pattern): bool
{
    $method = nethvoiceRuleMethod($method);
    if (nethvoiceIsV2Pattern($pattern)) {
        $v2 = nethvoiceV2RouteFor($method, $pattern);

        return $v2 === null || ($method !== 'GET' && empty($v2['read_access'])) || !empty($v2['write_access']);
    }

    $route = $method . ' ' . $pattern;

    return ($method !== 'GET' && !in_array($route, NETHVOICE_READ_ACCESS_ROUTES, true)) || in_array($route, NETHVOICE_WRITE_ACCESS_ROUTES, true);
}

function nethvoiceNormalizeAccess($rule): array
{
    return ['sections' => is_string($rule) ? [$rule] : $rule];
}

function nethvoiceRuleMethod(string $method): string
{
    $method = strtoupper($method);

    return $method === 'HEAD' ? 'GET' : $method;
}

function nethvoiceRouteAccess(string $method, string $pattern): array
{
    if (nethvoiceIsV2Pattern($pattern)) {
        $route = nethvoiceV2RouteFor($method, $pattern);

        return ['sections' => $route === null ? [] : $route['access']];
    }
    $key = nethvoiceRuleMethod($method) . ' ' . $pattern;
    if (array_key_exists($key, NETHVOICE_ROUTE_RULES)) {
        return nethvoiceNormalizeAccess(NETHVOICE_ROUTE_RULES[$key]);
    }

    $match = null;
    foreach (NETHVOICE_PREFIX_RULES as $prefix => $rule) {
        if ($pattern !== $prefix && !str_starts_with($pattern, $prefix . '/')) {
            continue;
        }
        if ($match === null || strlen($prefix) > strlen($match)) {
            $match = $prefix;
        }
    }

    return nethvoiceNormalizeAccess($match === null ? NETHVOICE_SUPERADMIN : NETHVOICE_PREFIX_RULES[$match]);
}

function nethvoiceIsAllowed(array $permissions, string $method, string $pattern, array $readOnly = [], bool $freepbx = false): bool
{
    if (nethvoiceIsV2Pattern($pattern) && nethvoiceV2RouteFor($method, $pattern) === null) {
        return false;
    }
    if (in_array(NETHVOICE_SUPERADMIN, $permissions, true)) {
        return true;
    }
    if (!$permissions) {
        return false;
    }

    $access = nethvoiceRouteAccess($method, $pattern);
    if (in_array(NETHVOICE_V2_FREEPBX_ACCESS, $access['sections'], true)) {
        return $freepbx;
    }
    if (in_array(NETHVOICE_LOOKUP, $access['sections'], true)) {
        return true;
    }

    $granted = nethvoiceNeedsWriteAccess($method, $pattern) ? array_diff($permissions, $readOnly) : $permissions;

    return (bool) array_intersect($access['sections'], $granted);
}

function nethvoiceRequestPermissions(ServerRequestInterface $request): array
{
    return (array) $request->getAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, []);
}

function nethvoiceRequestReadOnly(ServerRequestInterface $request): array
{
    return (array) $request->getAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, []);
}

function nethvoiceRequestIsSuperadmin(ServerRequestInterface $request): bool
{
    return in_array(NETHVOICE_SUPERADMIN, nethvoiceRequestPermissions($request), true);
}

function nethvoiceRequestHasSection(ServerRequestInterface $request, string $section): bool
{
    $permissions = nethvoiceRequestPermissions($request);

    return in_array(NETHVOICE_SUPERADMIN, $permissions, true)
        || (in_array($section, $permissions, true) && !in_array($section, nethvoiceRequestReadOnly($request), true));
}

function nethvoiceRequestUsesReadKey(ServerRequestInterface $request): bool
{
    $key = $request->getAttribute(NETHVOICE_API_KEY_ATTRIBUTE);

    return is_array($key) && ($key['mode'] ?? '') !== 'write';
}

function nethvoiceForbidden(ResponseInterface $response, ?string $field = null): ResponseInterface
{
    $body = ['message' => 'Forbidden: missing permission'];
    if ($field !== null) {
        $body['field'] = $field;
    }
    $response->getBody()->write(json_encode($body));

    return $response->withStatus(403)->withHeader('Content-Type', 'application/json;charset=utf-8');
}

function nethvoiceBadRequest(ResponseInterface $response): ResponseInterface
{
    $response->getBody()->write(json_encode(['message' => 'Bad request: invalid parameters']));

    return $response->withStatus(400)->withHeader('Content-Type', 'application/json;charset=utf-8');
}

function nethvoiceRequestBody(ServerRequestInterface $request)
{
    $parsed = $request->getParsedBody();
    if ($parsed !== null) {
        return $parsed;
    }
    $stream = $request->getBody();
    $contents = (string) $stream;
    if ($stream->isSeekable()) {
        $stream->rewind();
    }
    $type = strtolower(trim(explode(';', $request->getHeaderLine('Content-Type'))[0]));
    if ($type === 'application/x-www-form-urlencoded') {
        parse_str($contents, $data);

        return $data;
    }
    if ($type === 'application/json' || preg_match('#^application/[^+/]+\+json$#', $type)) {
        $data = json_decode($contents, true);

        return is_array($data) ? $data : null;
    }

    return null;
}

interface NethvoiceLimitedAdminLookup
{
    public function builtinDbConnections(): array;

    public function dbConnection(int $id): ?array;

    public function customerCard(int $id): ?array;

    public function phonebookSource(string $id): ?array;

    public function cardTemplateExists(string $name): bool;
}

class NethvoiceDatabaseLookup implements NethvoiceLimitedAdminLookup
{
    public function __construct(
        private string $phonebookSourcesDir = '/etc/phonebook/sources.d',
        private string $cardTemplatesDir = '/var/lib/nethserver/nethcti/templates/customer_card'
    ) {
    }

    public function builtinDbConnections(): array
    {
        $sth = $this->cti()->prepare('SELECT * FROM user_dbconn WHERE id IN (1, 2)');
        $sth->execute();

        return array_values(array_filter($sth->fetchAll(\PDO::FETCH_ASSOC) ?: [], 'nethvoiceIsBuiltinDbConnection'));
    }

    public function dbConnection(int $id): ?array
    {
        $sth = $this->cti()->prepare('SELECT * FROM user_dbconn WHERE id = ?');
        $sth->execute([$id]);
        $row = $sth->fetch(\PDO::FETCH_ASSOC);

        return is_array($row) ? $row : null;
    }

    public function customerCard(int $id): ?array
    {
        $sth = $this->cti()->prepare('SELECT id, query, dbconn_id FROM customer_card WHERE id = ?');
        $sth->execute([$id]);
        $row = $sth->fetch(\PDO::FETCH_ASSOC);

        return is_array($row) ? $row : null;
    }

    public function phonebookSource(string $id): ?array
    {
        if (!nethvoiceIsValidPhonebookSourceId($id)) {
            return null;
        }
        $file = $this->phonebookSourcesDir . '/' . $id . '.json';
        if (!is_file($file)) {
            return null;
        }
        $config = json_decode((string) file_get_contents($file), true);

        return is_array($config) && is_array($config[$id] ?? null) ? $config[$id] : null;
    }

    public function cardTemplateExists(string $name): bool
    {
        return nethvoiceIsValidCardTemplate($name) && is_file($this->cardTemplatesDir . '/' . $name . '.ejs');
    }

    private function cti()
    {
        if (!class_exists('NethCTI')) {
            require_once __DIR__ . '/libCTI.php';
        }

        return NethCTI::Database();
    }
}

function nethvoiceUsesBuiltinDbConnection(?int $id, NethvoiceLimitedAdminLookup $lookup): bool
{
    if ($id === null) {
        return false;
    }
    $connection = $lookup->dbConnection($id);

    return $connection !== null && nethvoiceTargetsBuiltinDbConnection($connection);
}

function nethvoiceCustomerCardCreateStatus($body, NethvoiceLimitedAdminLookup $lookup): ?int
{
    if (!is_array($body)) {
        return 400;
    }
    $dbconn = nethvoiceDbConnectionId($body['dbconn_id'] ?? null);
    if ($dbconn === null) {
        return 400;
    }

    return nethvoiceUsesBuiltinDbConnection($dbconn, $lookup) ? 403 : null;
}

function nethvoiceCustomerCardUpdateStatus($id, $body, NethvoiceLimitedAdminLookup $lookup): ?int
{
    $id = nethvoiceDbConnectionId($id);
    if ($id === null || !is_array($body) || !$body) {
        return 400;
    }
    if (array_diff(array_keys($body), [...NETHVOICE_CUSTOMER_CARD_FIELDS, 'profiles'])) {
        return 400;
    }
    foreach (NETHVOICE_CUSTOMER_CARD_FIELDS as $field) {
        if (array_key_exists($field, $body) && !is_scalar($body[$field])) {
            return 400;
        }
    }
    if (array_key_exists('profiles', $body) && !is_array($body['profiles'])) {
        return 400;
    }
    $storedDbconn = null;
    $stored = $lookup->customerCard($id);
    if ($stored !== null) {
        $storedDbconn = nethvoiceDbConnectionId($stored['dbconn_id'] ?? null);
    }
    $dbconn = $storedDbconn;
    if (array_key_exists('dbconn_id', $body)) {
        $dbconn = nethvoiceDbConnectionId($body['dbconn_id']);
        if ($dbconn === null) {
            return 400;
        }
    }
    $queryChanged = array_key_exists('query', $body)
        && ($stored === null || base64_decode((string) $body['query']) !== (string) ($stored['query'] ?? ''));
    if (($queryChanged || $dbconn !== $storedDbconn) && nethvoiceUsesBuiltinDbConnection($dbconn, $lookup)) {
        return 403;
    }

    return null;
}

function nethvoiceDbConnectionSaveStatus($id, $body, NethvoiceLimitedAdminLookup $lookup): ?int
{
    if (!is_array($body)) {
        return 400;
    }
    $target = $body;
    if ($id !== null) {
        $id = nethvoiceDbConnectionId($id);
        if ($id === null) {
            return 400;
        }
        $stored = $lookup->dbConnection($id);
        if ($stored !== null && nethvoiceTargetsBuiltinDbConnection($stored)) {
            return 403;
        }
        $target = array_merge($stored ?? [], $body, ['id' => $id]);
    }

    return nethvoiceTargetsBuiltinDbConnection($target) ? 403 : null;
}

function nethvoicePhonebookSourceSaveStatus($id, $body, NethvoiceLimitedAdminLookup $lookup): ?int
{
    if ($id !== null && !nethvoiceIsValidPhonebookSourceId($id)) {
        return 400;
    }
    if (!is_array($body) || (array_key_exists('dbtype', $body) && !is_string($body['dbtype']))) {
        return 400;
    }
    if (nethvoicePhonebookDatabaseTargetStatus($body, $id === null ? null : $lookup->phonebookSource($id)) !== null) {
        return 403;
    }
    if (array_key_exists('mapping', $body) && !nethvoiceIsValidPhonebookMapping($body['mapping'])) {
        return 400;
    }

    return null;
}

function nethvoicePhonebookSourceStatus($id): ?int
{
    return nethvoiceIsValidPhonebookSourceId($id) ? null : 400;
}

function nethvoiceCustomerCardPreviewStatus($body, NethvoiceLimitedAdminLookup $lookup): ?int
{
    if (!is_array($body)) {
        return 400;
    }
    $dbconn = nethvoiceDbConnectionId($body['dbconn_id'] ?? null);
    if ($dbconn === null) {
        return 400;
    }

    return nethvoiceUsesBuiltinDbConnection($dbconn, $lookup) ? 403 : null;
}

function nethvoiceDbConnectionTestStatus($body, NethvoiceLimitedAdminLookup $lookup): ?int
{
    if (!is_array($body)) {
        return 400;
    }
    $id = $body['id'] ?? null;

    return nethvoiceDbConnectionSaveStatus($id === '' ? null : $id, $body, $lookup);
}

function nethvoiceDbConnectionDeleteStatus($id, NethvoiceLimitedAdminLookup $lookup): ?int
{
    $id = nethvoiceDbConnectionId($id);
    if ($id === null) {
        return 400;
    }
    $stored = $lookup->dbConnection($id);

    return $stored !== null && nethvoiceTargetsBuiltinDbConnection($stored) ? 403 : null;
}

function nethvoiceLimitedAdminRequestStatus(ServerRequestInterface $request, string $pattern, array $arguments, NethvoiceLimitedAdminLookup $lookup): ?int
{
    if (nethvoiceIsV2Pattern($pattern)) {
        $check = nethvoiceV2RouteFor($request->getMethod(), $pattern)['limited_check'] ?? null;

        return $check === null ? null : $check($request, $arguments, $lookup);
    }
    switch (nethvoiceRuleMethod($request->getMethod()) . ' ' . $pattern) {
        case 'GET /mobiles/{username}':
            return nethvoiceIsValidUsername($arguments['username'] ?? null) ? null : 400;
        case 'GET /cti/customer_card':
            return array_diff(array_keys($request->getQueryParams()), NETHVOICE_CUSTOMER_CARD_FILTERS) ? 400 : null;
        case 'POST /cti/customer_card':
            return nethvoiceCustomerCardCreateStatus(nethvoiceRequestBody($request), $lookup);
        case 'PUT /cti/customer_card/{id}':
            return nethvoiceCustomerCardUpdateStatus($arguments['id'] ?? null, nethvoiceRequestBody($request), $lookup);
        case 'POST /cti/dbconn':
            return nethvoiceDbConnectionSaveStatus(null, nethvoiceRequestBody($request), $lookup);
        case 'PUT /cti/dbconn/{id}':
            return nethvoiceDbConnectionSaveStatus($arguments['id'] ?? '', nethvoiceRequestBody($request), $lookup);
        case 'POST /cti/dbconn/test':
            return nethvoiceDbConnectionTestStatus(nethvoiceRequestBody($request), $lookup);
        case 'DELETE /cti/dbconn/{id}':
            return nethvoiceDbConnectionDeleteStatus($arguments['id'] ?? null, $lookup);
        case 'POST /cti/customer_card/preview':
            return nethvoiceCustomerCardPreviewStatus(nethvoiceRequestBody($request), $lookup);
        case 'POST /phonebook/config[/{id}]':
            return nethvoicePhonebookSourceSaveStatus($arguments['id'] ?? null, nethvoiceRequestBody($request), $lookup);
        case 'DELETE /phonebook/config/{id}':
        case 'POST /phonebook/syncnow/{id}':
            return nethvoicePhonebookSourceStatus($arguments['id'] ?? null);
    }

    return null;
}

function nethvoiceLimitedAdminForbiddenField(string $method, string $pattern): ?string
{
    return match (nethvoiceRuleMethod($method) . ' ' . $pattern) {
        'POST /cti/dbconn', 'PUT /cti/dbconn/{id}', 'POST /cti/dbconn/test' => 'host',
        default => null,
    };
}

function nethvoiceLimitedAdminResponseFilter(string $method, string $pattern): ?callable
{
    if (nethvoiceIsV2Pattern($pattern)) {
        $filter = nethvoiceV2RouteFor($method, $pattern)['limited_filter'] ?? null;

        return $filter === null ? null : fn($data) => $filter($data);
    }
    return match (nethvoiceRuleMethod($method) . ' ' . $pattern) {
        'GET /csv/csvexport' => fn($data) => nethvoiceBase64CsvWithoutColumn($data, NETHVOICE_CSV_PASSWORD_COLUMN),
        'GET /voicemails', 'GET /phonebook/ldap' => fn($data) => nethvoiceWithoutFieldInEach($data, NETHVOICE_SECRET_FIELDS[$pattern]),
        'GET /voicemails/{extension}' => fn($data) => nethvoiceWithoutField($data, NETHVOICE_SECRET_FIELDS['/voicemails']),
        default => null,
    };
}

class PermissionMiddleware implements MiddlewareInterface
{
    private const PUBLIC_ROUTES = ['POST /testauth', 'POST /signin'];

    private NethvoiceLimitedAdminLookup $lookup;

    public function __construct(private ResponseFactoryInterface $responseFactory, ?NethvoiceLimitedAdminLookup $lookup = null)
    {
        $this->lookup = $lookup ?? new NethvoiceDatabaseLookup();
    }

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        $route = RouteContext::fromRequest($request)->getRoute();
        if ($route === null || !$this->isAllowed($request, $route)) {
            return nethvoiceForbidden($this->responseFactory->createResponse());
        }
        if (nethvoiceRequestIsSuperadmin($request) || $this->isPublic($request, $route)) {
            return $handler->handle($request);
        }

        $pattern = $route->getPattern();
        $status = nethvoiceLimitedAdminRequestStatus($request, $pattern, $route->getArguments(), $this->lookup);
        if ($status === 403) {
            return nethvoiceForbidden($this->responseFactory->createResponse(), nethvoiceLimitedAdminForbiddenField($request->getMethod(), $pattern));
        }
        if ($status !== null) {
            return nethvoiceBadRequest($this->responseFactory->createResponse());
        }

        $response = $handler->handle($request);
        $filter = nethvoiceLimitedAdminResponseFilter($request->getMethod(), $pattern);

        return $filter === null ? $response : $this->filterResponse($response, $filter);
    }

    private function filterResponse(ResponseInterface $response, callable $filter): ResponseInterface
    {
        if ($response->getStatusCode() !== 200) {
            return $response;
        }
        $data = json_decode((string) $response->getBody());
        if (json_last_error() !== JSON_ERROR_NONE) {
            return $this->responseFactory->createResponse(500);
        }
        $filtered = $this->responseFactory->createResponse(200);
        foreach ($response->getHeaders() as $name => $values) {
            if (strtolower($name) !== 'content-length') {
                $filtered = $filtered->withHeader($name, $values);
            }
        }
        $filtered->getBody()->write(json_encode($filter($data)));

        return $filtered;
    }

    private function isPublic(ServerRequestInterface $request, RouteInterface $route): bool
    {
        return in_array(nethvoiceRuleMethod($request->getMethod()) . ' ' . $route->getPattern(), self::PUBLIC_ROUTES, true);
    }

    private function isAllowed(ServerRequestInterface $request, RouteInterface $route): bool
    {
        if ($this->isPublic($request, $route)) {
            return true;
        }
        if (!nethvoiceV1Allows($request->getAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE), $request->getMethod(), $route->getPattern())) {
            return false;
        }
        $key = $request->getAttribute(NETHVOICE_API_KEY_ATTRIBUTE);
        if (is_array($key) && !nethvoiceApiKeyAllows((string) ($key['mode'] ?? ''), $request->getMethod(), $route->getPattern())) {
            return false;
        }

        return nethvoiceIsAllowed(
            nethvoiceRequestPermissions($request),
            strtoupper($request->getMethod()),
            $route->getPattern(),
            nethvoiceRequestReadOnly($request),
            $request->getAttribute(NETHVOICE_FREEPBX_ATTRIBUTE) === true
        );
    }
}
