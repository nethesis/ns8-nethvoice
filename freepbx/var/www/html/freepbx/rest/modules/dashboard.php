<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../lib/libDashboard.php';

$app->get('/dashboard/calls', function (Request $request, Response $response) {
    try {
        $range = dashboardCallsRange($request->getQueryParams());
    } catch (InvalidArgumentException $e) {
        return jsonResponse($response, ['message' => 'range must be one of ' . implode(', ', array_keys(DASHBOARD_CALLS_RANGES))], 400);
    }
    try {
        return jsonResponse($response, dashboardCallsReport($range), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, 'An error occurred', 500);
    }
});

$app->get('/dashboard/system', function (Request $request, Response $response) {
    try {
        return jsonResponse($response, dashboardSystemReport(), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, 'An error occurred', 500);
    }
});

$app->get('/dashboard/phones', function (Request $request, Response $response) {
    try {
        return jsonResponse($response, dashboardPhonesReport(), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, 'An error occurred', 500);
    }
});

$app->get('/dashboard/live/extensions', function (Request $request, Response $response) {
    return dashboardLiveJson($response, 'extensions');
});

$app->get('/dashboard/live/trunks', function (Request $request, Response $response) {
    return dashboardLiveJson($response, 'trunks');
});

$app->get('/dashboard/live/users', function (Request $request, Response $response) {
    return dashboardLiveJson($response, 'users');
});
