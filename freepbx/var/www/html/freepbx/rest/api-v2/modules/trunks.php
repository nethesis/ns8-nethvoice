<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libTrunks.php';
require_once __DIR__ . '/../../lib/libGateways.php';
require_once __DIR__ . '/../../lib/libExtensions.php';
require_once __DIR__ . '/../../lib/gateway/functions.inc.php';

const NETHVOICE_V2_TRUNKS_COMPONENT = 'TRUNKS';
const NETHVOICE_V2_TRUNK_NAME = '/^[A-Za-z0-9_.-]{1,50}$/D';
const NETHVOICE_V2_TRUNK_PHONE = '/^\+?[0-9]{1,32}$/D';
const NETHVOICE_V2_TRUNK_CODEC = '/^[a-z0-9_]{1,32}$/D';
const NETHVOICE_V2_TRUNK_TEXT_MAX = 255;
const NETHVOICE_V2_TRUNK_CODECS_MAX = 20;
const NETHVOICE_V2_GATEWAY_LINE_NUMBER = '/^(\+?[0-9]{1,32})?$/D';
const NETHVOICE_V2_GATEWAY_EXTENSION = '/^[0-9]{1,20}$/D';
const NETHVOICE_V2_GATEWAY_HOST = '/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/D';
const NETHVOICE_V2_GATEWAY_ISDN_MODES = ['pp', 'pmp'];
const NETHVOICE_V2_GATEWAY_XML_MANUFACTURERS = ['grandstream'];
const NETHVOICE_V2_GATEWAY_FIELDS = ['mac', 'ip_address', 'netmask', 'network_gateway', 'pbx_address', 'isdn_ports', 'fxo_ports', 'fxs_ports'];

