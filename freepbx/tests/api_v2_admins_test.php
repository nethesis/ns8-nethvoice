<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the admins section (Access control) through the permission and envelope middleware against a fake user domain, a fake two-factor service and SQLite.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_admins', [], true);
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
domainAdminsSandbox($sandbox);
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = domainAdminsTestApp($sandbox);

const BOSS = ['permissions' => ['superadmin'], 'username' => 'boss'];
const ALICE = ['permissions' => ['trunks'], 'username' => 'alice'];
const BOSS_KEY = ['permissions' => ['superadmin'], 'username' => 'boss', 'api_key' => 'write'];

function writes(): array
{
    return array_values(array_filter(World::$domainCalls, fn($call) => !in_array($call[0], ['list-users', 'list-groups'], true)));
}

$tests = [];

$tests['Access control is reserved to the superadmin and to sessions'] = function () {
    expectV2Error(v2Call('GET', '/admins', null, ALICE), 403, 'forbidden', null, 'section administrator');
    expectV2Error(v2Call('GET', '/admins', null, BOSS_KEY), 403, 'forbidden', null, 'API key of the superadmin');
    expectV2Error(v2Call('DELETE', '/admins/alice', null, ALICE), 403, 'forbidden', null, 'remove as a section administrator');
    check(writes() === [], 'a refused request must not change the user domain');
};

$tests['the administrators are listed with their two-factor status'] = function () {
    World::$twoFactor['alice'] = ['enabled' => true, 'pending' => false];
    [$status, $json] = v2Call('GET', '/admins', null, BOSS);
    $control = $json['data']['access_control'] ?? [];
    check($status === 200 && $control['prefix'] === 'nethvoice3' && $control['manageable'] === true, 'unexpected access control: ' . json_encode($json));
    $alice = array_values(array_filter($control['admins'], fn($admin) => $admin['username'] === 'alice'))[0] ?? null;
    check($alice !== null && $alice['permissions'] === ['trunks'] && $alice['two_factor'] === true && $alice['removable'] === true, 'alice must be a trunks administrator with two-factor authentication: ' . json_encode($alice));
    check(array_column($control['local_admins'], 'username') === ['qa_trunks'], 'the local section administrators must be listed: ' . json_encode($control['local_admins']));
};

$tests['an administrator is created after full validation'] = function () {
    expectV2Error(v2Call('POST', '/admins', [], BOSS), 400, 'validation_error', ['username:required', 'display_name:required', 'password:required', 'permissions:required'], 'empty body');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'Bad Name', 'display_name' => str_repeat('x', 51), 'password' => 'x', 'mail' => 'not-a-mail', 'permissions' => ['full_access', 'trunks'], 'read_only' => 'yes'], BOSS), 400, 'validation_error', ['username:invalid_format', 'display_name:too_long', 'mail:invalid_format', 'permissions:invalid_format', 'read_only:invalid_format'], 'invalid fields');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'eve', 'display_name' => 'Eve', 'password' => 'x', 'permissions' => ['trunks'], 'role' => 'x'], BOSS), 400, 'validation_error', ['role:unknown_field'], 'unknown field');
    check(writes() === [], 'invalid requests must not reach the user domain');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'dave', 'display_name' => 'Dave', 'password' => WORLD_PASSWORD, 'permissions' => ['trunks']], BOSS), 409, 'username_taken', null, 'existing user');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'qa_trunks', 'display_name' => 'QA', 'password' => WORLD_PASSWORD, 'permissions' => ['trunks']], BOSS), 409, 'local_account', null, 'local administrator');
    [$status, $json] = v2Call('POST', '/admins', ['username' => 'eve', 'display_name' => 'Eve Example', 'password' => WORLD_PASSWORD, 'mail' => 'eve@example.org', 'permissions' => ['phones'], 'read_only' => true], BOSS);
    check($status === 201 && $json['data']['admin']['username'] === 'eve' && $json['data']['admin']['permissions'] === ['phones'] && $json['data']['admin']['read_only'] === true, 'the administrator must be created: ' . json_encode($json));
    check(array_column(writes(), 0)[0] === 'add-user', 'the account must be created in the user domain: ' . json_encode(writes()));
};

$tests['the permissions of an administrator are replaced'] = function () {
    expectV2Error(v2Call('PUT', '/admins/alice', ['permissions' => []], BOSS), 400, 'validation_error', ['permissions:required'], 'no permissions');
    expectV2Error(v2Call('PUT', '/admins/alice', ['permissions' => ['admin']], BOSS), 400, 'validation_error', ['permissions:invalid_format'], 'unknown permission');
    expectV2Error(v2Call('PUT', '/admins/a%20b', ['permissions' => ['trunks']], BOSS), 400, 'bad_request', null, 'invalid username');
    expectV2Error(v2Call('PUT', '/admins/boss', ['permissions' => ['trunks']], BOSS), 403, 'own_account', null, 'own account');
    expectV2Error(v2Call('PUT', '/admins/nobody', ['permissions' => ['trunks']], BOSS), 404, 'user_not_found', null, 'unknown user');
    [$status, $json] = v2Call('PUT', '/admins/alice', ['permissions' => ['trunks', 'routes']], BOSS);
    check($status === 200 && $json['data']['admin']['permissions'] === ['trunks', 'routes'], 'the permissions must be saved: ' . json_encode($json));
};

