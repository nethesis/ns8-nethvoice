<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$directory = [
    ['id' => 5, 'username' => 'alice', 'displayname' => 'Alice Example', 'default_extension' => '201', 'email' => 'alice@example.org'],
    ['id' => 6, 'username' => 'bob', 'displayname' => 'Bob Example', 'default_extension' => 'none', 'email' => ''],
    ['id' => 7, 'username' => 'admin', 'displayname' => 'Administrator', 'default_extension' => 'none', 'email' => ''],
];
$configured = fn(int $count) => array_merge(
    array_map(fn($i) => ['id' => 100 + $i, 'username' => "user$i", 'displayname' => "User $i", 'default_extension' => (string) (300 + $i)], range(1, $count)),
    [['id' => 200, 'username' => 'newcomer', 'displayname' => 'Newcomer', 'default_extension' => 'none']]
);
$mailboxes = ['default' => [
    '201' => ['mailbox' => '201', 'pwd' => '1234', 'name' => 'Alice Example', 'email' => 'alice@example.org'],
    '203' => ['mailbox' => '203', 'pwd' => '9876', 'name' => 'Carol Example', 'email' => ''],
]];
$coreUsers = [
    ['extension' => '201', 'name' => 'Alice Example', 'tech' => 'pjsip'],
    ['extension' => '203', 'name' => 'Carol Example', 'tech' => 'pjsip'],
];
$bulkRows = [
    ['/SELECT `name` FROM `users`/', fn($sql, $params) => [['name' => 'Same Name']]],
    ['/SELECT rest_users.profile_id/', fn($sql, $params) => [['profile_id' => $params[0] === '201' ? 1 : 2]]],
    ['/SELECT `noanswer_dest`/', [['noanswer_dest' => 'app-blackhole,hangup,1']]],
    ['/SELECT `busy_dest`/', [['busy_dest' => '']]],
    ['/SELECT `chanunavail_dest`/', [['chanunavail_dest' => '']]],
    ['/SELECT `outboundcid`/', fn($sql, $params) => [['outboundcid' => '0000' . $params[0]]]],
];
$groups = [['id' => 1, 'name' => 'Support'], ['id' => 3, 'name' => 'Sales']];

