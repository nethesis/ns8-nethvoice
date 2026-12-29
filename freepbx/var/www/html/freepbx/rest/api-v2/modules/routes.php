<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libVisualPlan.php';
require_once __DIR__ . '/../../lib/libRoutes.php';
require_once __DIR__ . '/../../lib/libSettings.php';
require_once __DIR__ . '/../../lib/libFreepbxSession.php';
require_once __DIR__ . '/../../lib/libDestinations.php';

const NETHVOICE_V2_ROUTES_COMPONENT = 'ROUTES';
const NETHVOICE_V2_ROUTES_DID_MAX = 50;
const NETHVOICE_V2_VISUAL_PLAN_CHANGE_KEYS = ['type', 'ref', 'is_new', 'data'];

function nethvoiceV2RoutesApply(): void
{
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

function nethvoiceV2RoutesId(array $args): int
{
    $value = (string) ($args['id'] ?? '');
    if (preg_match('/^[1-9][0-9]{0,9}$/D', $value) !== 1) {
        nethvoiceV2Fail(400, 'invalid id');
    }

    return (int) $value;
}

function nethvoiceV2RoutesTrunkIds(array $body, array &$errors): array
{
    $ids = $body['trunk_ids'] ?? null;
    if (!array_key_exists('trunk_ids', $body)) {
        $errors[] = nethvoiceV2FieldError('trunk_ids', 'required');
        return [];
    }
    if (!is_array($ids) || !array_is_list($ids)) {
        $errors[] = nethvoiceV2FieldError('trunk_ids', 'invalid_format');
        return [];
    }
    $known = array_map(fn($trunk) => (int) $trunk['trunkid'], FreePBX::Core()->listTrunks());
    foreach ($ids as $id) {
        if (!is_int($id) || $id < 1) {
            $errors[] = nethvoiceV2FieldError('trunk_ids', 'invalid_format', is_scalar($id) ? $id : null);
            return [];
        }
        if (!in_array($id, $known, true)) {
            $errors[] = nethvoiceV2FieldError('trunk_ids', 'not_found', $id);
            return [];
        }
    }
    if (count(array_unique($ids)) !== count($ids)) {
        $errors[] = nethvoiceV2FieldError('trunk_ids', 'invalid_format');
        return [];
    }

    return $ids;
}

function nethvoiceV2OutboundRoutes(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $routes = array_map(fn($route) => [
        'id' => (int) $route['route_id'],
        'name' => (string) $route['name'],
        'trunks' => array_map(fn($trunk) => ['id' => (int) $trunk['trunkid'], 'name' => (string) ($trunk['name'] ?? '')], $route['trunks']),
    ], outboundRoutesList());

    return nethvoiceV2Ok($response, 'outbound routes listed', ['routes' => $routes]);
}

function nethvoiceV2OutboundRouteTemplates(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $defaults = outboundRoutesDefaults();
    $templates = [];
    foreach ($defaults as $locale => $routes) {
        $templates[] = ['locale' => (string) $locale, 'routes' => array_column($routes, 'name')];
    }
    $first = reset($defaults);
    $trunks = $first ? array_map(fn($trunk) => ['id' => (int) $trunk['trunkid'], 'name' => (string) $trunk['name']], $first[0]['trunks'] ?? []) : [];

    return nethvoiceV2Ok($response, 'outbound route templates listed', ['templates' => $templates, 'trunks' => $trunks]);
}

function nethvoiceV2CreateDefaultOutboundRoutes(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['locale', 'trunk_ids']);
    $errors = [];
    $locale = $body['locale'] ?? null;
    $defaults = outboundRoutesDefaults();
    if (!is_string($locale) || $locale === '') {
        $errors[] = nethvoiceV2FieldError('locale', 'required');
    } elseif (!array_key_exists($locale, $defaults)) {
        $errors[] = nethvoiceV2FieldError('locale', 'not_found', $locale);
    }
    $trunkIds = nethvoiceV2RoutesTrunkIds($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    if (FreePBX::Core()->getAllRoutes()) {
        nethvoiceV2Fail(409, 'outbound routes already exist', 'routes_already_exist');
    }
    $names = outboundRoutesSortDefaultNames(array_column($defaults[$locale], 'name'));
    $trunks = array_map(fn($id) => ['trunkid' => $id], $trunkIds);
    outboundRoutesAddDefaults($locale, array_map(fn($name) => ['name' => $name, 'trunks' => $trunks], $names), outboundRoutesLocaleRows($locale), 'bottom');
    nethvoiceV2RoutesApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_ROUTES_COMPONENT, 'default outbound routes of ' . $locale . ' created: ' . implode(', ', $names));

    return nethvoiceV2Created($response, 'default outbound routes created', ['names' => $names]);
}

