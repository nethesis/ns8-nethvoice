<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the setup section (progress of the first configuration, shared with the previous wizard) through the permission and envelope middleware against recording fakes.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_setup', [], true);
require_once __DIR__ . '/characterization/setup.stubs.php';
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
adminsSandbox($sandbox);
$library = "$sandbox/rest/lib/libSetupWizard.php";
file_put_contents($library, str_replace("'/notify/'", var_export("$run/", true), (string) file_get_contents($library), $count));
check($count === 1, 'the notification directory of the setup library was not found');
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = adminsTestApp($sandbox);

const BOSS = ['permissions' => ['superadmin'], 'username' => 'boss'];
const ROUTER = ['permissions' => ['routes'], 'username' => 'alice'];
const STATE = '/SELECT \* FROM rest_wizard/';

function restarted(array $effects): bool
{
    return in_array(['system', "/usr/sbin/asterisk -rx 'core restart when convenient' >/dev/null 2>&1"], $effects, true);
}

function stored(array $effects): ?array
{
    foreach ($effects as $effect) {
        if ($effect[0] === 'execute' && str_contains($effect[1], 'REPLACE INTO `rest_wizard`')) {
            return $effect[2];
        }
    }
    return null;
}

$tests = [];

$tests['the setup state is read by every administrator'] = function () {
    [$status, $json] = v2Call('GET', '/setup', null, ROUTER);
    check($status === 200 && $json['data'] === ['setup' => ['step' => null, 'in_progress' => true, 'country' => null]], 'not started: ' . json_encode($json));
    [, $json] = v2Call('GET', '/setup', null, ROUTER, [], ['rows' => [[STATE, [['step' => '4', 'status' => 'true']]]], 'returns' => ['Nethcti3' => ['getConfig' => fn($key, $id) => $key === 'country' && $id === 'setup' ? 'de' : false]]]);
    check($json['data'] === ['setup' => ['step' => 4, 'in_progress' => true, 'country' => 'de']], 'in progress: ' . json_encode($json));
    [, $json] = v2Call('GET', '/setup', null, ROUTER, [], ['rows' => [[STATE, [['step' => '13', 'status' => 'false']]]]]);
    check($json['data'] === ['setup' => ['step' => 13, 'in_progress' => false, 'country' => null]], 'completed: ' . json_encode($json));
    [$status, $json] = v2Call('GET', '/setup', null, ROUTER, [], ['returns' => ['Nethcti3' => ['getConfig' => function () {
        throw new RuntimeException('kvstore');
    }]]]);
    check($status === 200 && $json['data']['setup']['country'] === null, 'an unreadable country must not break the setup state: ' . json_encode($json));
};

$tests['going back to the welcome page clears the step'] = function () {
    expectV2Error(v2Call('PUT', '/setup', ['step' => null], ROUTER), 403, 'forbidden', null, 'routes administrator');
    [$status, $json, , $effects] = v2Call('PUT', '/setup', ['step' => null], BOSS);
    check($status === 200 && $json['data'] === ['setup' => ['step' => null, 'in_progress' => true]], 'not started expected: ' . json_encode($json));
    check(stored($effects) === null && in_array(['sql', 'TRUNCATE `rest_wizard`', 'query'], $effects, true), 'the row must be removed: ' . json_encode($effects));
    check(!restarted($effects), 'clearing the step must not restart anything');
};

$tests['a completed setup cannot be reopened'] = function () {
    $completed = ['rows' => [[STATE, [['step' => '13', 'status' => 'false']]]]];
    foreach ([null, 0, 4] as $step) {
        [$status, $json, , $effects] = v2Call('PUT', '/setup', ['step' => $step], BOSS, [], $completed);
        check($status === 409 && $json['data']['type'] === 'setup_completed', 'step ' . json_encode($step) . ' must be refused: ' . json_encode($json));
        check(stored($effects) === null && !in_array(['sql', 'TRUNCATE `rest_wizard`', 'query'], $effects, true), 'the completed row must stay: ' . json_encode($effects));
    }
    [$status] = v2Call('PUT', '/setup', ['step' => 5], BOSS, [], ['rows' => [[STATE, [['step' => '4', 'status' => 'true']]]]]);
    check($status === 200, 'a setup in progress must still move');
};

