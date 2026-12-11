<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libAdmins.php';
require_once __DIR__ . '/../../lib/libAdminAvatars.php';
require_once __DIR__ . '/../../lib/libApiKeys.php';
require_once __DIR__ . '/../../lib/libTwoFactorAccount.php';

const NETHVOICE_V2_ACCOUNT_COMPONENT = 'ACCOUNT';
const NETHVOICE_V2_API_KEY_ID = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/D';

function nethvoiceV2AccountCaller(Request $request): string
{
    return (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');
}

function nethvoiceV2AccountResult(Response $response, array $result, string $message, ?callable $data = null): Response
{
    $status = (int) $result[0];
    $body = is_array($result[1] ?? null) ? $result[1] : [];
    foreach ($result[2] ?? [] as $name => $value) {
        $response = $response->withHeader((string) $name, (string) $value);
    }
    if ($status >= 200 && $status < 300) {
        return nethvoiceV2Ok($response, $message, $data === null ? null : $data($result[1] ?? null), $status === 204 ? 200 : $status);
    }
    $code = is_string($body['code'] ?? null) ? $body['code'] : null;
    $text = is_string($body['message'] ?? null) ? $body['message'] : null;
    $field = is_string($body['field'] ?? null) ? $body['field'] : null;
    if ($status === 422) {
        $status = 400;
    }
    if ($field !== null && $status === 400) {
        return nethvoiceV2Error($response, 400, NETHVOICE_V2_VALIDATION_MESSAGE, ['type' => 'validation_error', 'errors' => [nethvoiceV2FieldError($field, $code ?? 'invalid_format')]]);
    }
    if ($field !== null && $status === 413) {
        return nethvoiceV2Error($response, 413, $text, ['type' => 'payload_too_large', 'errors' => [nethvoiceV2FieldError($field, $code ?? 'too_long')]]);
    }
    $extra = $field !== null && array_key_exists('value', $body) && is_numeric($body['value']) ? ['details' => [$field => (int) $body['value']]] : [];

    return nethvoiceV2Error($response, $status, $text, nethvoiceV2ErrorData($status, $code === 'invalid_request' ? 'bad_request' : $code, $extra));
}

function nethvoiceV2AccountLogResult(string $component, array $result, string $done, string $failed): void
{
    if ((int) $result[0] < 300) {
        nethvoiceV2Log('INFO', $component, $done);
        return;
    }
    $code = is_array($result[1] ?? null) && is_string($result[1]['code'] ?? null) ? $result[1]['code'] : (NETHVOICE_V2_TYPES[(int) $result[0]] ?? 'error');
    nethvoiceV2Log('WARNING', $component, "$failed: $code");
}

function nethvoiceV2AccountNoBody(Request $request): void
{
    $body = nethvoiceV2Body($request, []);
    if ($body) {
        nethvoiceV2Invalid(array_map(fn($key) => nethvoiceV2FieldError((string) $key, 'unknown_field'), array_keys($body)));
    }
}

function nethvoiceV2AccountString(array $body, string $key, int $max, array &$errors): ?string
{
    $value = $body[$key] ?? null;
    if (!is_string($value) || $value === '') {
        $errors[] = nethvoiceV2FieldError($key, 'required');
        return null;
    }
    if (strlen($value) > $max) {
        $errors[] = nethvoiceV2FieldError($key, 'too_long');
        return null;
    }

    return $value;
}

function nethvoiceV2AccountOtp(array $body, array &$errors): ?string
{
    $otp = $body['otp'] ?? null;
    if (!is_string($otp) || trim($otp) === '') {
        $errors[] = nethvoiceV2FieldError('otp', 'required');
        return null;
    }
    if (!twoFactorValidOtp($otp)) {
        $errors[] = nethvoiceV2FieldError('otp', 'invalid_format');
        return null;
    }

    return $otp;
}

function nethvoiceV2OwnPasswordStatus(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2AccountResult($response, adminsDefault()->passwordStatus(), 'password status read', fn($status) => ['password' => $status]);
}

function nethvoiceV2ChangeOwnPassword(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['current_password', 'new_password']);
    $errors = [];
    $current = nethvoiceV2AccountString($body, 'current_password', USERS_ADMIN_MAX_LENGTH, $errors);
    $new = nethvoiceV2AccountString($body, 'new_password', USERS_ADMIN_MAX_LENGTH, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $caller = nethvoiceV2AccountCaller($request);
    $result = adminsDefault()->changePassword($caller, ['current_password' => $current, 'new_password' => $new], apiKeysClientAddress($request));
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ACCOUNT_COMPONENT, $result, "password of $caller changed", "password of $caller not changed");

    return nethvoiceV2AccountResult($response, $result, 'password changed');
}