$tests['an administrator is removed once and removing again is harmless'] = function () {
    expectV2Error(v2Call('DELETE', '/admins/boss', null, BOSS), 403, 'own_account', null, 'own account');
    expectV2Error(v2Call('DELETE', '/admins/admin', null, BOSS), 403, 'protected_account', null, 'local admin of the previous wizard');
    [$status, $json] = v2Call('DELETE', '/admins/alice', null, BOSS);
    check($status === 200 && $json['message'] === 'administrator removed', 'alice must be removed: ' . json_encode($json));
    World::$responses['list-groups'] = World::reply(['status' => 'success', 'message' => 'groups_listed', 'groups' => [['group' => 'domain admins', 'description' => '', 'users' => ['boss']]]]);
    World::$domainCalls = [];
    [$status, $json] = v2Call('DELETE', '/admins/alice', null, BOSS);
    check($status === 200 && $json['message'] === 'administrator already removed' && writes() === [], 'removing again must answer 200 without changes: ' . json_encode($json));
    [$status] = v2Call('DELETE', '/admins/qa_trunks', null, BOSS);
    check($status === 200 && World::rows('SELECT username FROM ampusers WHERE username = ?', ['qa_trunks']) === [], 'the local section administrator must be deleted');
};

$tests['a local administrator is converted to an account of the user domain'] = function () {
    expectV2Error(v2Call('POST', '/admins/qa_trunks/convert', ['username' => 'dave', 'mail' => 'x@example.org', 'permissions' => ['trunks']], BOSS), 400, 'validation_error', ['mail:unknown_field'], 'mail without a new account');
    expectV2Error(v2Call('POST', '/admins/nobody/convert', ['username' => 'dave', 'permissions' => ['trunks']], BOSS), 404, 'user_not_found', null, 'unknown local administrator');
    [$status, $json] = v2Call('POST', '/admins/qa_trunks/convert', ['username' => 'dave', 'permissions' => ['trunks']], BOSS);
    check($status === 200 && $json['data']['admin']['username'] === 'dave', 'dave must replace the local administrator: ' . json_encode($json));
    check(World::rows('SELECT username FROM ampusers WHERE username = ?', ['qa_trunks']) === [], 'the local administrator must be dropped');
};

$tests['the two-factor authentication of another administrator is reset'] = function () {
    World::$twoFactor['alice'] = ['enabled' => true, 'pending' => false];
    expectV2Error(v2Call('DELETE', '/admins/boss/two-factor', null, BOSS), 403, 'own_account', null, 'own account');
    [$status] = v2Call('DELETE', '/admins/alice/two-factor', null, BOSS);
    check($status === 200 && World::$twoFactor['alice']['enabled'] === false, 'the two-factor authentication must be reset');
    World::$twoFactorDown = true;
    expectV2Error(v2Call('DELETE', '/admins/alice/two-factor', null, BOSS), 503, 'two_factor_unavailable', null, 'service down');
};

$tests['changes are logged with their outcome and without HTTP status codes'] = function () {
    $file = tempnam(sys_get_temp_dir(), 'v2log');
    $previous = ini_set('error_log', $file);
    try {
        v2Call('PUT', '/admins/alice', ['permissions' => ['trunks'], 'read_only' => true], BOSS);
        v2Call('PUT', '/admins/boss', ['permissions' => ['trunks']], BOSS);
        v2Call('DELETE', '/admins/alice', null, BOSS);
    } finally {
        ini_set('error_log', $previous === false ? '' : $previous);
    }
    $log = (string) file_get_contents($file);
    unlink($file);
    check(str_contains($log, '[INFO][ADMINS] permissions of alice set to [trunks,read_only]'), 'the saved permissions must be logged: ' . $log);
    check(str_contains($log, '[WARNING][ADMINS] permissions of boss not set to [trunks]: own_account'), 'a refusal must be logged with its reason: ' . $log);
    check(str_contains($log, '[INFO][ADMINS] administrator alice removed'), 'the removal must be logged: ' . $log);
    check(preg_match('/: (200|201|204|403)\b/', $log) !== 1, 'no HTTP status code in the log: ' . $log);
};

runV2Tests('API v2 admins section', $tests);
