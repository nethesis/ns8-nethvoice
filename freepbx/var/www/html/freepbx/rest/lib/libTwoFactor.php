<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libMiddleware.php';

const TWO_FACTOR_USERNAME_PATTERN = '/^[a-z0-9][a-z0-9._-]*$/D';
const TWO_FACTOR_OTP_MAX_LENGTH = 64;
const TWO_FACTOR_MESSAGES = [
    'two_factor_unavailable' => 'Two-factor authentication is not reachable, try again later',
    'two_factor_enabled' => 'Two-factor authentication is enabled for this account: sign in to the new administration interface',
    'already_enabled' => 'Two-factor authentication is already enabled',
    'not_enabled' => 'Two-factor authentication is not enabled',
    'setup_required' => 'Start the two-factor authentication setup first',
    'invalid_otp' => 'Invalid verification code',
    'otp_required' => 'Enter the verification code',
    'too_many_attempts' => 'Too many failed attempts, try again later',
    'invalid_request' => 'Invalid request',
];

function twoFactorError(int $status, string $code, ?string $field = null, array $headers = []): array
{
    $body = ['code' => $code, 'message' => TWO_FACTOR_MESSAGES[$code]];
    if ($field !== null) {
        $body['field'] = $field;
    }
    return [$status, $body, $headers];
}

function twoFactorValidOtp($otp): bool
{
    return is_string($otp) && trim($otp) !== '' && strlen($otp) <= TWO_FACTOR_OTP_MAX_LENGTH && preg_match('/[\x00-\x1F\x7F]/', $otp) !== 1;
}

class TwoFactorClient
{
    private $transport;

    public function __construct(?callable $transport)
    {
        $this->transport = $transport;
    }

    public function isConfigured(): bool
    {
        return $this->transport !== null;
    }

    public function status(string $username): ?bool
    {
        if (!$this->isConfigured()) {
            return false;
        }
        $user = $this->user($username);
        if ($user === null) {
            return false;
        }
        $result = $this->call('GET', '/admin/2fa/' . rawurlencode($user));
        if ($result['status'] !== 200 || !is_bool($result['data']['status'] ?? null)) {
            return null;
        }
        return $result['data']['status'];
    }

    public function setup(string $username): array
    {
        $user = $this->user($username);
        if ($user === null || !$this->isConfigured()) {
            return twoFactorError(503, 'two_factor_unavailable');
        }
        $result = $this->call('POST', '/admin/2fa/' . rawurlencode($user) . '/qr-code');
        if ($result['status'] === 409) {
            return twoFactorError(409, 'already_enabled');
        }
        $url = $result['data']['url'] ?? null;
        $key = $result['data']['key'] ?? null;
        if ($result['status'] !== 200 || !is_string($url) || !is_string($key) || $url === '' || $key === '') {
            return twoFactorError(503, 'two_factor_unavailable');
        }
        return [200, ['url' => $url, 'key' => $key], []];
    }

    public function verify(string $username, string $otp): array
    {
        $user = $this->user($username);
        if ($user === null || !$this->isConfigured()) {
            return ['result' => 'unavailable'];
        }
        $result = $this->call('POST', '/admin/2fa/' . rawurlencode($user) . '/verify-otp', ['otp' => trim($otp)]);
        switch ($result['status']) {
            case 200:
                return ['result' => 'ok', 'enabled_now' => ($result['data']['enabled_now'] ?? false) === true];
            case 400:
                return ['result' => 'invalid'];
            case 404:
                return ['result' => 'not_configured'];
            case 429:
                $retry = $result['headers']['retry-after'] ?? '';
                return ['result' => 'locked', 'retry' => ctype_digit($retry) ? (int) $retry : null];
        }
        return ['result' => 'unavailable'];
    }

    public function recoveryCodes(string $username): ?array
    {
        $user = $this->user($username);
        if ($user === null || !$this->isConfigured()) {
            return null;
        }
        $result = $this->call('POST', '/admin/2fa/' . rawurlencode($user) . '/recovery-codes');
        $codes = $result['data']['codes'] ?? null;
        if ($result['status'] !== 200 || !is_array($codes) || !array_is_list($codes)) {
            return null;
        }
        foreach ($codes as $code) {
            if (!is_string($code)) {
                return null;
            }
        }
        return $codes;
    }

    public function disable(string $username): bool
    {
        $user = $this->user($username);
        if ($user === null || !$this->isConfigured()) {
            return false;
        }
        return $this->call('DELETE', '/admin/2fa/' . rawurlencode($user))['status'] === 204;
    }

    public function otpFailure(array $verify, string $field): array
    {
        return match ($verify['result']) {
            'invalid' => twoFactorError(400, 'invalid_otp', $field),
            'not_configured' => twoFactorError(409, 'setup_required'),
            'locked' => twoFactorError(429, 'too_many_attempts', null, $verify['retry'] === null ? [] : ['Retry-After' => (string) $verify['retry']]),
            default => twoFactorError(503, 'two_factor_unavailable'),
        };
    }

    private function user(string $username): ?string
    {
        $user = strtolower(trim($username));
        return preg_match(TWO_FACTOR_USERNAME_PATTERN, $user) === 1 && !str_contains($user, '..') ? $user : null;
    }

    private function call(string $method, string $path, ?array $body = null): array
    {
        try {
            $result = ($this->transport)($method, $path, $body);
        } catch (\Throwable $e) {
            error_log('two-factor: ' . $method . ' ' . $path . ' failed: ' . $e->getMessage());
            return ['status' => 0, 'data' => null, 'headers' => []];
        }
        return [
            'status' => (int) ($result['status'] ?? 0),
            'data' => is_array($result['data'] ?? null) ? $result['data'] : null,
            'headers' => array_change_key_case(is_array($result['headers'] ?? null) ? $result['headers'] : []),
        ];
    }
}

function twoFactorAnnotateAdmins(array $result, TwoFactorClient $twoFactor): array
{
    if ($result[0] !== 200 || !is_array($result[1]['admins'] ?? null)) {
        return $result;
    }
    foreach ($result[1]['admins'] as $index => $admin) {
        $result[1]['admins'][$index]['two_factor'] = $twoFactor->status((string) $admin['username']);
    }
    return $result;
}

function twoFactorCurlTransport(string $base, string $token): callable
{
    return function (string $method, string $path, ?array $body) use ($base, $token): array {
        $ch = curl_init($base . $path);
        if ($ch === false) {
            return ['status' => 0, 'data' => null, 'headers' => []];
        }
        $headers = [];
        $options = [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT => 10,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token, 'Content-Type: application/json'],
            CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$headers) {
                $parts = explode(':', $line, 2);
                if (count($parts) === 2) {
                    $headers[strtolower(trim($parts[0]))] = trim($parts[1]);
                }
                return strlen($line);
            },
        ];
        if ($body !== null) {
            $options[CURLOPT_POSTFIELDS] = json_encode($body);
        } elseif ($method === 'POST') {
            $options[CURLOPT_POSTFIELDS] = '';
        }
        curl_setopt_array($ch, $options);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $data = is_string($response) ? json_decode($response, true) : null;
        return ['status' => $response === false ? 0 : $status, 'data' => is_array($data) ? $data : null, 'headers' => $headers];
    };
}

function twoFactorDefault(): TwoFactorClient
{
    $token = null;
    $base = middlewareSuperAdminBaseUrl($token);
    return new TwoFactorClient($base === null ? null : twoFactorCurlTransport($base, (string) $token));
}