function nethvoiceV2OwnAvatar(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $avatar = adminAvatarsDefault()->get(nethvoiceV2AccountCaller($request));

    return nethvoiceV2Ok($response->withHeader('Cache-Control', 'private, no-store'), 'avatar read', [
        'avatar' => $avatar === null ? null : ['mime' => $avatar['mime'], 'image' => base64_encode($avatar['image'])],
    ]);
}

function nethvoiceV2SaveOwnAvatar(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['image']);
    if (!is_string($body['image'] ?? null) || $body['image'] === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('image', 'required')]);
    }
    $caller = nethvoiceV2AccountCaller($request);
    $result = adminAvatarsDefault()->save($caller, ['image' => $body['image']]);
    if ($result[0] < 300) {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ACCOUNT_COMPONENT, "avatar of $caller saved");
    }

    return nethvoiceV2AccountResult($response, $result, 'avatar saved');
}

function nethvoiceV2DeleteOwnAvatar(Request $request, Response $response, array $args): Response
{
    nethvoiceV2AccountNoBody($request);
    $caller = nethvoiceV2AccountCaller($request);
    $result = adminAvatarsDefault()->remove($caller);
    if ($result[0] < 300) {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ACCOUNT_COMPONENT, "avatar of $caller removed");
    }

    return nethvoiceV2AccountResult($response, $result, 'avatar removed');
}

function nethvoiceV2OwnTwoFactor(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $enabled = twoFactorDefault()->status(nethvoiceV2AccountCaller($request));
    $result = $enabled === null ? twoFactorError(503, 'two_factor_unavailable') : [200, [
        'enabled' => $enabled,
        'required' => $request->getAttribute(NETHVOICE_TWO_FACTOR_REQUIRED_ATTRIBUTE) === true,
        'setup_required' => $request->getAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE) === true,
    ], []];

    return nethvoiceV2AccountResult($response, $result, 'two-factor status read', fn($status) => ['two_factor' => $status]);
}

function nethvoiceV2StartTwoFactorSetup(Request $request, Response $response, array $args): Response
{
    nethvoiceV2AccountNoBody($request);
    $twoFactor = twoFactorDefault();
    $caller = nethvoiceV2AccountCaller($request);

    return nethvoiceV2AccountResult($response, twoFactorOwnStatus($twoFactor, $caller, false) ?? $twoFactor->setup($caller), 'two-factor setup started', fn($setup) => ['setup' => $setup]);
}

function nethvoiceV2EnableTwoFactor(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['otp']);
    $errors = [];
    $otp = nethvoiceV2AccountOtp($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $caller = nethvoiceV2AccountCaller($request);
    $result = twoFactorEnable(twoFactorDefault(), $caller, ['otp' => $otp]);
    if ($result[0] < 300) {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ACCOUNT_COMPONENT, "two-factor authentication of $caller enabled");
        // The session continues with a new key verified with the second factor; every other session ends.
        $secretKey = adminsDefault()->enrollTwoFactor($caller, $request->getHeaderLine('Secretkey'));
        if ($secretKey === null) {
            nethvoiceV2Log('WARNING', NETHVOICE_V2_ACCOUNT_COMPONENT, "the session of $caller changed during the two-factor enrollment: sign in again");
            throw new NethvoiceV2Error(401, 'session expired', ['type' => 'session_expired']);
        }
        $result[1]['secretkey'] = $secretKey;
    }

    return nethvoiceV2AccountResult($response, $result, 'two-factor authentication enabled', fn($enabled) => ['recovery_codes' => $enabled['recovery_codes'], 'secretkey' => $enabled['secretkey']]);
}

function nethvoiceV2DisableTwoFactor(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['password', 'otp']);
    $errors = [];
    $password = nethvoiceV2AccountString($body, 'password', USERS_ADMIN_MAX_LENGTH, $errors);
    $otp = nethvoiceV2AccountOtp($body, $errors);
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $caller = nethvoiceV2AccountCaller($request);
    $address = apiKeysClientAddress($request);
    $result = twoFactorDisable(twoFactorDefault(), $caller, ['password' => $password, 'otp' => $otp], fn($value) => adminsDefault()->verifyPassword($caller, $value, $address), $request->getAttribute(NETHVOICE_TWO_FACTOR_REQUIRED_ATTRIBUTE) === true);
    if ($result[0] < 300) {
        adminsDefault()->twoFactorDisabled($caller);
    }
    nethvoiceV2AccountLogResult(NETHVOICE_V2_ACCOUNT_COMPONENT, $result, "two-factor authentication of $caller disabled", "two-factor authentication of $caller not disabled");

    return nethvoiceV2AccountResult($response, $result, 'two-factor authentication disabled');
}

function nethvoiceV2OwnApiKeys(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2AccountResult($response, apiKeysDefault()->list(nethvoiceV2AccountCaller($request)), 'api keys listed', fn($list) => $list);
}