function nethvoiceV2ReplaceDefaultOutboundRoutes(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['locale', 'trunk_ids', 'force']);
    $errors = [];
    $locale = $body['locale'] ?? null;
    $defaults = outboundRoutesDefaults();
    if (!is_string($locale) || $locale === '') {
        $errors[] = nethvoiceV2FieldError('locale', 'required');
    } elseif (!array_key_exists($locale, $defaults)) {
        $errors[] = nethvoiceV2FieldError('locale', 'not_found', $locale);
    }
    $trunkIds = nethvoiceV2RoutesTrunkIds($body, $errors);
    $force = $body['force'] ?? false;
    if (!is_bool($force)) {
        $errors[] = nethvoiceV2FieldError('force', 'invalid_format', is_scalar($force) ? $force : null);
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $names = outboundRoutesSortDefaultNames(array_column($defaults[$locale], 'name'));
    $routes = FreePBX::Core()->getAllRoutes() ?: [];
    $current = outboundRoutesUntouchedLocale($routes);
    if ($routes && $current === $locale) {
        return nethvoiceV2Ok($response, 'default outbound routes unchanged', ['names' => $names, 'replaced' => false]);
    }
    if ($routes && $current === null && !$force) {
        nethvoiceV2Fail(409, 'outbound routes were modified', 'routes_modified');
    }
    outboundRoutesReplaceDefaults($locale, $names, $trunkIds);
    nethvoiceV2RoutesApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_ROUTES_COMPONENT, 'outbound routes replaced with the defaults of ' . $locale . ': ' . implode(', ', $names));

    return nethvoiceV2Ok($response, 'default outbound routes replaced', ['names' => $names, 'replaced' => true]);
}

function nethvoiceV2SetOutboundRouteTrunks(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2RoutesId($args);
    $body = nethvoiceV2Body($request, ['trunk_ids']);
    $errors = [];
    $trunkIds = nethvoiceV2RoutesTrunkIds($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    if (!in_array($id, array_map(fn($route) => (int) $route['route_id'], FreePBX::Core()->getAllRoutes()), true)) {
        nethvoiceV2Fail(404, 'outbound route not found', 'route_not_found');
    }
    outboundRoutesSetTrunks($id, $trunkIds);
    nethvoiceV2RoutesApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_ROUTES_COMPONENT, "outbound route $id trunks set to [" . implode(',', $trunkIds) . ']');

    return nethvoiceV2Ok($response, 'outbound route trunks saved');
}

function nethvoiceV2InboundRoutes(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $text = fn($value) => $value === null ? '' : trim((string) $value);
    $routes = array_map(fn($route) => [
        'did' => $text($route['extension'] ?? ''),
        'cid' => $text($route['cidnum'] ?? ''),
        'description' => $text($route['description'] ?? ''),
        'destination' => $text($route['destination'] ?? ''),
    ], array_values(FreePBX::Core()->getAllDIDs('extension') ?: []));
    $destinations = [];
    foreach (nethvoiceDestinationsWithoutLinks() as $destination => $item) {
        $item = is_array($item) ? $item : [];
        $destinations[] = [
            'destination' => (string) $destination,
            'description' => $text($item['description'] ?? ''),
            'category' => $text(($item['category'] ?? '') !== '' ? $item['category'] : ($item['name'] ?? '')),
        ];
    }

    return nethvoiceV2Ok($response, 'inbound routes listed', ['routes' => $routes, 'destinations' => $destinations]);
}

function nethvoiceV2DeleteInboundRoute(Request $request, Response $response, array $args): Response
{
    $query = nethvoiceV2Query($request, ['did', 'cid']);
    $errors = [];
    if (!array_key_exists('did', $query)) {
        $errors[] = nethvoiceV2FieldError('did', 'required');
    }
    foreach (['did', 'cid'] as $key) {
        $value = $query[$key] ?? '';
        if (strlen($value) > NETHVOICE_V2_ROUTES_DID_MAX) {
            $errors[] = nethvoiceV2FieldError($key, 'too_long');
        } elseif (preg_match('/[\x00-\x1F\x7F]/', $value) === 1) {
            $errors[] = nethvoiceV2FieldError($key, 'invalid_format');
        }
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $did = $query['did'];
    $cid = $query['cid'] ?? '';
    if (!inboundRoutesDelete($did, $cid)) {
        nethvoiceV2Fail(404, 'inbound route not found', 'route_not_found');
    }
    nethvoiceV2RoutesApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_ROUTES_COMPONENT, "inbound route $did/$cid deleted");

    return nethvoiceV2Ok($response, 'inbound route deleted');
}

