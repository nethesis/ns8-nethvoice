<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Two-factor authentication of the administrators through the middleware: client, own account routes, reset by the superadmin and Admin control status.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
chdir($rest);

class FakeApp {
    public array $routes = [];
    public function __call($method, $args) { $this->routes[strtoupper($method) . ' ' . $args[0]] = $args[1]; }
}

$app = new FakeApp();
require $rest . '/modules/twofactor.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

class Middleware {
    public array $calls = [];
    public array $answers = [];

    public function client(): TwoFactorClient {
        return new TwoFactorClient(function (string $method, string $path, ?array $body) {
            $this->calls[] = trim("$method $path " . ($body === null ? '' : json_encode($body)));
            $answer = $this->answers["$method $path"] ?? ['status' => 500];
            if ($answer instanceof Throwable) {
                throw $answer;
            }
            return $answer;
        });
    }

    public function on(string $route, int $status, ?array $data = null, array $headers = []): static {
        $this->answers[$route] = ['status' => $status, 'data' => $data, 'headers' => $headers];
        return $this;
    }
}

$tests = [];

$tests['the client reads the middleware answers and fails closed'] = function () {
    $m = (new Middleware())->on('GET /admin/2fa/alice', 200, ['status' => true])->on('GET /admin/2fa/bob', 200, ['status' => false])->on('GET /admin/2fa/carol', 200, ['status' => 'yes']);
    $m->answers['GET /admin/2fa/dave'] = new RuntimeException('connection refused');
    $client = $m->client();
    check($client->status('Alice') === true && $client->status('bob') === false, 'unexpected status');
    check($client->status('carol') === null && $client->status('erin') === null && $client->status('dave') === null, 'an unexpected answer must be an unknown status');
    check($client->status('user@domain') === false && $client->status('..') === false, 'a name the middleware never stores has no two-factor authentication');
    check(!in_array('GET /admin/2fa/user%40domain', $m->calls, true), 'an invalid name must not reach the middleware');
    $unconfigured = new TwoFactorClient(null);
    check($unconfigured->status('alice') === false && $unconfigured->setup('alice')[0] === 503 && $unconfigured->verify('alice', '1')['result'] === 'unavailable' && !$unconfigured->disable('alice'), 'without the middleware settings two-factor authentication is not available');
    $m->on('POST /admin/2fa/alice/verify-otp', 429, ['message' => 'too_many_attempts'], ['Retry-After' => '61']);
    check($client->verify('alice', '1') === ['result' => 'locked', 'retry' => 61], 'the lockout must carry Retry-After');
    $m->on('POST /admin/2fa/alice/verify-otp', 404, ['message' => '2FA not configured']);
    check($client->verify('alice', '1') === ['result' => 'not_configured'], 'no secret must be reported');
    $m->on('POST /admin/2fa/alice/recovery-codes', 200, ['codes' => ['111111', 22]]);
    check($client->recoveryCodes('alice') === null, 'malformed codes must be refused');
    $m->on('DELETE /admin/2fa/alice', 500);
    check(!$client->disable('alice'), 'a failed reset must be reported');
};

$tests['an administrator enables two-factor authentication with a code and sees the recovery codes once'] = function () {
    $m = (new Middleware())->on('GET /admin/2fa/alice', 200, ['status' => false])
        ->on('POST /admin/2fa/alice/qr-code', 200, ['url' => 'otpauth://totp/NethVoice:alice?secret=ABC', 'key' => 'ABC'])
        ->on('POST /admin/2fa/alice/verify-otp', 400, ['message' => 'invalid_otp'])
        ->on('POST /admin/2fa/alice/recovery-codes', 200, ['codes' => ['111111', '222222', '333333', '444444', '555555']]);
    $client = $m->client();
    check($client->setup('alice') === [200, ['url' => 'otpauth://totp/NethVoice:alice?secret=ABC', 'key' => 'ABC'], []], 'unexpected setup');
    foreach ([null, [], ['otp' => ''], ['otp' => 123456], ['otp' => '1', 'other' => 1], ['otp' => "12\n34"]] as $body) {
        check(twoFactorEnable($client, 'alice', $body) === [400, ['code' => 'invalid_otp', 'message' => 'Invalid verification code', 'field' => 'otp'], []], 'a malformed code must be refused: ' . json_encode($body));
    }
    check(twoFactorEnable($client, 'alice', ['otp' => '000000']) === [400, ['code' => 'invalid_otp', 'message' => 'Invalid verification code', 'field' => 'otp'], []], 'a wrong code must be refused');
    $m->on('POST /admin/2fa/alice/verify-otp', 404, null);
    check(twoFactorEnable($client, 'alice', ['otp' => '000000'])[1]['code'] === 'setup_required', 'the setup must come first');
    $m->on('POST /admin/2fa/alice/verify-otp', 200, ['status' => true, 'enabled_now' => true]);
    check(twoFactorEnable($client, 'alice', ['otp' => '123456']) === [200, ['recovery_codes' => ['111111', '222222', '333333', '444444', '555555']], []], 'a valid code must return the recovery codes');
    $m->on('GET /admin/2fa/alice', 200, ['status' => true]);
    $calls = count($m->calls);
    check(twoFactorEnable($client, 'alice', ['otp' => '123456']) === [409, ['code' => 'already_enabled', 'message' => 'Two-factor authentication is already enabled'], []], 'the recovery codes must not be shown again');
    check(twoFactorOwnStatus($client, 'alice', false)[0] === 409 && count($m->calls) === $calls + 2, 'the setup must be refused when enabled, without asking anything else');
    $m->on('GET /admin/2fa/alice', 500);
    check(twoFactorEnable($client, 'alice', ['otp' => '123456'])[1]['code'] === 'two_factor_unavailable', 'an unknown status must refuse');
};

