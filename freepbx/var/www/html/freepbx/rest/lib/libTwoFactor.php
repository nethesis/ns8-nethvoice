<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

/*
 * Second factor (TOTP, RFC 6238) of the NethVoice administration interface. It is its own factor, kept
 * here and never shared with the one a user may have in NethVoice CTI and NethLink (nethcti-middleware):
 * a user who is also an administrator enrolls a separate entry in the authenticator app.
 *
 * Entries live in /var/lib/nethvoice/admins/two-factor.json (pbx-admins volume, in the module backup),
 * keyed by lowercase username and bound to the user domain like admins.json. The TOTP secret is
 * encrypted with libsodium secretbox and the recovery codes are stored as keyed HMAC-SHA256 hashes,
 * both with keys derived from NETHVOICE_ADMIN_TWO_FACTOR_KEY (state/passwords.env).
 */

require_once __DIR__ . '/libAdminStore.php';

const TWO_FACTOR_USERNAME_PATTERN = '/^[a-z0-9][a-z0-9._-]*$/D';
const TWO_FACTOR_OTP_MAX_LENGTH = 64;
const TWO_FACTOR_FILE = '/var/lib/nethvoice/admins/two-factor.json';
const TWO_FACTOR_KEY_ENV = 'NETHVOICE_ADMIN_TWO_FACTOR_KEY';
const TWO_FACTOR_KEY_MIN_LENGTH = 16;
const TWO_FACTOR_VERSION = 1;
const TWO_FACTOR_MAX_SIZE = 1048576;
const TWO_FACTOR_ISSUER = 'NethVoice PBX';
const TWO_FACTOR_SECRET_BYTES = 20;
const TWO_FACTOR_PERIOD = 30;
const TWO_FACTOR_DIGITS = 6;
const TWO_FACTOR_WINDOW = 1;
const TWO_FACTOR_RECOVERY_CODES = 10;
const TWO_FACTOR_RECOVERY_LENGTH = 10;
// Crockford's base32: no I, L, O, U. Codes are typed back case-insensitively, with or without the dash.
const TWO_FACTOR_RECOVERY_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const TWO_FACTOR_MAX_FAILURES = 5;
const TWO_FACTOR_LOCKOUT = 900;
const TWO_FACTOR_TIME_PATTERN = '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/D';
const TWO_FACTOR_MESSAGES = [
    'two_factor_unavailable' => 'Two-factor authentication is not reachable, try again later',
    'two_factor_enabled' => 'Two-factor authentication is enabled for this account: sign in to the new administration interface',
    'already_enabled' => 'Two-factor authentication is already enabled',
    'not_enabled' => 'Two-factor authentication is not enabled',
    'two_factor_required' => 'Two-factor authentication is mandatory for this account',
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

// The answer to a code that was not accepted by enable() or verify().
function twoFactorOtpFailure(array $verify, string $field): array
{
    return match ($verify['result']) {
        'invalid' => twoFactorError(400, 'invalid_otp', $field),
        'not_configured' => twoFactorError(409, 'setup_required'),
        'already_enabled' => twoFactorError(409, 'already_enabled'),
        'locked' => twoFactorError(429, 'too_many_attempts', null, ($verify['retry'] ?? null) === null ? [] : ['Retry-After' => (string) $verify['retry']]),
        default => twoFactorError(503, 'two_factor_unavailable'),
    };
}

/**
 * The second factor of the administrators. Every method fails closed: an unknown state is null,
 * 'unavailable' or false, never "not enrolled".
 */
interface AdminTwoFactor
{
    // True or false; null when unknown (store unreadable or corrupt, invalid name): callers refuse.
    public function status(string $username): ?bool;

    // A new secret while not enabled: [200, ['url' => otpauth URI, 'key' => base32 secret], []], or an error.
    public function setup(string $username): array;

    // Enables the pending secret with a TOTP code: ['result' => 'ok', 'recovery_codes' => [...]] or a failure
    // result ('invalid', 'not_configured', 'already_enabled', 'locked' with 'retry', 'unavailable').
    public function enable(string $username, string $otp): array;

    // Checks a TOTP or a recovery code of an enabled factor: ['result' => 'ok'] or a failure result.
    public function verify(string $username, string $otp): array;

    // Removes the factor of $username (also when there was none). False when the store cannot be written.
    public function disable(string $username): bool;

    // Removes the factors of every user not in $usernames. False when the store cannot be written.
    public function retain(array $usernames): bool;

    // Rewrites a store written for another user domain for the current one, without entries (after a
    // user domain change). False when the store cannot be read or written.
    public function adoptDomain(): bool;
}

function twoFactorLog(string $level, string $message): void
{
    error_log('[' . $level . '][ADMINS] two-factor file: ' . $message);
}

function twoFactorBase32Encode(string $bytes): string
{
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $bits = '';
    foreach (str_split($bytes) as $byte) {
        $bits .= str_pad(decbin(ord($byte)), 8, '0', STR_PAD_LEFT);
    }
    $encoded = '';
    foreach (str_split($bits, 5) as $chunk) {
        $encoded .= $alphabet[bindec(str_pad($chunk, 5, '0'))];
    }
    return $encoded;
}

// Unpadded RFC 4648 base32 (case-insensitive), null when $text is not base32.
function twoFactorBase32Decode(string $text): ?string
{
    $text = strtoupper(rtrim($text, '='));
    if (preg_match('/^[A-Z2-7]*$/D', $text) !== 1) {
        return null;
    }
    $bits = '';
    foreach (str_split($text) as $char) {
        $bits .= str_pad(decbin(strpos('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', $char)), 5, '0', STR_PAD_LEFT);
    }
    $bytes = '';
    foreach (str_split($bits, 8) as $chunk) {
        if (strlen($chunk) === 8) {
            $bytes .= chr(bindec($chunk));
        }
    }
    return $bytes;
}

// The RFC 6238 code (HMAC-SHA1) of $secret for the time step $step.
function twoFactorTotp(string $secret, int $step, int $digits = TWO_FACTOR_DIGITS): string
{
    $hash = hash_hmac('sha1', pack('J', $step), $secret, true);
    $offset = ord($hash[19]) & 0x0f;
    $value = ((ord($hash[$offset]) & 0x7f) << 24) | (ord($hash[$offset + 1]) << 16) | (ord($hash[$offset + 2]) << 8) | ord($hash[$offset + 3]);
    return str_pad((string) ($value % (10 ** $digits)), $digits, '0', STR_PAD_LEFT);
}

// A recovery code as typed: lowercase, without spaces and dashes, I and L read as 1 and O as 0.
function twoFactorRecoveryNormalize(string $code): string
{
    return strtr(strtolower(str_replace([' ', '-'], '', trim($code))), ['i' => '1', 'l' => '1', 'o' => '0']);
}

final class LocalTwoFactor implements AdminTwoFactor
{
    private $clock;
    private string $domain;

    public function __construct(
        private string $file = TWO_FACTOR_FILE,
        private ?string $key = null,
        ?string $domain = null,
        ?callable $clock = null,
        private string $issuer = TWO_FACTOR_ISSUER,
        private string $host = ''
    ) {
        $this->domain = $domain ?? adminStoreDomain();
        $this->clock = $clock ?? 'time';
    }

    public function status(string $username): ?bool
    {
        $user = $this->user($username);
        $entries = $user === null ? null : $this->read();
        if ($entries === null) {
            return null;
        }
        if (!array_key_exists($user, $entries)) {
            return false;
        }
        // An entry that cannot be trusted is unknown, never "not enrolled": the user cannot sign in until reset.
        return isset($entries[$user]['invalid']) ? null : $entries[$user]['enabled'];
    }

    public function setup(string $username): array
    {
        $user = $this->user($username);
        $keys = $this->keys();
        if ($user === null || $keys === null) {
            return twoFactorError(503, 'two_factor_unavailable');
        }
        $secret = random_bytes(TWO_FACTOR_SECRET_BYTES);
        $result = $this->update(function (array &$entries) use ($user, $secret, $keys) {
            $entry = array_key_exists($user, $entries) ? $entries[$user] : [];
            if ($entry === null) {
                return twoFactorError(503, 'two_factor_unavailable');
            }
            if ($entry['enabled'] ?? false) {
                return twoFactorError(409, 'already_enabled');
            }
            // A new secret every time while not enabled; the failures and the lockout stay.
            $entries[$user] = [
                'secret' => $this->encrypt($secret, $keys['secret']),
                'enabled' => false,
                'enabled_at' => null,
                'last_step' => null,
                'recovery' => [],
                'failures' => $entry['failures'] ?? 0,
                'locked_until' => $entry['locked_until'] ?? null,
            ];
            return null;
        });
        if ($result === false) {
            return twoFactorError(503, 'two_factor_unavailable');
        }
        if ($result !== null) {
            return $result;
        }
        $key = twoFactorBase32Encode($secret);
        $account = $this->host === '' ? $user : $user . '@' . $this->host;
        $url = 'otpauth://totp/' . rawurlencode($this->issuer) . ':' . rawurlencode($account) . '?' . http_build_query([
            'secret' => $key,
            'issuer' => $this->issuer,
            'algorithm' => 'SHA1',
            'digits' => TWO_FACTOR_DIGITS,
            'period' => TWO_FACTOR_PERIOD,
        ], '', '&', PHP_QUERY_RFC3986);
        return [200, ['url' => $url, 'key' => $key], []];
    }

    public function enable(string $username, string $otp): array
    {
        return $this->check($username, $otp, true);
    }

    public function verify(string $username, string $otp): array
    {
        return $this->check($username, $otp, false);
    }

    public function disable(string $username): bool
    {
        $user = $this->user($username);
        if ($user === null) {
            return false;
        }
        return $this->update(function (array &$entries) use ($user) {
            unset($entries[$user]);
            return true;
        }) === true;
    }

    public function retain(array $usernames): bool
    {
        $keep = array_flip(array_map(fn($name) => strtolower(trim((string) $name)), $usernames));
        return $this->update(function (array &$entries) use ($keep) {
            foreach (array_keys($entries) as $user) {
                if (!isset($keep[$user])) {
                    twoFactorLog('INFO', 'removed the second factor of ' . $user . ': no longer an administrator');
                    unset($entries[$user]);
                }
            }
            return true;
        }) === true;
    }

    public function adoptDomain(): bool
    {
        return $this->update(fn(array &$entries) => true) === true;
    }

    // The whole check runs under the lock: the replay protection (last_step) and the failure counter are
    // compared and updated atomically, so two requests can never both spend the same code.
    private function check(string $username, string $otp, bool $enrolling): array
    {
        $user = $this->user($username);
        $keys = $this->keys();
        if ($user === null || $keys === null) {
            return ['result' => 'unavailable'];
        }
        $result = $this->update(function (array &$entries) use ($user, $otp, $enrolling, $keys) {
            if (!array_key_exists($user, $entries)) {
                return ['result' => 'not_configured'];
            }
            $entry = $entries[$user];
            if ($entry === null) {
                return ['result' => 'unavailable'];
            }
            if ($enrolling && $entry['enabled']) {
                return ['result' => 'already_enabled'];
            }
            if (!$enrolling && !$entry['enabled']) {
                return ['result' => 'not_configured'];
            }
            $now = ($this->clock)();
            if ($entry['locked_until'] !== null && $entry['locked_until'] > $now) {
                return ['result' => 'locked', 'retry' => $entry['locked_until'] - $now];
            }
            $secret = $this->decrypt($entry['secret'], $keys['secret']);
            if ($secret === null) {
                twoFactorLog('ERROR', 'the secret of ' . $user . ' cannot be decrypted: was ' . TWO_FACTOR_KEY_ENV . ' changed? Reset the second factor of the user');
                return ['result' => 'unavailable'];
            }
            $step = $this->matchingStep($secret, $otp, $entry['last_step'], $now);
            $recovery = null;
            if ($step === null && !$enrolling) {
                $recovery = $this->matchingRecovery($user, $otp, $entry['recovery'], $keys['recovery']);
            }
            if ($step === null && $recovery === null) {
                $entry['failures']++;
                if ($entry['failures'] >= TWO_FACTOR_MAX_FAILURES) {
                    $entry['failures'] = 0;
                    $entry['locked_until'] = $now + TWO_FACTOR_LOCKOUT;
                    twoFactorLog('WARNING', 'the second factor of ' . $user . ' is locked for ' . TWO_FACTOR_LOCKOUT . ' seconds after ' . TWO_FACTOR_MAX_FAILURES . ' wrong codes');
                }
                $entries[$user] = $entry;
                return ['result' => 'invalid'];
            }
            $entry['failures'] = 0;
            $entry['locked_until'] = null;
            if ($step !== null) {
                $entry['last_step'] = $step;
            } else {
                // Single use.
                array_splice($entry['recovery'], $recovery, 1);
            }
            $answer = ['result' => 'ok'];
            if ($enrolling) {
                $codes = [];
                for ($i = 0; $i < TWO_FACTOR_RECOVERY_CODES; $i++) {
                    $codes[] = $this->recoveryCode();
                }
                $entry['enabled'] = true;
                $entry['enabled_at'] = gmdate('Y-m-d\TH:i:s\Z', $now);
                $entry['recovery'] = array_map(fn($code) => $this->recoveryHash($user, $code, $keys['recovery']), $codes);
                $answer['recovery_codes'] = $codes;
            }
            $entries[$user] = $entry;
            return $answer;
        });
        return $result === false ? ['result' => 'unavailable'] : $result;
    }

    // The time step of $otp within the window, newer than $lastStep (replay protection), or null.
    private function matchingStep(string $secret, string $otp, ?int $lastStep, int $now): ?int
    {
        $code = preg_replace('/\s+/', '', $otp);
        if (preg_match('/^\d{' . TWO_FACTOR_DIGITS . '}$/D', $code) !== 1) {
            return null;
        }
        $current = intdiv($now, TWO_FACTOR_PERIOD);
        $found = null;
        for ($step = $current - TWO_FACTOR_WINDOW; $step <= $current + TWO_FACTOR_WINDOW; $step++) {
            // Every step of the window is compared, in constant time.
            if (hash_equals(twoFactorTotp($secret, $step), $code) && ($lastStep === null || $step > $lastStep)) {
                $found = $step;
            }
        }
        return $found;
    }

    // The index of the recovery code $otp among $hashes, or null.
    private function matchingRecovery(string $user, string $otp, array $hashes, string $key): ?int
    {
        $code = twoFactorRecoveryNormalize($otp);
        if (strlen($code) !== TWO_FACTOR_RECOVERY_LENGTH || strspn($code, TWO_FACTOR_RECOVERY_ALPHABET) !== TWO_FACTOR_RECOVERY_LENGTH) {
            return null;
        }
        $hash = $this->recoveryHash($user, $code, $key);
        $found = null;
        foreach ($hashes as $index => $stored) {
            if (hash_equals($stored, $hash)) {
                $found = $index;
            }
        }
        return $found;
    }

    // About 50 bits, shown as two groups of five characters.
    private function recoveryCode(): string
    {
        $code = '';
        for ($i = 0; $i < TWO_FACTOR_RECOVERY_LENGTH; $i++) {
            $code .= TWO_FACTOR_RECOVERY_ALPHABET[random_int(0, 31)];
        }
        return substr($code, 0, 5) . '-' . substr($code, 5);
    }

    private function recoveryHash(string $user, string $code, string $key): string
    {
        return hash_hmac('sha256', $user . "\0" . twoFactorRecoveryNormalize($code), $key);
    }

    private function encrypt(string $plaintext, string $key): string
    {
        $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return base64_encode($nonce . sodium_crypto_secretbox($plaintext, $nonce, $key));
    }

    private function decrypt(string $encoded, string $key): ?string
    {
        $raw = base64_decode($encoded, true);
        if ($raw === false || strlen($raw) <= SODIUM_CRYPTO_SECRETBOX_NONCEBYTES + SODIUM_CRYPTO_SECRETBOX_MACBYTES) {
            return null;
        }
        $plaintext = sodium_crypto_secretbox_open(substr($raw, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES), substr($raw, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES), $key);
        return $plaintext === false ? null : $plaintext;
    }

    // The keys derived from NETHVOICE_ADMIN_TWO_FACTOR_KEY, null (logged) when it is missing: then no code
    // can be checked and no setup starts, while status() still answers from the enabled flags.
    private function keys(): ?array
    {
        $master = $this->key ?? '';
        if (strlen($master) < TWO_FACTOR_KEY_MIN_LENGTH || !function_exists('sodium_crypto_secretbox')) {
            twoFactorLog('ERROR', TWO_FACTOR_KEY_ENV . ' is missing or too short (or libsodium is missing): the second factor of the administrators cannot be checked');
            return null;
        }
        return [
            'secret' => hash_hkdf('sha256', $master, SODIUM_CRYPTO_SECRETBOX_KEYBYTES, 'nethvoice-admin-two-factor-secret'),
            'recovery' => hash_hkdf('sha256', $master, 32, 'nethvoice-admin-two-factor-recovery'),
        ];
    }

    private function user(string $username): ?string
    {
        $user = strtolower(trim($username));
        return preg_match(TWO_FACTOR_USERNAME_PATTERN, $user) === 1 && !str_contains($user, '..') ? $user : null;
    }

    /**
     * The entries keyed by lowercase username (null for an entry that cannot be trusted), or null when the
     * file cannot be trusted. A file written for another user domain counts as empty: its entries name other
     * people, and the next write (at the latest the housekeeping of the minute, retain()) wipes them.
     */
    private function read(?bool &$foreign = null): ?array
    {
        $foreign = false;
        $raw = adminStoreLoad($this->file, TWO_FACTOR_MAX_SIZE, 0077, fn($message) => twoFactorLog('ERROR', $message . ': nobody with a second factor can sign in'));
        if ($raw === null) {
            return null;
        }
        if ($raw === '') {
            return [];
        }
        if (function_exists('posix_geteuid') && @fileowner($this->file) !== posix_geteuid()) {
            twoFactorLog('ERROR', 'not owned by the user of FreePBX: nobody with a second factor can sign in');
            return null;
        }
        $data = json_decode($raw, true, 8);
        if (!is_array($data) || array_diff(array_keys($data), ['version', 'domain', 'users']) || ($data['version'] ?? null) !== TWO_FACTOR_VERSION
            || !is_string($data['domain'] ?? null) || !is_array($data['users'] ?? null) || ($data['users'] !== [] && array_is_list($data['users']))) {
            twoFactorLog('ERROR', 'unknown format or version: nobody with a second factor can sign in until the file is fixed or removed');
            return null;
        }
        if ($data['domain'] !== $this->domain) {
            $foreign = true;
            return [];
        }
        $entries = [];
        foreach ($data['users'] as $user => $entry) {
            $user = (string) $user;
            if ($this->user($user) !== $user) {
                twoFactorLog('WARNING', 'ignored an entry with an invalid username');
                continue;
            }
            $entries[$user] = $this->entry($entry);
            if ($entries[$user] === null) {
                twoFactorLog('ERROR', 'the entry of ' . $user . ' is invalid: the user cannot sign in until the second factor is reset');
                $entries[$user] = ['invalid' => $entry];
            }
        }
        return $entries;
    }

    private function entry($entry): ?array
    {
        $keys = ['secret', 'enabled', 'enabled_at', 'last_step', 'recovery', 'failures', 'locked_until'];
        if (!is_array($entry) || array_keys($entry) !== $keys
            || !is_string($entry['secret']) || $entry['secret'] === '' || !is_bool($entry['enabled'])
            || !($entry['enabled_at'] === null || (is_string($entry['enabled_at']) && preg_match(TWO_FACTOR_TIME_PATTERN, $entry['enabled_at']) === 1))
            || !($entry['last_step'] === null || (is_int($entry['last_step']) && $entry['last_step'] >= 0))
            || !is_array($entry['recovery']) || !array_is_list($entry['recovery']) || count($entry['recovery']) > TWO_FACTOR_RECOVERY_CODES
            || !is_int($entry['failures']) || $entry['failures'] < 0
            || !($entry['locked_until'] === null || is_int($entry['locked_until']))) {
            return null;
        }
        foreach ($entry['recovery'] as $hash) {
            if (!is_string($hash) || preg_match('/^[0-9a-f]{64}$/D', $hash) !== 1) {
                return null;
            }
        }
        return $entry;
    }

    /**
     * Runs $change(array &$entries) under the lock of the pbx-admins directory and writes the result
     * atomically. In $entries an entry that cannot be trusted is null and is written back as it was.
     * Returns what $change returned, or false when the file cannot be read or written.
     */
    private function update(callable $change)
    {
        $lock = adminStoreLock(dirname($this->file), fn($message) => twoFactorLog('ERROR', $message));
        if ($lock === null) {
            return false;
        }
        try {
            $foreign = false;
            $stored = $this->read($foreign);
            if ($stored === null) {
                return false;
            }
            $entries = array_map(fn($entry) => isset($entry['invalid']) ? null : $entry, $stored);
            $before = $entries;
            $result = $change($entries);
            if ($entries === $before && !$foreign) {
                return $result;
            }
            if ($foreign) {
                twoFactorLog('NOTICE', 'written for another user domain: rewritten for ' . json_encode($this->domain) . ' without its entries');
            }
            $users = [];
            foreach ($entries as $user => $entry) {
                $users[$user] = $entry ?? $stored[$user]['invalid'] ?? null;
            }
            ksort($users, SORT_STRING);
            $json = json_encode(['version' => TWO_FACTOR_VERSION, 'domain' => $this->domain, 'users' => (object) $users], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
            return adminStoreWrite($this->file, $json, '.two-factor-', fn($message) => twoFactorLog('ERROR', $message)) ? $result : false;
        } finally {
            adminStoreUnlock($lock);
        }
    }
}

function twoFactorEnv(string $name): string
{
    $value = $_ENV[$name] ?? getenv($name);
    return is_string($value) ? trim($value) : '';
}

// Tests that load the libraries directly declare their own first.
if (!function_exists('twoFactorDefault')) {
    function twoFactorDefault(): AdminTwoFactor
    {
        return new LocalTwoFactor(TWO_FACTOR_FILE, twoFactorEnv(TWO_FACTOR_KEY_ENV), adminStoreDomain(), null, TWO_FACTOR_ISSUER, strtolower(twoFactorEnv('NETHVOICE_HOST')));
    }
}
