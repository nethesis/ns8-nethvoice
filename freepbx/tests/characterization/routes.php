<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$routing = [
    'Core' => ['getAllRoutes' => [['route_id' => '1', 'name' => 'national_it', 'seq' => '0'], ['route_id' => '2', 'name' => 'Custom', 'seq' => '1']]],
    'Outboundrouting' => ['getRouteTrunksById' => fn($id) => $id === '1' ? ['3', '4'] : []],
    'core' => ['trunks_getDetails' => fn($id) => ['trunkid' => $id, 'name' => "Trunk-$id"]],
];
$trunks = [
    ['trunkid' => '1', 'name' => 'DAHDI/g0', 'tech' => 'dahdi', 'channelid' => 'g0'],
    ['trunkid' => '3', 'name' => 'Main-Line', 'tech' => 'pjsip', 'channelid' => 'Main-Line'],
    ['trunkid' => '4', 'name' => 'Backup', 'tech' => 'pjsip', 'channelid' => 'Backup'],
];
$templates = [
    ['/SELECT DISTINCT `locale`/', [['locale' => 'it'], ['locale' => 'en']]],
    ['/SELECT DISTINCT `key`/', [['key' => 'national'], ['key' => 'cellphone']]],
];
$localeRows = [
    ['/SELECT DISTINCT `locale`/', ['it', 'en']],
    ['/SELECT \* FROM `outbound_routes_locales` where locale=\?/', [
        ['id' => 1, 'locale' => 'it', 'key' => 'national', 'prefix_value' => '', 'pattern_value' => '0ZXXX.'],
        ['id' => 2, 'locale' => 'it', 'key' => 'national', 'prefix_value' => '+39', 'pattern_value' => '0ZXXX.'],
        ['id' => 3, 'locale' => 'it', 'key' => 'cellphone', 'prefix_value' => '', 'pattern_value' => '3XXXXXXXX'],
    ]],
];
$did = fn($found, $layout) => ['Core' => ['getDID' => $found ? ['extension' => '0000000001', 'cidnum' => ''] : false, 'getConfig' => $layout ? ['n1' => ['x' => 1, 'y' => 2]] : false]];

return [
    'modules' => ['routes.php', 'settings.php'],
    'stubs' => ['routes.stubs.php'],
    'cases' => [
        ['name' => 'outbound routes', 'method' => 'GET', 'path' => '/outboundroutes', 'returns' => $routing],
        ['name' => 'outbound routes empty', 'method' => 'GET', 'path' => '/outboundroutes', 'returns' => ['Core' => ['getAllRoutes' => []]]],
        ['name' => 'outbound route defaults', 'method' => 'GET', 'path' => '/outboundroutes/defaults', 'rows' => $templates, 'returns' => ['Core' => ['listTrunks' => $trunks]]],
        ['name' => 'outbound route defaults without locales', 'method' => 'GET', 'path' => '/outboundroutes/defaults', 'returns' => ['Core' => ['listTrunks' => $trunks]]],
        [
            'name' => 'outbound route trunks and order saved',
            'method' => 'POST',
            'path' => '/outboundroutes',
            'body' => ['it' => [['route_id' => 2, 'name' => 'Custom', 'trunks' => [['trunkid' => 4, 'name' => 'Backup'], ['trunkid' => 3, 'name' => 'Main-Line']]], ['route_id' => 1, 'name' => 'national_it', 'trunks' => []]]],
        ],
        [
            'name' => 'default outbound routes created',
            'method' => 'POST',
            'path' => '/outboundroutes',
            'body' => ['it' => [['name' => 'national_it', 'trunks' => [['trunkid' => 3, 'name' => 'Main-Line']]], ['name' => 'cellphone_it', 'trunks' => [['trunkid' => 3, 'name' => 'Main-Line'], ['trunkid' => 4, 'name' => 'Backup']]]]],
            'rows' => $localeRows,
        ],
        ['name' => 'outbound routes of an unsupported locale created', 'method' => 'POST', 'path' => '/outboundroutes', 'body' => ['xx' => [['name' => 'national_xx', 'trunks' => []]]], 'rows' => $localeRows],
        ['name' => 'outbound routes of an unsafe locale for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/outboundroutes', 'body' => ['x"y' => [['name' => 'national_xx', 'trunks' => []]]], 'rows' => $localeRows],
        ['name' => 'outbound routes with a control character for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/outboundroutes', 'body' => ['it' => [['name' => "national_it\n", 'trunks' => []]]]],
        ['name' => 'inbound route deleted with its layout', 'method' => 'POST', 'path' => '/inboundroutes/delete', 'body' => ['extension' => '0000000001', 'cid' => ''], 'returns' => $did(true, true)],
        ['name' => 'inbound route deleted without layout', 'method' => 'POST', 'path' => '/inboundroutes/delete', 'body' => ['extension' => '0000000001'], 'returns' => $did(true, false)],
        ['name' => 'inbound route to delete not found', 'method' => 'POST', 'path' => '/inboundroutes/delete', 'body' => ['extension' => '0000000009', 'cid' => '0000000008'], 'returns' => $did(false, false)],
        ['name' => 'pbx languages', 'method' => 'GET', 'path' => '/settings/languages', 'returns' => ['Soundlang' => ['getLanguage' => 'it']]],
        ['name' => 'pbx languages with another default', 'method' => 'GET', 'path' => '/settings/languages', 'returns' => ['Soundlang' => ['getLanguage' => 'de']]],
    ],
];