function nethvoiceV2TrunksApply(): void
{
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

function nethvoiceV2TrunksId(array $args): int
{
    $value = (string) ($args['id'] ?? '');
    if (preg_match('/^[1-9][0-9]{0,9}$/D', $value) !== 1) {
        nethvoiceV2Fail(400, 'invalid id');
    }

    return (int) $value;
}

function nethvoiceV2TrunksText($value): ?string
{
    if ($value === null || $value === false) {
        return null;
    }
    $text = trim((string) $value);

    return $text === '' ? null : $text;
}

function nethvoiceV2TrunksCodecList($codecs): array
{
    return array_values(array_filter(array_map('trim', explode(',', (string) $codecs)), 'strlen'));
}

function nethvoiceV2Trunk(array $trunk, array $details): array
{
    return [
        'id' => (int) $trunk['trunkid'],
        'name' => (string) ($trunk['name'] ?? ''),
        'technology' => strtolower((string) ($trunk['tech'] ?? '')),
        'provider' => nethvoiceV2TrunksText($trunk['provider'] ?? null),
        'phone_number' => nethvoiceV2TrunksText($trunk['outcid'] ?? null),
        'username' => nethvoiceV2TrunksText($details['username'] ?? null),
        'sip_server' => nethvoiceV2TrunksText($details['sip_server'] ?? null),
        'codecs' => nethvoiceV2TrunksCodecList($details['codecs'] ?? ''),
        'context' => nethvoiceV2TrunksText($details['context'] ?? null),
        'disabled' => ($trunk['disabled'] ?? 'off') === 'on',
    ];
}

function nethvoiceV2TrunksDetails($trunkid): array
{
    $details = FreePBX::Core()->getTrunkDetails($trunkid);

    return is_array($details) ? $details : [];
}

function nethvoiceV2TrunksHasControls(string $value): bool
{
    return preg_match('/[\x00-\x1F\x7F]/', $value) === 1;
}

function nethvoiceV2TrunksSecret(array $body, string $key, array &$errors): ?string
{
    if (!array_key_exists($key, $body)) {
        return null;
    }
    $value = $body[$key];
    if (!is_string($value) || trim($value) === '') {
        $errors[] = nethvoiceV2FieldError($key, 'required');
    } elseif (strlen($value) > NETHVOICE_V2_TRUNK_TEXT_MAX) {
        $errors[] = nethvoiceV2FieldError($key, 'too_long');
    } elseif (nethvoiceV2TrunksHasControls($value)) {
        $errors[] = nethvoiceV2FieldError($key, 'invalid_format');
    }

    return is_string($value) ? $value : null;
}

function nethvoiceV2TrunksUsername(array $body, array &$errors): ?string
{
    if (!array_key_exists('username', $body)) {
        return null;
    }
    $value = $body['username'];
    if (!is_string($value) || trim($value) === '') {
        $errors[] = nethvoiceV2FieldError('username', 'required');
        return null;
    }
    $value = trim($value);
    if (strlen($value) > NETHVOICE_V2_TRUNK_TEXT_MAX) {
        $errors[] = nethvoiceV2FieldError('username', 'too_long');
    } elseif (nethvoiceV2TrunksHasControls($value)) {
        $errors[] = nethvoiceV2FieldError('username', 'invalid_format');
    }

    return $value;
}

function nethvoiceV2TrunksPhone(array $body, array &$errors): ?string
{
    if (!array_key_exists('phone_number', $body)) {
        return null;
    }
    $value = $body['phone_number'];
    if (!is_string($value) || trim($value) === '') {
        $errors[] = nethvoiceV2FieldError('phone_number', 'required');
        return null;
    }
    $value = trim($value);
    if (preg_match(NETHVOICE_V2_TRUNK_PHONE, $value) !== 1) {
        $errors[] = nethvoiceV2FieldError('phone_number', 'invalid_format', $value);
    }

    return $value;
}

function nethvoiceV2TrunksCodecs(array $body, array &$errors): ?array
{
    if (!array_key_exists('codecs', $body)) {
        return null;
    }
    $codecs = $body['codecs'];
    if (!is_array($codecs) || !array_is_list($codecs) || count($codecs) > NETHVOICE_V2_TRUNK_CODECS_MAX) {
        $errors[] = nethvoiceV2FieldError('codecs', 'invalid_format');
        return null;
    }
    foreach ($codecs as $codec) {
        if (!is_string($codec) || preg_match(NETHVOICE_V2_TRUNK_CODEC, $codec) !== 1) {
            $errors[] = nethvoiceV2FieldError('codecs', 'invalid_format', is_scalar($codec) ? $codec : null);
            return null;
        }
    }

    return array_values(array_unique($codecs));
}

function nethvoiceV2TrunksForce(array $body, array &$errors): ?bool
{
    if (!array_key_exists('force_codecs', $body)) {
        return null;
    }
    if (!is_bool($body['force_codecs'])) {
        $errors[] = nethvoiceV2FieldError('force_codecs', 'invalid_format');
        return null;
    }

    return $body['force_codecs'];
}

function nethvoiceV2TrunksEditable(int $id): array
{
    $trunk = FreePBX::Core()->getTrunkByID($id);
    if (!is_array($trunk) || $trunk === []) {
        nethvoiceV2Fail(404, 'trunk not found', 'trunk_not_found');
    }
    if (trunksManagedByAgents($trunk, nethvoiceV2TrunksDetails($id))) {
        nethvoiceV2Fail(409, 'the trunk is managed by the voice agents', 'managed_by_agents');
    }
    if (in_array((string) $id, gatewayTrunkIds(), true)) {
        nethvoiceV2Fail(409, 'the trunk is managed by its gateway', 'managed_by_gateway');
    }

    return $trunk;
}

function nethvoiceV2Trunks(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $trunks = [];
    foreach (FreePBX::Core()->listTrunks() as $trunk) {
        $trunks[] = nethvoiceV2Trunk($trunk, nethvoiceV2TrunksDetails($trunk['trunkid']));
    }

    return nethvoiceV2Ok($response, 'trunks listed', ['trunks' => $trunks]);
}

function nethvoiceV2CreateTrunk(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['provider', 'name', 'username', 'password', 'phone_number', 'codecs', 'force_codecs']);
    $errors = [];
    foreach (['provider', 'name', 'username', 'password', 'phone_number'] as $field) {
        if (!array_key_exists($field, $body)) {
            $errors[] = nethvoiceV2FieldError($field, 'required');
        }
    }
    $provider = $body['provider'] ?? null;
    if (array_key_exists('provider', $body) && (!is_string($provider) || !in_array($provider, array_column(trunksProviders(), 'provider'), true))) {
        $errors[] = nethvoiceV2FieldError('provider', is_string($provider) && $provider !== '' ? 'not_found' : 'required', is_string($provider) ? $provider : null);
    }
    $name = is_string($body['name'] ?? null) ? trim($body['name']) : null;
    if (array_key_exists('name', $body)) {
        if ($name === null || $name === '') {
            $errors[] = nethvoiceV2FieldError('name', 'required');
        } elseif (mb_strlen($name, 'UTF-8') > 50) {
            $errors[] = nethvoiceV2FieldError('name', 'too_long');
        } elseif (preg_match(NETHVOICE_V2_TRUNK_NAME, $name) !== 1) {
            $errors[] = nethvoiceV2FieldError('name', 'invalid_format', $name);
        } elseif (in_array(strtolower($name), array_map(fn($trunk) => strtolower((string) $trunk['name']), FreePBX::Core()->listTrunks()), true)) {
            $errors[] = nethvoiceV2FieldError('name', 'already_exists', $name);
        }
    }
    $username = nethvoiceV2TrunksUsername($body, $errors);
    $password = nethvoiceV2TrunksSecret($body, 'password', $errors);
    $phone = nethvoiceV2TrunksPhone($body, $errors);
    $codecs = nethvoiceV2TrunksCodecs($body, $errors) ?? [];
    $force = nethvoiceV2TrunksForce($body, $errors) ?? false;
    if ($force && $codecs === [] && !array_filter($errors, fn($error) => $error['key'] === 'codecs')) {
        $errors[] = nethvoiceV2FieldError('codecs', 'required');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $id = trunksCreate([
        'provider' => $provider,
        'name' => $name,
        'username' => $username,
        'password' => $password,
        'phone' => $phone,
        'codecs' => $codecs,
        'forceCodec' => $force,
    ]);
    if ($id === false) {
        nethvoiceV2Fail(500, 'cannot create the trunk');
    }
    nethvoiceV2TrunksApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "trunk $id created");

    return nethvoiceV2Created($response, 'trunk created', ['id' => (int) $id]);
}

