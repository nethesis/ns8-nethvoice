<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Second factor of the administration interface (libTwoFactor.php, two-factor.json): TOTP, recovery codes,
// lockout, the file and its failures, and the own account operations of libTwoFactorAccount.php.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/libTwoFactorAccount.php';

const KEY = 'invented-two-factor-key-0123456789';
const DOMAIN = 'ns8.example.org';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

class Box {
    public string $directory;
    public int $now = 1800000000;

    public function __construct() {
        $this->directory = sys_get_temp_dir() . '/two-factor-' . bin2hex(random_bytes(6));
        mkdir($this->directory, 0700);
    }

    public function file(): string {
        return $this->directory . '/two-factor.json';
    }

    public function store(?string $key = KEY, string $domain = DOMAIN): LocalTwoFactor {
        return new LocalTwoFactor($this->file(), $key, $domain, fn() => $this->now, TWO_FACTOR_ISSUER, 'pbx.example.org');
    }

    public function code(string $secret, int $offset = 0): string {
        return twoFactorTotp($secret, intdiv($this->now, 30) + $offset);
    }

    // Enrolls $user and returns [secret, recovery codes]; the clock moves to the next step.
    public function enroll(LocalTwoFactor $store, string $user): array {
        $secret = twoFactorBase32Decode($store->setup($user)[1]['key']);
        $enabled = $store->enable($user, $this->code($secret));
        check($enabled['result'] === 'ok', 'enrollment failed: ' . json_encode($enabled));
        $this->now += 30;
        return [$secret, $enabled['recovery_codes']];
    }

    public function data(): array {
        return json_decode((string) file_get_contents($this->file()), true);
    }

    public function write(array $data): void {
        file_put_contents($this->file(), json_encode($data));
        chmod($this->file(), 0600);
    }

    public function cleanup(): void {
        foreach (array_merge(glob($this->directory . '/*') ?: [], glob($this->directory . '/.*') ?: []) as $file) {
            if (is_file($file)) { unlink($file); }
        }
        rmdir($this->directory);
    }
}

// Runs $test with the error log captured; returns the log.
function quietly(callable $test): string {
    $file = tempnam(sys_get_temp_dir(), 'log');
    $previous = ini_set('error_log', $file);
    try {
        $test();
    } finally {
        ini_set('error_log', $previous === false ? '' : $previous);
    }
    $log = (string) file_get_contents($file);
    unlink($file);
    return $log;
}

$tests = [];

$tests['TOTP follows the SHA1 vectors of RFC 6238 and base32 round-trips'] = function () {
    $secret = '12345678901234567890';
    $vectors = [59 => '94287082', 1111111109 => '07081804', 1111111111 => '14050471', 1234567890 => '89005924', 2000000000 => '69279037', 20000000000 => '65353130'];
    foreach ($vectors as $time => $code) {
        check(twoFactorTotp($secret, intdiv($time, 30), 8) === $code, "8 digits at $time");
        check(twoFactorTotp($secret, intdiv($time, 30)) === substr($code, 2), "6 digits at $time");
    }
    check(twoFactorBase32Encode($secret) === 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 'RFC 4648 base32');
    check(twoFactorBase32Decode('gezdgnbvgy3tqojqgezdgnbvgy3tqojq') === $secret && twoFactorBase32Decode('GE1') === null, 'decoding');
    $random = random_bytes(20);
    check(twoFactorBase32Decode(twoFactorBase32Encode($random)) === $random, 'round trip');
};

