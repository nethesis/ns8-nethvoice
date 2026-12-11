<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/account.php';

const NETHVOICE_V2_ADMINS_COMPONENT = 'ADMINS';
const NETHVOICE_V2_ADMINS_FIELDS = ['invalid_mail' => 'account.mail', 'password_rejected' => 'account.password'];

function nethvoiceV2AdminsResult(Response $response, array $result, string $message, ?callable $data = null): Response
{
    $code = is_array($result[1] ?? null) ? ($result[1]['code'] ?? null) : null;
    if ($code === 'username_taken') {
        nethvoiceV2AlreadyExists('username', null, (string) $result[1]['message']);
    }
    if (is_string($code) && isset(NETHVOICE_V2_ADMINS_FIELDS[$code]) && $result[0] < 500) {
        $result[0] = 400;
        $result[1]['field'] = NETHVOICE_V2_ADMINS_FIELDS[$code];
    }

    return nethvoiceV2AccountResult($response, $result, $message, $data);
}

function nethvoiceV2AdminsUsername(array $args): string
{
    $username = (string) ($args['username'] ?? '');
    if (preg_match(ADMIN_USERNAME_PATTERN, $username) !== 1) {
        nethvoiceV2Fail(400, 'invalid username');
    }

    return $username;
}

function nethvoiceV2AdminsGrant(array $body, array &$errors): void
{
    $permissions = $body['permissions'] ?? null;
    if (!array_key_exists('permissions', $body) || $permissions === []) {
        $errors[] = nethvoiceV2FieldError('permissions', 'required');
    } elseif (adminValidPermissions($permissions) === null) {
        $errors[] = nethvoiceV2FieldError('permissions', 'invalid_format');
    }
    foreach (['read_only', 'two_factor_required'] as $key) {
        if (!array_key_exists($key, $body)) {
            $errors[] = nethvoiceV2FieldError($key, 'required');
        } elseif (!is_bool($body[$key])) {
            $errors[] = nethvoiceV2FieldError($key, 'invalid_format');
        }
    }
}

function nethvoiceV2AdminsAccount($account, array &$errors): void
{
    if (!is_array($account) || ($account !== [] && array_is_list($account))) {
        $errors[] = nethvoiceV2FieldError('account', 'invalid_format');
        return;
    }
    foreach (array_diff(array_keys($account), ['display_name', 'password', 'mail']) as $key) {
        $errors[] = nethvoiceV2FieldError('account.' . $key, 'unknown_field');
    }
    $name = $account['display_name'] ?? null;
    if (!is_string($name) || trim($name) === '') {
        $errors[] = nethvoiceV2FieldError('account.display_name', 'required');
    } elseif (!mb_check_encoding($name, 'UTF-8') || preg_match('/[\x00-\x1F\x7F]/', $name) === 1) {
        $errors[] = nethvoiceV2FieldError('account.display_name', 'invalid_format');
    } elseif (mb_strlen(trim($name), 'UTF-8') > ADMINS_DISPLAY_NAME_MAX_LENGTH) {
        $errors[] = nethvoiceV2FieldError('account.display_name', 'too_long');
    }
    $password = $account['password'] ?? null;
    if (!is_string($password) || $password === '') {
        $errors[] = nethvoiceV2FieldError('account.password', 'required');
    } elseif (strlen($password) > USERS_ADMIN_MAX_LENGTH) {
        $errors[] = nethvoiceV2FieldError('account.password', 'too_long');
    }
    if (array_key_exists('mail', $account)) {
        $mail = $account['mail'];
        if (!is_string($mail)) {
            $errors[] = nethvoiceV2FieldError('account.mail', 'invalid_format');
        } elseif (strlen(trim($mail)) > USERS_ADMIN_MAX_LENGTH) {
            $errors[] = nethvoiceV2FieldError('account.mail', 'too_long');
        } elseif (trim($mail) !== '' && filter_var(trim($mail), FILTER_VALIDATE_EMAIL) === false) {
            $errors[] = nethvoiceV2FieldError('account.mail', 'invalid_format', $mail);
        }
    }
}