function nethvoiceV2UpdateTrunk(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2TrunksId($args);
    $body = nethvoiceV2Body($request, ['username', 'password', 'phone_number', 'codecs', 'force_codecs']);
    $errors = [];
    $username = nethvoiceV2TrunksUsername($body, $errors);
    $password = nethvoiceV2TrunksSecret($body, 'password', $errors);
    $phone = nethvoiceV2TrunksPhone($body, $errors);
    $codecs = nethvoiceV2TrunksCodecs($body, $errors);
    $force = nethvoiceV2TrunksForce($body, $errors);
    if ($force !== null && $codecs === null && !array_key_exists('codecs', $body)) {
        $errors[] = nethvoiceV2FieldError('codecs', 'required');
    } elseif ($force === true && $codecs === []) {
        $errors[] = nethvoiceV2FieldError('codecs', 'required');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    nethvoiceV2TrunksEditable($id);
    if (!trunksIsPjsip($id)) {
        nethvoiceV2Fail(409, 'only PJSIP trunks can be changed', 'unsupported_technology');
    }
    $changes = array_filter([
        'username' => $username,
        'password' => $password,
        'phone' => $phone,
        'codecs' => $codecs,
    ], fn($value) => $value !== null);
    if ($changes === []) {
        return nethvoiceV2Ok($response, 'trunk unchanged');
    }
    if (isset($changes['codecs'])) {
        $changes['forceCodec'] = $force ?? false;
    }
    trunksUpdate($id, $changes);
    nethvoiceV2TrunksApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "trunk $id updated: " . implode(', ', array_keys(array_diff_key($changes, ['forceCodec' => true]))));

    return nethvoiceV2Ok($response, 'trunk updated');
}