$tests['setup creates a new 160-bit secret each time until enabled, then refuses and never shows it again'] = function () {
    $box = new Box();
    $store = $box->store();
    check($store->status('alice') === false && !file_exists($box->file()), 'a missing file is "not enrolled"');
    [$status, $first] = $store->setup('Alice');
    [, $second] = $store->setup('alice');
    check($status === 200 && strlen(twoFactorBase32Decode($first['key'])) === 20 && $first['key'] !== $second['key'], 'a new secret every time');
    check($second['url'] === 'otpauth://totp/NethVoice%20PBX:alice%40pbx.example.org?secret=' . $second['key'] . '&issuer=NethVoice%20PBX&algorithm=SHA1&digits=6&period=30', 'unexpected URI: ' . $second['url']);
    check($store->status('alice') === false, 'a pending setup is not enabled');
    check($store->enable('alice', $box->code(twoFactorBase32Decode($first['key'])))['result'] === 'invalid', 'the replaced secret no longer works');
    $enabled = $store->enable('alice', $box->code(twoFactorBase32Decode($second['key'])));
    check($enabled['result'] === 'ok' && $store->status('ALICE') === true, 'enabled with the last secret');
    check($store->setup('alice') === twoFactorError(409, 'already_enabled'), 'setup refused once enabled');
    check($store->enable('alice', '123456') === ['result' => 'already_enabled'], 'enable refused once enabled');
    check(!str_contains((string) file_get_contents($box->file()), $second['key']), 'the secret is stored encrypted');
    check($store->verify('bob', '123456') === ['result' => 'not_configured'] && $store->enable('bob', '123456') === ['result' => 'not_configured'], 'no setup, no code');
    $box->cleanup();
};

$tests['codes are accepted within one step, never twice and never older than the last one'] = function () {
    $box = new Box();
    $store = $box->store();
    [$secret] = $box->enroll($store, 'alice');
    check($store->verify('alice', $box->code($secret, -2))['result'] === 'invalid' && $store->verify('alice', $box->code($secret, 2))['result'] === 'invalid', 'outside the window');
    $box->now += 300;
    $previous = $box->code($secret, -1);
    $next = $box->code($secret, 1);
    check($store->verify('alice', ' ' . substr($previous, 0, 3) . ' ' . substr($previous, 3) . ' ')['result'] === 'ok', 'the previous step, spaces ignored');
    check($store->verify('alice', $previous)['result'] === 'invalid', 'the same code twice');
    check($store->verify('alice', $next)['result'] === 'ok', 'the next step');
    check($store->verify('alice', $box->code($secret))['result'] === 'invalid', 'a step older than the last accepted one');
    check($box->data()['users']['alice']['last_step'] === intdiv($box->now, 30) + 1, 'the last step is stored');
    $box->cleanup();
};

$tests['ten recovery codes of about 50 bits, shown once, stored as keyed hashes and single use'] = function () {
    $box = new Box();
    $store = $box->store();
    [, $codes] = $box->enroll($store, 'alice');
    check(count($codes) === 10 && count(array_unique($codes)) === 10, 'ten distinct codes');
    foreach ($codes as $code) {
        check(preg_match('/^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$/D', $code) === 1, "readable code: $code");
    }
    $stored = $box->data()['users']['alice']['recovery'];
    check(count($stored) === 10 && !array_intersect($stored, $codes) && $stored[0] !== hash('sha256', 'alice' . "\0" . str_replace('-', '', $codes[0])), 'only keyed hashes are stored');
    check(!str_contains((string) file_get_contents($box->file()), str_replace('-', '', $codes[0])), 'never the code');
    check($store->verify('alice', strtoupper(str_replace('-', ' ', $codes[2])))['result'] === 'ok', 'a recovery code, any case and grouping');
    check($store->verify('alice', $codes[2])['result'] === 'invalid', 'used once only');
    check(count($box->data()['users']['alice']['recovery']) === 9, 'the used code is gone');
    quietly(fn() => check($box->store('another-key-0123456789abcdef')->verify('alice', $codes[3])['result'] !== 'ok', 'the hashes depend on the key'));
    $box->cleanup();
};

