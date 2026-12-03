<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$proxy = ['PROXY_IP' => '192.0.2.1', 'PROXY_PORT' => '5060', 'NETHVOICE_HOST' => 'pbx.example.org'];
$providerRows = [
    ['/SELECT trunkid FROM trunks/', [['trunkid' => '1'], ['trunkid' => '2'], ['trunkid' => '4']]],
    ['/FROM `rest_pjsip_trunks_defaults`/', [['keyword' => 'sip_server', 'data' => 'sip.example.org'], ['keyword' => 'codecs', 'data' => 'alaw,g729'], ['keyword' => 'outbound_proxy', 'data' => 'sip:127.0.0.1:5060']]],
    ['/FROM `rest_pjsip_trunks_specialopts`/', [['keyword' => 'from_user', 'data' => '$PHONE'], ['keyword' => 'contact_user', 'data' => '$USERNAME-x']]],
    ['/disable_topos_header/', [['value' => '1']]],
];
$trunk = ['provider' => 'acme', 'name' => 'Main-Line', 'username' => 'u100', 'password' => 'Trunk-Secret-1', 'phone' => '0000000001', 'codecs' => ['ulaw'], 'forceCodec' => false];
$owned = fn(?string $provider) => ['Core' => ['getTrunkByID' => ['trunkid' => '5', 'provider' => $provider]]];
$pjsip = fn(int $count) => [
    ['/SELECT COUNT\(\*\) AS n FROM `trunks`/', [['n' => $count]]],
    ['/SELECT `data` FROM `rest_pjsip_trunks_defaults`/', [['data' => 'alaw,g729']]],
];
$gatewayRows = [
    ['/LEFT JOIN `gateway_models`/', [
        ['id' => '4', 'model_id' => '12', 'name' => 'Patton-SN4112', 'mac' => '00:A0:BA:00:00:01', 'ipv4' => '', 'ipv4_new' => '192.0.2.50', 'gateway' => '192.0.2.1', 'ipv4_green' => '192.0.2.5', 'netmask_green' => '255.255.255.0', 'proxy' => 'sip:192.0.2.1:5060;lr', 'model' => '12', 'manufacturer' => 'Patton'],
        ['id' => '6', 'model_id' => '20', 'name' => 'Grandstream-HT802', 'mac' => '00:0B:82:00:00:02', 'ipv4' => '', 'ipv4_new' => '192.0.2.51', 'gateway' => '192.0.2.1', 'ipv4_green' => '192.0.2.5', 'netmask_green' => '255.255.255.0', 'proxy' => '', 'model' => '20', 'manufacturer' => 'Grandstream'],
    ]],
    ['/gateway_config_fxo/', fn($sql, $params) => $params[0] === '00:A0:BA:00:00:01' ? [['linked_trunk' => '7', 'number' => '0000000002'], ['linked_trunk' => '8', 'number' => '']] : []],
    ['/gateway_config_fxs/', fn($sql, $params) => $params[0] === '00:0B:82:00:00:02' ? [['linked_extension' => '201']] : []],
    ['/gateway_config_isdn/', fn($sql, $params) => $params[0] === '00:A0:BA:00:00:01' ? [['name' => '9', 'type' => 'pmp']] : []],
    ['/gateway_config_pri/', []],
];
$gatewayModels = [
    ['id' => '12', 'model' => 'SN4112', 'manufacturer' => 'Patton', 'tech' => 'fxo', 'n_pri_trunks' => '0', 'n_isdn_trunks' => '1', 'n_fxo_trunks' => '2', 'n_fxs_ext' => '0', 'description' => 'SN4112 2 FXO'],
    ['id' => '20', 'model' => 'HT802', 'manufacturer' => 'Grandstream', 'tech' => 'fxs', 'n_pri_trunks' => '0', 'n_isdn_trunks' => '0', 'n_fxo_trunks' => '0', 'n_fxs_ext' => '2', 'description' => ''],
    ['id' => '21', 'model' => 'HT814', 'manufacturer' => 'Grandstream', 'tech' => 'fxs', 'n_pri_trunks' => '0', 'n_isdn_trunks' => '0', 'n_fxo_trunks' => '0', 'n_fxs_ext' => '4', 'description' => 'HT814'],
];
$gatewayToDelete = [
    ['/SELECT `name`,`mac` FROM `gateway_config`/', [['name' => 'Patton-SN4112', 'mac' => '00:A0:BA:00:00:01']]],
    ['/SELECT `trunk` FROM `gateway_config_fxo`/', [['trunk' => '7'], ['trunk' => '8']]],
];

