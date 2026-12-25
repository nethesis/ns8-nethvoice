<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the account section (own password, picture, two-factor authentication and API keys) through the permission and envelope middleware against a fake user domain, a fake second factor (and the real two-factor file in one test) and SQLite.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_account', [], true);
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
adminsSandbox($sandbox);
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = adminsTestApp($sandbox);

const BOSS = ['permissions' => ['superadmin'], 'username' => 'boss'];
const ALICE = ['permissions' => ['trunks'], 'username' => 'alice'];
const READ_ALICE = ['permissions' => ['trunks'], 'read_only' => ['trunks'], 'username' => 'alice'];
const ALICE_KEY = ['permissions' => ['trunks'], 'username' => 'alice', 'api_key' => 'write'];
const PNG = "\x89PNG\r\n\x1a\n\0\0\0\x0DIHDR\0\0\0\x01\0\0\0\x01\x08\x06\0\0\0\x1f\x15\xc4\x89\0\0\0\x0dIDATx\x9cc\xf8\xff\xff?\0\x05\xfe\x02\xfe\xa7\x35\x81\x84\0\0\0\0IEND\xaeB`\x82";

$tests = [];

$tests['every account route is reserved to sessions'] = function () {
    foreach ([['GET', '/me/password'], ['GET', '/me/avatar'], ['GET', '/me/two-factor'], ['GET', '/me/api-keys'], ['POST', '/me/api-keys']] as [$method, $path]) {
        expectV2Error(v2Call($method, $path, $method === 'GET' ? null : [], ALICE_KEY), 403, 'forbidden', null, "$method $path with an API key");
    }
};

$tests['the own password is changed after the current one is checked'] = function () {
    [$status, $json] = v2Call('GET', '/me/password', null, ALICE);
    check($status === 200 && $json['data'] === ['password' => ['manageable' => true, 'reason' => null]], 'unexpected status: ' . json_encode($json));
    expectV2Error(v2Call('PUT', '/me/password', [], ALICE), 400, 'validation_error', ['current_password:required', 'new_password:required'], 'empty body');
    expectV2Error(v2Call('PUT', '/me/password', ['current_password' => 'x', 'new_password' => str_repeat('a', 300)], ALICE), 400, 'validation_error', ['new_password:too_long'], 'long password');
    expectV2Error(v2Call('PUT', '/me/password', ['current_password' => 'x', 'new_password' => 'y', 'other' => 1], ALICE), 400, 'validation_error', ['other:unknown_field'], 'unknown field');
    check(World::$domainCalls === [], 'an invalid request must not reach the user domain');
    expectV2Error(v2Call('PUT', '/me/password', ['current_password' => 'wrong', 'new_password' => 'Another-Secret-43!'], ALICE), 400, 'validation_error', ['current_password:incorrect_password'], 'wrong current password');
    expectV2Error(v2Call('PUT', '/me/password', ['current_password' => WORLD_PASSWORD, 'new_password' => WORLD_PASSWORD], ALICE), 400, 'validation_error', ['new_password:password_same'], 'same password');
    [$status, $json] = v2Call('PUT', '/me/password', ['current_password' => WORLD_PASSWORD, 'new_password' => 'Another-Secret-43!'], ALICE);
    check($status === 200 && $json['data'] === null, 'the password must be changed: ' . json_encode($json));
    check(in_array(['portal:change-password', []], World::$domainCalls, true), 'the user domain must change the password');
};

$tests['repeated wrong passwords are throttled with Retry-After'] = function () {
    for ($i = 0; $i < ADMINS_FAILURES_PER_ACCOUNT; $i++) {
        v2Call('PUT', '/me/password', ['current_password' => 'wrong', 'new_password' => 'Another-Secret-43!'], ALICE);
    }
    $result = v2Call('PUT', '/me/password', ['current_password' => WORLD_PASSWORD, 'new_password' => 'Another-Secret-43!'], ALICE);
    expectV2Error($result, 429, 'too_many_attempts', null, 'throttled');
    check(ctype_digit($result[2]->getHeaderLine('Retry-After')), 'the Retry-After header must be kept');
};

