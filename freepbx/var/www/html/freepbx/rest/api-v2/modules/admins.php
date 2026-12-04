<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/account.php';

const NETHVOICE_V2_ADMINS_COMPONENT = 'ADMINS';
const NETHVOICE_V2_ADMINS_FIELDS = ['invalid_mail' => 'mail', 'password_rejected' => 'password'];

function nethvoiceV2AdminsResult(Response $response, array $result, string $message, ?callable $data = null): Response
{
    $code = is_array($result[1] ?? null) ? ($result[1]['code'] ?? null) : null;
    if (is_string($code) && isset(NETHVOICE_V2_ADMINS_FIELDS[$code]) && $result[0] < 500) {
        $result[0] = 400;
        $result[1]['field'] = NETHVOICE_V2_ADMINS_FIELDS[$code];
    }

    return nethvoiceV2AccountResult($response, $result, $message, $data);
}

function nethvoiceV2AdminsUsername(array $args): string
{
    $username = (string) ($args['username'] ?? '');
    if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1 || strlen($username) > USERS_ADMIN_MAX_LENGTH) {
        nethvoiceV2Fail(400, 'invalid username');
    }

    return $username;
}

function nethvoiceV2AdminsPermissions(array $body, array &$errors): void
{
    $permissions = $body['permissions'] ?? null;
    $allowed = array_merge([DOMAIN_ADMINS_FULL_ACCESS], NETHVOICE_SECTIONS);
    if (!array_key_exists('permissions', $body) || $permissions === []) {
        $errors[] = nethvoiceV2FieldError('permissions', 'required');
    } elseif (!is_array($permissions) || !array_is_list($permissions)
        || count($permissions) !== count(array_unique(array_map('json_encode', $permissions)))
        || array_filter($permissions, fn($permission) => !is_string($permission) || !in_array($permission, $allowed, true))
        || (in_array(DOMAIN_ADMINS_FULL_ACCESS, $permissions, true) && count($permissions) !== 1)) {
        $errors[] = nethvoiceV2FieldError('permissions', 'invalid_format');
    }
    if (array_key_exists('read_only', $body) && !is_bool($body['read_only'])) {
        $errors[] = nethvoiceV2FieldError('read_only', 'invalid_format');
    }
}

function nethvoiceV2AdminsNewAccount(array $body, array &$errors): void
{
    $username = $body['username'] ?? null;
    if (!is_string($username) || $username === '') {
        $errors[] = nethvoiceV2FieldError('username', 'required');
    } elseif (preg_match(DOMAIN_ADMINS_NEW_USERNAME_PATTERN, $username) !== 1) {
        $errors[] = nethvoiceV2FieldError('username', 'invalid_format', $username);
    }
    $name = $body['display_name'] ?? null;
    if (!is_string($name) || trim($name) === '') {
        $errors[] = nethvoiceV2FieldError('display_name', 'required');
    } elseif (!mb_check_encoding($name, 'UTF-8') || preg_match('/[\x00-\x1F\x7F]/', $name) === 1) {
        $errors[] = nethvoiceV2FieldError('display_name', 'invalid_format');
    } elseif (mb_strlen(trim($name), 'UTF-8') > DOMAIN_ADMINS_DISPLAY_NAME_MAX_LENGTH) {
        $errors[] = nethvoiceV2FieldError('display_name', 'too_long');
    }
    nethvoiceV2AccountString($body, 'password', USERS_ADMIN_MAX_LENGTH, $errors);
    if (array_key_exists('mail', $body)) {
        $mail = $body['mail'];
        if (!is_string($mail)) {
            $errors[] = nethvoiceV2FieldError('mail', 'invalid_format');
        } elseif (strlen(trim($mail)) > USERS_ADMIN_MAX_LENGTH) {
            $errors[] = nethvoiceV2FieldError('mail', 'too_long');
        } elseif (trim($mail) !== '' && filter_var(trim($mail), FILTER_VALIDATE_EMAIL) === false) {
            $errors[] = nethvoiceV2FieldError('mail', 'invalid_format', $mail);
        }
    }
    nethvoiceV2AdminsPermissions($body, $errors);
}

