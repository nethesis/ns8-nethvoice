<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$coreUsers = [['extension' => '201', 'name' => 'Alice Example'], ['extension' => '202', 'name' => 'Bob Example']];
$core = [
    'getAllUsers' => $coreUsers,
    'getAllUsersByDeviceType' => $coreUsers,
    'getUser' => ['outboundcid' => ''],
    'processQuickCreate' => ['status' => true],
];
$secret = ['/keyword = "secret"/', [['data' => 'sip-secret-value']]];
$mainExtension = ['/SELECT `username` FROM `userman_users` WHERE `default_extension` = \?/', fn($sql, $params) => in_array($params[0], ['201', '202'], true) ? [['username' => 'alice']] : []];
$firstPhone = ['returns' => ['Core' => $core], 'env' => ['PROXY_IP' => '192.0.2.10', 'PROXY_PORT' => '5060'], 'rows' => [$secret, $mainExtension]];
$secondPhone = ['returns' => ['Core' => $core], 'env' => ['PROXY_IP' => '192.0.2.10', 'PROXY_PORT' => '5060'], 'rows' => [
    $secret,
    $mainExtension,
    ['/SELECT \* FROM `rest_devices_phones` WHERE `extension` = \?/', [['id' => 1, 'extension' => '201', 'mac' => '00:15:65:00:00:01']]],
    ['/SELECT COUNT\(\*\) AS num FROM `rest_devices_phones`/', [['num' => 1]]],
]];
$assignment = ['mainextension' => '201', 'mac' => '00-15-65-0A-0B-0C', 'model' => 'yealink-T46', 'line' => null, 'web_user' => 'admin', 'web_password' => 'Web-Secret-1', 'clear_temporary' => true];
$reconfigured = ['Response' => 'Success', 'data' => "Sending NOTIFY of type 'generic-reload' to 'PJSIP/201'\n"];