function nethvoiceV2DeleteTrunk(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2TrunksId($args);
    nethvoiceV2TrunksEditable($id);
    trunksDelete($id);
    nethvoiceV2TrunksApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "trunk $id deleted");

    return nethvoiceV2Ok($response, 'trunk deleted');
}

function nethvoiceV2Providers(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $providers = array_map(fn($provider) => [
        'provider' => (string) $provider['provider'],
        'description' => nethvoiceV2TrunksText($provider['description'] ?? null),
        'codecs' => nethvoiceV2TrunksCodecList($provider['codecs'] ?? ''),
        'sip_server' => nethvoiceV2TrunksText($provider['sip_server'] ?? null),
    ], trunksProviders());

    return nethvoiceV2Ok($response, 'providers listed', ['providers' => $providers]);
}

function nethvoiceV2Codecs(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'codecs listed', ['codecs' => array_column(trunksVoipCodecs(), 'codec')]);
}

function nethvoiceV2HostNetworks(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $networks = [];
    $decoded = trunksHostNetworks();
    foreach (is_array($decoded) ? $decoded : [] as $network) {
        $network = is_object($network) ? (array) $network : $network;
        if (!is_array($network)) {
            continue;
        }
        $networks[] = [
            'network' => is_string($network['network'] ?? null) ? $network['network'] : null,
            'ip' => is_string($network['ip'] ?? null) ? $network['ip'] : null,
            'netmask' => is_string($network['netmask'] ?? null) ? $network['netmask'] : null,
            'gateway' => is_string($network['gateway'] ?? null) && $network['gateway'] !== '' ? $network['gateway'] : null,
        ];
    }

    return nethvoiceV2Ok($response, 'host networks listed', ['networks' => $networks]);
}

function nethvoiceV2GatewayModelData(array $model): array
{
    return [
        'id' => (int) $model['id'],
        'manufacturer' => (string) $model['manufacturer'],
        'model' => (string) $model['model'],
        'description' => nethvoiceV2TrunksText($model['description'] ?? null),
        'isdn_ports' => (int) ($model['n_isdn_trunks'] ?? 0),
        'pri_ports' => (int) ($model['n_pri_trunks'] ?? 0),
        'fxo_ports' => (int) ($model['n_fxo_trunks'] ?? 0),
        'fxs_ports' => (int) ($model['n_fxs_ext'] ?? 0),
    ];
}

function nethvoiceV2GatewayModels(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $models = [];
    foreach (gatewayModelsByManufacturer() as $group) {
        foreach ($group as $model) {
            $models[] = nethvoiceV2GatewayModelData($model);
        }
    }

    return nethvoiceV2Ok($response, 'gateway models listed', [
        'models' => $models,
        'pbx_address' => nethvoiceV2TrunksText($_ENV['NETHVOICE_HOST'] ?? null),
    ]);
}

function nethvoiceV2Gateway(array $gateway): array
{
    $text = fn($value) => $value === null ? null : (string) $value;
    $ip = nethvoiceV2TrunksText($gateway['ipv4_new'] ?? null) ?? nethvoiceV2TrunksText($gateway['ipv4'] ?? null);

    return [
        'id' => (int) $gateway['id'],
        'name' => (string) ($gateway['name'] ?? ''),
        'model_id' => (int) ($gateway['model_id'] ?? $gateway['model'] ?? 0),
        'manufacturer' => nethvoiceV2TrunksText($gateway['manufacturer'] ?? null),
        'mac' => strtoupper((string) ($gateway['mac'] ?? '')),
        'ip_address' => $ip,
        'netmask' => nethvoiceV2TrunksText($gateway['netmask_green'] ?? null),
        'network_gateway' => nethvoiceV2TrunksText($gateway['gateway'] ?? null),
        'pbx_address' => nethvoiceV2TrunksText($gateway['ipv4_green'] ?? null),
        'isdn_ports' => array_map(fn($port) => ['trunk_id' => (int) $port['name'], 'mode' => ($port['type'] ?? '') === 'pmp' ? 'pmp' : 'pp'], $gateway['trunks_isdn'] ?? []),
        'pri_ports' => array_map(fn($port) => ['trunk_id' => (int) $port['linked_trunk']], $gateway['trunks_pri'] ?? []),
        'fxo_ports' => array_map(fn($port) => ['trunk_id' => (int) $port['linked_trunk'], 'number' => nethvoiceV2TrunksText($port['number'] ?? null)], $gateway['trunks_fxo'] ?? []),
        'fxs_ports' => array_map(fn($port) => ['extension' => $text($port['linked_extension'] ?? null)], $gateway['trunks_fxs'] ?? []),
    ];
}

