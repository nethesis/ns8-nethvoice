<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libTwoFactor.php';

function twoFactorOwnStatus(AdminTwoFactor $twoFactor, string $caller, bool $wanted): ?array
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

function twoFactorEnable(AdminTwoFactor $twoFactor, string $caller, $body): array
{
    if (!is_array($body) || array_keys($body) !== ['otp'] || !twoFactorValidOtp($body['otp'])) {
        return twoFactorError(400, 'invalid_otp', 'otp');
    }
    $refused = twoFactorOwnStatus($twoFactor, $caller, false);
    if ($refused !== null) {
        return $refused;
    }
    // The recovery codes are generated here and shown only in this answer: only their hashes are stored.
    $enabled = $twoFactor->enable($caller, $body['otp']);
    if ($enabled['result'] !== 'ok') {
        return twoFactorOtpFailure($enabled, 'otp');
    }
    return [200, ['recovery_codes' => $enabled['recovery_codes']], []];
}

function twoFactorDisable(AdminTwoFactor $twoFactor, string $caller, $body, callable $verifyPassword, bool $required = false): array
{
    if ($required) {
        return twoFactorError(403, 'two_factor_required');
    }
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
        return twoFactorOtpFailure($verify, 'otp');
    }
    return $twoFactor->disable($caller) ? [204, null, []] : twoFactorError(503, 'two_factor_unavailable');
}
