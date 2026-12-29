<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// adminTwoFactorReset.php, run by the reset-admin-two-factor module action: command line only, exit codes the
// action maps to its errors. Admins::resetAdministratorTwoFactor() itself is covered by admins_test.php.

$script = __DIR__ . '/../var/www/html/freepbx/rest/lib/adminTwoFactorReset.php';
// Loads the functions only: without the constant the script would bootstrap FreePBX and reset.
const ADMIN_TWO_FACTOR_RESET_TEST = true;
require $script;

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

$tests = [];

$tests['every result of the reset has the exit code the module action expects'] = function () {
    check(adminTwoFactorResetExitCode('reset') === 0, 'reset');
    check(adminTwoFactorResetExitCode('no_administrator') === 2, 'no administrator');
    check(adminTwoFactorResetExitCode('two_factor_unavailable') === 3, 'two-factor file unavailable');
    check(adminTwoFactorResetExitCode('administrator_changed') === 4, 'another administrator');
    check(adminTwoFactorResetExitCode('invalid_arguments') === 1, 'invalid arguments');
    check(adminTwoFactorResetExitCode('anything else') === 1, 'unknown results fail');
    $action = (string) file_get_contents(__DIR__ . '/../../imageroot/actions/reset-admin-two-factor/20reset');
    foreach (['2:', '3:'] as $code) {
        check(str_contains($action, $code), "the action must map the exit code $code");
    }
    check(str_contains($action, 'two-factor.json') && !str_contains($action, 'nethcti-middleware'), 'exit code 3 is the local two-factor file, not nethcti-middleware');
};

$tests['the script refuses to run outside the command line and is never served'] = function () use ($script) {
    $source = (string) file_get_contents($script);
    check(preg_match("/^<\\?php\\s+(#[^\\n]*\\n\\s*)*if \\(PHP_SAPI !== 'cli'\\) \\{/", $source) === 1, 'the SAPI check must come first');
    $apache = (string) file_get_contents(__DIR__ . '/../etc/apache2/sites-enabled/000-default.conf');
    check(str_contains($apache, '<DirectoryMatch "^/var/www/html/freepbx/rest/(?:lib|tools|test)(?:/|$)">'), 'Apache must deny rest/lib');
};

$tests['the script resets only the configured administrator, through the shared implementation'] = function () use ($script) {
    $source = (string) file_get_contents($script);
    check(str_contains($source, 'adminsDefault()->resetAdministratorTwoFactor()'), 'the script must use Admins::resetAdministratorTwoFactor()');
    check(!preg_match('/getopt|STDIN/', $source), 'the script must read no input but its arguments');
};

$tests['an expected username stops the reset of anybody else'] = function () {
    check(adminTwoFactorResetPrecheck([], 'Bob') === null, 'without arguments the administrator is reset');
    check(adminTwoFactorResetPrecheck(['bob'], 'Bob') === null && adminTwoFactorResetPrecheck([' BOB '], 'Bob') === null, 'the expected name is compared without case');
    check(adminTwoFactorResetPrecheck(['alice'], 'Bob') === 'administrator_changed', 'another administrator must not be reset');
    check(adminTwoFactorResetPrecheck(['alice'], '') === 'no_administrator' && adminTwoFactorResetPrecheck([], '') === 'no_administrator', 'no administrator');
    check(adminTwoFactorResetPrecheck(['a', 'b'], 'Bob') === 'invalid_arguments' && adminTwoFactorResetPrecheck([''], 'Bob') === 'invalid_arguments', 'invalid arguments');
};

$tests['the script always ends with an explicit exit code, also on errors'] = function () use ($script) {
    $source = (string) file_get_contents($script);
    $body = substr($source, strpos($source, "if (defined('ADMIN_TWO_FACTOR_RESET_TEST'))"));
    check(preg_match('/^try \\{.*\\} catch \\(\\\\Throwable \\$e\\) \\{[^}]*exit\\(1\\);\\s*\\}/ms', $body) === 1, 'every failure of the bootstrap must exit 1');
    check(str_ends_with(rtrim($source), 'exit(adminTwoFactorResetExitCode($result));'), 'the script must end with its exit code');
    foreach (adminTwoFactorResetExitCode('reset') === 0 ? array_keys(ADMIN_TWO_FACTOR_RESET_EXIT) : [] as $result) {
        check(adminTwoFactorResetMessage($result) !== "The reset failed\n", "$result needs its own message");
    }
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