function nethvoiceV2Gateways(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'gateways listed', ['gateways' => array_map('nethvoiceV2Gateway', gatewaysList())]);
}

function nethvoiceV2GatewaysIsIpv4($value): bool
{
    return is_string($value) && filter_var($value, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false;
}

function nethvoiceV2GatewaysIsNetmask($value): bool
{
    if (!nethvoiceV2GatewaysIsIpv4($value)) {
        return false;
    }
    $bits = implode('', array_map(fn($octet) => str_pad(decbin((int) $octet), 8, '0', STR_PAD_LEFT), explode('.', $value)));

    return preg_match('/^1+0*$/D', $bits) === 1;
}

function nethvoiceV2GatewaysMac($value): ?string
{
    if (!is_string($value)) {
        return null;
    }
    $digits = strtoupper(str_replace([':', '-', '.'], '', trim($value)));
    if (preg_match('/^[0-9A-F]{12}$/D', $digits) !== 1 || (hexdec(substr($digits, 0, 2)) & 1) === 1 || $digits === '000000000000') {
        return null;
    }

    return implode(':', str_split($digits, 2));
}

function nethvoiceV2GatewaysPorts(array $body, string $key, int $count, callable $item, array &$errors, bool $exact = true): array
{
    $ports = $body[$key] ?? [];
    if (!is_array($ports) || !array_is_list($ports) || ($exact ? count($ports) !== $count : count($ports) > $count)) {
        $errors[] = nethvoiceV2FieldError($key, 'invalid_format');
        return [];
    }
    $values = [];
    foreach ($ports as $index => $port) {
        $value = is_array($port) ? $item($port, "$key.$index", $errors) : null;
        if (!is_array($port)) {
            $errors[] = nethvoiceV2FieldError("$key.$index", 'invalid_format');
        }
        $values[] = $value;
    }

    return $values;
}

function nethvoiceV2GatewaysParams(array $body, array $model, $exceptId, array $currentFxs = []): array
{
    $errors = [];
    foreach (['mac', 'ip_address', 'netmask', 'network_gateway', 'pbx_address'] as $field) {
        if (!array_key_exists($field, $body) || $body[$field] === '' || $body[$field] === null) {
            $errors[] = nethvoiceV2FieldError($field, 'required');
        }
    }
    $mac = nethvoiceV2GatewaysMac($body['mac'] ?? null);
    if (array_key_exists('mac', $body) && $body['mac'] !== '' && $mac === null) {
        $errors[] = nethvoiceV2FieldError('mac', 'invalid_format', is_scalar($body['mac']) ? $body['mac'] : null);
    } elseif ($mac !== null && gatewayMacInUse($mac, $exceptId)) {
        $errors[] = nethvoiceV2FieldError('mac', 'already_exists', $mac);
    }
    foreach (['ip_address', 'network_gateway'] as $field) {
        if (!empty($body[$field]) && !nethvoiceV2GatewaysIsIpv4($body[$field])) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format', is_scalar($body[$field]) ? $body[$field] : null);
        }
    }
    if (!empty($body['netmask']) && !nethvoiceV2GatewaysIsNetmask($body['netmask'])) {
        $errors[] = nethvoiceV2FieldError('netmask', 'invalid_format', is_scalar($body['netmask']) ? $body['netmask'] : null);
    }
    $pbx = $body['pbx_address'] ?? null;
    if (!empty($pbx) && (!is_string($pbx) || preg_match(NETHVOICE_V2_GATEWAY_HOST, $pbx) !== 1 || (preg_match('/^[0-9.]+$/D', $pbx) === 1 && !nethvoiceV2GatewaysIsIpv4($pbx)))) {
        $errors[] = nethvoiceV2FieldError('pbx_address', 'invalid_format', is_scalar($pbx) ? $pbx : null);
    }
    $isdn = nethvoiceV2GatewaysPorts($body, 'isdn_ports', (int) $model['n_isdn_trunks'], function (array $port, string $key, array &$errors) {
        $mode = $port['mode'] ?? null;
        if (array_diff(array_keys($port), ['mode']) || !in_array($mode, NETHVOICE_V2_GATEWAY_ISDN_MODES, true)) {
            $errors[] = nethvoiceV2FieldError("$key.mode", 'invalid_format', is_scalar($mode) ? $mode : null);
        }
        return $mode;
    }, $errors);
    $fxo = nethvoiceV2GatewaysPorts($body, 'fxo_ports', (int) $model['n_fxo_trunks'], function (array $port, string $key, array &$errors) {
        $number = $port['number'] ?? '';
        $number = $number === null ? '' : $number;
        if (array_diff(array_keys($port), ['number']) || !is_string($number) || preg_match(NETHVOICE_V2_GATEWAY_LINE_NUMBER, $number) !== 1) {
            $errors[] = nethvoiceV2FieldError("$key.number", 'invalid_format', is_scalar($number) ? $number : null);
        }
        return is_string($number) ? $number : '';
    }, $errors);
    $fxs = nethvoiceV2GatewaysPorts($body, 'fxs_ports', (int) $model['n_fxs_ext'], function (array $port, string $key, array &$errors) use ($currentFxs) {
        $extension = $port['extension'] ?? null;
        if (array_diff(array_keys($port), ['extension']) || !is_string($extension) || preg_match(NETHVOICE_V2_GATEWAY_EXTENSION, $extension) !== 1) {
            $errors[] = nethvoiceV2FieldError("$key.extension", 'invalid_format', is_scalar($extension) ? $extension : null);
        } elseif (!in_array($extension, $currentFxs, true) && isMainExtension($extension) !== true) {
            $errors[] = nethvoiceV2FieldError("$key.extension", 'not_found', $extension);
        }
        return $extension;
    }, $errors, false);
    $seen = [];
    foreach ($fxs as $index => $extension) {
        if (is_string($extension) && isset($seen[$extension])) {
            $errors[] = nethvoiceV2FieldError("fxs_ports.$index.extension", 'already_exists', $extension);
        }
        $seen[(string) $extension] = true;
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $first = strtolower((string) $model['manufacturer']) === 'patton' ? 0 : 1;
    $port = fn(int $index) => $first + $index;
    $description = nethvoiceV2TrunksText($model['description'] ?? null) ?? (string) $model['model'];

    return [
        'name' => $model['manufacturer'] . '-' . $description,
        'model' => (string) $model['id'],
        'mac' => $mac,
        'ipv4' => '',
        'ipv4_new' => $body['ip_address'],
        'gateway' => $body['network_gateway'],
        'ipv4_green' => $pbx,
        'netmask_green' => $body['netmask'],
        'proxy' => 'sip:' . ($_ENV['PROXY_IP'] ?? '') . ':' . ($_ENV['PROXY_PORT'] ?? '') . ';lr',
        'trunks_isdn' => array_map(fn($index, $mode) => ['name' => $port($index), 'type' => $mode], array_keys($isdn), $isdn),
        'trunks_pri' => array_map(fn($index) => ['name' => $port($index)], array_keys(array_fill(0, (int) $model['n_pri_trunks'], null))),
        'trunks_fxo' => array_map(fn($index, $number) => ['name' => $port($index), 'number' => $number], array_keys($fxo), $fxo),
        'trunks_fxs' => array_map(fn($index, $extension) => ['name' => $port($index), 'linked_extension' => $extension], array_keys($fxs), $fxs),
    ];
}

function nethvoiceV2GatewaysSaved(array $result, string $what, ?string $mac = null): int
{
    if (!empty($result['status'])) {
        foreach ($result['warnings'] ?? [] as $warning) {
            nethvoiceV2Log('WARNING', NETHVOICE_V2_TRUNKS_COMPONENT, "$what: $warning");
        }
        return (int) $result['id'];
    }
    $message = (string) (($result['errors'] ?? [])[0] ?? 'cannot save the gateway');
    $status = (int) ($result['http_status'] ?? 500);
    if ($status === 404) {
        nethvoiceV2Fail(404, 'gateway not found', 'gateway_not_found');
    }
    if ($status === 409) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('mac', 'already_exists', $mac)]);
    }
    if ($status === 400) {
        nethvoiceV2Fail(400, $message, 'bad_request');
    }
    nethvoiceV2Log('ERROR', NETHVOICE_V2_TRUNKS_COMPONENT, "$what failed: $message");
    nethvoiceV2Fail(500, 'cannot save the gateway');
}

