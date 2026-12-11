<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the admins section (Access control) through the permission and envelope middleware against a fake user domain, a fake two-factor service, the administrators file and SQLite.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_admins', [], true);
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
adminsSandbox($sandbox);
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = adminsTestApp($sandbox);

const BOSS = ['permissions' => ['superadmin'], 'username' => 'boss'];
const ALICE = ['permissions' => ['trunks'], 'username' => 'alice'];
const BOSS_KEY = ['permissions' => ['superadmin'], 'username' => 'boss', 'api_key' => 'write'];

function writes(): array
{
    return array_values(array_filter(World::$domainCalls, fn($call) => !in_array($call[0], ['list-users', 'list-groups', 'get-password-policy'], true)));
}

function session(string $username, string $sections, bool $verified = false): void
{
    World::$db->prepare('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)')->execute([$username, str_repeat('b', 40), $sections]);
    World::$db->prepare('INSERT INTO rest_domain_admins (username, domain, created_at, synced_at, key_issued_at, two_factor_verified_at) VALUES (?, ?, ?, ?, ?, ?)')->execute([$username, 'example.org', '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00', $verified ? '2026-01-01 00:00:00' : null]);
}

function sectionsOf(string $username): ?string
{
    $rows = World::rows('SELECT sections FROM ampusers WHERE username = ?', [$username]);
    return $rows ? (string) $rows[0]['sections'] : null;
}

$grant = ['username' => 'dave', 'permissions' => ['phones'], 'read_only' => true, 'two_factor_required' => false];

$tests = [];

$tests['Access control is reserved to the NethVoice administrator and to sessions'] = function () {
    expectV2Error(v2Call('GET', '/admins', null, ALICE), 403, 'forbidden', null, 'section administrator');
    expectV2Error(v2Call('GET', '/admins', null, BOSS_KEY), 403, 'forbidden', null, 'API key of the administrator');
    expectV2Error(v2Call('GET', '/admins/candidates', null, ALICE), 403, 'forbidden', null, 'candidates as a section administrator');
    expectV2Error(v2Call('DELETE', '/admins/alice', null, ALICE), 403, 'forbidden', null, 'remove as a section administrator');
    check(writes() === [] && World::stored() === ['alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false]], 'a refused request must change nothing');
};

$tests['the administrator comes first, then the granted users with their state'] = function () {
    World::$twoFactor['alice'] = ['enabled' => true, 'pending' => false];
    World::store([
        'alice' => ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => true],
        'gone' => ['permissions' => ['full_access'], 'read_only' => true, 'two_factor_required' => false],
        'BOSS' => ['permissions' => ['users'], 'read_only' => false, 'two_factor_required' => false],
    ]);
    [$status, $json] = v2Call('GET', '/admins', null, BOSS);
    $control = $json['data']['access_control'] ?? [];
    check($status === 200 && $control['manageable'] === true && $control['reason'] === null && $control['store_available'] === true, 'unexpected access control: ' . json_encode($json));
    check(array_column($control['admins'], 'username') === ['boss', 'alice', 'gone'], 'the administrator first, then the granted users; an entry of the administrator is ignored: ' . json_encode($control['admins']));
    [$boss, $alice, $gone] = $control['admins'];
    check($boss['source'] === 'administrator' && $boss['permissions'] === ['superadmin'] && $boss['two_factor_required'] === true && !$boss['editable'] && !$boss['removable'], 'the administrator is not editable: ' . json_encode($boss));
    check($alice['source'] === 'granted' && $alice['display_name'] === 'Alice' && $alice['two_factor_enabled'] === true && $alice['two_factor_required'] === true && $alice['exists'] === true && $alice['locked'] === false, 'alice: ' . json_encode($alice));
    check($gone['exists'] === false && $gone['display_name'] === null && $gone['permissions'] === ['full_access'] && $gone['read_only'] === true, 'a user missing from the domain must be flagged: ' . json_encode($gone));
};

$tests['an unreadable administrators file lists only the administrator and refuses changes'] = function () use ($grant) {
    file_put_contents(World::$directory . '/admins/admins.json', '{"version":2,"admins":{}}');
    [$status, $json] = v2Call('GET', '/admins', null, BOSS);
    check($status === 200 && $json['data']['access_control']['store_available'] === false && array_column($json['data']['access_control']['admins'], 'username') === ['boss'], 'only the administrator: ' . json_encode($json));
    expectV2Error(v2Call('POST', '/admins', $grant, BOSS), 503, 'store_unavailable', null, 'grant');
    expectV2Error(v2Call('PUT', '/admins/alice', ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false], BOSS), 503, 'store_unavailable', null, 'update');
    expectV2Error(v2Call('DELETE', '/admins/alice', null, BOSS), 503, 'store_unavailable', null, 'remove');
    check(file_get_contents(World::$directory . '/admins/admins.json') === '{"version":2,"admins":{}}', 'the file must not be rewritten');
};