$tests['five wrong codes lock the factor for 15 minutes, across restarts; a success resets the counter'] = function () {
    $box = new Box();
    [$secret, $codes] = $box->enroll($box->store(), 'alice');
    for ($i = 0; $i < 4; $i++) {
        check($box->store()->verify('alice', '000000')['result'] === 'invalid', 'wrong code');
    }
    check($box->store()->verify('alice', $box->code($secret))['result'] === 'ok', 'a success before the fifth failure');
    check($box->data()['users']['alice']['failures'] === 0, 'the success resets the counter');
    $log = quietly(function () use ($box) {
        for ($i = 0; $i < 5; $i++) {
            check($box->store()->verify('alice', '000000')['result'] === 'invalid', 'wrong code');
        }
    });
    check(str_contains($log, 'locked for 900 seconds'), 'the lockout is logged: ' . $log);
    $box->now += 30;
    $locked = $box->store()->verify('alice', $box->code($secret));
    check($locked === ['result' => 'locked', 'retry' => 870], 'a new store (a new request) sees the lockout: ' . json_encode($locked));
    check($box->store()->verify('alice', $codes[0])['result'] === 'locked', 'recovery codes are locked too');
    check($box->store()->setup('alice')[0] === 409, 'and setup cannot reset it');
    $box->now += 870;
    check($box->store()->verify('alice', $box->code($secret))['result'] === 'ok', 'usable again after 15 minutes');
    check(twoFactorOtpFailure(['result' => 'locked', 'retry' => 870], 'otp') === [429, ['code' => 'too_many_attempts', 'message' => TWO_FACTOR_MESSAGES['too_many_attempts']], ['Retry-After' => '870']], 'the answer carries Retry-After');
    $box->cleanup();
};

$tests['the file is private, written atomically and bound to the user domain'] = function () {
    $box = new Box();
    $box->enroll($box->store(), 'alice');
    clearstatcache();
    check((fileperms($box->file()) & 0777) === 0600 && fileowner($box->file()) === posix_geteuid(), 'mode 0600, owned by the user of FreePBX');
    check(glob($box->directory . '/.two-factor-*') === [], 'no temporary file is left');
    check(array_keys($box->data()) === ['version', 'domain', 'users'] && $box->data()['domain'] === DOMAIN, 'versioned and bound to the domain');
    $other = $box->store(KEY, 'other.example.org');
    check($other->status('alice') === false, 'the entries of another domain are ignored');
    $log = quietly(fn() => $other->setup('bob'));
    check(array_keys($box->data()['users']) === ['bob'] && $box->data()['domain'] === 'other.example.org' && str_contains($log, 'another user domain'), 'the next write wipes them');
    $third = $box->store(KEY, 'third.example.org');
    $log = quietly(fn() => check($third->adoptDomain(), 'adoptDomain succeeds'));
    check($box->data()['domain'] === 'third.example.org' && $box->data()['users'] === [] && str_contains($log, '[NOTICE]'), 'adoptDomain rewrites it once for the current domain, at NOTICE level: ' . $log);
    $inode = fileinode($box->file());
    $log = quietly(fn() => check($third->adoptDomain(), 'adoptDomain succeeds again'));
    clearstatcache();
    check($log === '' && fileinode($box->file()) === $inode, 'and then leaves it alone');
    $box->enroll($third, '0');
    $log = quietly(fn() => check($third->status('0') === true, 'the user 0 is enrolled'));
    check($log === '' && array_map('strval', array_keys($box->data()['users'])) === ['0'], 'the file with the user 0 cannot be read back: ' . $log);
    $box->cleanup();
};