$tests['disabling needs the password and a code'] = function () {
    $m = (new Middleware())->on('GET /admin/2fa/alice', 200, ['status' => true])
        ->on('POST /admin/2fa/alice/verify-otp', 400, ['message' => 'invalid_otp'])
        ->on('DELETE /admin/2fa/alice', 204);
    $client = $m->client();
    $passwords = [];
    $wrongPassword = [400, ['code' => 'incorrect_password', 'message' => 'Incorrect password', 'field' => 'password'], []];
    $answer = $wrongPassword;
    $verify = function ($password) use (&$passwords, &$answer) { $passwords[] = $password; return $answer; };
    check(twoFactorDisable($client, 'alice', ['password' => 'x', 'otp' => '1', 'other' => 1], $verify)[1]['code'] === 'invalid_request', 'unknown fields must be refused');
    check(twoFactorDisable($client, 'alice', ['password' => 'x'], $verify)[1]['field'] === 'otp', 'the code is required');
    check(twoFactorDisable($client, 'alice', ['password' => 'wrong', 'otp' => '123456'], $verify) === $wrongPassword, 'a wrong password must be refused');
    check(!in_array('POST /admin/2fa/alice/verify-otp {"otp":"123456"}', $m->calls, true), 'the code must not be spent when the password is wrong');
    $answer = null;
    check(twoFactorDisable($client, 'alice', ['password' => 'right', 'otp' => '000000'], $verify) === [400, ['code' => 'invalid_otp', 'message' => 'Invalid verification code', 'field' => 'otp'], []], 'a wrong code must be refused');
    check(!in_array('DELETE /admin/2fa/alice', $m->calls, true), 'nothing must be disabled yet');
    $m->on('POST /admin/2fa/alice/verify-otp', 429, ['message' => 'too_many_attempts'], ['Retry-After' => '900']);
    check(twoFactorDisable($client, 'alice', ['password' => 'right', 'otp' => '000000'], $verify) === [429, ['code' => 'too_many_attempts', 'message' => 'Too many failed attempts, try again later'], ['Retry-After' => '900']], 'the lockout must be returned');
    $m->on('POST /admin/2fa/alice/verify-otp', 200, ['status' => true, 'enabled_now' => false]);
    check(twoFactorDisable($client, 'alice', ['password' => 'right', 'otp' => '123456'], $verify) === [204, null, []], 'the password and a code must disable it');
    check(end($m->calls) === 'DELETE /admin/2fa/alice' && $passwords === ['wrong', 'right', 'right', 'right'], 'unexpected calls: ' . json_encode($m->calls));
    $m->on('GET /admin/2fa/alice', 200, ['status' => false]);
    check(twoFactorDisable($client, 'alice', ['password' => 'right', 'otp' => '123456'], $verify)[1]['code'] === 'not_enabled', 'nothing to disable');
};

$tests['the superadmin resets the two-factor authentication of another administrator'] = function () {
    $m = (new Middleware())->on('DELETE /admin/2fa/alice', 204);
    $client = $m->client();
    check(twoFactorReset($client, 'Alice', 'boss') === [204, null, []] && $m->calls === ['DELETE /admin/2fa/alice'], 'the reset must call the middleware');
    check(twoFactorReset($client, 'BOSS', 'boss')[1]['code'] === 'own_account', 'the own account is reset from the account page');
    check(twoFactorReset($client, 'a b', 'boss')[1]['code'] === 'invalid_request', 'an invalid name must be refused');
    check(twoFactorReset($client, 'carol', 'boss')[1]['code'] === 'two_factor_unavailable', 'a failed reset must be reported');
};

$tests['Admin control shows the two-factor status of each administrator'] = function () {
    $m = (new Middleware())->on('GET /admin/2fa/alice', 200, ['status' => true])->on('GET /admin/2fa/bob', 200, ['status' => false]);
    $result = twoFactorAnnotateAdmins([200, ['admins' => [['username' => 'alice'], ['username' => 'bob'], ['username' => 'carol']], 'local_admins' => []]], $m->client());
    check(array_column($result[1]['admins'], 'two_factor') === [true, false, null], 'unexpected status: ' . json_encode($result));
    check(twoFactorAnnotateAdmins([503, ['code' => 'x']], $m->client()) === [503, ['code' => 'x']], 'errors must pass through');
};

$tests['the routes of the account and of Admin control are registered'] = function () use ($app) {
    check(array_keys($app->routes) === ['GET /me/2fa', 'POST /me/2fa/setup', 'POST /me/2fa/enable', 'POST /me/2fa/disable', 'DELETE /admins/{username}/2fa'], 'unexpected routes: ' . json_encode(array_keys($app->routes)));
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