$tests['the candidates leave out the administrator, the granted users and the reserved accounts'] = function () {
    World::$responses['list-users'] = World::reply(['status' => 'success', 'users' => [
        ['user' => 'boss', 'display_name' => 'Boss', 'locked' => false],
        ['user' => 'alice', 'display_name' => 'Alice', 'locked' => false],
        ['user' => 'dave', 'display_name' => 'Dave Example', 'locked' => false],
        ['user' => 'carol', 'display_name' => 'Carol', 'locked' => true],
        ['user' => 'administrator', 'display_name' => 'Administrator', 'locked' => false],
        ['user' => 'support-1', 'display_name' => 'Support', 'locked' => false],
        ['user' => 'guest', 'display_name' => 'Guest', 'locked' => false],
        ['user' => 'erin@example.org', 'display_name' => 'Erin', 'locked' => false],
    ]]);
    [$status, $json] = v2Call('GET', '/admins/candidates', null, BOSS);
    check($status === 200 && array_column($json['data']['candidates'], 'username') === ['administrator', 'carol', 'dave'] && $json['data']['truncated'] === false, 'candidates: ' . json_encode($json));
    [, $json] = v2Call('GET', '/admins/candidates?search=EXAMPLE', null, BOSS);
    check(array_column($json['data']['candidates'], 'username') === ['dave'], 'the search matches the display name, any case: ' . json_encode($json));
    expectV2Error(v2Call('GET', '/admins/candidates?search=' . str_repeat('x', 65), null, BOSS), 400, 'validation_error', ['search:too_long'], 'long search');
    expectV2Error(v2Call('GET', '/admins/candidates?filter=x', null, BOSS), 400, 'validation_error', null, 'unknown parameter');
    World::$responses['list-users'] = World::reply(['status' => 'failure'], 500);
    expectV2Error(v2Call('GET', '/admins/candidates', null, BOSS), 502, 'provider_error', null, 'domain error');
};

$tests['an existing user is granted access'] = function () use ($grant) {
    expectV2Error(v2Call('POST', '/admins', [], BOSS), 400, 'validation_error', ['username:required', 'permissions:required', 'read_only:required', 'two_factor_required:required'], 'empty body');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'a b', 'permissions' => ['full_access', 'trunks'], 'read_only' => 'yes', 'two_factor_required' => 1, 'role' => 'x'], BOSS), 400, 'validation_error', null, 'invalid fields');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'nobody'] + $grant, BOSS), 404, 'user_not_found', null, 'unknown user');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'alice'] + $grant, BOSS), 409, 'already_granted', null, 'granted user');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'BOSS'] + $grant, BOSS), 409, 'administrator_account', null, 'the administrator');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'support-7'] + $grant, BOSS), 403, 'protected_account', null, 'reserved account');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'Guest'] + $grant, BOSS), 403, 'protected_account', null, 'builtin account');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'erin@example.org'] + $grant, BOSS), 400, 'validation_error', ['username:invalid_format'], 'a name the two-factor client cannot represent');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'a..b'] + $grant, BOSS), 400, 'validation_error', ['username:invalid_format'], 'a name with two dots');
    check(writes() === [], 'granting never writes to the user domain');
    [$status, $json] = v2Call('POST', '/admins', $grant, BOSS);
    check($status === 201 && $json['data']['admin']['username'] === 'dave' && $json['data']['admin']['permissions'] === ['phones'] && $json['data']['admin']['read_only'] === true && $json['data']['admin']['source'] === 'granted', 'dave must be granted: ' . json_encode($json));
    $dave = World::stored()['dave'] ?? [];
    check($dave['permissions'] === ['phones'] && $dave['read_only'] === true && $dave['two_factor_required'] === false && is_string($dave['created_at']), 'the grant must be in the file: ' . json_encode(World::stored()));
    check((fileperms(World::$directory . '/admins/admins.json') & 0777) === 0600, 'the file must be private');
};