function nethvoiceV2AdminsSynchronize(array $result): void
{
    if ($result[0] === 201 && !usersAdminSynchronize()) {
        nethvoiceV2Log('WARNING', NETHVOICE_V2_ADMINS_COMPONENT, 'the new administrator ' . ($result[1]['username'] ?? '') . ' is not synchronized with the PBX users yet');
    }
}

function nethvoiceV2AccessControl(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $result = twoFactorAnnotateAdmins(domainAdminsDefault()->overview(nethvoiceV2AccountCaller($request)), twoFactorDefault());

    return nethvoiceV2AdminsResult($response, $result, 'administrators listed', fn($control) => ['access_control' => $control]);
}

function nethvoiceV2CreateAdmin(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['username', 'display_name', 'password', 'mail', 'permissions', 'read_only']);
    $errors = [];
    nethvoiceV2AdminsNewAccount($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $result = domainAdminsDefault()->create($body, nethvoiceV2AccountCaller($request));
    nethvoiceV2AdminsSynchronize($result);
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, 'administrator ' . $body['username'] . ' created', 'administrator ' . $body['username'] . ' not created');

    return nethvoiceV2AdminsResult($response, $result, 'administrator created', fn($admin) => ['admin' => $admin]);
}

function nethvoiceV2SetAdminPermissions(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    $body = nethvoiceV2Body($request, ['permissions', 'read_only']);
    $errors = [];
    nethvoiceV2AdminsPermissions($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $result = domainAdminsDefault()->setPermissions($username, $body, nethvoiceV2AccountCaller($request));
    $permissions = '[' . implode(',', $body['permissions']) . (empty($body['read_only']) ? '' : ',read_only') . ']';
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "permissions of $username set to $permissions", "permissions of $username not set to $permissions");

    return nethvoiceV2AdminsResult($response, $result, 'administrator permissions saved', fn($admin) => ['admin' => $admin]);
}

function nethvoiceV2RemoveAdmin(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    nethvoiceV2AccountNoBody($request);
    $result = domainAdminsDefault()->remove($username, nethvoiceV2AccountCaller($request));
    if ($result[0] === 404 && ($result[1]['code'] ?? null) === 'user_not_found') {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ADMINS_COMPONENT, "administrator $username already removed");
        return nethvoiceV2Ok($response, 'administrator already removed');
    }
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "administrator $username removed", "administrator $username not removed");

    return nethvoiceV2AdminsResult($response, $result, 'administrator removed');
}

function nethvoiceV2ConvertLocalAdmin(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    $body = nethvoiceV2Body($request, ['username', 'display_name', 'password', 'mail', 'permissions', 'read_only']);
    $errors = [];
    if (array_key_exists('password', $body)) {
        nethvoiceV2AdminsNewAccount($body, $errors);
    } else {
        foreach (array_intersect(array_keys($body), ['display_name', 'mail']) as $key) {
            $errors[] = nethvoiceV2FieldError($key, 'unknown_field');
        }
        $target = $body['username'] ?? null;
        if (!is_string($target) || $target === '') {
            $errors[] = nethvoiceV2FieldError('username', 'required');
        } elseif (preg_match(USERS_ADMIN_USERNAME_PATTERN, $target) !== 1 || strlen($target) > USERS_ADMIN_MAX_LENGTH) {
            $errors[] = nethvoiceV2FieldError('username', 'invalid_format', $target);
        }
        nethvoiceV2AdminsPermissions($body, $errors);
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $result = domainAdminsDefault()->convert($username, $body, nethvoiceV2AccountCaller($request));
    nethvoiceV2AdminsSynchronize($result);
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "local administrator $username converted to " . $body['username'], "local administrator $username not converted to " . $body['username']);

    return nethvoiceV2AdminsResult($response, $result, 'local administrator converted', fn($admin) => ['admin' => $admin]);
}

function nethvoiceV2ResetAdminTwoFactor(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    nethvoiceV2AccountNoBody($request);
    $result = twoFactorReset(twoFactorDefault(), $username, nethvoiceV2AccountCaller($request));
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "two-factor authentication of $username reset", "two-factor authentication of $username not reset");

    return nethvoiceV2AdminsResult($response, $result, 'two-factor authentication reset');
}
