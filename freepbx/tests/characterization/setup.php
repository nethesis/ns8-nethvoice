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
        ['name' => 'wizard completed before the last step', 'method' => 'POST', 'path' => '/configuration/wizard', 'body' => ['step' => 12, 'status' => 'false'], 'rows' => [['/SELECT \* FROM rest_wizard/', [['step' => '12', 'status' => 'true']]]], 'mask' => ['/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/' => 'DATETIME']],
        ['name' => 'wizard completed again', 'method' => 'POST', 'path' => '/configuration/wizard', 'body' => ['step' => 12, 'status' => 'false'], 'rows' => [['/SELECT \* FROM rest_wizard/', [['step' => '13', 'status' => 'false']]]]],
    ],
];