$tests['a new user is created in the user domain and granted access'] = function () use ($grant) {
    $create = ['username' => 'eve', 'permissions' => ['full_access'], 'read_only' => false, 'two_factor_required' => true, 'account' => ['display_name' => 'Eve Example', 'password' => WORLD_PASSWORD, 'mail' => 'eve@example.org']];
    expectV2Error(v2Call('POST', '/admins', ['account' => ['display_name' => str_repeat('x', 51), 'password' => '', 'mail' => 'no', 'x' => 1], 'username' => 'Eve'] + $grant, BOSS), 400, 'validation_error', ['username:invalid_format', 'account.x:unknown_field', 'account.display_name:too_long', 'account.password:required', 'account.mail:invalid_format'], 'invalid account');
    expectV2Error(v2Call('POST', '/admins', ['username' => 'dave'] + $create, BOSS), 400, 'validation_error', ['username:already_exists'], 'username in use');
    World::$responses['add-user'] = World::reply(['status' => 'failure', 'message' => 'error_password_complexity']);
    expectV2Error(v2Call('POST', '/admins', $create, BOSS), 400, 'validation_error', ['account.password:password_rejected'], 'weak password');
    unset(World::$responses['add-user']);
    [$status, $json] = v2Call('POST', '/admins', $create, BOSS);
    check($status === 201 && $json['data']['admin']['display_name'] === 'Eve Example' && $json['data']['admin']['permissions'] === ['full_access'], 'eve must be created: ' . json_encode($json));
    $added = array_values(array_filter(writes(), fn($call) => $call[0] === 'add-user'));
    check(count($added) === 2 && $added[1][1]['groups'] === [] && $added[1][1]['user'] === 'eve', 'the account must be created without groups: ' . json_encode($added));
    check(isset(World::stored()['eve']), 'eve must be in the file');
};

