<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$hours = '/(calls_by_hour\\\\":\[[0-9]+)(,[0-9]+)*\]/';
$dates = '/[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}/';
$calls = ['/HAVING MAX\(accountcode = \? OR peeraccount = \?\) = 0$/', [
    ['answered' => '1', 'missed' => '0', 'hour' => '0'],
    ['answered' => '0', 'missed' => '1', 'hour' => '0'],
    ['answered' => '0', 'missed' => '0', 'hour' => '0'],
]];
$directory = [
    ['id' => 5, 'username' => 'alice'],
    ['id' => 6, 'username' => 'Administrator'],
    ['id' => 7, 'username' => 'bob'],
    ['id' => 8, 'username' => 'ldapservice'],
];

return [
    'modules' => ['dashboard.php', 'users.php'],
    'cases' => [
        ['name' => 'calls of today', 'method' => 'GET', 'path' => '/dashboard/calls', 'rows' => [$calls], 'mask' => [$hours => '$1]', $dates => 'DATE']],
        ['name' => 'calls of an unknown range', 'method' => 'GET', 'path' => '/dashboard/calls?range=1y'],
        [
            'name' => 'calls with the history of a range',
            'method' => 'GET',
            'path' => '/dashboard/calls?range=24h',
            'rows' => [$calls],
            'mask' => [$hours => '$1]', '/(series\\\\":)\[[^\]]*\]/' => '$1[]', '/"effects":\[.*\]\}$/s' => '"effects":[]}'],
        ],
        [
            'name' => 'system information',
            'method' => 'GET',
            'path' => '/dashboard/system',
            'env' => ['IMAGE_URL' => 'ghcr.io/nethesis/nethvoice-freepbx:1.2.3'],
            'mask' => ['/(uptime_seconds|load_average|memory_used_percent)(\\\\":)[0-9.]+/' => '$1${2}0'],
        ],
        ['name' => 'phones summary without tancredi', 'method' => 'GET', 'path' => '/dashboard/phones'],
        ['name' => 'users count', 'method' => 'GET', 'path' => '/users/count', 'returns' => ['Userman' => ['getAllUsers' => $directory]]],
        ['name' => 'users count without users', 'method' => 'GET', 'path' => '/users/count', 'returns' => ['Userman' => ['getAllUsers' => []]]],
    ],
];