$tests['the PBX country of the setup is saved for every administrator'] = function () {
    $locales = ['rows' => [['/SELECT DISTINCT `locale`/', ['it', 'de']]]];
    expectV2Error(v2Call('PUT', '/setup/country', ['country' => 'de'], ROUTER, [], $locales), 403, 'forbidden', null, 'routes administrator');
    expectV2Error(v2Call('PUT', '/setup/country', [], BOSS, [], $locales), 400, 'validation_error', ['country:required'], 'no country');
    expectV2Error(v2Call('PUT', '/setup/country', ['country' => 7], BOSS, [], $locales), 400, 'validation_error', ['country:invalid_format'], 'not a string');
    expectV2Error(v2Call('PUT', '/setup/country', ['country' => 'xx'], BOSS, [], $locales), 400, 'validation_error', ['country:not_found'], 'unknown country');
    expectV2Error(v2Call('PUT', '/setup/country', ['country' => 'de', 'step' => 1], BOSS, [], $locales), 400, 'validation_error', ['step:unknown_field'], 'other field');
    [$status, $json, , $effects] = v2Call('PUT', '/setup/country', ['country' => 'de'], BOSS, [], $locales);
    check($status === 200 && $json['data'] === ['country' => 'de'], 'country expected: ' . json_encode($json));
    $saved = array_values(array_filter($effects, fn($effect) => $effect[0] === 'call' && $effect[1] === 'Nethcti3' && $effect[2] === 'setConfig'));
    check(count($saved) === 1 && $saved[0][3] === ['country', 'de', 'setup'], 'the country must be stored in the kvstore: ' . json_encode($effects));
    check(stored($effects) === null && !restarted($effects), 'saving the country must not touch the step');
};

$tests['a step is saved in the row of the previous wizard without restarting'] = function () {
    expectV2Error(v2Call('PUT', '/setup', ['step' => 4], ROUTER), 403, 'forbidden', null, 'routes administrator');
    expectV2Error(v2Call('PUT', '/setup', [], BOSS), 400, 'validation_error', ['step:required'], 'no step');
    expectV2Error(v2Call('PUT', '/setup', ['step' => '4'], BOSS), 400, 'validation_error', ['step:invalid_format'], 'string step');
    expectV2Error(v2Call('PUT', '/setup', ['step' => 13], BOSS), 400, 'validation_error', ['step:out_of_range'], 'final step');
    expectV2Error(v2Call('PUT', '/setup', ['step' => -1], BOSS), 400, 'validation_error', ['step:out_of_range'], 'negative step');
    expectV2Error(v2Call('PUT', '/setup', ['step' => 4, 'status' => 'false'], BOSS), 400, 'validation_error', ['status:unknown_field'], 'status');
    [$status, $json, , $effects] = v2Call('PUT', '/setup', ['step' => 0], BOSS);
    check($status === 200 && $json['data'] === ['setup' => ['step' => 0, 'in_progress' => true]], 'step 0 expected: ' . json_encode($json));
    check(stored($effects) === [0, 'true'] && in_array(['sql', 'TRUNCATE `rest_wizard`', 'query'], $effects, true), 'the row must be replaced: ' . json_encode($effects));
    check(!restarted($effects) && !is_file($GLOBALS['run'] . '/restart_nethcti-server'), 'saving a step must not restart anything');
};

$tests['completing the setup restarts Asterisk and the CTI services'] = function () {
    expectV2Error(v2Call('POST', '/setup/complete', null, ROUTER), 403, 'forbidden', null, 'routes administrator');
    expectV2Error(v2Call('POST', '/setup/complete', ['step' => 13], BOSS), 400, 'validation_error', ['step:unknown_field'], 'body');
    [$status, $json, , $effects] = v2Call('POST', '/setup/complete', null, BOSS);
    check($status === 200 && $json['data'] === ['setup' => ['step' => 13, 'in_progress' => false]], 'completed expected: ' . json_encode($json));
    check(restarted($effects) && stored($effects) === [13, 'false'], 'Asterisk must restart and the row must be completed: ' . json_encode($effects));
    $completion = array_values(array_filter($effects, fn($effect) => $effect[0] === 'execute' && str_contains($effect[1], 'rest_setup_completion')));
    check(count($completion) === 1 && $completion[0][1] === 'REPLACE INTO rest_setup_completion (id, completed_by, completed_at) VALUES (1, ?, ?)' && $completion[0][2][0] === 'new_ui' && preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $completion[0][2][1]) === 1, 'the new interface must be recorded as the one that completed the setup: ' . json_encode($effects));
    [, , , $effects] = v2Call('POST', '/setup/complete', null, BOSS, [], ['rows' => [[STATE, [['step' => '13', 'status' => 'false']]]]]);
    check(array_filter($effects, fn($effect) => str_contains((string) ($effect[1] ?? ''), 'rest_setup_completion')) === [], 'completing a completed setup again must keep the interface that completed it: ' . json_encode($effects));
    foreach (SETUP_WIZARD_NOTIFICATIONS as $notification) {
        check(is_file($GLOBALS['run'] . "/$notification"), "$notification must be notified");
        unlink($GLOBALS['run'] . "/$notification");
    }
};

runV2Tests('API v2 setup section', $tests);