$tests['a new user is removed again when the grant cannot be saved'] = function () {
    $create = ['username' => 'eve', 'permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false, 'account' => ['display_name' => 'Eve', 'password' => WORLD_PASSWORD]];
    leavingDomain(World::reply(['status' => 'success']));
    mkdir(World::$directory . '/admins/.admins.lock');
    try {
        expectV2Error(v2Call('POST', '/admins', $create, BOSS), 503, 'store_unavailable', null, 'the file cannot be locked');
    } finally {
        rmdir(World::$directory . '/admins/.admins.lock');
    }
    check(array_column(writes(), 0) === ['add-user', 'remove-user'], 'the account must be removed: ' . json_encode(writes()));
};

// A user domain that keeps the entry of a refused add-user, as the OpenLDAP provider does when its
// password policy refuses the password: the entry is added first, the password is set after.
function leavingDomain(array $addUser): void
{
    $list = World::$responses['list-users'];
    $users = json_decode(($list instanceof Closure ? $list([]) : $list)['body'], true);
    World::$responses['add-user'] = function (array $payload) use (&$users, $addUser) {
        $users['users'][] = ['user' => $payload['user'], 'display_name' => $payload['display_name'], 'locked' => false];
        return $addUser;
    };
    World::$responses['list-users'] = function () use (&$users) {
        return World::reply($users);
    };
    World::$responses['remove-user'] = function (array $payload) use (&$users) {
        $users['users'] = array_values(array_filter($users['users'], fn($user) => $user['user'] !== $payload['user']));
        return World::reply(['status' => 'success']);
    };
}

function withLog(callable $work): string
{
    $file = tempnam(sys_get_temp_dir(), 'v2log');
    $previous = ini_set('error_log', $file);
    try {
        $work();
    } finally {
        ini_set('error_log', $previous === false ? '' : $previous);
    }
    $log = (string) file_get_contents($file);
    unlink($file);
    return $log;
}

$newAccount = ['username' => 'eve', 'permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false, 'account' => ['display_name' => 'Eve', 'password' => WORLD_PASSWORD]];

$tests['a password the policy of the user domain refuses is refused before the account is created'] = function () use ($newAccount) {
    World::$responses['get-password-policy'] = World::reply(['status' => 'success', 'policy' => ['strength' => ['enforced' => true, 'password_min_length' => 8, 'complexity_check' => true]]]);
    foreach (['weak', 'aaaaaaaaaaaa'] as $password) {
        $request = $newAccount;
        $request['account']['password'] = $password;
        expectV2Error(v2Call('POST', '/admins', $request, BOSS), 400, 'validation_error', ['account.password:password_rejected'], "password $password");
    }
    check(writes() === [], 'no account must be created: ' . json_encode(writes()));
    [$status] = v2Call('POST', '/admins', $newAccount, BOSS);
    check($status === 201, 'a password within the policy creates the account');
};

// The OpenLDAP provider answers 403 to get-password-policy for the module's api-server login.
$tests['a policy the module cannot read falls back to the built-in rules before the account is created'] = function () use ($newAccount) {
    World::$responses['get-password-policy'] = ['status' => 403, 'body' => json_encode(['code' => 403, 'message' => "you don't have permission to access this resource"])];
    foreach (['weak', 'aaaaaaaaaaaa', 'Abcdefgh1'] as $password) {
        $request = $newAccount;
        $request['account']['password'] = $password;
        expectV2Error(v2Call('POST', '/admins', $request, BOSS), 400, 'validation_error', ['account.password:password_rejected'], "password $password without a policy");
    }
    check(writes() === [], 'no add-user call: ' . json_encode(writes()));
    [$status] = v2Call('POST', '/admins', $newAccount, BOSS);
    check($status === 201 && array_column(writes(), 0) === ['add-user'], 'a password within the built-in rules creates the account');
};

$tests['an account the user domain leaves after refusing it is removed again'] = function () use ($newAccount) {
    leavingDomain(['status' => 500, 'body' => '']);
    $log = withLog(fn() => expectV2Error(v2Call('POST', '/admins', $newAccount, BOSS), 502, 'provider_error', null, 'add-user fails without an answer'));
    check(array_column(writes(), 0) === ['add-user', 'remove-user'] && writes()[1][1] === ['user' => 'eve'], 'the account must be removed: ' . json_encode(writes()));
    check(!isset(World::stored()['eve']) && str_contains($log, '[WARNING][ADMINS] the account eve was not created'), 'no grant, the rollback logged: ' . $log);
    World::$domainCalls = [];
    leavingDomain(World::reply(['status' => 'failure', 'message' => 'error_password_complexity']));
    expectV2Error(v2Call('POST', '/admins', $newAccount, BOSS), 400, 'validation_error', ['account.password:password_rejected'], 'a password error of the provider');
    check(array_column(writes(), 0) === ['add-user', 'remove-user'], 'the account must be removed: ' . json_encode(writes()));
};

$tests['an account that cannot be removed again is reported and logged as an error'] = function () use ($newAccount) {
    leavingDomain(['status' => 500, 'body' => '']);
    World::$responses['remove-user'] = ['status' => 500, 'body' => ''];
    $log = withLog(fn() => expectV2Error(v2Call('POST', '/admins', $newAccount, BOSS), 502, 'account_created', null, 'the rollback fails'));
    check(str_contains($log, '[ERROR][ADMINS] the account eve was created in the user domain but the user domain refused it, and it could not be removed'), 'the leftover account must be logged as an error: ' . $log);
    check(!isset(World::stored()['eve']), 'no grant');
};

$tests['a username in use is a field error, from the list and from the provider, and nothing is removed'] = function () use ($newAccount) {
    expectV2Error(v2Call('POST', '/admins', ['username' => 'dave'] + $newAccount, BOSS), 400, 'validation_error', ['username:already_exists'], 'in the list');
    World::$responses['add-user'] = World::reply(['status' => 'failure', 'error' => [['field' => 'user', 'parameter' => 'user', 'value' => 'eve', 'error' => 'user_already_exists']]], 400);
    expectV2Error(v2Call('POST', '/admins', $newAccount, BOSS), 400, 'validation_error', ['username:already_exists'], 'created meanwhile');
    check(array_column(writes(), 0) === ['add-user'], 'an account of someone else must never be removed: ' . json_encode(writes()));
    World::$domainCalls = [];
    World::$responses['list-users'] = ['status' => 0, 'body' => ''];
    expectV2Error(v2Call('POST', '/admins', $newAccount, BOSS), 502, 'provider_error', null, 'the list cannot be read');
    check(writes() === [], 'without the list nothing is created: ' . json_encode(writes()));
};

$tests['the access of a granted user is replaced and applied to its session'] = function () {
    session('alice', 'nethvoice:trunks');
    $access = ['permissions' => ['trunks', 'routes'], 'read_only' => true, 'two_factor_required' => false];
    expectV2Error(v2Call('PUT', '/admins/alice', ['permissions' => []] + $access, BOSS), 400, 'validation_error', ['permissions:required'], 'no permissions');
    expectV2Error(v2Call('PUT', '/admins/alice', ['permissions' => ['admin'], 'read_only' => false], BOSS), 400, 'validation_error', ['permissions:invalid_format', 'two_factor_required:required'], 'unknown permission');
    expectV2Error(v2Call('PUT', '/admins/a%20b', $access, BOSS), 400, 'bad_request', null, 'invalid username');
    expectV2Error(v2Call('PUT', '/admins/boss', $access, BOSS), 409, 'administrator_account', null, 'the administrator');
    expectV2Error(v2Call('PUT', '/admins/dave', $access, BOSS), 404, 'admin_not_found', null, 'not granted');
    [$status, $json] = v2Call('PUT', '/admins/alice', $access, BOSS);
    check($status === 200 && $json['data']['admin']['permissions'] === ['trunks', 'routes'] && $json['data']['admin']['read_only'] === true, 'the access must be saved: ' . json_encode($json));
    check(sectionsOf('alice') === 'nethvoice:trunks:read;nethvoice:routes:read', 'the session must get the new sections at once: ' . var_export(sectionsOf('alice'), true));
    [$status] = v2Call('PUT', '/admins/alice', ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => true], BOSS);
    check($status === 200 && sectionsOf('alice') === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS, 'requiring two-factor authentication must send the session to the setup: ' . var_export(sectionsOf('alice'), true));
};

$tests['requiring two-factor authentication from a user that has it keeps the session'] = function () {
    session('alice', 'nethvoice:trunks', true);
    World::$twoFactor['alice'] = ['enabled' => true, 'pending' => false];
    [$status] = v2Call('PUT', '/admins/alice', ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => true], BOSS);
    check($status === 200 && sectionsOf('alice') === 'nethvoice:trunks', 'the session must keep working: ' . var_export(sectionsOf('alice'), true));
};

