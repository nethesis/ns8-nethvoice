<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libExtensions.php';
require_once __DIR__ . '/../../lib/libPhones.php';
require_once __DIR__ . '/../../lib/libPhoneKeyLabels.php';

const NETHVOICE_V2_PHONES_COMPONENT = 'PHONES';
const NETHVOICE_V2_PHONES_MAC = '/^[0-9A-Fa-f]{2}([-:]?)[0-9A-Fa-f]{2}(\1[0-9A-Fa-f]{2}){4}$/D';
const NETHVOICE_V2_PHONES_EXTENSION = '/^[0-9]+$/D';
const NETHVOICE_V2_PHONES_MODEL_MAX = 100;
const NETHVOICE_V2_PHONES_PASSWORD_MAX = 255;
const NETHVOICE_V2_PHONES_WEB_USER = 'admin';

function nethvoiceV2PhonesApply(): void
{
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

function nethvoiceV2PhonesCompactMac($value): ?string
{
    if (!is_string($value) || preg_match(NETHVOICE_V2_PHONES_MAC, $value) !== 1) {
        return null;
    }

    return strtoupper(str_replace(['-', ':'], '', $value));
}

function nethvoiceV2PhonesDatabaseMac(string $compact): string
{
    return implode(':', str_split($compact, 2));
}

function nethvoiceV2PhonesPublicMac(string $compact): string
{
    return implode('-', str_split($compact, 2));
}

function nethvoiceV2PhonesMacArg(array $args): string
{
    $compact = nethvoiceV2PhonesCompactMac($args['mac'] ?? null);
    if ($compact === null) {
        nethvoiceV2Fail(400, 'invalid mac');
    }

    return $compact;
}

function nethvoiceV2PhonesText($value): bool
{
    return is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) !== 1;
}

function nethvoiceV2PhonesModelError($value): ?array
{
    if (!is_string($value)) {
        return nethvoiceV2FieldError('model', $value === null ? 'required' : 'invalid_format');
    }
    if (trim($value) === '') {
        return nethvoiceV2FieldError('model', 'required');
    }
    if (strlen($value) > NETHVOICE_V2_PHONES_MODEL_MAX) {
        return nethvoiceV2FieldError('model', 'too_long');
    }
    if (!nethvoiceV2PhonesText($value)) {
        return nethvoiceV2FieldError('model', 'invalid_format');
    }

    return null;
}

function nethvoiceV2PhonesEmptyBody(Request $request): void
{
    $body = nethvoiceV2Body($request, []);
    if ($body !== []) {
        nethvoiceV2Invalid(array_map(fn($key) => nethvoiceV2FieldError((string) $key, 'unknown_field'), array_keys($body)));
    }
}

function nethvoiceV2PhonesEntry(string $compact): array
{
    $entry = phonesInventoryEntry(nethvoiceV2PhonesDatabaseMac($compact));
    if ($entry === null) {
        nethvoiceV2Fail(404, 'phone not found', 'phone_not_found');
    }

    return $entry;
}

function nethvoiceV2PhonesRelease(array $extensions, string $mac): void
{
    foreach ($extensions as $extension) {
        if (!phonesDeleteExtension($extension)) {
            nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "cannot delete the extension $extension of the phone $mac");
            nethvoiceV2Fail(500, 'cannot delete the extension of the phone', 'extension_not_released');
        }
    }
}

function nethvoiceV2AddPhone(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['mac', 'model']);
    $errors = [];
    $compact = nethvoiceV2PhonesCompactMac($body['mac'] ?? null);
    if ($compact === null) {
        $errors[] = nethvoiceV2FieldError('mac', isset($body['mac']) ? 'invalid_format' : 'required', is_scalar($body['mac'] ?? null) ? $body['mac'] : null);
    } elseif ((hexdec(substr($compact, 0, 2)) & 1) === 1 || $compact === '000000000000') {
        $errors[] = nethvoiceV2FieldError('mac', 'not_unicast', $body['mac']);
    }
    $modelError = nethvoiceV2PhonesModelError($body['model'] ?? null);
    if ($modelError !== null) {
        $errors[] = $modelError;
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $mac = nethvoiceV2PhonesDatabaseMac($compact);
    $public = nethvoiceV2PhonesPublicMac($compact);
    $entry = phonesInventoryEntry($mac);
    if ($entry !== null && $entry['extensions'] !== []) {
        nethvoiceV2Fail(409, 'the phone is assigned to a user', 'phone_assigned');
    }
    if (!phonesAddToInventory($mac, $body['model'])) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "cannot add the phone $public");
        nethvoiceV2Fail(500, 'cannot add the phone');
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "phone $public added");

    return nethvoiceV2Created($response, 'phone added', ['mac' => $public]);
}

