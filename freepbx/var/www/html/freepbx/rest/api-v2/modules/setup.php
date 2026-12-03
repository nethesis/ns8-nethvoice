<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/account.php';
require_once __DIR__ . '/../../lib/libSetupWizard.php';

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

    return nethvoiceV2Ok($response, 'setup state read', ['setup' => nethvoiceV2SetupRead()]);
}

function nethvoiceV2SaveSetupStep(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['step']);
    $step = $body['step'] ?? null;
    if (!array_key_exists('step', $body)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('step', 'required')]);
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