$tests['the own picture is saved, read in the envelope and removed'] = function () {
    [$status, $json, $response] = v2Call('GET', '/me/avatar', null, ALICE);
    check($status === 200 && $json['data'] === ['avatar' => null] && str_contains($response->getHeaderLine('Cache-Control'), 'no-store'), 'no picture expected: ' . json_encode($json));
    expectV2Error(v2Call('PUT', '/me/avatar', [], ALICE), 400, 'validation_error', ['image:required'], 'no image');
    expectV2Error(v2Call('PUT', '/me/avatar', ['image' => base64_encode('not a picture')], ALICE), 400, 'validation_error', ['image:image_invalid'], 'not a picture');
    expectV2Error(v2Call('PUT', '/me/avatar', ['image' => str_repeat('A', 300000)], ALICE), 413, 'payload_too_large', ['image:image_too_large'], 'too large');
    [$status, $json] = v2Call('PUT', '/me/avatar', ['image' => base64_encode(PNG)], ALICE);
    check($status === 200 && $json['data'] === null, 'the picture must be saved: ' . json_encode($json));
    [$status, $json] = v2Call('GET', '/me/avatar', null, ALICE);
    check($status === 200 && $json['data']['avatar'] === ['mime' => 'image/png', 'image' => base64_encode(PNG)], 'the picture must be returned: ' . json_encode($json));
    check(v2Call('GET', '/me/avatar', null, BOSS)[1]['data'] === ['avatar' => null], 'the picture belongs to its owner only');
    [$status] = v2Call('DELETE', '/me/avatar', null, ALICE);
    check($status === 200 && v2Call('GET', '/me/avatar', null, ALICE)[1]['data'] === ['avatar' => null], 'the picture must be removed');
};

// The session row of $username and the Secretkey header of that session.
function sessionKey(string $username): array
{
    if (World::rows('SELECT username FROM ampusers WHERE username = ?', [$username]) === []) {
        World::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute([$username, str_repeat('c', 40), 'nethvoice:trunks']);
        World::$db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at, synced_at, key_issued_at) VALUES (?, ?, ?, ?, ?)')->execute([$username, 'example.org', '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00']);
    }
    $hash = World::rows('SELECT password_sha1 FROM ampusers WHERE username = ?', [$username])[0]['password_sha1'];
    return ['Secretkey' => sha1($username . $hash . WORLD_SECRET)];
}

$tests['two-factor authentication is set up, enabled and disabled'] = function () {
    check(v2Call('GET', '/me/two-factor', null, ALICE)[1]['data'] === ['two_factor' => ['enabled' => false, 'required' => false, 'setup_required' => false]], 'disabled at first');
    expectV2Error(v2Call('PUT', '/me/two-factor', ['otp' => WORLD_OTP], ALICE), 409, 'setup_required', null, 'enable before setup');
    [$status, $json] = v2Call('POST', '/me/two-factor/setup', null, ALICE);
    check($status === 200 && $json['data']['setup']['key'] === 'JBSWY3DPEHPK3PXP' && str_starts_with($json['data']['setup']['url'], 'otpauth://'), 'setup expected: ' . json_encode($json));
    expectV2Error(v2Call('PUT', '/me/two-factor', [], ALICE), 400, 'validation_error', ['otp:required'], 'no code');
    expectV2Error(v2Call('PUT', '/me/two-factor', ['otp' => "12\n34"], ALICE), 400, 'validation_error', ['otp:invalid_format'], 'control character');
    expectV2Error(v2Call('PUT', '/me/two-factor', ['otp' => '000000'], ALICE), 400, 'validation_error', ['otp:invalid_otp'], 'wrong code');
    $locked = v2Call('PUT', '/me/two-factor', ['otp' => '999999'], ALICE);
    expectV2Error($locked, 429, 'too_many_attempts', null, 'locked');
    check($locked[2]->getHeaderLine('Retry-After') === '30', 'Retry-After of the locked factor');
    $session = sessionKey('alice');
    [$status, $json] = v2Call('PUT', '/me/two-factor', ['otp' => WORLD_OTP], ALICE, $session);
    check($status === 200 && array_keys($json['data']) === ['recovery_codes', 'secretkey'] && $json['data']['recovery_codes'] === ['aaaaa-11111', 'bbbbb-22222'], 'recovery codes expected: ' . json_encode($json));
    check($json['data']['secretkey'] === sessionKey('alice')['Secretkey'] && $json['data']['secretkey'] !== $session['Secretkey'], 'a new key must be issued and returned');
    check(World::rows('SELECT two_factor_verified_at FROM rest_domain_admins WHERE username = ?', ['alice'])[0]['two_factor_verified_at'] !== null, 'the new key is verified with the second factor');
    expectV2Error(v2Call('POST', '/me/two-factor/setup', null, ALICE), 409, 'already_enabled', null, 'setup again');
    expectV2Error(v2Call('DELETE', '/me/two-factor', ['otp' => WORLD_OTP], ALICE), 400, 'validation_error', ['password:required'], 'no password');
    expectV2Error(v2Call('DELETE', '/me/two-factor', ['password' => 'wrong', 'otp' => WORLD_OTP], ALICE), 400, 'validation_error', ['password:incorrect_password'], 'wrong password');
    check(World::$twoFactor['alice']['enabled'] === true, 'a refused request must not disable two-factor authentication');
    [$status] = v2Call('DELETE', '/me/two-factor', ['password' => WORLD_PASSWORD, 'otp' => WORLD_OTP], ALICE);
    check($status === 200 && World::$twoFactor['alice']['enabled'] === false, 'two-factor authentication must be disabled');
    check(World::rows('SELECT two_factor_verified_at FROM rest_domain_admins WHERE username = ?', ['alice'])[0]['two_factor_verified_at'] === null, 'the session no longer counts as verified');
    expectV2Error(v2Call('DELETE', '/me/two-factor', ['password' => WORLD_PASSWORD, 'otp' => WORLD_OTP], ALICE), 409, 'not_enabled', null, 'disabled twice');
    World::$twoFactorDown = true;
    expectV2Error(v2Call('GET', '/me/two-factor', null, ALICE), 503, 'two_factor_unavailable', null, 'two-factor file unreadable');
};