function nethvoiceV2UpdatePhone(Request $request, Response $response, array $args): Response
{
    $compact = nethvoiceV2PhonesMacArg($args);
    $body = nethvoiceV2Body($request, ['model', 'encrypted']);
    if ($body === []) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('model', 'required')]);
    }
    $errors = [];
    if (array_key_exists('model', $body) && $body['model'] !== null) {
        $modelError = nethvoiceV2PhonesModelError($body['model']);
        if ($modelError !== null) {
            $errors[] = $modelError;
        }
    }
    if (array_key_exists('encrypted', $body) && !is_bool($body['encrypted'])) {
        $errors[] = nethvoiceV2FieldError('encrypted', 'invalid_format');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $public = nethvoiceV2PhonesPublicMac($compact);
    $entry = nethvoiceV2PhonesEntry($compact);
    if (array_key_exists('encrypted', $body) && $entry['extensions'] === []) {
        nethvoiceV2Fail(409, 'the phone is not assigned to a user', 'phone_not_assigned');
    }
    if (array_key_exists('model', $body)) {
        phonesSetModel(nethvoiceV2PhonesDatabaseMac($compact), $body['model']);
        nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "model of the phone $public changed");
    }
    if (array_key_exists('encrypted', $body)) {
        foreach ($entry['extensions'] as $extension) {
            phonesSetEncryption($extension, $body['encrypted'] ? 1 : 0);
        }
        nethvoiceV2PhonesApply();
        nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, 'encryption of the phone ' . $public . ($body['encrypted'] ? ' enabled' : ' disabled'));
    }

    return nethvoiceV2Ok($response, 'phone updated');
}

function nethvoiceV2DeletePhone(Request $request, Response $response, array $args): Response
{
    $compact = nethvoiceV2PhonesMacArg($args);
    $public = nethvoiceV2PhonesPublicMac($compact);
    $entry = phonesInventoryEntry(nethvoiceV2PhonesDatabaseMac($compact));
    if ($entry === null) {
        return nethvoiceV2Ok($response, 'phone not found');
    }
    phonesRemoveFromInventory(nethvoiceV2PhonesDatabaseMac($compact));
    $released = true;
    foreach ($entry['extensions'] as $extension) {
        $released = phonesDeleteExtension($extension) && $released;
    }
    nethvoiceV2PhonesApply();
    if (!$released) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "phone $public removed, its extensions not deleted");
        nethvoiceV2Fail(500, 'cannot delete the extension of the phone', 'extension_not_released');
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "phone $public removed");

    return nethvoiceV2Ok($response, 'phone removed');
}

function nethvoiceV2AssignPhone(Request $request, Response $response, array $args): Response
{
    $compact = nethvoiceV2PhonesMacArg($args);
    $body = nethvoiceV2Body($request, ['main_extension', 'encrypted']);
    $errors = [];
    $mainExtension = $body['main_extension'] ?? null;
    if (!is_string($mainExtension) || preg_match(NETHVOICE_V2_PHONES_EXTENSION, $mainExtension) !== 1) {
        $errors[] = nethvoiceV2FieldError('main_extension', $mainExtension === null ? 'required' : 'invalid_format', is_scalar($mainExtension) ? $mainExtension : null);
    }
    if (!is_bool($body['encrypted'] ?? null)) {
        $errors[] = nethvoiceV2FieldError('encrypted', array_key_exists('encrypted', $body) ? 'invalid_format' : 'required');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    if (isMainExtension($mainExtension) !== true) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('main_extension', 'not_found', $mainExtension)]);
    }
    $public = nethvoiceV2PhonesPublicMac($compact);
    $mac = nethvoiceV2PhonesDatabaseMac($compact);
    $entry = nethvoiceV2PhonesEntry($compact);
    $srtp = $body['encrypted'] ? 1 : 0;
    foreach ($entry['extensions'] as $extension) {
        if ((string) getMainExtension($extension) === $mainExtension) {
            phonesSetEncryption($extension, $srtp);
            nethvoiceV2PhonesApply();

            return nethvoiceV2Ok($response, 'phone already assigned', ['extension' => $extension]);
        }
    }
    $webPassword = getDefaultPhoneWebPassword();
    if ($webPassword === '') {
        nethvoiceV2Fail(503, 'the default web password of the phones is not available', 'phone_defaults_unavailable');
    }
    [$assigned, $result] = phonesAssignToMainExtension($mainExtension, $mac, $entry['model'], null, NETHVOICE_V2_PHONES_WEB_USER, $webPassword, true);
    if ($assigned === false) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "cannot assign the phone $public to $mainExtension: $result");
        nethvoiceV2PhonesApply();
        nethvoiceV2Fail(500, 'cannot assign the phone');
    }
    $extension = (string) $result;
    phonesSetEncryption($extension, $srtp);
    $previous = array_values(array_diff($entry['extensions'], [$extension]));
    try {
        nethvoiceV2PhonesRelease($previous, $public);
    } finally {
        nethvoiceV2PhonesApply();
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "phone $public assigned to $mainExtension with the extension $extension");

    return nethvoiceV2Ok($response, 'phone assigned', ['extension' => $extension]);
}

