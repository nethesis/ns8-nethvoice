<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/account.php';
require_once __DIR__ . '/../../lib/libAdmins.php';
require_once __DIR__ . '/../../lib/libAdminPhone.php';

const NETHVOICE_V2_SHELL_COMPONENT = 'SHELL';

function nethvoiceV2Me(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'signed-in administrator read', ['me' => [
        'username' => (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, ''),
        'permissions' => array_values(nethvoiceRequestPermissions($request)),
        'read_only' => array_values(nethvoiceRequestReadOnly($request)),
        'administrator' => $request->getAttribute(NETHVOICE_ADMINISTRATOR_ATTRIBUTE) === true,
        'two_factor_required' => $request->getAttribute(NETHVOICE_TWO_FACTOR_REQUIRED_ATTRIBUTE) === true,
        'two_factor_setup_required' => $request->getAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE) === true,
        'freepbx_access' => $request->getAttribute(NETHVOICE_FREEPBX_ATTRIBUTE) === true,
    ]]);
}

function nethvoiceV2SignOut(Request $request, Response $response, array $args): Response
{
    nethvoiceV2AccountNoBody($request);
    if (session_status() !== PHP_SESSION_ACTIVE) {
        session_start();
    }
    unset($_SESSION['AMP_user']);
    $username = (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');
    adminsDefault()->signOut($username);
    nethvoiceV2Log('INFO', NETHVOICE_V2_SHELL_COMPONENT, "$username signed out");

    return nethvoiceV2Ok($response, 'signed out');
}

function nethvoiceV2AdminPhone(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    $username = (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');

    return nethvoiceV2Ok($response, 'administrator phone read', ['admin_phone' => adminPhoneStatus($username)]);
}

function nethvoiceV2OpenAdminPhoneSession(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['display_name', 'holder_token', 'take_over']);
    $name = $body['display_name'] ?? null;
    $token = $body['holder_token'] ?? null;
    $takeOver = $body['take_over'] ?? false;
    try {
        adminPhoneNormalizeName($name);
    } catch (InvalidArgumentException $e) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('display_name', is_string($name) && mb_strlen($name, 'UTF-8') > ADMINPHONE_NAME_MAX_LENGTH ? 'too_long' : 'invalid_format')]);
    }
    $errors = [];
    if ($token !== null && (!is_string($token) || preg_match('/^[0-9a-f]{32,64}$/', $token) !== 1)) {
        $errors[] = nethvoiceV2FieldError('holder_token', 'invalid_format');
    }
    if (!is_bool($takeOver)) {
        $errors[] = nethvoiceV2FieldError('take_over', 'invalid_format');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $username = (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');
    // Every administrator opens its own phone: take_over takes it from another browser of the same user.
    // A read-only administrator gets its phone too, but a rename reloads the PBX: refused.
    $readOnly = adminPhoneReadOnlyCaller(nethvoiceRequestPermissions($request), nethvoiceRequestReadOnly($request));
    try {
        $result = adminPhoneLocked(fn() => adminPhoneSession($_ENV, $name, ADMINPHONE_AUTH_CONF, $username, $token, $takeOver, null, $readOnly));
    } catch (AdminPhoneInUseException $e) {
        nethvoiceV2Fail(409, 'administrator phone in use elsewhere', 'admin_phone_in_use');
    } catch (AdminPhoneExhaustedException $e) {
        nethvoiceV2Fail(409, 'no free number for the administrator phone', 'admin_phone_numbers_exhausted');
    } catch (AdminPhoneReadOnlyException $e) {
        nethvoiceV2Fail(403, 'read-only administrators cannot rename the administrator phone', 'read_only');
    }
    if ($result['changed']) {
        adminPhoneReload();
        nethvoiceV2Log('INFO', NETHVOICE_V2_SHELL_COMPONENT, 'administrator phone ' . $result['session']['extension'] . " prepared for $username");
    }

    return nethvoiceV2Created($response, 'administrator phone session opened', ['session' => $result['session']]);
}
