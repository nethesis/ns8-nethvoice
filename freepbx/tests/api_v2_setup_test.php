<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the setup section (progress of the first configuration, shared with the previous wizard) through the permission and envelope middleware against recording fakes.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_setup', [], true);
require_once __DIR__ . '/characterization/setup.stubs.php';
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
domainAdminsSandbox($sandbox);
$library = "$sandbox/rest/lib/libSetupWizard.php";
file_put_contents($library, str_replace("'/notify/'", var_export("$run/", true), (string) file_get_contents($library), $count));
check($count === 1, 'the notification directory of the setup library was not found');
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = domainAdminsTestApp($sandbox);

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
    check($status === 200 && $json['data'] === ['setup' => ['step' => null, 'in_progress' => true]], 'not started: ' . json_encode($json));
    [, $json] = v2Call('GET', '/setup', null, ROUTER, [], ['rows' => [[STATE, [['step' => '4', 'status' => 'true']]]]]);
    check($json['data'] === ['setup' => ['step' => 4, 'in_progress' => true]], 'in progress: ' . json_encode($json));
    [, $json] = v2Call('GET', '/setup', null, ROUTER, [], ['rows' => [[STATE, [['step' => '13', 'status' => 'false']]]]]);
    check($json['data'] === ['setup' => ['step' => 13, 'in_progress' => false]], 'completed: ' . json_encode($json));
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
    foreach (SETUP_WIZARD_NOTIFICATIONS as $notification) {
        check(is_file($GLOBALS['run'] . "/$notification"), "$notification must be notified");
        unlink($GLOBALS['run'] . "/$notification");
    }
};

runV2Tests('API v2 setup section', $tests);