function nethvoiceV2UnassignPhone(Request $request, Response $response, array $args): Response
{
    $compact = nethvoiceV2PhonesMacArg($args);
    $public = nethvoiceV2PhonesPublicMac($compact);
    $entry = nethvoiceV2PhonesEntry($compact);
    if ($entry['extensions'] === []) {
        return nethvoiceV2Ok($response, 'phone not assigned');
    }
    try {
        nethvoiceV2PhonesRelease($entry['extensions'], $public);
    } finally {
        nethvoiceV2PhonesApply();
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "phone $public unassigned");

    return nethvoiceV2Ok($response, 'phone unassigned');
}

function nethvoiceV2ReconfigurePhone(Request $request, Response $response, array $args): Response
{
    $compact = nethvoiceV2PhonesMacArg($args);
    nethvoiceV2PhonesEmptyBody($request);
    $public = nethvoiceV2PhonesPublicMac($compact);
    $entry = nethvoiceV2PhonesEntry($compact);
    if ($entry['extensions'] === []) {
        nethvoiceV2Fail(409, 'the phone is not assigned to a user', 'phone_not_assigned');
    }
    foreach ($entry['extensions'] as $extension) {
        try {
            phonesReconfigureExtension($extension);
        } catch (RuntimeException $e) {
            nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "cannot reconfigure the phone $public: " . $e->getMessage());
            nethvoiceV2Fail(502, 'asterisk did not send the reconfiguration');
        }
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "phone $public reconfigured");

    return nethvoiceV2Ok($response, 'reconfiguration sent');
}

function nethvoiceV2RegisterPhoneRemoteProvisioning(Request $request, Response $response, array $args): Response
{
    $compact = nethvoiceV2PhonesMacArg($args);
    nethvoiceV2PhonesEmptyBody($request);
    $public = nethvoiceV2PhonesPublicMac($compact);
    nethvoiceV2PhonesEntry($compact);
    try {
        $url = tancrediFirstAccessUrl($public, new TancrediKeyLabelsClient());
    } catch (Throwable $e) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "cannot read the provisioning URL of the phone $public: " . $e->getMessage());
        nethvoiceV2Fail(503, 'the provisioning service is not available');
    }
    if ($url === null) {
        nethvoiceV2Fail(409, 'the phone has no provisioning URL', 'provisioning_url_missing');
    }
    $result = setFalconieriRPS($public, $url);
    $status = (int) ($result['httpCode'] ?? 0);
    if ($status === 400 && ($result['error'] ?? null) === 'provider_not_supported') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('mac', 'vendor_not_supported', $public)]);
    }
    if ($status < 200 || $status >= 300) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_PHONES_COMPONENT, "remote provisioning refused the phone $public with HTTP $status");
        nethvoiceV2Fail(502, 'the remote provisioning service refused the phone');
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, "phone $public registered to the remote provisioning service");

    return nethvoiceV2Ok($response, 'phone registered to the remote provisioning service');
}

function nethvoiceV2SetPhonesAdminPassword(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['password']);
    $password = $body['password'] ?? null;
    if (!is_string($password) || $password === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('password', $password === null || $password === '' ? 'required' : 'invalid_format')]);
    }
    if (strlen($password) > NETHVOICE_V2_PHONES_PASSWORD_MAX) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('password', 'too_long')]);
    }
    if (!nethvoiceV2PhonesText($password)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('password', 'invalid_format')]);
    }
    phonesSetWebPassword($password);
    nethvoiceV2PhonesApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_PHONES_COMPONENT, 'web administrator password of the phones changed');

    return nethvoiceV2Ok($response, 'web administrator password changed');
}
