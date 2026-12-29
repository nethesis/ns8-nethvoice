<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the shell (signed-in administrator, sign-out, administrator phones) through the permission and envelope middleware against recording fakes and SQLite.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_shell', [], true);
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
adminsSandbox($sandbox);
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = adminsTestApp($sandbox);

const BOSS = ['permissions' => ['superadmin'], 'username' => 'boss'];
const READER = ['permissions' => ['users', 'trunks'], 'read_only' => ['trunks'], 'username' => 'alice'];
const READER_KEY = ['permissions' => ['users', 'trunks'], 'read_only' => ['trunks'], 'username' => 'alice', 'api_key' => 'read'];

function phoneCase(array $contacts = [], array $entry = []): array
{
    $settings = adminPhoneDesiredSettings() + ['secret' => 'stored-sip-secret'];
    // alice has the phone 770000; the shared phone of earlier versions is gone.
    $entry += ['extension' => '770000', 'display_name' => 'alice (test)', 'holder' => '', 'issued_at' => time() - 60];
    return [
        'env' => ['ASTERISK_SIP_UDP_PORT' => '5060', 'NETHCTI_UI_HOST' => 'cti.example.org'],
        'returns' => [
            'Nethcti3' => [
                'getConfig' => fn($key, $id = null) => $id === ADMINPHONE_PHONES_ID && $key === 'alice' ? $entry : false,
                'getAll' => fn($id = null) => $id === ADMINPHONE_PHONES_ID ? ['alice' => $entry] : [],
                'setExtensionsDisplayName' => false,
            ],
            'astman' => ['database_get' => fn($family, $key) => $family === 'AMPUSER' ? ADMINPHONE_ACCOUNTCODE : false, 'database_put' => true, 'database_show' => $contacts],
        ],
        'rows' => [['/SELECT `keyword`, `data` FROM `sip` WHERE `id` = \?/', array_map(fn($keyword, $data) => ['keyword' => $keyword, 'data' => $data], array_keys($settings), array_values($settings))]],
    ];
}

$tests = [];

$tests['the signed-in administrator is read by every administrator, never by API keys'] = function () {
    [$status, $json] = v2Call('GET', '/me', null, READER);
    check($status === 200 && $json['data'] === ['me' => ['username' => 'alice', 'permissions' => ['users', 'trunks'], 'read_only' => ['trunks'], 'administrator' => false, 'two_factor_required' => false, 'two_factor_setup_required' => false, 'freepbx_access' => false]], 'unexpected me: ' . json_encode($json));
    [, $json] = v2Call('GET', '/me', null, BOSS + ['two_factor_setup' => true]);
    check($json['data']['me']['administrator'] === true && $json['data']['me']['two_factor_required'] === true && $json['data']['me']['two_factor_setup_required'] === true && $json['data']['me']['freepbx_access'] === true, 'the administrator that must enroll: ' . json_encode($json));
    [, $json] = v2Call('GET', '/me', null, ['username' => 'carol', 'permissions' => NETHVOICE_SECTIONS, 'freepbx' => true]);
    check($json['data']['me']['administrator'] === false && $json['data']['me']['freepbx_access'] === true, 'a full access administrator that is not read-only: ' . json_encode($json));
    [, $json] = v2Call('GET', '/me', null, ['username' => 'carol', 'permissions' => NETHVOICE_SECTIONS, 'read_only' => NETHVOICE_SECTIONS]);
    check($json['data']['me']['freepbx_access'] === false, 'a read-only full access administrator: ' . json_encode($json));
    expectV2Error(v2Call('GET', '/me', null, READER_KEY), 403, 'forbidden', null, 'API key');
    expectV2Error(v2Call('GET', '/me?x=1', null, READER), 400, 'validation_error', ['x:unknown_field'], 'unknown parameter');
};

$tests['signing out revokes the session key'] = function () {
    ini_set('session.save_path', $GLOBALS['run']);
    ini_set('session.use_cookies', '0');
    expectV2Error(v2Call('DELETE', '/sessions/current', null, READER_KEY), 403, 'forbidden', null, 'API key');
    [$status, $json] = @v2Call('DELETE', '/sessions/current', null, BOSS);
    check($status === 200 && $json['data'] === null, 'sign-out expected: ' . json_encode($json));
    $row = World::rows('SELECT a.password_sha1, d.key_issued_at FROM ampusers a JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?', ['boss'])[0];
    check($row['password_sha1'] !== str_repeat('a', 40) && $row['key_issued_at'] === null, 'the session key must be revoked: ' . json_encode($row));
    check(!isset($_SESSION['AMP_user']), 'the FreePBX session must be closed');
    session_destroy();
};

