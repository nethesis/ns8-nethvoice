<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$unreachable = ['NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN' => 'token', 'NETHVOICE_MIDDLEWARE_PORT' => '9'];

return [
    'modules' => ['admins.php', 'twofactor.php'],
    'cases' => [
        ['name' => 'two-factor status without the middleware', 'method' => 'GET', 'path' => '/me/2fa'],
        ['name' => 'two-factor status with the middleware unreachable', 'method' => 'GET', 'path' => '/me/2fa', 'env' => $unreachable],
        ['name' => 'two-factor setup without the middleware', 'method' => 'POST', 'path' => '/me/2fa/setup'],
        ['name' => 'two-factor setup with the middleware unreachable', 'method' => 'POST', 'path' => '/me/2fa/setup', 'env' => $unreachable],
        ['name' => 'two-factor enabled without a body', 'method' => 'POST', 'path' => '/me/2fa/enable'],
        ['name' => 'two-factor enabled with an unknown field', 'method' => 'POST', 'path' => '/me/2fa/enable', 'body' => ['otp' => '123456', 'other' => 1]],
        ['name' => 'two-factor enabled with an empty code', 'method' => 'POST', 'path' => '/me/2fa/enable', 'body' => ['otp' => ' ']],
        ['name' => 'two-factor enabled with a control character', 'method' => 'POST', 'path' => '/me/2fa/enable', 'body' => ['otp' => "12\n3456"]],
        ['name' => 'two-factor enabled without the middleware', 'method' => 'POST', 'path' => '/me/2fa/enable', 'body' => ['otp' => '123456']],
        ['name' => 'two-factor enabled with the middleware unreachable', 'method' => 'POST', 'path' => '/me/2fa/enable', 'body' => ['otp' => '123456'], 'env' => $unreachable],
        ['name' => 'two-factor disabled with an unknown field', 'method' => 'POST', 'path' => '/me/2fa/disable', 'body' => ['password' => 'secret', 'otp' => '123456', 'other' => 1]],
        ['name' => 'two-factor disabled without a code', 'method' => 'POST', 'path' => '/me/2fa/disable', 'body' => ['password' => 'secret']],
        ['name' => 'two-factor disabled when it is not enabled', 'method' => 'POST', 'path' => '/me/2fa/disable', 'body' => ['password' => 'secret', 'otp' => '123456']],
        ['name' => 'two-factor disabled with the middleware unreachable', 'method' => 'POST', 'path' => '/me/2fa/disable', 'body' => ['password' => 'secret', 'otp' => '123456'], 'env' => $unreachable],
        ['name' => 'two-factor reset of an invalid username', 'method' => 'DELETE', 'path' => '/admins/a%20b/2fa'],
        ['name' => 'two-factor reset of the own account', 'method' => 'DELETE', 'path' => '/admins/Boss/2fa'],
        ['name' => 'two-factor reset without the middleware', 'method' => 'DELETE', 'path' => '/admins/a.miller/2fa'],
        ['name' => 'two-factor reset with the middleware unreachable', 'method' => 'DELETE', 'path' => '/admins/a.miller/2fa', 'env' => $unreachable],
    ],
];
