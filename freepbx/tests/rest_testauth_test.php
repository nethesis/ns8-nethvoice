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
    'qa_star' => ['Star-Password-1', '*'],
    'pbx-qa_boss' => ['Tampered-Password-1', '*'],
    'pbx-tech' => ['Tech-Password-1', '*'],
];
const FREEPBX_ACCOUNTS = ['pbx-qa_boss' => 'qa_boss'];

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

class OwnerStatement {
    private $value = false;
    public function execute($params) { $this->value = FREEPBX_ACCOUNTS[strtolower($params[0])] ?? false; return true; }
    public function fetchColumn() { return $this->value; }
}

class UsageStatement {
    public function __construct(private string $sql) {}
    public function execute($params) {
        if (getenv('QA_USAGE_FAILS') === '1') {
            throw new PDOException('Table rest_legacy_wizard_usage does not exist');
        }
        $GLOBALS['usageWrites'][] = [$this->sql, $params];
        return true;
    }
}

class FakeDatabase {
    public function prepare($sql) {
        if (str_contains($sql, 'rest_legacy_wizard_usage')) {
            return new UsageStatement($sql);
        }
        if ($sql === 'SELECT owner FROM rest_freepbx_accounts WHERE username = ?') {
            return new OwnerStatement();
        }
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

// The second factor of the administration interface: true or false as in $twoFactorStatus, unknown (null) otherwise.
function testTwoFactor(): AdminTwoFactor {
    return new class implements AdminTwoFactor {
        public function status(string $username): ?bool {
            global $twoFactorStatus, $twoFactorCalls;
            $twoFactorCalls[] = "status $username";
            return $twoFactorStatus[$username] ?? null;
        }
        public function setup(string $username): array { throw new LogicException('not used'); }
        public function enable(string $username, string $otp): array { throw new LogicException('not used'); }
        public function verify(string $username, string $otp): array { throw new LogicException('not used'); }
        public function disable(string $username): bool { throw new LogicException('not used'); }
        public function retain(array $usernames): bool { throw new LogicException('not used'); }
        public function adoptDomain(): bool { throw new LogicException('not used'); }
    };
}

function adminsClientAddress($request): string {
    return (string) ($request->getServerParams()['REMOTE_ADDR'] ?? '');
}

$sandbox = sys_get_temp_dir() . '/rest_testauth_test_' . getmypid();
mkdir("$sandbox/rest/modules", 0700, true);
mkdir("$sandbox/admin/libraries", 0700, true);
define('FAILURES_FILE', "$sandbox/signin-failures.json");
$source = str_replace(
    ["__DIR__ . '/../lib/libAdmins.php'", "__DIR__ . '/../lib/libFreepbxSession.php'", "__DIR__ . '/../lib/libUsageFacts.php'", 'adminsSignInThrottle()', 'twoFactorDefault()'],
    [var_export($rest . '/lib/libAdmins.php', true), var_export($rest . '/lib/libFreepbxSession.php', true), var_export($rest . '/lib/libUsageFacts.php', true), 'adminsSignInThrottle(FAILURES_FILE)', 'testTwoFactor()'],
    file_get_contents("$rest/modules/authentication.php"),
    $count
);
check($count === 5, "authentication.php: unexpected number of replacements ($count)");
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

$twoFactorStatus = ['qa_star' => false];
$ok = testauth($app, 'admin', 'Admin-Password-1');
check($ok->getStatusCode() === 200 && json_decode((string) $ok->getBody(), true) === ['result' => SECRET], 'the superadmin must sign in as before: ' . $ok->getStatusCode());
check(array_filter(array_keys(json_decode((string) file_get_contents(FAILURES_FILE), true)), fn($key) => !str_starts_with($key, 'k')) === [], 'a successful sign-in must not be counted, only its address remembered');
for ($i = 0; $i < 20; $i++) {
    check(testauth($app, 'admin', 'Admin-Password-1')->getStatusCode() === 200, 'repeated successful sign-ins must not be throttled');
}

for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
    check(testauth($app, 'admin', 'wrong')->getStatusCode() === 401, 'a wrong password must be refused');
}
foreach (['admin', 'ADMIN', 'admin  '] as $username) {
    $throttled = testauth($app, $username, 'Admin-Password-1');
    check($throttled->getStatusCode() === 429 && $throttled->getHeaderLine('Retry-After') === (string) ADMINS_FAILURE_WINDOW, json_encode($username) . ' must be throttled after repeated failures, got ' . $throttled->getStatusCode());
    check(json_decode((string) $throttled->getBody(), true)['code'] === 'too_many_attempts', 'unexpected throttle body: ' . $throttled->getBody());
}
check(testauth($app, 'admin', 'Admin-Password-1', '192.0.2.11')->getStatusCode() === 200, 'another address must not be throttled');
$star = testauth($app, 'qa_star', 'Star-Password-1');
check($star->getStatusCode() === 200 && json_decode((string) $star->getBody(), true) === ['result' => SECRET], 'another FreePBX superadmin must receive the secret: ' . $star->getStatusCode());
$twoFactorStatus = ['qa_star' => false, 'pbx-tech' => false, 'pbx-qa_boss' => false];
$account = testauth($app, 'pbx-qa_boss', 'Tampered-Password-1', '192.0.2.30');
check($account->getStatusCode() === 401 && !str_contains((string) $account->getBody(), SECRET), 'the FreePBX account of an administrator of the new UI is never a credential, even with a password set from FreePBX: ' . $account->getStatusCode());
$tech = testauth($app, 'pbx-tech', 'Tech-Password-1', '192.0.2.30');
check($tech->getStatusCode() === 200 && json_decode((string) $tech->getBody(), true) === ['result' => SECRET], 'a local account that only shares the prefix signs in as before: ' . $tech->getStatusCode());
$boss = testauth($app, 'qa_boss', 'Boss-Password-1');
check($boss->getStatusCode() === 401 && !str_contains((string) $boss->getBody(), SECRET), 'a superadmin of the sections of the new UI must not reach the previous wizard: ' . $boss->getStatusCode());
for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
    $limited = testauth($app, 'qa_users', 'Users-Password-1');
    check($limited->getStatusCode() === 401 && !str_contains((string) $limited->getBody(), SECRET), 'an administrator who is not superadmin received the secret: ' . $limited->getStatusCode() . ' ' . $limited->getBody());
}
check(testauth($app, 'qa_users', 'Users-Password-1')->getStatusCode() === 429, 'an account that cannot use the previous wizard counts as a failure, like a wrong password');