$tests['mandatory two-factor authentication is enabled by a session that must enroll and cannot be disabled'] = function () {
    $pending = ['permissions' => ['superadmin'], 'username' => 'boss', 'two_factor_setup' => true];
    World::$db->prepare('UPDATE ampusers SET sections = ? WHERE username = ?')->execute([NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'boss']);
    check(v2Call('GET', '/me/two-factor', null, $pending)[1]['data'] === ['two_factor' => ['enabled' => false, 'required' => true, 'setup_required' => true]], 'the setup is required');
    v2Call('POST', '/me/two-factor/setup', null, $pending);
    expectV2Error(v2Call('PUT', '/me/two-factor', ['otp' => '000000'], $pending), 400, 'validation_error', ['otp:invalid_otp'], 'wrong code');
    check(World::rows('SELECT sections FROM ampusers WHERE username = ?', ['boss'])[0]['sections'] === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'a wrong code must not complete the setup');
    $session = sessionKey('boss');
    [$status, $json] = v2Call('PUT', '/me/two-factor', ['otp' => WORLD_OTP], $pending, $session);
    check($status === 200 && World::rows('SELECT sections FROM ampusers WHERE username = ?', ['boss'])[0]['sections'] === 'nethvoice:superadmin', 'enabling must make the session fully usable');
    check($json['data']['secretkey'] === sessionKey('boss')['Secretkey'] && $json['data']['secretkey'] !== $session['Secretkey'], 'the session continues with a new key');
    expectV2Error(v2Call('DELETE', '/me/two-factor', ['password' => WORLD_PASSWORD, 'otp' => WORLD_OTP], BOSS), 403, 'two_factor_required', null, 'the administrator cannot disable it');
    check(World::$twoFactor['boss']['enabled'] === true, 'still enabled');
};

$tests['the real two-factor file: setup, enable with a TOTP code, recovery codes shown once, disable with a recovery code'] = function () {
    World::$localTwoFactor = true;
    [$status, $json] = v2Call('POST', '/me/two-factor/setup', null, ALICE);
    $setup = $json['data']['setup'] ?? [];
    check($status === 200 && preg_match('/^[A-Z2-7]{32}$/D', $setup['key'] ?? '') === 1, 'a 160-bit base32 secret: ' . json_encode($json));
    check($setup['url'] === 'otpauth://totp/NethVoice%20PBX:alice%40pbx.example.org?secret=' . $setup['key'] . '&issuer=NethVoice%20PBX&algorithm=SHA1&digits=6&period=30', 'unexpected otpauth URI: ' . $setup['url']);
    $file = World::$directory . '/admins/two-factor.json';
    check((fileperms($file) & 0777) === 0600 && !str_contains((string) file_get_contents($file), $setup['key']), 'the secret must be encrypted in a private file');
    $secret = twoFactorBase32Decode($setup['key']);
    $code = twoFactorTotp($secret, intdiv(World::$now, 30));
    $session = sessionKey('alice');
    [$status, $json] = v2Call('PUT', '/me/two-factor', ['otp' => $code], ALICE, $session);
    $codes = $json['data']['recovery_codes'] ?? [];
    check($status === 200 && count($codes) === 10 && count(array_unique($codes)) === 10, 'ten recovery codes expected: ' . json_encode($json));
    foreach ($codes as $recovery) {
        check(preg_match('/^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$/D', $recovery) === 1 && !str_contains((string) file_get_contents($file), $recovery), "a readable code, stored only as a hash: $recovery");
    }
    check(v2Call('GET', '/me/two-factor', null, ALICE)[1]['data']['two_factor']['enabled'] === true, 'enabled');
    expectV2Error(v2Call('POST', '/me/two-factor/setup', null, ALICE), 409, 'already_enabled', null, 'the secret is never returned again');
    expectV2Error(v2Call('DELETE', '/me/two-factor', ['password' => WORLD_PASSWORD, 'otp' => $code], ALICE), 400, 'validation_error', ['otp:invalid_otp'], 'the code of the enrollment cannot be replayed');
    [$status] = v2Call('DELETE', '/me/two-factor', ['password' => WORLD_PASSWORD, 'otp' => strtoupper($codes[3])], ALICE);
    check($status === 200 && v2Call('GET', '/me/two-factor', null, ALICE)[1]['data']['two_factor']['enabled'] === false, 'a recovery code disables it');
    check(!str_contains((string) file_get_contents($file), '"alice"'), 'the entry is removed');
};