return [
    'modules' => ['physicalextensions.php', 'provisioning-v2.php'],
    'cases' => [
        ['name' => 'phone added to the inventory', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mac' => '00-15-65-0A-0B-0C', 'model' => 'yealink-T46', 'line' => null, 'web_user' => 'admin', 'web_password' => 'Web-Secret-1']],
        ['name' => 'multiline phone added to the inventory', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mac' => '00:04:13:0A:0B:0C', 'model' => 'M700'], 'rows' => [['/max_lines/', [['max_lines' => 2]]]]],
        ['name' => 'phone of an unknown vendor added to the inventory', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mac' => 'AC-CD-EF-01-02-03', 'model' => '']],
        ['name' => 'phone without mac not added', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mac' => '', 'model' => 'yealink-T46']],
        ['name' => 'invalid mac refused to a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mac' => 'not-a-mac', 'model' => 'yealink-T46']],
        ['name' => 'invalid main extension refused to a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mainextension' => '2O1', 'mac' => '00-15-65-0A-0B-0C', 'model' => 'yealink-T46']],
        ['name' => 'phone assignment without the default web password', 'as' => 'limited', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => $assignment],
        ['name' => 'first phone assigned to a main extension', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => $assignment] + $firstPhone,
        ['name' => 'second phone assigned to a main extension', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => $assignment] + $secondPhone,
        ['name' => 'phone assignment without free extensions', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => $assignment, 'returns' => ['Core' => ['getAllUsersByDeviceType' => array_map(fn($i) => ['extension' => "{$i}201"], range(91, 98))] + $core], 'rows' => [['/SELECT \* FROM `rest_devices_phones` WHERE `extension` = \?/', [['id' => 1]]]]],
        ['name' => 'phone assignment without the extension secret', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => $assignment, 'returns' => ['Core' => $core], 'env' => ['PROXY_IP' => '192.0.2.10', 'PROXY_PORT' => '5060'], 'rows' => [$mainExtension]],
        ['name' => 'phone assignment without model', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['model' => ''] + $assignment] + $firstPhone,
        ['name' => 'custom phone assignment without mac', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => ['mac' => ''] + $assignment] + $firstPhone,
        ['name' => 'temporary phones cleared before the assignment', 'method' => 'POST', 'path' => '/physicalextensions', 'body' => $assignment, 'returns' => ['Core' => $core], 'env' => ['PROXY_IP' => '192.0.2.10', 'PROXY_PORT' => '5060'], 'rows' => [$secret, $mainExtension, ['/temporaryphysical/', [['91201']]]]],
        ['name' => 'phone deleted by mac', 'method' => 'DELETE', 'path' => '/physicalextensions/00-15-65-0A-0B-0C', 'rows' => [['/SELECT `extension` FROM `rest_devices_phones` WHERE `mac` = \?/', [['extension' => '91201']]]]],
        ['name' => 'unassigned phone deleted by mac', 'method' => 'DELETE', 'path' => '/physicalextensions/00-15-65-0A-0B-0C', 'rows' => [['/SELECT `extension` FROM `rest_devices_phones` WHERE `mac` = \?/', [['extension' => null]]]]],
        ['name' => 'unknown phone deleted by mac', 'method' => 'DELETE', 'path' => '/physicalextensions/00-15-65-0A-0B-0C'],
        ['name' => 'phone extension deleted', 'method' => 'DELETE', 'path' => '/physicalextensions/91201', 'returns' => ['astman' => ['database_get' => '201&91201']]],
        ['name' => 'main extension phone deleted', 'method' => 'DELETE', 'path' => '/physicalextensions/201', 'rows' => [$mainExtension]],
        ['name' => 'phone web password changed', 'method' => 'POST', 'path' => '/physicalextensions/adminpw', 'body' => ['password' => 'New-Web-Secret-2']],
        ['name' => 'phone model changed', 'method' => 'PATCH', 'path' => '/physicalextensions/00-15-65-0A-0B-0C', 'body' => ['model' => 'yealink-T48']],
        ['name' => 'phone model cleared', 'method' => 'PATCH', 'path' => '/physicalextensions/00-15-65-0A-0B-0C', 'body' => ['model' => '']],
        ['name' => 'phone model of an invalid mac', 'method' => 'PATCH', 'path' => '/physicalextensions/00:15:65:0A:0B:0C', 'body' => ['model' => 'yealink-T48']],
        ['name' => 'phone reconfigured', 'method' => 'POST', 'path' => '/phones/reconfigure', 'body' => ['extension' => '201'], 'returns' => ['astman' => ['send_request' => $reconfigured]]],
        ['name' => 'phone reconfiguration without extension', 'method' => 'POST', 'path' => '/phones/reconfigure', 'body' => ['extension' => '']],
        ['name' => 'phone reconfiguration refused by asterisk', 'method' => 'POST', 'path' => '/phones/reconfigure', 'body' => ['extension' => '299'], 'returns' => ['astman' => ['send_request' => ['Response' => 'Success', 'data' => "Unable to retrieve endpoint 299\n"]]]],
        ['name' => 'phone reconfiguration failed', 'method' => 'POST', 'path' => '/phones/reconfigure', 'body' => ['extension' => '201'], 'returns' => ['astman' => ['send_request' => ['Response' => 'Error', 'data' => '']]]],
        ['name' => 'phone reconfiguration notify failed', 'method' => 'POST', 'path' => '/phones/reconfigure', 'body' => ['extension' => '201'], 'returns' => ['astman' => ['send_request' => ['Response' => 'Success', 'data' => "Sending NOTIFY failed.\n"]]]],
        ['name' => 'phone reconfiguration without manager answer', 'method' => 'POST', 'path' => '/phones/reconfigure', 'body' => ['extension' => '201']],
        ['name' => 'phone encryption enabled', 'method' => 'POST', 'path' => '/extensions/201/srtp/true'],
        ['name' => 'phone encryption disabled', 'method' => 'POST', 'path' => '/extensions/91201/srtp/false'],
        ['name' => 'phone encryption with another value', 'method' => 'POST', 'path' => '/extensions/201/srtp/yes'],
    ],
];
