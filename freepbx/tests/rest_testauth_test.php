<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Run POST /testauth with a fake FreePBX user store: failed attempts are throttled like POST /signin, successful sign-ins are not.

use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Response;

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/Permissions.php';

const SECRET = 'invented-shared-secret';
const ACCOUNTS = [
    'admin' => ['Admin-Password-1', '*'],
    'qa_users' => ['Users-Password-1', 'nethvoice:users'],
    'qa_boss' => ['Boss-Password-1', 'nethvoice:superadmin'],
];

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function storedAccount(string $username): ?string {
    foreach (array_keys(ACCOUNTS) as $account) {
        if (strcasecmp(rtrim($username, ' '), $account) === 0) {
            return $account;
        }
    }
    return null;
}

class FakeStatement {
    private $value = false;
    public function execute($params) { $this->value = storedAccount($params[0]) ?? false; return true; }
    public function fetchColumn() { return $this->value; }
}

class FakeDatabase {
    public function prepare($sql) {
        check($sql === 'SELECT username FROM ampusers WHERE username = ?', "unexpected query: $sql");
        return new FakeStatement();
    }
}

class FreePBX {
    public static function Database() { return new FakeDatabase(); }
}

class FakeApp {
    public array $routes = [];
    public function __call($method, $args) { $this->routes[strtoupper($method) . ' ' . $args[0]] = $args[1]; }
}

$twoFactorStatus = [];
$twoFactorCalls = [];

function testTwoFactor(): TwoFactorClient {
    return new TwoFactorClient(function (string $method, string $path) {
        global $twoFactorStatus, $twoFactorCalls;
        $twoFactorCalls[] = "$method $path";
        $user = explode('/', $path)[3];
        return array_key_exists($user, $twoFactorStatus) ? ['status' => 200, 'data' => ['status' => $twoFactorStatus[$user]]] : ['status' => 0];
    });
}

function domainAdminsClientAddress($request): string {
    return (string) ($request->getServerParams()['REMOTE_ADDR'] ?? '');
}

$sandbox = sys_get_temp_dir() . '/rest_testauth_test_' . getmypid();
mkdir("$sandbox/rest/modules", 0700, true);
mkdir("$sandbox/admin/libraries", 0700, true);
define('FAILURES_FILE', "$sandbox/signin-failures.json");
$source = str_replace(
    ["__DIR__ . '/../lib/libDomainAdmins.php'", 'domainAdminsSignInThrottle()', 'twoFactorDefault()'],
    [var_export($rest . '/lib/libDomainAdmins.php', true), 'domainAdminsSignInThrottle(FAILURES_FILE)', 'testTwoFactor()'],
    file_get_contents("$rest/modules/authentication.php"),
    $count
);
check($count === 3, "authentication.php: unexpected number of replacements ($count)");
file_put_contents("$sandbox/rest/modules/authentication.php", $source);
file_put_contents("$sandbox/rest/config.inc.php", '<?php $config = ["settings" => ["secretkey" => ' . var_export(SECRET, true) . ']];');
file_put_contents("$sandbox/admin/libraries/ampuser.class.php", '<?php
class ampuser {
    private ?string $account;
    public function __construct($username) { $this->account = storedAccount($username); }
    public function checkPassword($password) { return $this->account !== null && ACCOUNTS[$this->account][0] === $password; }
    public function checkSection($section) { return $this->account !== null && ACCOUNTS[$this->account][1] === $section; }
    public function getSections() { return $this->account === null ? "" : ACCOUNTS[$this->account][1]; }
}');
register_shutdown_function(function () use ($sandbox) {
    foreach (['rest/modules/authentication.php', 'rest/config.inc.php', 'admin/libraries/ampuser.class.php', 'signin-failures.json'] as $file) {
        @unlink("$sandbox/$file");
    }
    foreach (['rest/modules', 'rest', 'admin/libraries', 'admin', ''] as $dir) {
        rmdir("$sandbox/$dir");
    }
});

$app = new FakeApp();
require "$sandbox/rest/modules/authentication.php";
ini_set('session.save_path', $sandbox);
ini_set('session.use_cookies', '0');

function testauth($app, $username, string $password, string $address = '192.0.2.10'): Response {
    $request = (new ServerRequestFactory())->createServerRequest('POST', '/freepbx/rest/testauth', ['REMOTE_ADDR' => $address])
        ->withParsedBody(['username' => $username, 'password' => $password]);
    $level = error_reporting(E_ALL & ~E_WARNING);
    try {
        return $app->routes['POST /testauth']($request, new Response(), []);
    } finally {
        error_reporting($level);
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_destroy();
        }
    }
}

$twoFactorStatus = ['qa_boss' => false];
$ok = testauth($app, 'admin', 'Admin-Password-1');
check($ok->getStatusCode() === 200 && json_decode((string) $ok->getBody(), true) === ['result' => SECRET], 'the superadmin must sign in as before: ' . $ok->getStatusCode());
check(!file_exists(FAILURES_FILE) || json_decode((string) file_get_contents(FAILURES_FILE), true) === [], 'a successful sign-in must not be counted');
for ($i = 0; $i < 20; $i++) {
    check(testauth($app, 'admin', 'Admin-Password-1')->getStatusCode() === 200, 'repeated successful sign-ins must not be throttled');
}