function nethvoiceV2VisualPlanSnake(string $key): string
{
    if (preg_match('/^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+$/D', $key) !== 1) {
        return $key;
    }

    return strtolower(preg_replace('/[A-Z]/', '_$0', $key));
}

function nethvoiceV2VisualPlanCamel(string $key): string
{
    return preg_replace_callback('/_([a-z])/', fn($match) => strtoupper($match[1]), $key);
}

function nethvoiceV2VisualPlanIsSnake(string $key): bool
{
    return preg_match('/^[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*$/D', $key) === 1;
}

function nethvoiceV2VisualPlanOut($value)
{
    if (!is_array($value)) {
        return $value;
    }
    $mapped = [];
    foreach ($value as $key => $item) {
        $mapped[is_string($key) ? nethvoiceV2VisualPlanSnake($key) : $key] = nethvoiceV2VisualPlanOut($item);
    }

    return $mapped;
}

function nethvoiceV2VisualPlanIn($value, string $path, array &$invalid)
{
    if (!is_array($value)) {
        return $value;
    }
    $mapped = [];
    foreach ($value as $key => $item) {
        $child = $path === '' ? (string) $key : $path . '.' . $key;
        if (is_string($key) && !nethvoiceV2VisualPlanIsSnake($key)) {
            $invalid[] = $child;
            continue;
        }
        $mapped[is_string($key) ? nethvoiceV2VisualPlanCamel($key) : $key] = nethvoiceV2VisualPlanIn($item, $child, $invalid);
    }

    return $mapped;
}

function nethvoiceV2VisualPlanPath(string $path): string
{
    return implode('.', array_map('nethvoiceV2VisualPlanSnake', explode('.', $path)));
}

function nethvoiceV2VisualPlanErrors(array $errors, bool $withRefs): array
{
    return array_map(function ($error) use ($withRefs) {
        $field = (string) $error['field'];
        $entry = nethvoiceV2FieldError($withRefs ? nethvoiceV2VisualPlanPath($field) : $field, (string) $error['message']);
        if ($withRefs) {
            $entry['ref'] = (string) $error['ref'];
            $entry['object_type'] = nethvoiceV2VisualPlanSnake((string) $error['type']);
        }
        return $entry;
    }, $errors);
}

function nethvoiceV2VisualPlanResult(array $result, bool $withRefs): void
{
    if ($result['status'] === 400 || $result['status'] === 422) {
        $errors = nethvoiceV2VisualPlanErrors($result['body']['errors'] ?? [], $withRefs);
        if (!$errors) {
            nethvoiceV2Fail(500, 'the visual plan could not be saved');
        }
        nethvoiceV2Invalid($errors);
    }
    if ($result['status'] >= 300) {
        nethvoiceV2Fail(500, 'the visual plan could not be saved');
    }
}

function nethvoiceV2VisualPlan(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    visualplan_include_modules();
    $plan = visualplan_load();
    $layouts = $plan['layouts'] ?? new stdClass();
    unset($plan['layouts']);
    $plan = nethvoiceV2VisualPlanOut($plan);
    $plan['unavailable'] = array_map(fn($key) => nethvoiceV2VisualPlanSnake((string) $key), $plan['unavailable'] ?? []);
    $plan['layouts'] = $layouts;

    return nethvoiceV2Ok($response, 'visual plan read', ['visual_plan' => $plan]);
}

function nethvoiceV2VisualPlanChangeError(array $change, string $key, string $code): array
{
    return nethvoiceV2FieldError($key, $code) + [
        'ref' => is_string($change['ref'] ?? null) ? $change['ref'] : '',
        'object_type' => is_string($change['type'] ?? null) ? $change['type'] : '',
    ];
}