$tests['enabling with a key that is no longer the current one expires the session'] = function () {
    v2Call('POST', '/me/two-factor/setup', null, ALICE);
    sessionKey('alice');
    expectV2Error(v2Call('PUT', '/me/two-factor', ['otp' => WORLD_OTP], ALICE, ['Secretkey' => sha1('stale')]), 401, 'session_expired', null, 'stale key');
    check(World::rows('SELECT two_factor_verified_at FROM rest_domain_admins WHERE username = ?', ['alice'])[0]['two_factor_verified_at'] === null, 'a stale key is never promoted');
};

$tests['API keys are created once with their token, revoked and then removed'] = function () {
    expectV2Error(v2Call('POST', '/me/api-keys', [], ALICE), 400, 'validation_error', ['name:required', 'mode:required', 'password:required'], 'empty body');
    expectV2Error(v2Call('POST', '/me/api-keys', ['name' => "a\nb", 'mode' => 'admin', 'expires_in_days' => 400, 'password' => 'x'], ALICE), 400, 'validation_error', ['name:invalid_format', 'mode:invalid_format', 'expires_in_days:out_of_range'], 'invalid fields');
    expectV2Error(v2Call('POST', '/me/api-keys', ['name' => 'CI', 'mode' => 'write', 'password' => WORLD_PASSWORD], READ_ALICE), 400, 'validation_error', ['mode:write_not_allowed'], 'write key of a read-only administrator');
    expectV2Error(v2Call('POST', '/me/api-keys', ['name' => 'CI', 'mode' => 'read', 'password' => 'wrong'], ALICE), 400, 'validation_error', ['password:incorrect_password'], 'wrong password');
    check(World::rows('SELECT id FROM rest_api_keys') === [], 'refused requests must not create keys');
    [$status, $json] = v2Call('POST', '/me/api-keys', ['name' => 'CI', 'mode' => 'read', 'expires_in_days' => 30, 'password' => WORLD_PASSWORD], ALICE);
    $key = $json['data']['api_key'] ?? [];
    check($status === 201 && str_starts_with($key['token'] ?? '', 'nvk_') && $key['mode'] === 'read' && $key['revoked_at'] === null, 'the key must be created with its token: ' . json_encode($json));
    [$status, $json] = v2Call('GET', '/me/api-keys', null, ALICE);
    check($status === 200 && count($json['data']['api_keys']) === 1 && !array_key_exists('token', $json['data']['api_keys'][0]), 'the token must never be listed: ' . json_encode($json));
    check(v2Call('GET', '/me/api-keys', null, BOSS)[1]['data'] === ['api_keys' => []], 'keys belong to their owner only');
    expectV2Error(v2Call('DELETE', '/me/api-keys/' . $key['id'], null, ALICE), 409, 'key_active', null, 'remove an active key');
    expectV2Error(v2Call('PATCH', '/me/api-keys/' . $key['id'], ['revoked' => false], ALICE), 400, 'validation_error', ['revoked:invalid_format'], 'unrevoke');
    expectV2Error(v2Call('PATCH', '/me/api-keys/' . $key['id'], ['revoked' => true], BOSS), 404, 'not_found', null, 'key of another administrator');
    expectV2Error(v2Call('PATCH', '/me/api-keys/not-an-id', ['revoked' => true], ALICE), 400, 'bad_request', null, 'malformed id');
    [$status, $json] = v2Call('PATCH', '/me/api-keys/' . $key['id'], ['revoked' => true], ALICE);
    check($status === 200 && $json['data']['api_key']['id'] === $key['id'] && $json['data']['api_key']['revoked_at'] !== null, 'the key must be revoked: ' . json_encode($json));
    [$status, $again] = v2Call('PATCH', '/me/api-keys/' . $key['id'], ['revoked' => true], ALICE);
    check($status === 200 && $again['data']['api_key']['revoked_at'] === $json['data']['api_key']['revoked_at'], 'revoking twice changes nothing');
    expectV2Error(v2Call('DELETE', '/me/api-keys/' . $key['id'], null, BOSS), 404, 'not_found', null, 'remove the key of another administrator');
    [$status, $json] = v2Call('DELETE', '/me/api-keys/' . $key['id'], null, ALICE);
    check($status === 200 && $json['data'] === null && World::rows('SELECT id FROM rest_api_keys') === [], 'the revoked key must be removed');
    expectV2Error(v2Call('DELETE', '/me/api-keys/' . $key['id'], null, ALICE), 404, 'not_found', null, 'removed twice');
    $events = array_column(World::rows('SELECT event FROM rest_api_key_audit WHERE api_key_id = ? ORDER BY id', [$key['id']]), 'event');
    check($events === ['created', 'revoked', 'removed'], 'the audit trail must be kept: ' . json_encode($events));
};

