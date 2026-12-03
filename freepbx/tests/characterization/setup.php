<?php
// SPDX-License-Identifier: GPL-3.0-or-later

return [
    'modules' => ['configuration.php'],
    'stubs' => ['setup.stubs.php'],
    'cases' => [
        ['name' => 'wizard state not started', 'method' => 'GET', 'path' => '/configuration/wizard'],
        ['name' => 'wizard state in progress', 'method' => 'GET', 'path' => '/configuration/wizard', 'rows' => [['/SELECT \* FROM rest_wizard/', [['step' => '4', 'status' => 'true']]]]],
        ['name' => 'wizard state completed', 'method' => 'GET', 'path' => '/configuration/wizard', 'rows' => [['/SELECT \* FROM rest_wizard/', [['step' => '13', 'status' => 'false']]]]],
        ['name' => 'wizard step saved', 'method' => 'POST', 'path' => '/configuration/wizard', 'body' => ['step' => 4, 'status' => 'true']],
        ['name' => 'wizard step saved as a string', 'method' => 'POST', 'path' => '/configuration/wizard', 'body' => ['step' => '12', 'status' => 'true']],
        ['name' => 'wizard step saved without a status', 'method' => 'POST', 'path' => '/configuration/wizard', 'body' => ['step' => 0]],
        ['name' => 'wizard completed', 'method' => 'POST', 'path' => '/configuration/wizard', 'body' => ['step' => 13, 'status' => 'false']],
    ],
];