$tests['removing the access closes the sessions, revokes the API keys and deletes the second factor, idempotent'] = function () {
    session('alice', 'nethvoice:trunks');
    World::$twoFactor['alice'] = ['enabled' => true, 'pending' => false];
    World::key('alice', 'ci', 'write', '2099-01-01 00:00:00');
    expectV2Error(v2Call('DELETE', '/admins/boss', null, BOSS), 409, 'administrator_account', null, 'the administrator');
    expectV2Error(v2Call('DELETE', '/admins/admin', null, BOSS), 403, 'protected_account', null, 'reserved account');
    expectV2Error(v2Call('DELETE', '/admins/alice', ['force' => true], BOSS), 400, 'validation_error', ['force:unknown_field'], 'body');
    [$status, $json] = v2Call('DELETE', '/admins/alice', null, BOSS);
    check($status === 200 && $json['message'] === 'access removed' && $json['data'] === null, 'alice must be removed: ' . json_encode($json));
    check(World::stored() === [] && sectionsOf('alice') === null && World::rows('SELECT * FROM rest_domain_admins WHERE username = ?', ['alice']) === [], 'the grant and the session must be gone');
    check(World::rows('SELECT revoked_at FROM rest_api_keys WHERE username = ?', ['alice'])[0]['revoked_at'] !== null, 'the API keys must be revoked');
    check(World::$twoFactor['alice']['enabled'] === false && in_array(['disable', 'alice'], World::$twoFactorCalls, true), 'the second factor of the administration interface must be deleted: a new grant enrolls again');
    check(!in_array('remove-user', array_column(writes(), 0), true), 'the user must stay in the user domain');
    [$status, $json] = v2Call('DELETE', '/admins/alice', null, BOSS);
    check($status === 200 && $json['message'] === 'access already removed', 'removing twice must succeed: ' . json_encode($json));
};