$tests['an expired key is removed without revoking it'] = function () {
    $expired = World::key('alice', 'Old', 'read', '2020-01-01 00:00:00');
    $active = World::key('alice', 'Current', 'read', '2999-01-01 00:00:00');
    [$status] = v2Call('DELETE', "/me/api-keys/$expired", null, ALICE);
    check($status === 200 && array_column(World::rows('SELECT id FROM rest_api_keys'), 'id') === [$active], 'only the expired key must be removed');
};

$tests['the active keys are limited'] = function () {
    for ($i = 0; $i < API_KEYS_MAX_ACTIVE; $i++) {
        World::key('alice', "Key $i", 'read', '2999-01-01 00:00:00');
    }
    expectV2Error(v2Call('POST', '/me/api-keys', ['name' => 'One more', 'mode' => 'read', 'password' => WORLD_PASSWORD], ALICE), 409, 'max_keys_reached', null, 'limit');
    check(v2Call('POST', '/me/api-keys', ['name' => 'One more', 'mode' => 'read', 'password' => WORLD_PASSWORD], ALICE)[1]['data']['details'] === ['limit' => API_KEYS_MAX_ACTIVE], 'the limit must be in the details');
};

$tests['an active key name is used once per administrator'] = function () {
    World::key('alice', 'Deploy', 'read', '2999-01-01 00:00:00');
    World::key('alice', 'Old', 'read', '2020-01-01 00:00:00');
    World::key('alice', 'Gone', 'read', '2999-01-01 00:00:00', '2026-01-01 00:00:00');
    World::key('boss', 'Shared', 'read', '2999-01-01 00:00:00');
    [$status, $json] = v2Call('POST', '/me/api-keys', ['name' => ' deploy ', 'mode' => 'read', 'password' => WORLD_PASSWORD], ALICE);
    expectV2Error([$status, $json], 400, 'validation_error', ['name:already_exists'], 'duplicate active name');
    check($json['data']['errors'][0]['value'] === 'deploy', 'the rejected name must be in the error: ' . json_encode($json));
    check(count(World::rows('SELECT id FROM rest_api_keys WHERE username = ?', ['alice'])) === 3, 'a duplicate must not be created');
    foreach (['Old', 'Gone', 'Shared'] as $name) {
        check(v2Call('POST', '/me/api-keys', ['name' => $name, 'mode' => 'read', 'password' => WORLD_PASSWORD], ALICE)[0] === 201, "$name must be accepted: expired, revoked or of another administrator");
    }
};

$tests['the active key refusal has a lowercase message'] = function () {
    $key = World::key('alice', 'Live', 'read', '2999-01-01 00:00:00');
    [$status, $json] = v2Call('DELETE', "/me/api-keys/$key", null, ALICE);
    check($status === 409 && $json['message'] === 'revoke the api key before removing it' && $json['data']['type'] === 'key_active', 'unexpected refusal: ' . json_encode($json));
};

runV2Tests('API v2 account section', $tests);