for ($i = 0; $i < ADMINS_FAILURES_PER_ADDRESS; $i++) {
    testauth($app, 'sprayed' . $i, 'Common-Password-1', '198.51.100.7');
}
check(testauth($app, 'qa_users', 'Users-Password-1', '198.51.100.7')->getStatusCode() === 429, 'too many failures from one address must throttle every account');
check(testauth($app, ['admin'], 'Admin-Password-1', '198.51.100.9')->getStatusCode() === 401, 'a username that is not a string must be refused');
check(testauth($app, '', 'x', '198.51.100.9')->getStatusCode() === 401, 'an empty username must be refused');
$sessions = glob("$sandbox/sess_*");
unset($_COOKIE[session_name()]);
check(testauth($app, 'admin', 'wrong', '198.51.100.12')->getStatusCode() === 401 && session_status() !== PHP_SESSION_ACTIVE
    && glob("$sandbox/sess_*") === $sessions, 'a refused sign-in without a session cookie must not start a session');

session_id('qafixatedsession0123456789');
$level = error_reporting(E_ALL & ~E_WARNING);
$fixated = $app->routes['POST /testauth']((new ServerRequestFactory())->createServerRequest('POST', '/freepbx/rest/testauth', ['REMOTE_ADDR' => '192.0.2.40'])->withParsedBody(['username' => 'admin', 'password' => 'Admin-Password-1']), new Response(), []);
$regenerated = session_id();
session_destroy();
error_reporting($level);
check($fixated->getStatusCode() === 200 && $regenerated !== '' && $regenerated !== 'qafixatedsession0123456789', 'the session id chosen before the sign-in was kept: ' . $regenerated);

check(!in_array('status admin', $twoFactorCalls, true) && in_array('status qa_star', $twoFactorCalls, true), 'only accounts other than admin must be checked: ' . json_encode($twoFactorCalls));
$twoFactorStatus = ['qa_star' => true];
$refused = testauth($app, 'qa_star', 'Star-Password-1', '192.0.2.60');
check($refused->getStatusCode() === 403 && json_decode((string) $refused->getBody(), true)['code'] === 'two_factor_enabled' && !str_contains((string) $refused->getBody(), SECRET), 'an account with two-factor authentication must use the new UI: ' . $refused->getStatusCode() . ' ' . $refused->getBody());
check(testauth($app, 'qa_star', 'wrong', '192.0.2.60')->getStatusCode() === 401, 'a wrong password must still be a wrong password');
$twoFactorStatus = [];
$unknown = testauth($app, 'qa_star', 'Star-Password-1', '192.0.2.61');
check($unknown->getStatusCode() === 503 && json_decode((string) $unknown->getBody(), true)['code'] === 'two_factor_unavailable', 'an unknown two-factor status must refuse the sign-in: ' . $unknown->getStatusCode());
check(testauth($app, 'admin', 'Admin-Password-1', '192.0.2.62')->getStatusCode() === 200, 'admin must sign in even when the two-factor file cannot be read');