function nethvoiceV2AccessControl(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2AdminsResult($response, adminsDefault()->overview(), 'administrators listed', fn($control) => ['access_control' => $control]);
}

function nethvoiceV2AdminCandidates(Request $request, Response $response, array $args): Response
{
    $query = nethvoiceV2Query($request, ['search']);
    $search = $query['search'] ?? '';
    if (!is_string($search) || !mb_check_encoding($search, 'UTF-8') || preg_match('/[\x00-\x1F\x7F]/', $search) === 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('search', 'invalid_format')]);
    }
    if (mb_strlen(trim($search), 'UTF-8') > ADMINS_SEARCH_MAX_LENGTH) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('search', 'too_long')]);
    }

    return nethvoiceV2AdminsResult($response, adminsDefault()->candidates(trim($search)), 'candidates listed', fn($list) => $list);
}

function nethvoiceV2GrantAdmin(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['username', 'permissions', 'read_only', 'two_factor_required', 'account']);
    $creating = array_key_exists('account', $body);
    $errors = [];
    $username = $body['username'] ?? null;
    if (!is_string($username) || $username === '') {
        $errors[] = nethvoiceV2FieldError('username', 'required');
    } elseif (preg_match($creating ? ADMINS_NEW_USERNAME_PATTERN : ADMIN_USERNAME_PATTERN, $username) !== 1 || str_contains($username, '..')) {
        $errors[] = nethvoiceV2FieldError('username', 'invalid_format', $username);
    }
    nethvoiceV2AdminsGrant($body, $errors);
    if ($creating) {
        nethvoiceV2AdminsAccount($body['account'], $errors);
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $admins = adminsDefault();
    $result = $creating ? $admins->create($body) : $admins->grant($body);
    if ($creating && $result[0] === 201 && !usersAdminSynchronize()) {
        nethvoiceV2Log('WARNING', NETHVOICE_V2_ADMINS_COMPONENT, "the new account $username is not synchronized with the PBX users yet");
    }
    $grant = nethvoiceV2AdminsDescribe($body);
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, ($creating ? "account $username created and " : '') . "access granted to $username $grant", "access not granted to $username");

    return nethvoiceV2AdminsResult($response, $result, 'access granted', fn($admin) => ['admin' => $admin]);
}

function nethvoiceV2AdminsDescribe(array $body): string
{
    return '[' . implode(',', $body['permissions']) . ($body['read_only'] ? ',read_only' : '') . ($body['two_factor_required'] ? ',two_factor_required' : '') . ']';
}

function nethvoiceV2UpdateAdmin(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    $body = nethvoiceV2Body($request, ['permissions', 'read_only', 'two_factor_required']);
    $errors = [];
    nethvoiceV2AdminsGrant($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $result = adminsDefault()->update($username, $body);
    $grant = nethvoiceV2AdminsDescribe($body);
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "access of $username set to $grant", "access of $username not set to $grant");

    return nethvoiceV2AdminsResult($response, $result, 'access saved', fn($admin) => ['admin' => $admin]);
}

function nethvoiceV2RemoveAdmin(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    nethvoiceV2AccountNoBody($request);
    $result = adminsDefault()->remove($username);
    if ($result[0] === 200 && empty($result[1]['removed'])) {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ADMINS_COMPONENT, "access of $username already removed");
        return nethvoiceV2Ok($response, 'access already removed');
    }
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "access of $username removed", "access of $username not removed");

    return nethvoiceV2AdminsResult($response, $result, 'access removed');
}

function nethvoiceV2ResetAdminTwoFactor(Request $request, Response $response, array $args): Response
{
    $username = nethvoiceV2AdminsUsername($args);
    nethvoiceV2AccountNoBody($request);
    $result = adminsDefault()->resetTwoFactor($username, nethvoiceV2AccountCaller($request));
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ADMINS_COMPONENT, $result, "two-factor authentication of $username reset", "two-factor authentication of $username not reset");

    return nethvoiceV2AdminsResult($response, $result, 'two-factor authentication reset');
}