function nethvoiceV2CreateGateway(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, array_merge(['model_id'], NETHVOICE_V2_GATEWAY_FIELDS));
    $modelId = $body['model_id'] ?? null;
    if (!is_int($modelId) || $modelId < 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('model_id', array_key_exists('model_id', $body) ? 'invalid_format' : 'required')]);
    }
    $model = gatewayModel($modelId);
    if ($model === null) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('model_id', 'not_found', $modelId)]);
    }
    $params = nethvoiceV2GatewaysParams($body, $model, null);
    $id = nethvoiceV2GatewaysSaved(addEditGateway($params, true), 'gateway creation', $params['mac'] ?? null);
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "gateway $id created");

    return nethvoiceV2Created($response, 'gateway created', ['id' => $id]);
}

function nethvoiceV2UpdateGateway(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2TrunksId($args);
    $body = nethvoiceV2Body($request, NETHVOICE_V2_GATEWAY_FIELDS);
    $config = gatewayConfiguration($id);
    if ($config === null) {
        nethvoiceV2Fail(404, 'gateway not found', 'gateway_not_found');
    }
    $model = gatewayModel($config['model_id']);
    if ($model === null) {
        nethvoiceV2Fail(500, 'gateway model not found');
    }
    $current = array_column(array_filter(gatewaysList(), fn($gateway) => (string) $gateway['id'] === (string) $id), 'trunks_fxs');
    $currentFxs = array_map(fn($port) => (string) $port['linked_extension'], $current[0] ?? []);
    $params = nethvoiceV2GatewaysParams($body, $model, $id, $currentFxs);
    $params['name'] = $config['name'];
    nethvoiceV2GatewaysSaved(updateGateway($id, $params, true), "gateway $id update", $params['mac'] ?? null);
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "gateway $id updated");

    return nethvoiceV2Ok($response, 'gateway updated');
}