for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT; $i++) {
    check(testauth($app, 'admin', 'wrong')->getStatusCode() === 401, 'a wrong password must be refused');
}
foreach (['admin', 'ADMIN', 'admin  '] as $username) {
    $throttled = testauth($app, $username, 'Admin-Password-1');
    check($throttled->getStatusCode() === 429 && $throttled->getHeaderLine('Retry-After') === (string) DOMAIN_ADMINS_FAILURE_WINDOW, json_encode($username) . ' must be throttled after repeated failures, got ' . $throttled->getStatusCode());
    check(json_decode((string) $throttled->getBody(), true)['code'] === 'too_many_attempts', 'unexpected throttle body: ' . $throttled->getBody());
}
check(testauth($app, 'admin', 'Admin-Password-1', '192.0.2.11')->getStatusCode() === 200, 'another address must not be throttled');
$boss = testauth($app, 'qa_boss', 'Boss-Password-1');
check($boss->getStatusCode() === 200 && json_decode((string) $boss->getBody(), true) === ['result' => SECRET], 'a NethVoice superadmin must receive the secret: ' . $boss->getStatusCode());
for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ACCOUNT + 1; $i++) {
    $limited = testauth($app, 'qa_users', 'Users-Password-1');
    check($limited->getStatusCode() === 401 && !str_contains((string) $limited->getBody(), SECRET), 'an administrator who is not superadmin received the secret: ' . $limited->getStatusCode() . ' ' . $limited->getBody());
}
check(testauth($app, 'qa_users', 'wrong')->getStatusCode() === 401, 'the correct password of a limited administrator must not be counted as a failure');

for ($i = 0; $i < DOMAIN_ADMINS_FAILURES_PER_ADDRESS; $i++) {
    testauth($app, 'sprayed' . $i, 'Common-Password-1', '198.51.100.7');
}
check(testauth($app, 'qa_users', 'Users-Password-1', '198.51.100.7')->getStatusCode() === 429, 'too many failures from one address must throttle every account');
check(testauth($app, ['admin'], 'Admin-Password-1', '198.51.100.9')->getStatusCode() === 401, 'a username that is not a string must be refused');
check(testauth($app, '', 'x', '198.51.100.9')->getStatusCode() === 401, 'an empty username must be refused');

session_id('qafixatedsession0123456789');
$level = error_reporting(E_ALL & ~E_WARNING);
$fixated = $app->routes['POST /testauth']((new ServerRequestFactory())->createServerRequest('POST', '/freepbx/rest/testauth', ['REMOTE_ADDR' => '192.0.2.40'])->withParsedBody(['username' => 'admin', 'password' => 'Admin-Password-1']), new Response(), []);
$regenerated = session_id();
session_destroy();
error_reporting($level);
check($fixated->getStatusCode() === 200 && $regenerated !== '' && $regenerated !== 'qafixatedsession0123456789', 'the session id chosen before the sign-in was kept: ' . $regenerated);

check(!in_array('GET /admin/2fa/admin', $twoFactorCalls, true) && in_array('GET /admin/2fa/qa_boss', $twoFactorCalls, true), 'only accounts other than admin must be checked: ' . json_encode($twoFactorCalls));
$twoFactorStatus = ['qa_boss' => true];
$refused = testauth($app, 'qa_boss', 'Boss-Password-1', '192.0.2.60');
check($refused->getStatusCode() === 403 && json_decode((string) $refused->getBody(), true)['code'] === 'two_factor_enabled' && !str_contains((string) $refused->getBody(), SECRET), 'an account with two-factor authentication must use the new UI: ' . $refused->getStatusCode() . ' ' . $refused->getBody());
check(testauth($app, 'qa_boss', 'wrong', '192.0.2.60')->getStatusCode() === 401, 'a wrong password must still be a wrong password');
$twoFactorStatus = [];
$unknown = testauth($app, 'qa_boss', 'Boss-Password-1', '192.0.2.61');
check($unknown->getStatusCode() === 503 && json_decode((string) $unknown->getBody(), true)['code'] === 'two_factor_unavailable', 'an unknown two-factor status must refuse the sign-in: ' . $unknown->getStatusCode());
check(testauth($app, 'admin', 'Admin-Password-1', '192.0.2.62')->getStatusCode() === 200, 'admin must sign in even when the middleware is not reachable');

rename(FAILURES_FILE, FAILURES_FILE . '.saved');
mkdir(FAILURES_FILE);
$closed = testauth($app, 'admin', 'Admin-Password-1', '192.0.2.41');
rmdir(FAILURES_FILE);
rename(FAILURES_FILE . '.saved', FAILURES_FILE);
check($closed->getStatusCode() === 503 && json_decode((string) $closed->getBody(), true)['code'] === 'throttle_unavailable', 'a sign-in without the failure file must be refused: ' . $closed->getStatusCode());

echo "PASS: POST /testauth throttles failures per address and account and per address, keeps successful sign-ins, gives the secret only to superadmins without two-factor authentication\n";