$tests['an untrusted file or entry fails closed, never as "not enrolled"'] = function () {
    $box = new Box();
    $store = $box->store();
    [$secret] = $box->enroll($store, 'alice');
    $box->enroll($store, 'bob');
    $good = $box->data();
    $log = quietly(function () use ($box, $store, $good, $secret) {
        chmod($box->file(), 0640);
        check($store->status('alice') === null && $store->status('carol') === null, 'readable by the group');
        check($store->verify('alice', $box->code($secret)) === ['result' => 'unavailable'] && !$store->disable('alice') && $store->setup('carol')[0] === 503, 'nothing is done');
        chmod($box->file(), 0600);
        file_put_contents($box->file(), '{"version":1,');
        check($store->status('alice') === null && $store->status('carol') === null, 'corrupt JSON');
        $box->write(['version' => 2] + $good);
        check($store->status('alice') === null, 'unknown version');
        file_put_contents($box->file(), '');
        check($store->status('alice') === null, 'an empty file is not a missing one');
        unlink($box->file());
        symlink('/etc/hostname', $box->file());
        check($store->status('alice') === null, 'a link');
        unlink($box->file());
        $bad = $good;
        $bad['users']['alice']['enabled'] = 'yes';
        $box->write($bad);
        check($store->status('alice') === null && $store->status('bob') === true, 'only the invalid entry is unknown');
        check($store->verify('alice', '123456') === ['result' => 'unavailable'] && $store->setup('alice')[0] === 503, 'and unusable');
        $box->now += 30;
        check($store->verify('bob', '000000')['result'] === 'invalid', 'the others keep working');
        check($box->data()['users']['alice'] === $bad['users']['alice'], 'a write keeps the invalid entry as it was');
        check($store->disable('alice') && $store->status('alice') === false, 'a reset removes it');
    });
    check(str_contains($log, 'cannot sign in'), 'the failures are logged: ' . $log);
    $box->cleanup();
};

$tests['a missing key fails closed with a clear log line, and a changed key cannot decrypt'] = function () {
    $box = new Box();
    [$secret] = $box->enroll($box->store(), 'alice');
    $log = quietly(function () use ($box, $secret) {
        $missing = $box->store('');
        check($missing->status('alice') === true && $missing->status('bob') === false, 'the state is still known');
        check($missing->verify('alice', $box->code($secret)) === ['result' => 'unavailable'], 'no code can be checked');
        check($missing->setup('bob') === twoFactorError(503, 'two_factor_unavailable'), 'no setup');
        check($box->store('short')->verify('alice', $box->code($secret)) === ['result' => 'unavailable'], 'a short key is a missing one');
    });
    check(str_contains($log, 'NETHVOICE_ADMIN_TWO_FACTOR_KEY is missing'), 'the log names the key: ' . $log);
    $log = quietly(fn() => check($box->store('a-different-key-0123456789')->verify('alice', $box->code($secret)) === ['result' => 'unavailable'], 'another key cannot decrypt'));
    check(str_contains($log, 'cannot be decrypted'), 'logged: ' . $log);
    $box->cleanup();
};

$tests['two processes updating the file at once lose no update'] = function () use ($rest) {
    $box = new Box();
    $script = $box->directory . '/writer.php';
    file_put_contents($script, '<?php require ' . var_export($rest . '/lib/libTwoFactor.php', true) . ';'
        . '$s = new LocalTwoFactor(' . var_export($box->file(), true) . ', ' . var_export(KEY, true) . ', ' . var_export(DOMAIN, true) . ');'
        . 'for ($i = 0; $i < 25; $i++) { if ($s->setup($argv[1] . $i)[0] !== 200) { exit(1); } }');
    $processes = [];
    foreach (['a', 'b'] as $prefix) {
        $processes[] = proc_open([PHP_BINARY, $script, $prefix], [], $pipes);
    }
    foreach ($processes as $process) {
        check(proc_close($process) === 0, 'a writer failed');
    }
    $users = array_keys($box->data()['users']);
    check(count($users) === 50, 'every setup must be kept: ' . count($users));
    $box->cleanup();
};

$tests['retain and disable remove entries'] = function () {
    $box = new Box();
    $store = $box->store();
    foreach (['alice', 'bob', 'carol'] as $user) {
        $box->enroll($store, $user);
    }
    quietly(fn() => check($store->retain(['Alice', 'carol']) && $store->status('bob') === false && $store->status('alice') === true, 'retain'));
    check($store->disable('alice') && $store->disable('nobody') && $store->status('alice') === false, 'disable, also without an entry');
    check(!$store->disable('a@b') && $store->status('a@b') === null, 'a name the file cannot hold');
    $box->cleanup();
};