function nethvoiceV2DeleteGateway(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2TrunksId($args);
    if (!gatewayDelete($id)) {
        nethvoiceV2Fail(404, 'gateway not found', 'gateway_not_found');
    }
    nethvoiceV2TrunksApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "gateway $id deleted");

    return nethvoiceV2Ok($response, 'gateway deleted');
}

function nethvoiceV2GatewayConfiguration(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2TrunksId($args);
    $config = gatewayConfiguration($id);
    if ($config === null) {
        nethvoiceV2Fail(404, 'gateway not found', 'gateway_not_found');
    }
    $model = gatewayModel($config['model_id']);
    $content = gateway_generate_configuration_file($config['name'], $config['mac']);
    $base = preg_split('/\s+/', trim((string) $config['name']))[0] ?: 'gateway';
    $extension = in_array(strtolower((string) ($model['manufacturer'] ?? '')), NETHVOICE_V2_GATEWAY_XML_MANUFACTURERS, true) ? 'xml' : 'cfg';
    nethvoiceV2Log('INFO', NETHVOICE_V2_TRUNKS_COMPONENT, "gateway $id configuration downloaded");

    return nethvoiceV2Ok($response, 'gateway configuration generated', [
        'filename' => "$base.$extension",
        'content_type' => 'application/octet-stream',
        'content' => base64_encode((string) $content),
    ]);
}