$tests['the two-factor authentication of a granted user is reset'] = function () {
    session('alice', 'nethvoice:trunks');
    World::$twoFactor['alice'] = ['enabled' => true, 'pending' => false];
    expectV2Error(v2Call('DELETE', '/admins/boss/two-factor', null, BOSS), 403, 'own_account', null, 'own account');
    expectV2Error(v2Call('DELETE', '/admins/dave/two-factor', null, BOSS), 404, 'admin_not_found', null, 'not granted');
    $before = World::rows('SELECT password_sha1 FROM ampusers WHERE username = ?', ['alice'])[0]['password_sha1'];
    [$status] = v2Call('DELETE', '/admins/alice/two-factor', null, BOSS);
    check($status === 200 && World::$twoFactor['alice']['enabled'] === false, 'two-factor authentication must be disabled');
    check(World::rows('SELECT password_sha1 FROM ampusers WHERE username = ?', ['alice'])[0]['password_sha1'] !== $before, 'the session must be closed');
    World::$twoFactorDown = true;
    expectV2Error(v2Call('DELETE', '/admins/alice/two-factor', null, BOSS), 503, 'two_factor_unavailable', null, 'two-factor file not writable');
};

$tests['changes are logged with their outcome and without HTTP status codes'] = function () use ($grant) {
    $file = tempnam(sys_get_temp_dir(), 'v2log');
    $previous = ini_set('error_log', $file);
    try {
        v2Call('POST', '/admins', $grant, BOSS);
        v2Call('PUT', '/admins/alice', ['permissions' => ['trunks'], 'read_only' => true, 'two_factor_required' => true], BOSS);
        v2Call('PUT', '/admins/boss', ['permissions' => ['trunks'], 'read_only' => false, 'two_factor_required' => false], BOSS);
        v2Call('DELETE', '/admins/alice', null, BOSS);
        v2Call('DELETE', '/admins/alice', null, BOSS);
    } finally {
        ini_set('error_log', $previous === false ? '' : $previous);
    }
    $log = (string) file_get_contents($file);
    unlink($file);
    check(str_contains($log, '[INFO][ADMINS] access granted to dave [phones,read_only]'), 'the grant must be logged: ' . $log);
    check(str_contains($log, '[INFO][ADMINS] access of alice set to [trunks,read_only,two_factor_required]'), 'the saved access must be logged: ' . $log);
    check(str_contains($log, '[WARNING][ADMINS] access of boss not set to [trunks]: administrator_account'), 'a refusal must be logged with its reason: ' . $log);
    check(str_contains($log, '[INFO][ADMINS] access of alice removed') && str_contains($log, '[INFO][ADMINS] access of alice already removed'), 'the removal must be logged: ' . $log);
    check(preg_match('/: (200|201|204|403)\b/', $log) !== 1, 'no HTTP status code in the log: ' . $log);
};

runV2Tests('REST API v2 admins section', $tests);
