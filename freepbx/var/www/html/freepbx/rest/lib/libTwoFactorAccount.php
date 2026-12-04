<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libTwoFactor.php';
require_once __DIR__ . '/libDomainAdmins.php';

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