$tests['an administrator enables two-factor authentication with a code and sees the recovery codes once'] = function () {
    $box = new Box();
    $store = $box->store();
    foreach ([null, [], ['otp' => ''], ['otp' => 123456], ['otp' => '1', 'other' => 1], ['otp' => "12\n34"]] as $body) {
        check(twoFactorEnable($store, 'alice', $body) === [400, ['code' => 'invalid_otp', 'message' => 'Invalid verification code', 'field' => 'otp'], []], 'a malformed code must be refused: ' . json_encode($body));
    }
    check(twoFactorEnable($store, 'alice', ['otp' => '000000'])[1]['code'] === 'setup_required', 'the setup must come first');
    $secret = twoFactorBase32Decode($store->setup('alice')[1]['key']);
    check(twoFactorEnable($store, 'alice', ['otp' => '000000']) === [400, ['code' => 'invalid_otp', 'message' => 'Invalid verification code', 'field' => 'otp'], []], 'a wrong code must be refused');
    $enabled = twoFactorEnable($store, 'alice', ['otp' => $box->code($secret)]);
    check($enabled[0] === 200 && array_keys($enabled[1]) === ['recovery_codes'] && count($enabled[1]['recovery_codes']) === 10, 'a valid code must return the recovery codes');
    $box->now += 30;
    check(twoFactorEnable($store, 'alice', ['otp' => $box->code($secret)]) === [409, ['code' => 'already_enabled', 'message' => 'Two-factor authentication is already enabled'], []], 'the recovery codes must not be shown again');
    check(twoFactorOwnStatus($store, 'alice', false)[0] === 409, 'the setup must be refused when enabled');
    chmod($box->file(), 0644);
    quietly(fn() => check(twoFactorEnable($store, 'alice', ['otp' => '123456'])[1]['code'] === 'two_factor_unavailable', 'an unknown status must refuse'));
    $box->cleanup();
};

$tests['disabling needs the password and a code'] = function () {
    $box = new Box();
    $store = $box->store();
    [$secret, $codes] = $box->enroll($store, 'alice');
    $passwords = [];
    $wrongPassword = [400, ['code' => 'incorrect_password', 'message' => 'Incorrect password', 'field' => 'password'], []];
    $answer = $wrongPassword;
    $verify = function ($password) use (&$passwords, &$answer) { $passwords[] = $password; return $answer; };
    check(twoFactorDisable($store, 'alice', ['password' => 'x', 'otp' => '1', 'other' => 1], $verify)[1]['code'] === 'invalid_request', 'unknown fields must be refused');
    check(twoFactorDisable($store, 'alice', ['password' => 'x'], $verify)[1]['field'] === 'otp', 'the code is required');
    check(twoFactorDisable($store, 'alice', ['password' => 'wrong', 'otp' => $box->code($secret)], $verify) === $wrongPassword, 'a wrong password must be refused');
    check($box->data()['users']['alice']['failures'] === 0, 'the code must not be checked when the password is wrong');
    $answer = null;
    check(twoFactorDisable($store, 'alice', ['password' => 'right', 'otp' => '000000'], $verify) === [400, ['code' => 'invalid_otp', 'message' => 'Invalid verification code', 'field' => 'otp'], []], 'a wrong code must be refused');
    check($store->status('alice') === true, 'nothing must be disabled yet');
    check(twoFactorDisable($store, 'alice', ['password' => 'right', 'otp' => $codes[0]], $verify) === [204, null, []], 'the password and a recovery code must disable it');
    check($store->status('alice') === false && $passwords === ['wrong', 'right', 'right'], 'unexpected calls: ' . json_encode($passwords));
    check(twoFactorDisable($store, 'alice', ['password' => 'right', 'otp' => '123456'], $verify)[1]['code'] === 'not_enabled', 'nothing to disable');
    $box->enroll($store, 'alice');
    check(twoFactorDisable($store, 'alice', ['password' => 'right', 'otp' => '123456'], $verify, true) === [403, ['code' => 'two_factor_required', 'message' => TWO_FACTOR_MESSAGES['two_factor_required']], []], 'a mandatory two-factor authentication must not be disabled');
    check($store->status('alice') === true, 'still enabled');
    $box->cleanup();
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n";
    }
}
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