$tests['the administrator phone status is the one of the caller'] = function () {
    [$status, $json] = v2Call('GET', '/admin-phone', null, READER, [], phoneCase());
    check($status === 200 && $json['data'] === ['admin_phone' => ['enabled' => true, 'extension' => '770000']], 'unexpected status: ' . json_encode($json));
    [$status, $json] = v2Call('GET', '/admin-phone', null, BOSS, [], phoneCase());
    check($status === 200 && $json['data'] === ['admin_phone' => ['enabled' => false, 'extension' => null]], 'the phone of alice reported to boss: ' . json_encode($json));
    [$status, $json] = v2Call('GET', '/admin-phone', null, READER, [], ['returns' => ['Nethcti3' => ['getConfig' => false]]]);
    check($status === 200 && $json['data'] === ['admin_phone' => ['enabled' => false, 'extension' => null]], 'unexpected empty status: ' . json_encode($json));
    expectV2Error(v2Call('GET', '/admin-phone', null, READER_KEY), 403, 'forbidden', null, 'API key');
};

$tests['an administrator phone session is opened with its WebRTC credentials'] = function () {
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['display_name' => str_repeat('x', 51)], READER, [], phoneCase()), 400, 'validation_error', ['display_name:too_long'], 'long name');
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['display_name' => 5], READER, [], phoneCase()), 400, 'validation_error', ['display_name:invalid_format'], 'not a string');
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['extension' => '201'], READER, [], phoneCase()), 400, 'validation_error', ['extension:unknown_field'], 'unknown field');
    [$status, $json, , $effects] = v2Call('POST', '/admin-phone/sessions', null, READER, [], phoneCase());
    $session = $json['data']['session'] ?? [];
    check($status === 201 && $session['extension'] === '770000' && $session['sip_port'] === 5060 && $session['cti_host'] === 'cti.example.org' && is_string($session['secret']), 'session expected: ' . json_encode($json));
    check(in_array(['system', '/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &'], $effects, true), 'a changed phone must be applied');
    check($session['reused'] === false && $session['display_name'] === 'alice (test)', 'a session without the current secret must rotate it: ' . json_encode($session));
    $full = phoneCase();
    $full['rows'][] = ['/SELECT \* FROM `sip` WHERE `id`= \?/', [['id' => 'taken']]];
    expectV2Error(v2Call('POST', '/admin-phone/sessions', null, BOSS, [], $full), 409, 'admin_phone_numbers_exhausted', null, 'every number taken');
};

$tests['the holder keeps the current secret, another browser of the same administrator does not take a phone in use'] = function () {
    $token = str_repeat('c3', 16);
    $case = fn(array $contacts = []) => phoneCase($contacts, ['holder' => hash('sha256', "alice\0$token")]);
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['holder_token' => 5, 'take_over' => 'yes'], READER, [], $case()), 400, 'validation_error', ['holder_token:invalid_format', 'take_over:invalid_format'], 'wrong types');
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['holder_token' => 'not-hex'], READER, [], $case()), 400, 'validation_error', ['holder_token:invalid_format'], 'not hex');
    [$status, $json] = v2Call('POST', '/admin-phone/sessions', ['holder_token' => $token], READER, [], $case());
    $session = $json['data']['session'] ?? [];
    check($status === 201 && $session['reused'] === true && $session['secret'] === 'stored-sip-secret', 'the holder must keep the secret: ' . json_encode($json));
    $contact = ['/registrar/contact/770000;@0a1b' => '{"uri":"sip:770000@127.0.0.1:5060"}'];
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['holder_token' => str_repeat('d4', 16)], READER, [], $case($contact)), 409, 'admin_phone_in_use', null, 'another browser');
    [$status, $json] = v2Call('POST', '/admin-phone/sessions', ['holder_token' => str_repeat('d4', 16), 'take_over' => true], READER, [], $case($contact));
    check($status === 201 && $json['data']['session']['reused'] === false, 'taking over must rotate: ' . json_encode($json));
    [$status, $json] = v2Call('POST', '/admin-phone/sessions', ['holder_token' => str_repeat('d4', 16)], READER, [], $case());
    check($status === 201 && $json['data']['session']['reused'] === false, 'an idle phone must be given to another browser: ' . json_encode($json));
};

$tests['a read-only administrator opens its own phone but cannot rename it'] = function () {
    $viewer = ['permissions' => ['dashboard', 'trunks'], 'read_only' => ['dashboard', 'trunks'], 'username' => 'alice'];
    $contact = ['/registrar/contact/770000;@0a1b' => '{"uri":"sip:770000@127.0.0.1:5060"}'];
    $token = str_repeat('e5', 16);
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['display_name' => 'Viewer'], $viewer, [], phoneCase()), 403, 'read_only', null, 'rename');
    expectV2Error(v2Call('POST', '/admin-phone/sessions', ['holder_token' => $token], $viewer, [], phoneCase($contact, ['holder' => 'another-browser'])), 409, 'admin_phone_in_use', null, 'registered by another browser');
    [$status, $json] = v2Call('POST', '/admin-phone/sessions', ['holder_token' => $token, 'take_over' => true], $viewer, [], phoneCase($contact, ['holder' => 'another-browser']));
    check($status === 201 && $json['data']['session']['reused'] === false && $json['data']['session']['trunk_calls'] === false, 'a read-only administrator must take over its own phone, without trunk calls: ' . json_encode($json));
};

runV2Tests('API v2 shell section', $tests);
