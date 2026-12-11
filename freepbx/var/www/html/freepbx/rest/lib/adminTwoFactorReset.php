<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

# Resets the two-factor authentication of the NethVoice administrator in the
# administration interface (two-factor.json of the pbx-admins volume), who
# otherwise cannot recover a lost authenticator: in the new interface only the
# administrator resets the others. The second factor of NethVoice CTI is not
# touched. Run by the reset-admin-two-factor module
# action, as the asterisk user. Command line only: Apache denies rest/lib too.
#
#   php adminTwoFactorReset.php [expected-username]
#
# With expected-username, the reset runs only while it is still the NethVoice
# administrator (compared without case): a caller that read the name earlier
# cannot reset someone who replaced it meanwhile.
#
# Exit codes: 0 reset (also when no second factor was enabled: the sessions
# and the API keys end anyway), 1 any other failure (also invalid arguments),
# 2 no administrator is set, 3 the two-factor file
# (/var/lib/nethvoice/admins/two-factor.json) cannot be read or written, 4 the
# administrator is not expected-username.

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit(1);
}

const ADMIN_TWO_FACTOR_RESET_EXIT = [
    'reset' => 0,
    'invalid_arguments' => 1,
    'no_administrator' => 2,
    'two_factor_unavailable' => 3,
    'administrator_changed' => 4,
];

function adminTwoFactorResetExitCode(string $result): int
{
    return ADMIN_TWO_FACTOR_RESET_EXIT[$result] ?? 1;
}

// What stops the reset before it starts, null when it may run. $args are the arguments after the script name.
function adminTwoFactorResetPrecheck(array $args, string $administrator): ?string
{
    if (count($args) > 1 || (count($args) === 1 && (!is_string($args[0]) || trim($args[0]) === ''))) {
        return 'invalid_arguments';
    }
    if ($administrator === '') {
        return 'no_administrator';
    }
    if (count($args) === 1 && strcasecmp(trim($args[0]), $administrator) !== 0) {
        return 'administrator_changed';
    }
    return null;
}

function adminTwoFactorResetMessage(string $result): string
{
    return match ($result) {
        'reset' => "The two-factor authentication of the NethVoice administrator was reset\n",
        'invalid_arguments' => "Usage: adminTwoFactorReset.php [expected-username]\n",
        'no_administrator' => "No NethVoice administrator is set\n",
        'two_factor_unavailable' => "The two-factor file /var/lib/nethvoice/admins/two-factor.json cannot be read or written\n",
        'administrator_changed' => "The NethVoice administrator is not the expected user: nothing was reset\n",
        default => "The reset failed\n",
    };
}

// The test defines it to load the functions above without running the reset.
if (defined('ADMIN_TWO_FACTOR_RESET_TEST')) {
    return;
}

try {
    $restAutoloader = require __DIR__ . '/../vendor/autoload.php';
    interface_exists('Psr\\Http\\Message\\ResponseFactoryInterface');
    interface_exists('Psr\\Http\\Message\\ResponseInterface');
    interface_exists('Psr\\Http\\Message\\ServerRequestInterface');
    interface_exists('Psr\\Http\\Server\\MiddlewareInterface');
    interface_exists('Psr\\Http\\Server\\RequestHandlerInterface');

    $bootstrap_settings['freepbx_error_handler'] = false;
    define('FREEPBX_IS_AUTH', 1);
    require_once '/etc/freepbx.conf';
    $restAutoloader->unregister();
    $restAutoloader->register(true);

    require_once __DIR__ . '/libUsers.php';
    require_once __DIR__ . '/libAdmins.php';

    $result = adminTwoFactorResetPrecheck(array_slice($argv ?? [], 1), nethvoiceAdministrator())
        ?? adminsDefault()->resetAdministratorTwoFactor();
} catch (\Throwable $e) {
    fwrite(STDERR, 'The reset failed: ' . $e->getMessage() . "\n");
    exit(1);
}
fwrite(STDERR, adminTwoFactorResetMessage($result));
exit(adminTwoFactorResetExitCode($result));