return [
    'modules' => ['users.php', 'mainextensions.php', 'mobiles.php', 'voicemails.php', 'bulk.php', 'cti.php'],
    'libraries' => ['libCTI.php', 'libBulk.php', 'libCTIGroups.php'],
    'stubs' => ['users.stubs.php'],
    'cases' => [
        ['name' => 'users sync idle', 'method' => 'GET', 'path' => '/users/sync', 'processes' => ['/syncall/' => 1]],
        ['name' => 'users sync running', 'method' => 'GET', 'path' => '/users/sync', 'processes' => ['/syncall/' => 0]],
        [
            'name' => 'csv export',
            'method' => 'GET',
            'path' => '/csv/csvexport',
            'returns' => ['Userman' => ['getAllUsers' => $directory], 'astman' => ['getDBCache' => ['/registrar/contact/201;@abc' => '1']], 'Voicemail' => ['getVoicemail' => $mailboxes]],
            'rows' => [
                ['/rest_devices_phones/', fn($sql, $params) => $params[0] === '201' ? [['id' => 1, 'type' => 'webrtc', 'extension' => '92201', 'mac' => null], ['id' => 2, 'type' => 'physical', 'extension' => '201', 'mac' => '00:11:22:33:44:55']] : []],
                ['/SELECT rest_users.profile_id/', fn($sql, $params) => $params[0] === 'alice' ? [['profile_id' => '3']] : []],
                ['/SELECT rest_users.password/', fn($sql, $params) => $params[0] === 'alice' ? [['password' => 'Initial=1,"x"']] : []],
                ['/SELECT rest_users.mobile, userman_users.username, userman_users.id/', [['mobile' => '00390001112223', 'username' => 'alice', 'id' => 5]]],
                ['/rest_cti_users_groups/', [['user_id' => 5, 'name' => 'Support'], ['user_id' => 5, 'name' => '=Sales']]],
                ['/SELECT id,name FROM rest_cti_profiles/', [['id' => 3, 'name' => 'Advanced']]],
            ],
        ],
        ['name' => 'csv import not active', 'method' => 'GET', 'path' => '/csv/csvimport?id=0123456789abcdef', 'inspect_files' => true],
        ['name' => 'csv import running', 'method' => 'GET', 'path' => '/csv/csvimport?id=00000000000000a1', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a1","progress":40}']],
        ['name' => 'csv import running without id', 'method' => 'GET', 'path' => '/csv/csvimport', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a2","progress":10}']],
        ['name' => 'csv import completed', 'method' => 'GET', 'path' => '/csv/csvimport?id=00000000000000a3', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a3","progress":100,"exitcode":0}']],
        ['name' => 'csv import completed without id', 'method' => 'GET', 'path' => '/csv/csvimport', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a4","progress":100,"exitcode":0}']],
        ['name' => 'csv import failed', 'method' => 'GET', 'path' => '/csv/csvimport?id=00000000000000a5', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a5","progress":60,"exitcode":1,"errors":"Bad file","problems":[{"code":"weak_password","line":2,"username":"alice"}]}']],
        ['name' => 'csv import archived', 'method' => 'GET', 'path' => '/csv/csvimport?id=00000000000000a6', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a7","progress":5}', 'csvimport.code.00000000000000a6' => '{"id":"00000000000000a6","progress":100,"exitcode":0}']],
        ['name' => 'csv import stopped', 'method' => 'GET', 'path' => '/csv/csvimport?id=00000000000000a8', 'inspect_files' => true, 'files' => ['csvimport.code' => '{"id":"00000000000000a8","progress":30,"pid":999999,"created":[{"line":3,"username":"bob"}]}']],
        ['name' => 'csv import invalid id', 'method' => 'GET', 'path' => '/csv/csvimport?id=../x', 'inspect_files' => true],
        ['name' => 'user limits community', 'method' => 'GET', 'path' => '/mainextensions/userlimits', 'returns' => ['Userman' => ['getAllUsers' => $directory], 'astman' => ['getDBCache' => []]]],
        ['name' => 'user limits enterprise', 'method' => 'GET', 'path' => '/mainextensions/userlimits', 'env' => ['SUBSCRIPTION_SYSTEMID' => 'system', 'SUBSCRIPTION_SECRET' => 'secret'], 'returns' => ['Userman' => ['getAllUsers' => $directory], 'astman' => ['getDBCache' => []]]],
        ['name' => 'main extension invalid for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/mainextensions', 'body' => ['username' => 'bob', 'extension' => '20a']],
        ['name' => 'main extension over the community limit', 'method' => 'POST', 'path' => '/mainextensions', 'body' => ['username' => 'newcomer', 'extension' => '400'], 'returns' => ['Userman' => ['getAllUsers' => $configured(8)], 'astman' => ['getDBCache' => []]]],
        ['name' => 'mobiles list', 'method' => 'GET', 'path' => '/mobiles', 'rows' => [['/SELECT rest_users.mobile, userman_users.username/', [['mobile' => '00390001112223', 'username' => 'alice'], ['mobile' => null, 'username' => 'bob']]]]],
        ['name' => 'mobile saved', 'method' => 'POST', 'path' => '/mobiles', 'body' => ['username' => 'alice', 'mobile' => '+39 000-1112223']],
        ['name' => 'mobile cleared', 'method' => 'POST', 'path' => '/mobiles', 'body' => ['username' => 'alice', 'mobile' => '']],
        ['name' => 'voicemails list', 'method' => 'GET', 'path' => '/voicemails', 'returns' => ['Voicemail' => ['getVoicemail' => $mailboxes]]],
        ['name' => 'voicemails list empty', 'method' => 'GET', 'path' => '/voicemails', 'returns' => ['Voicemail' => ['getVoicemail' => []]]],
        ['name' => 'voicemail of an unknown extension', 'method' => 'POST', 'path' => '/voicemails', 'body' => ['extension' => '299', 'state' => 'yes'], 'returns' => ['Core' => ['getAllUsersByDeviceType' => $coreUsers]]],
        [
            'name' => 'voicemail created',
            'method' => 'POST',
            'path' => '/voicemails',
            'body' => ['extension' => '201', 'state' => 'yes'],
            'returns' => ['Core' => ['getAllUsersByDeviceType' => $coreUsers], 'Voicemail' => ['getMailbox' => null], 'Userman' => ['getUserByDefaultExtension' => ['username' => 'alice', 'email' => 'alice@example.org']]],
            'rows' => [['/./', []]],
            'mask' => ['/"vmpwd":"[0-9]{4}"/' => '"vmpwd":"PIN"'],
        ],
        [
            'name' => 'voicemail email updated',
            'method' => 'POST',
            'path' => '/voicemails',
            'body' => ['extension' => '201', 'state' => 'yes'],
            'returns' => ['Core' => ['getAllUsersByDeviceType' => $coreUsers], 'Voicemail' => ['getMailbox' => ['mailbox' => '201', 'email' => 'old@example.org']], 'Userman' => ['getUserByDefaultExtension' => ['username' => 'alice', 'email' => 'alice@example.org']]],
        ],
        ['name' => 'voicemail removed', 'method' => 'POST', 'path' => '/voicemails', 'body' => ['extension' => '203', 'state' => 'no'], 'returns' => ['Core' => ['getAllUsersByDeviceType' => $coreUsers]]],
        ['name' => 'bulk settings read', 'method' => 'GET', 'path' => '/bulk/201,202', 'rows' => $bulkRows, 'returns' => ['Core' => ['getAllUsers' => [['extension' => '201'], ['extension' => '92201']]], 'astman' => ['connected' => true, 'database_get' => fn($family, $key) => $family === 'CW' ? 'ENABLED' : '20']]],
        [
            'name' => 'bulk settings applied',
            'method' => 'POST',
            'path' => '/bulk/201,202',
            'body' => ['displayname' => 'Desk', 'ringtime' => '25', 'callwaiting' => true, 'busydest' => 'app-blackhole,hangup,1', 'outboundcid_fixed' => '0000', 'outboundcid_variable' => 2, 'ignored' => 'x'],
            'rows' => $bulkRows,
            'returns' => ['Core' => ['getAllUsers' => [['extension' => '201'], ['extension' => '92201']]], 'astman' => ['connected' => true]],
        ],
        ['name' => 'bulk ring time refused for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/bulk/201', 'body' => ['ringtime' => '500']],
        ['name' => 'bulk control character refused for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/bulk/201', 'body' => ['displayname' => "Desk\n"]],
        ['name' => 'destinations', 'method' => 'GET', 'path' => '/destinations'],
        ['name' => 'groups list', 'method' => 'GET', 'path' => '/cti/groups', 'rows' => [['/SELECT id, name FROM `rest_cti_groups`/', $groups]]],
        ['name' => 'groups of a user', 'method' => 'GET', 'path' => '/cti/groups/users/5', 'rows' => [['/WHERE rest_cti_users_groups.user_id = \?/', $groups]]],
        ['name' => 'members of a group', 'method' => 'GET', 'path' => '/cti/users/groups/3', 'rows' => [['/WHERE rest_cti_users_groups.group_id = \?/', [['user_id' => '5', 'name' => 'Sales'], ['user_id' => '6', 'name' => 'Sales']]]]],
        ['name' => 'groups of a user saved', 'method' => 'POST', 'path' => '/cti/groups/users/5', 'body' => ['groups' => [1, 3]]],
        ['name' => 'group to delete not found', 'method' => 'DELETE', 'path' => '/cti/groups/9', 'rows' => [['/SELECT name FROM rest_cti_groups WHERE id = \?/', []]]],
        ['name' => 'group deleted with a namesake', 'method' => 'DELETE', 'path' => '/cti/groups/3', 'rows' => [['/SELECT name FROM rest_cti_groups WHERE id = \?/', [['name' => 'Sales Team']]], ['/SELECT COUNT\(\*\) FROM rest_cti_groups/', [['count' => 1]]]]],
        ['name' => 'profile without a name', 'as' => 'limited', 'method' => 'POST', 'path' => '/cti/profiles', 'body' => ['name' => '  ']],
        ['name' => 'profile name taken', 'as' => 'limited', 'method' => 'POST', 'path' => '/cti/profiles', 'body' => ['name' => 'Base'], 'rows' => [['/SELECT COUNT\(\*\) FROM `rest_cti_profiles`/', [['count' => 1]]]]],
        ['name' => 'profile created by a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/cti/profiles', 'body' => ['name' => ' Night '], 'rows' => [['/SELECT COUNT\(\*\) FROM `rest_cti_profiles`/', [['count' => 0]]], ['/LAST_INSERT_ID/', [['id' => 12]]], ['/rest_cti_macro_permissions`$/', [['id' => 1, 'name' => 'settings']]]]],
        ['name' => 'profile created by a superadmin', 'method' => 'POST', 'path' => '/cti/profiles', 'body' => ['name' => 'Night'], 'rows' => [['/LAST_INSERT_ID/', [['id' => 12]]], ['/rest_cti_macro_permissions`$/', [['id' => 1, 'name' => 'settings']]]]],
        ['name' => 'profile to edit not found', 'as' => 'limited', 'method' => 'POST', 'path' => '/cti/profiles/7', 'body' => ['name' => 'Other']],
        ['name' => 'profile edited by a superadmin', 'method' => 'POST', 'path' => '/cti/profiles/7', 'body' => ['id' => '7', 'name' => 'Base', 'macro_permissions' => ['settings' => ['value' => true, 'permissions' => [['id' => '4', 'name' => 'dnd', 'value' => true]]]]], 'rows' => [['/rest_cti_macro_permissions`$/', [['id' => 1, 'name' => 'settings']]]]],
        ['name' => 'profile edit locked', 'method' => 'POST', 'path' => '/cti/profiles/7', 'body' => ['name' => 'Base'], 'files' => ['contextLock' => '']],
    ],
];
