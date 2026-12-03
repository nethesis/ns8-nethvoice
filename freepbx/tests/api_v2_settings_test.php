<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the settings section (default language of the PBX) through the permission and envelope middleware against recording fakes.

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_settings', [], true);
require_once __DIR__ . '/characterization/domain-admins.stubs.php';
domainAdminsSandbox($sandbox);
require_once "$sandbox/rest/api-v2/bootstrap.php";
$app = domainAdminsTestApp($sandbox);
$amp_conf = ['AS_OVERRIDE_READONLY' => true];

const BOSS = ['permissions' => ['superadmin'], 'username' => 'boss'];
const ROUTER = ['permissions' => ['routes'], 'username' => 'alice'];

$tests = [];

$tests['the default language is set only by the superadmin, to an available language'] = function () {
    expectV2Error(v2Call('PUT', '/settings/language', ['language' => 'it'], ROUTER), 403, 'forbidden', null, 'routes administrator');
    expectV2Error(v2Call('PUT', '/settings/language', [], BOSS), 400, 'validation_error', ['language:required'], 'no language');
    expectV2Error(v2Call('PUT', '/settings/language', ['language' => "it\n"], BOSS), 400, 'validation_error', ['language:not_found'], 'control character');
    expectV2Error(v2Call('PUT', '/settings/language', ['language' => 'de'], BOSS), 400, 'validation_error', ['language:not_found'], 'unavailable language');
    expectV2Error(v2Call('PUT', '/settings/language', ['lang' => 'it'], BOSS), 400, 'validation_error', ['lang:unknown_field'], 'v1 field');
    [$status, $json, , $effects] = v2Call('PUT', '/settings/language', ['language' => 'en'], BOSS);
    check($status === 200 && $json['data'] === ['language' => 'en'], 'english expected: ' . json_encode($json));
    check($effects === [
        ['call', 'Soundlang', 'setLanguage', ['en']],
        ['call', 'Core.config', 'set_conf_values', [['TONEZONE' => 'us'], true, true]],
        ['system', '/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &'],
    ], 'the language, the tone zone and the apply expected: ' . json_encode($effects));
    [, , , $effects] = v2Call('PUT', '/settings/language', ['language' => 'it'], BOSS);
    check($effects[1] === ['call', 'Core.config', 'set_conf_values', [['TONEZONE' => 'it'], true, true]], 'italian tone zone expected');
};

runV2Tests('API v2 settings section', $tests);