function nethvoiceV2SaveVisualPlan(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['changes']);
    $errors = [];
    $changes = $body['changes'] ?? null;
    if (is_array($changes) && array_is_list($changes)) {
        foreach ($changes as $index => $change) {
            if (!is_array($change)) {
                continue;
            }
            foreach (array_diff(array_map('strval', array_keys($change)), NETHVOICE_V2_VISUAL_PLAN_CHANGE_KEYS) as $key) {
                $errors[] = nethvoiceV2VisualPlanChangeError($change, $key, 'unknown_field');
            }
            if (is_string($change['type'] ?? null)) {
                if (!nethvoiceV2VisualPlanIsSnake($change['type'])) {
                    $errors[] = nethvoiceV2VisualPlanChangeError($change, 'type', 'invalid');
                }
                $change['type'] = nethvoiceV2VisualPlanCamel($change['type']);
            }
            if (array_key_exists('is_new', $change)) {
                $change['isNew'] = $change['is_new'];
                unset($change['is_new']);
            }
            if (is_array($change['data'] ?? null)) {
                $invalid = [];
                $change['data'] = nethvoiceV2VisualPlanIn($change['data'], '', $invalid);
                foreach ($invalid as $key) {
                    $errors[] = nethvoiceV2VisualPlanChangeError($body['changes'][$index], $key, 'unknown_field');
                }
            }
            $changes[$index] = $change;
        }
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    visualplan_include_modules();
    $result = visualplan_save(array_key_exists('changes', $body) ? ['changes' => $changes] : []);
    nethvoiceV2VisualPlanResult($result, true);
    if ($result['reload']) {
        nethvoiceV2RoutesApply();
    }
    $refs = (array) $result['body']['refs'];
    nethvoiceV2Log('INFO', NETHVOICE_V2_ROUTES_COMPONENT, 'visual plan saved: ' . count($changes) . ' changes');

    return nethvoiceV2Ok($response, 'visual plan saved', ['refs' => (object) array_map('strval', $refs)]);
}

function nethvoiceV2SaveVisualPlanLayout(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['route', 'positions']);
    $result = visualplan_save_layout($body);
    nethvoiceV2VisualPlanResult($result, false);

    return nethvoiceV2Ok($response, 'visual plan layout saved');
}

function nethvoiceV2UploadRecording(Request $request, Response $response, array $args): Response
{
    $type = strtolower(trim(explode(';', $request->getHeaderLine('Content-Type'))[0]));
    if ($type !== 'multipart/form-data') {
        nethvoiceV2Fail(400, 'the recording must be sent as multipart/form-data');
    }
    $fields = $request->getParsedBody();
    $fields = is_array($fields) ? $fields : [];
    $unknown = array_diff(array_map('strval', array_keys($fields)), ['name']);
    $unknown = array_merge($unknown, array_diff(array_map('strval', array_keys($request->getUploadedFiles())), ['file']));
    if ($unknown) {
        nethvoiceV2Invalid(array_map(fn($key) => nethvoiceV2FieldError($key, 'unknown_field'), array_values($unknown)));
    }
    visualplan_include_modules();
    $result = visualplan_upload_recording($request->getUploadedFiles()['file'] ?? null, $fields['name'] ?? null);
    nethvoiceV2VisualPlanResult($result, false);
    $recording = $result['body'];
    nethvoiceV2Log('INFO', NETHVOICE_V2_ROUTES_COMPONENT, 'recording ' . (int) $recording['id'] . ' uploaded');

    return nethvoiceV2Created($response, 'recording uploaded', ['recording' => [
        'id' => (int) $recording['id'],
        'name' => (string) $recording['name'],
        'description' => (string) $recording['description'],
    ]]);
}

function nethvoiceV2PbxLanguage(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $languages = settingsPbxLanguages();
    $default = array_keys(array_filter($languages, fn($language) => $language['default']));

    return nethvoiceV2Ok($response, 'pbx language read', [
        'language' => $default[0] ?? null,
        'languages' => array_map('strval', array_keys($languages)),
    ]);
}

function nethvoiceV2OpenFreepbxSession(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Body($request, []);
    // The route rules already require the own session of the administrator or of a full access
    // administrator that is not read-only: checked again here, because the FreePBX GUI gives full access
    // to the PBX and is out of reach of every later check.
    if ($request->getAttribute(NETHVOICE_FREEPBX_ATTRIBUTE) !== true || $request->getAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE) !== 'domain_admin'
        || $request->getAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE) === true) {
        nethvoiceV2Fail(403, 'forbidden');
    }
    $username = (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');
    $dbh = FreePBX::Database();
    if ((new FreepbxAccounts($dbh))->ensure($username) === null) {
        nethvoiceV2Fail(403, 'forbidden');
    }
    $row = freepbxSessionLookup($dbh, $username);
    if ($row === null) {
        nethvoiceV2Fail(403, 'forbidden');
    }
    freepbxOpenSession(freepbxSessionBindingOf($username, (string) $row['password_sha1'], $row['key_issued_at']));

    return nethvoiceV2Created($response, 'freepbx session opened');
}