return [
    'modules' => ['trunks.php', 'codecs.php', 'configuration.php', 'devices.php'],
    'stubs' => ['trunks.stubs.php'],
    'cases' => [
        ['name' => 'trunk created with provider codecs', 'method' => 'POST', 'path' => '/trunks', 'body' => $trunk, 'env' => $proxy, 'rows' => $providerRows],
        ['name' => 'trunk created with forced codecs and the provider as name', 'method' => 'POST', 'path' => '/trunks', 'body' => ['name' => '', 'codecs' => ['alaw', 'g722'], 'forceCodec' => true] + $trunk, 'env' => $proxy, 'rows' => $providerRows],
        ['name' => 'trunk created without codecs and a provider proxy', 'method' => 'POST', 'path' => '/trunks', 'body' => ['codecs' => []] + $trunk, 'env' => $proxy, 'rows' => [['/SELECT trunkid FROM trunks/', [['trunkid' => '2']]], ['/FROM `rest_pjsip_trunks_defaults`/', [['keyword' => 'outbound_proxy', 'data' => 'sip:proxy.example.org;lr']]]]],
        ['name' => 'trunk without a parameter', 'method' => 'POST', 'path' => '/trunks', 'body' => array_diff_key($trunk, ['phone' => true])],
        ['name' => 'trunk with codecs that are not a list', 'method' => 'POST', 'path' => '/trunks', 'body' => ['codecs' => 'ulaw'] + $trunk],
        ['name' => 'trunk with a control character for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/trunks', 'body' => ['username' => "u100\n"] + $trunk],
        ['name' => 'trunk with a long name for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/trunks', 'body' => ['name' => str_repeat('a', 51)] + $trunk],
        ['name' => 'trunk changed', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['username' => 'u200', 'password' => 'Trunk-Secret-2', 'phone' => '0000000003', 'codecs' => ['ulaw'], 'forceCodec' => false], 'returns' => $owned('acme'), 'rows' => $pjsip(1)],
        ['name' => 'trunk phone changed with an empty password', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['phone' => '0000000004', 'password' => '  '], 'returns' => $owned(null), 'rows' => $pjsip(1)],
        ['name' => 'trunk codecs forced', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['codecs' => ['g729', 'alaw', 'g729'], 'forceCodec' => true], 'returns' => $owned('acme'), 'rows' => $pjsip(1)],
        ['name' => 'trunk of the voice agents not changed', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['phone' => '1'], 'returns' => $owned('satellite-agent')],
        ['name' => 'trunk of another technology not changed', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['phone' => '1'], 'returns' => $owned(null), 'rows' => $pjsip(0)],
        ['name' => 'trunk codecs that are not strings', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['codecs' => [1]], 'returns' => $owned(null), 'rows' => $pjsip(1)],
        ['name' => 'trunk change with a control character for a limited administrator', 'as' => 'limited', 'method' => 'PATCH', 'path' => '/trunks/5', 'body' => ['username' => "u\t"], 'returns' => $owned(null), 'rows' => $pjsip(1)],
        ['name' => 'trunk deleted', 'method' => 'DELETE', 'path' => '/trunks/5', 'returns' => $owned('acme')],
        ['name' => 'trunk of the voice agents not deleted', 'method' => 'DELETE', 'path' => '/trunks/5', 'returns' => $owned('satellite-agent')],
        ['name' => 'voip codecs', 'method' => 'GET', 'path' => '/codecs/voip'],
        ['name' => 'host networks', 'method' => 'GET', 'path' => '/configuration/networks', 'env' => ['NETHVOICE_HOST_LOCAL_NETWORKS' => '[{"network":"192.0.2.0","ip":"192.0.2.5","netmask":"255.255.255.0","gateway":"192.0.2.1"}]']],
        ['name' => 'host networks unknown', 'method' => 'GET', 'path' => '/configuration/networks', 'env' => ['NETHVOICE_HOST_LOCAL_NETWORKS' => '']],
        ['name' => 'configured gateways', 'method' => 'GET', 'path' => '/devices/gateways/list/all', 'rows' => $gatewayRows],
        ['name' => 'no configured gateways', 'method' => 'GET', 'path' => '/devices/gateways/list/all'],
        ['name' => 'gateway models', 'method' => 'GET', 'path' => '/devices/gateways/manufacturers', 'env' => $proxy, 'rows' => [['/SELECT \* FROM gateway_models/', $gatewayModels]]],
        ['name' => 'gateway deleted', 'method' => 'DELETE', 'path' => '/devices/gateways/4', 'rows' => $gatewayToDelete],
        ['name' => 'gateway to delete not found', 'method' => 'DELETE', 'path' => '/devices/gateways/4'],
        ['name' => 'gateway files not deleted', 'method' => 'DELETE', 'path' => '/devices/gateways/4', 'rows' => $gatewayToDelete, 'processes' => ['/tftpDeleteConfig/' => 1]],
    ],
];