function nethvoiceV2CreateApiKey(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['name', 'mode', 'expires_in_days', 'password']);
    $errors = [];
    $name = $body['name'] ?? null;
    if (!is_string($name) || trim($name) === '') {
        $errors[] = nethvoiceV2FieldError('name', 'required');
    } elseif (!mb_check_encoding($name, 'UTF-8') || preg_match('/[\x00-\x1F\x7F]/', $name) === 1) {
        $errors[] = nethvoiceV2FieldError('name', 'invalid_format');
    } elseif (mb_strlen(trim($name), 'UTF-8') > API_KEYS_NAME_MAX_LENGTH) {
        $errors[] = nethvoiceV2FieldError('name', 'too_long');
    }
    $mode = $body['mode'] ?? null;
    if ($mode === null || $mode === '') {
        $errors[] = nethvoiceV2FieldError('mode', 'required');
    } elseif (!in_array($mode, ['read', 'write'], true)) {
        $errors[] = nethvoiceV2FieldError('mode', 'invalid_format', $mode);
    }
    $days = $body['expires_in_days'] ?? API_KEYS_DEFAULT_DAYS;
    if (!is_int($days)) {
        $errors[] = nethvoiceV2FieldError('expires_in_days', 'invalid_format', is_scalar($days) ? $days : null);
    } elseif ($days < 1 || $days > API_KEYS_MAX_DAYS) {
        $errors[] = nethvoiceV2FieldError('expires_in_days', 'out_of_range', $days);
    }
    $password = $body['password'] ?? null;
    if (!is_string($password) || $password === '') {
        $errors[] = nethvoiceV2FieldError('password', 'required');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $caller = nethvoiceV2AccountCaller($request);
    $address = apiKeysClientAddress($request);
    $result = apiKeysDefault()->create(
        $caller,
        ['name' => $name, 'mode' => $mode, 'expires_in_days' => $days, 'password' => $password],
        fn($value) => adminsDefault()->verifyPassword($caller, $value, $address),
        (bool) array_diff(nethvoiceRequestPermissions($request), nethvoiceRequestReadOnly($request)),
        true
    );
    if (($result[1]['code'] ?? null) === 'name_in_use') {
        nethvoiceV2AlreadyExists('name', trim($name), 'an active api key with this name already exists');
    }
    if ($result[0] === 201) {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ACCOUNT_COMPONENT, 'api key ' . $result[1]['id'] . " of $caller created ($mode)");
    }

    return nethvoiceV2AccountResult($response, $result, 'api key created', fn($key) => ['api_key' => $key]);
}

function nethvoiceV2ApiKeyId(array $args): string
{
    $id = (string) ($args['id'] ?? '');
    if (preg_match(NETHVOICE_V2_API_KEY_ID, $id) !== 1) {
        nethvoiceV2Fail(400, 'invalid api key id');
    }

    return $id;
}

function nethvoiceV2UpdateApiKey(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2ApiKeyId($args);
    $body = nethvoiceV2Body($request, ['revoked']);
    if (!array_key_exists('revoked', $body)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('revoked', 'required')]);
    }
    if ($body['revoked'] !== true) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('revoked', 'invalid_format', is_scalar($body['revoked']) ? var_export($body['revoked'], true) : null)]);
    }
    $caller = nethvoiceV2AccountCaller($request);
    $keys = apiKeysDefault();
    $key = $keys->find($caller, $id);
    if ($key === null) {
        nethvoiceV2Fail(404, API_KEYS_MESSAGES['not_found'], 'not_found');
    }
    if ($key['revoked_at'] === null) {
        $result = $keys->revoke($caller, $id);
        if ($result[0] >= 300) {
            return nethvoiceV2AccountResult($response, $result, 'api key revoked');
        }
        nethvoiceV2Log('INFO', NETHVOICE_V2_ACCOUNT_COMPONENT, "api key $id of $caller revoked");
        $key = $keys->find($caller, $id) ?? $key;
    }

    return nethvoiceV2Ok($response, 'api key revoked', ['api_key' => $key]);
}

function nethvoiceV2DeleteApiKey(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2ApiKeyId($args);
    nethvoiceV2AccountNoBody($request);
    $caller = nethvoiceV2AccountCaller($request);
    $result = apiKeysDefault()->remove($caller, $id);
    if (($result[1]['code'] ?? null) === 'key_active') {
        nethvoiceV2Fail(409, 'revoke the api key before removing it', 'key_active');
    }
    if ($result[0] < 300) {
        nethvoiceV2Log('INFO', NETHVOICE_V2_ACCOUNT_COMPONENT, "api key $id of $caller removed");
    }

    return nethvoiceV2AccountResult($response, $result, 'api key removed');
}
