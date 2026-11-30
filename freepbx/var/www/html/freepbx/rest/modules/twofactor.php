<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

include_once('lib/libTwoFactor.php');
include_once('lib/libDomainAdmins.php');

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

function twoFactorOwnStatus(TwoFactorClient $twoFactor, string $caller, bool $wanted): ?array
{
    $enabled = $twoFactor->status($caller);
    if ($enabled === null) {
        return twoFactorError(503, 'two_factor_unavailable');
    }
    if ($enabled !== $wanted) {
        return $enabled ? twoFactorError(409, 'already_enabled') : twoFactorError(409, 'not_enabled');
    }
    return null;
}

function twoFactorEnable(TwoFactorClient $twoFactor, string $caller, $body): array
{
    if (!is_array($body) || array_keys($body) !== ['otp'] || !twoFactorValidOtp($body['otp'])) {
        return twoFactorError(400, 'invalid_otp', 'otp');
    }
    $refused = twoFactorOwnStatus($twoFactor, $caller, false);
    if ($refused !== null) {
        return $refused;
    }
    $verify = $twoFactor->verify($caller, $body['otp']);
    if ($verify['result'] !== 'ok') {
        return $twoFactor->otpFailure($verify, 'otp');
    }
    return [200, ['recovery_codes' => $twoFactor->recoveryCodes($caller) ?? []], []];
}

function twoFactorDisable(TwoFactorClient $twoFactor, string $caller, $body, callable $verifyPassword): array
{
    if (!is_array($body) || array_diff(array_keys($body), ['password', 'otp'])) {
        return twoFactorError(400, 'invalid_request');
    }
    if (!twoFactorValidOtp($body['otp'] ?? null)) {
        return twoFactorError(400, 'invalid_otp', 'otp');
    }
    $refused = twoFactorOwnStatus($twoFactor, $caller, true);
    if ($refused !== null) {
        return $refused;
    }
    $refused = $verifyPassword($body['password'] ?? null);
    if ($refused !== null) {
        return $refused;
    }
    $verify = $twoFactor->verify($caller, $body['otp']);
    if ($verify['result'] !== 'ok') {
        return $twoFactor->otpFailure($verify, 'otp');
    }
    return $twoFactor->disable($caller) ? [204, null, []] : twoFactorError(503, 'two_factor_unavailable');
}

function twoFactorReset(TwoFactorClient $twoFactor, string $username, string $caller): array
{
    if (preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) !== 1) {
        return domainAdminsError(400, 'invalid_request');
    }
    if (strcasecmp($username, $caller) === 0) {
        return domainAdminsError(403, 'own_account');
    }
    return $twoFactor->disable($username) ? [204, null, []] : twoFactorError(503, 'two_factor_unavailable');
}

$app->get('/me/2fa', function (Request $request, Response $response) {
    $enabled = twoFactorDefault()->status(domainAdminsCaller($request));
    return domainAdminsResponse($response, $enabled === null ? twoFactorError(503, 'two_factor_unavailable') : [200, ['enabled' => $enabled], []]);
});

$app->post('/me/2fa/setup', function (Request $request, Response $response) {
    $twoFactor = twoFactorDefault();
    $caller = domainAdminsCaller($request);
    return domainAdminsResponse($response, twoFactorOwnStatus($twoFactor, $caller, false) ?? $twoFactor->setup($caller));
});

$app->post('/me/2fa/enable', function (Request $request, Response $response) {
    return domainAdminsResponse($response, twoFactorEnable(twoFactorDefault(), domainAdminsCaller($request), nethvoiceRequestBody($request)));
});

$app->post('/me/2fa/disable', function (Request $request, Response $response) {
    $caller = domainAdminsCaller($request);
    $address = domainAdminsClientAddress($request);
    return domainAdminsResponse($response, twoFactorDisable(
        twoFactorDefault(),
        $caller,
        nethvoiceRequestBody($request),
        fn($password) => domainAdminsDefault()->verifyPassword($caller, $password, $address)
    ));
});

$app->delete('/admins/{username}/2fa', function (Request $request, Response $response, $args) {
    return domainAdminsResponse($response, twoFactorReset(twoFactorDefault(), (string) $args['username'], domainAdminsCaller($request)));
});
