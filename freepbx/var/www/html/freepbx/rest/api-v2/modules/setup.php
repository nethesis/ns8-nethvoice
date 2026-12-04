<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/account.php';
require_once __DIR__ . '/../../lib/libSetupWizard.php';
require_once __DIR__ . '/../../lib/libRoutes.php';

const NETHVOICE_V2_SETUP_COMPONENT = 'SETUP';
const NETHVOICE_V2_SETUP_LAST_STEP = 12;

function nethvoiceV2SetupRead(): array
{
    $rows = setupWizardRows();
    $row = is_array($rows) && $rows ? reset($rows) : null;
    if (!is_array($row)) {
        return ['step' => null, 'in_progress' => true];
    }
    $status = $row['status'] ?? null;

    return [
        'step' => is_numeric($row['step'] ?? null) ? (int) $row['step'] : null,
        'in_progress' => $status === true || $status === 1 || in_array(strtolower(trim((string) $status)), ['true', '1'], true),
    ];
}

function nethvoiceV2SetupState(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'setup state read', ['setup' => nethvoiceV2SetupRead() + ['country' => setupWizardCountry()]]);
}

function nethvoiceV2SaveSetupStep(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['step']);
    $step = $body['step'] ?? null;
    if (!array_key_exists('step', $body)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('step', 'required')]);
    }
    $current = nethvoiceV2SetupRead();
    if (!$current['in_progress']) {
        nethvoiceV2Fail(409, 'the setup is already completed', 'setup_completed');
    }
    if ($step === null) {
        setupWizardClear();
        nethvoiceV2Log('INFO', NETHVOICE_V2_SETUP_COMPONENT, 'setup step cleared');

        return nethvoiceV2Ok($response, 'setup step cleared', ['setup' => ['step' => null, 'in_progress' => true]]);
    }
    if (!is_int($step)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('step', 'invalid_format', is_scalar($step) ? $step : null)]);
    }
    if ($step < 0 || $step > NETHVOICE_V2_SETUP_LAST_STEP) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('step', 'out_of_range', $step)]);
    }
    if (!setupWizardStore($step, 'true')) {
        nethvoiceV2Fail(500, 'cannot save the setup step');
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_SETUP_COMPONENT, "setup step $step saved");

    return nethvoiceV2Ok($response, 'setup step saved', ['setup' => ['step' => $step, 'in_progress' => true]]);
}

function nethvoiceV2SaveSetupCountry(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['country']);
    $country = $body['country'] ?? null;
    if ($country === null || $country === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('country', 'required')]);
    }
    if (!is_string($country)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('country', 'invalid_format', is_scalar($country) ? $country : null)]);
    }
    if (!in_array($country, outboundRoutesLocales(), true)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('country', 'not_found', $country)]);
    }
    setupWizardStoreCountry($country);
    nethvoiceV2Log('INFO', NETHVOICE_V2_SETUP_COMPONENT, "setup country $country saved");

    return nethvoiceV2Ok($response, 'setup country saved', ['country' => $country]);
}

function nethvoiceV2CompleteSetup(Request $request, Response $response, array $args): Response
{
    nethvoiceV2AccountNoBody($request);
    setupWizardRestartServices();
    if (!setupWizardStore(SETUP_WIZARD_FINAL_STEP, 'false')) {
        nethvoiceV2Fail(500, 'cannot complete the setup');
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_SETUP_COMPONENT, 'setup completed, asterisk restart requested');

    return nethvoiceV2Ok($response, 'setup completed', ['setup' => ['step' => SETUP_WIZARD_FINAL_STEP, 'in_progress' => false]]);
}
