<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$connections = [
    ['id' => '1', 'host' => 'localhost', 'port' => '3306', 'type' => 'mysql', 'user' => 'pbx', 'pass' => 'Builtin-Pass', 'name' => 'asteriskcdrdb', 'creation' => '2026-01-01 10:00:00'],
    ['id' => '3', 'host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'pass' => 'Crm-Pass', 'name' => 'crm', 'creation' => '2026-02-01 10:00:00'],
    ['id' => '4', 'host' => '192.0.2.11', 'port' => '1433', 'type' => 'mssql:7_4', 'user' => 'erp', 'pass' => '', 'name' => 'erp', 'creation' => '2026-03-01 10:00:00'],
];
$storedConnection = fn($id) => array_values(array_filter($connections, fn($row) => $row['id'] === (string) $id));
$connectionRows = fn(array $extra = []) => array_merge($extra, [
    ['/SELECT \* FROM user_dbconn WHERE id = \?/', fn($sql, $params) => $storedConnection($params[0])],
    ['/SELECT \* FROM user_dbconn$/', $connections],
    ['/SELECT COUNT\(\*\) FROM user_dbconn/', [['count' => 0]]],
]);
$cards = [
    ['id' => '5', 'name' => 'Orders', 'creation' => '2026-04-01 10:00:00', 'query' => "SELECT * FROM orders WHERE phone = '\$NUMBER'", 'template' => 'identity', 'dbconn_id' => '3', 'permission_id' => '40'],
    ['id' => '6', 'name' => 'Invoices', 'creation' => '2026-04-02 10:00:00', 'query' => 'SELECT 1', 'template' => 'invoices_custom', 'dbconn_id' => '4', 'permission_id' => '41'],
];
$paramUrl = 'https://crm.example.com/contacts?phone=$CALLER_NUMBER';
$identity = "<!-- color: blue -->\n<p><%= results[0].name %></p>\n";

return [
    'modules' => ['cti.php'],
    'libraries' => ['libCTI.php'],
    'stubs' => ['integrations.stubs.php'],
    'cases' => [
        ['name' => 'db connections listed to the superadmin', 'method' => 'GET', 'path' => '/cti/dbconn', 'rows' => $connectionRows()],
        ['name' => 'db connections listed to a limited administrator', 'as' => 'limited', 'method' => 'GET', 'path' => '/cti/dbconn', 'rows' => $connectionRows()],
        ['name' => 'db connection types', 'method' => 'GET', 'path' => '/cti/dbconn/type'],
        ['name' => 'db connection created', 'method' => 'POST', 'path' => '/cti/dbconn', 'body' => ['host' => '192.0.2.12', 'port' => '5432', 'type' => 'postgres', 'user' => 'crm', 'pass' => 'New-Pass', 'name' => 'leads'], 'rows' => $connectionRows()],
        ['name' => 'db connection with a field too long', 'method' => 'POST', 'path' => '/cti/dbconn', 'body' => ['host' => str_repeat('h', 129), 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'pass' => 'x', 'name' => 'crm']],
        ['name' => 'db connection duplicated', 'method' => 'POST', 'path' => '/cti/dbconn', 'body' => ['host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'pass' => 'x', 'name' => 'crm'], 'rows' => [['/SELECT COUNT\(\*\) FROM user_dbconn/', [['count' => 1]]]]],
        ['name' => 'db connection update with an unknown field', 'method' => 'PUT', 'path' => '/cti/dbconn/3', 'body' => ['id' => '3', 'name' => 'crm']],
        ['name' => 'db connection renamed keeping the password', 'method' => 'PUT', 'path' => '/cti/dbconn/3', 'body' => ['host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'name' => 'crm2'], 'rows' => $connectionRows()],
        ['name' => 'db connection moved without a password', 'method' => 'PUT', 'path' => '/cti/dbconn/3', 'body' => ['host' => '192.0.2.20', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'name' => 'crm'], 'rows' => $connectionRows()],
        ['name' => 'db connection moved with a password', 'method' => 'PUT', 'path' => '/cti/dbconn/3', 'body' => ['host' => '192.0.2.20', 'pass' => 'Moved-Pass'], 'rows' => $connectionRows()],
        ['name' => 'db connection update duplicated', 'method' => 'PUT', 'path' => '/cti/dbconn/3', 'body' => ['name' => 'erp'], 'rows' => $connectionRows([['/SELECT COUNT\(\*\) FROM user_dbconn/', [['count' => 1]]]])],
        ['name' => 'db connection deleted', 'method' => 'DELETE', 'path' => '/cti/dbconn/3'],
        ['name' => 'db connection test with a missing field', 'method' => 'POST', 'path' => '/cti/dbconn/test', 'body' => ['host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql']],
        ['name' => 'db connection test of a missing connection', 'method' => 'POST', 'path' => '/cti/dbconn/test', 'body' => ['id' => '9', 'host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'name' => 'crm'], 'rows' => $connectionRows()],
        ['name' => 'db connection test without the CTI server', 'method' => 'POST', 'path' => '/cti/dbconn/test', 'body' => ['id' => '3', 'host' => '192.0.2.10', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'name' => 'crm'], 'rows' => $connectionRows()],
        ['name' => 'customer cards listed', 'method' => 'GET', 'path' => '/cti/customer_card', 'rows' => [['/SELECT \* FROM customer_card/', $cards], ['/SELECT pp.profile_id/', fn($sql, $params) => $params[0] === '40' ? [['profile_id' => '1'], ['profile_id' => '3']] : []]]],
        ['name' => 'customer cards filtered', 'method' => 'GET', 'path' => '/cti/customer_card?dbconn_id=4&template=invoices_custom', 'rows' => [['/SELECT \* FROM customer_card/', [$cards[1]]]]],
        ['name' => 'customer cards with an invalid filter', 'method' => 'GET', 'path' => '/cti/customer_card?pass=x'],
        ['name' => 'customer card created', 'method' => 'POST', 'path' => '/cti/customer_card', 'body' => ['name' => 'Leads list', 'query' => base64_encode('SELECT 2'), 'template' => 'identity', 'dbconn_id' => 3, 'profiles' => [1, 3]], 'rows' => [['/SELECT COUNT\(\*\) FROM customer_card/', [['count' => 0]]], ['/SELECT COUNT\(\*\) FROM rest_cti_permissions/', fn($sql, $params) => [['count' => $params[0] === 'cc_leads_list' ? 1 : 0]]], ['/SELECT id FROM rest_cti_permissions/', [['id' => 42]]]]],
        ['name' => 'customer card without a name', 'method' => 'POST', 'path' => '/cti/customer_card', 'body' => ['name' => ' ', 'query' => base64_encode('SELECT 2'), 'template' => 'identity', 'dbconn_id' => 3, 'profiles' => []]],
        ['name' => 'customer card name in use', 'method' => 'POST', 'path' => '/cti/customer_card', 'body' => ['name' => 'orders', 'query' => base64_encode('SELECT 2'), 'template' => 'identity', 'dbconn_id' => 3, 'profiles' => []], 'rows' => [['/SELECT COUNT\(\*\) FROM customer_card/', [['count' => 1]]]]],
        ['name' => 'customer card without a stored permission', 'method' => 'POST', 'path' => '/cti/customer_card', 'body' => ['name' => 'Leads', 'query' => base64_encode('SELECT 2'), 'template' => 'identity', 'dbconn_id' => 3, 'profiles' => [1]], 'rows' => [['/SELECT COUNT\(\*\)/', [['count' => 0]]]]],
        ['name' => 'customer card to update not found', 'method' => 'PUT', 'path' => '/cti/customer_card/9', 'body' => ['name' => 'Other']],
        ['name' => 'customer card renamed with profiles', 'method' => 'PUT', 'path' => '/cti/customer_card/5', 'body' => ['name' => 'Orders 2026', 'query' => base64_encode('SELECT 3'), 'template' => 'invoices_custom', 'dbconn_id' => 4, 'profiles' => [2]], 'rows' => [['/SELECT name, permission_id FROM customer_card/', [['name' => 'Orders', 'permission_id' => '40']]]]],
        ['name' => 'customer card rename in use for a limited administrator', 'as' => 'limited', 'method' => 'PUT', 'path' => '/cti/customer_card/5', 'body' => ['name' => 'Invoices'], 'rows' => [['/SELECT name, permission_id FROM customer_card/', [['name' => 'Orders', 'permission_id' => '40']]], ['/SELECT COUNT\(\*\) FROM customer_card/', [['count' => 1]]]]],
        ['name' => 'customer card rename in use for the superadmin', 'method' => 'PUT', 'path' => '/cti/customer_card/5', 'body' => ['name' => 'Invoices'], 'rows' => [['/SELECT name, permission_id FROM customer_card/', [['name' => 'Orders', 'permission_id' => '40']]], ['/SELECT COUNT\(\*\) FROM customer_card/', [['count' => 1]]]]],
        ['name' => 'customer card with an invalid new name', 'method' => 'PUT', 'path' => '/cti/customer_card/5', 'body' => ['name' => ''], 'rows' => [['/SELECT name, permission_id FROM customer_card/', [['name' => 'Orders', 'permission_id' => '40']]]]],
        ['name' => 'customer card without permission updated', 'method' => 'PUT', 'path' => '/cti/customer_card/5', 'body' => ['template' => 'identity'], 'rows' => [['/SELECT name, permission_id FROM customer_card/', [['name' => 'Orders', 'permission_id' => null]]], ['/SELECT COUNT\(\*\) FROM rest_cti_permissions/', [['count' => 0]]], ['/SELECT id FROM rest_cti_permissions/', [['id' => 43]]]]],
        ['name' => 'customer card deleted', 'method' => 'DELETE', 'path' => '/cti/customer_card/5', 'rows' => [['/SELECT name, permission_id FROM customer_card/', [['name' => 'Orders', 'permission_id' => '40']]]]],
        ['name' => 'customer card to delete not found', 'method' => 'DELETE', 'path' => '/cti/customer_card/9'],
        ['name' => 'customer card preview with invalid fields', 'method' => 'POST', 'path' => '/cti/customer_card/preview', 'body' => ['dbconn_id' => 'x', 'template' => 'identity', 'query' => base64_encode('SELECT 1')]],
        ['name' => 'customer card preview of a missing template', 'method' => 'POST', 'path' => '/cti/customer_card/preview', 'body' => ['dbconn_id' => '3', 'template' => 'missing', 'query' => base64_encode('SELECT 1')]],
        ['name' => 'card templates listed', 'method' => 'GET', 'path' => '/cti/customer_card/template', 'files' => ['templates/identity.ejs' => $identity, 'templates/notes.txt' => 'x']],
        ['name' => 'card template created', 'method' => 'POST', 'path' => '/cti/customer_card/template', 'body' => ['name' => 'Sales Leads!', 'custom' => true, 'html' => base64_encode('<p>sales</p>')]],
        ['name' => 'card templates listed after a creation', 'method' => 'GET', 'path' => '/cti/customer_card/template'],
        ['name' => 'card template updated', 'method' => 'PUT', 'path' => '/cti/customer_card/template/salesleads', 'body' => ['name' => 'salesleads', 'custom' => true, 'html' => base64_encode('<p>sales 2</p>')]],
        ['name' => 'card templates listed after an update', 'method' => 'GET', 'path' => '/cti/customer_card/template'],
        ['name' => 'card template to update not found', 'method' => 'PUT', 'path' => '/cti/customer_card/template/missing', 'body' => ['name' => 'missing', 'custom' => true, 'html' => base64_encode('<p></p>')]],
        ['name' => 'built-in card template not deleted', 'method' => 'DELETE', 'path' => '/cti/customer_card/template/identity', 'files' => ['templates/identity.ejs' => $identity]],
        ['name' => 'card template in use not deleted', 'method' => 'DELETE', 'path' => '/cti/customer_card/template/salesleads', 'rows' => [['/SELECT COUNT\(\*\) FROM customer_card WHERE template/', [['count' => 2]]]]],
        ['name' => 'card template deleted', 'method' => 'DELETE', 'path' => '/cti/customer_card/template/salesleads', 'rows' => [['/SELECT COUNT\(\*\) FROM customer_card WHERE template/', [['count' => 0]]]]],
        ['name' => 'card templates listed after a deletion', 'method' => 'GET', 'path' => '/cti/customer_card/template'],
        ['name' => 'card template to delete not found', 'method' => 'DELETE', 'path' => '/cti/customer_card/template/salesleads'],
        ['name' => 'card template with an invalid name for a limited administrator', 'as' => 'limited', 'method' => 'DELETE', 'path' => '/cti/customer_card/template/Sales_x'],
        ['name' => 'card template preview with invalid fields', 'method' => 'POST', 'path' => '/cti/customer_card/template/preview', 'body' => ['html' => base64_encode('<p></p>'), 'results' => [[1, 2]]]],
        ['name' => 'card template preview without the CTI server', 'method' => 'POST', 'path' => '/cti/customer_card/template/preview', 'body' => ['html' => base64_encode('<p><%= results[0].name %></p>'), 'results' => [['name' => 'Anna']]]],
        ['name' => 'parameterized URLs listed', 'method' => 'GET', 'path' => '/cti/paramurls', 'rows' => [
            ['/SELECT \\* FROM rest_cti_profiles_paramurl/', [['id' => '1', 'profile_id' => '1', 'url' => $paramUrl, 'only_queues' => '0', 'name' => 'crm.example.com (Base)'], ['id' => '2', 'profile_id' => '2', 'url' => $paramUrl, 'only_queues' => '0', 'name' => 'Sales CRM'], ['id' => '3', 'profile_id' => '3', 'url' => 'https://helpdesk.example.com/new?caller=$CALLER_NUMBER', 'only_queues' => '1', 'name' => 'helpdesk.example.com']]],
            ['/SELECT id, url, group_concat\\(profile_id\\)/', [['id' => '1', 'url' => $paramUrl, 'profiles' => '1,2', 'only_queues' => '0'], ['id' => '3', 'url' => 'https://helpdesk.example.com/new?caller=$CALLER_NUMBER', 'profiles' => '3', 'only_queues' => '1']]],
        ]],
        ['name' => 'parameterized URLs listed when there are none', 'method' => 'GET', 'path' => '/cti/paramurls'],
        ['name' => 'parameterized URL update without profiles', 'method' => 'PUT', 'path' => '/cti/paramurl/1', 'body' => ['url' => $paramUrl, 'only_queues' => false, 'names' => ['1' => 'CRM']]],
        ['name' => 'parameterized URL update with an invalid profile', 'method' => 'PUT', 'path' => '/cti/paramurl/1', 'body' => ['url' => $paramUrl, 'profiles' => ['x'], 'only_queues' => false, 'names' => ['1' => "CRM\tcontacts"]]],
    ],
];