rename(FAILURES_FILE, FAILURES_FILE . '.saved');
mkdir(FAILURES_FILE);
$closed = testauth($app, 'admin', 'Admin-Password-1', '192.0.2.41');
rmdir(FAILURES_FILE);
rename(FAILURES_FILE . '.saved', FAILURES_FILE);
check($closed->getStatusCode() === 503 && json_decode((string) $closed->getBody(), true)['code'] === 'throttle_unavailable', 'a sign-in without the failure file must be refused: ' . $closed->getStatusCode());

// Account-wide limit: failures spread over many addresses refuse the account from new addresses,
// never from an address that signed in to it successfully before.
$twoFactorStatus = ['qa_star' => false];
check(testauth($app, 'qa_star', 'Star-Password-1', '203.0.113.200')->getStatusCode() === 200, 'qa_star signs in from its usual address');
for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT_WIDE; $i++) {
    // 401 until the account-wide limit (earlier failures of qa_star count too), then 429.
    check(in_array(testauth($app, 'qa_star', 'wrong', '203.0.113.' . $i)->getStatusCode(), [401, 429], true), 'spread failures are wrong passwords');
}
$spread = testauth($app, 'qa_star', 'Star-Password-1', '203.0.113.150');
check($spread->getStatusCode() === 429 && (int) $spread->getHeaderLine('Retry-After') > 0 && (int) $spread->getHeaderLine('Retry-After') <= ADMINS_FAILURE_WINDOW, 'failures from many addresses must throttle the account from a new address: ' . $spread->getStatusCode());
check(testauth($app, 'qa_star', 'Star-Password-1', '203.0.113.200')->getStatusCode() === 200, 'a known address of the account is not refused by the account-wide limit');
check(testauth($app, 'admin', 'Admin-Password-1', '203.0.113.151')->getStatusCode() === 200, 'other accounts are not affected');

function legacyLogin($app, string $kind): Response {
    $GLOBALS['usageWrites'] = [];
    $request = (new ServerRequestFactory())->createServerRequest('GET', '/freepbx/rest/login')
        ->withAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE, $kind)
        ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, 'admin');
    $level = error_reporting(E_ALL & ~E_WARNING);
    try {
        return $app->routes['GET /login']($request, new Response(), []);
    } finally {
        error_reporting($level);
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_destroy();
        }
    }
}

$before = time();
$login = legacyLogin($app, 'session');
check($login->getStatusCode() === 200 && count($GLOBALS['usageWrites']) === 1, 'the sign-in of the previous wizard was not recorded: ' . json_encode($GLOBALS['usageWrites']));
[$sql, $params] = $GLOBALS['usageWrites'][0];
check(str_starts_with($sql, 'INSERT INTO rest_legacy_wizard_usage (username, used_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE used_at = IF(used_at <= ?, VALUES(used_at), used_at)') && $params[0] === 'admin', 'unexpected write of the use of the previous wizard: ' . json_encode($GLOBALS['usageWrites']));
$used = strtotime($params[1] . ' UTC');
check($used >= $before && $used <= time() && strtotime($params[2] . ' UTC') === $used - 300, 'the use must be saved in UTC and at most every 5 minutes: ' . json_encode($params));
foreach (['domain_admin', 'api_key'] as $kind) {
    check(legacyLogin($app, $kind)->getStatusCode() === 200 && $GLOBALS['usageWrites'] === [], "a $kind session was counted as a use of the previous wizard");
}
putenv('QA_USAGE_FAILS=1');
$failed = legacyLogin($app, 'session');
putenv('QA_USAGE_FAILS');
check($failed->getStatusCode() === 200 && json_decode((string) $failed->getBody(), true) === ['success' => true], 'a failed write of the use broke the sign-in of the previous wizard');

echo "PASS: GET /login records the use of the previous wizard by local accounts only, without failing when it cannot\n";
echo "PASS: POST /testauth throttles failures per address and account and per address, keeps successful sign-ins, gives the secret only to FreePBX superadmins without two-factor authentication\n";
