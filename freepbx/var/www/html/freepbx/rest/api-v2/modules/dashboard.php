<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libUsers.php';
require_once __DIR__ . '/../../lib/libDashboard.php';
require_once __DIR__ . '/../../lib/libCTIIntegrations.php';

const NETHVOICE_V2_DASHBOARD_COMPONENT = 'DASHBOARD';

function nethvoiceV2DashboardSnakeCase(string $name): string
{
    return strtolower(preg_replace('/(?<=[a-z0-9])([A-Z])/', '_$1', $name));
}

function nethvoiceV2DashboardLiveFields($value, $rule)
{
    if ($rule === 'scalar' || $value === null) {
        return $value;
    }
    if (isset($rule['list'])) {
        return array_map(fn($item) => nethvoiceV2DashboardLiveFields($item, $rule['list']), $value);
    }
    $fields = new stdClass();
    foreach (get_object_vars($value) as $key => $item) {
        if (isset($rule['map'])) {
            $fields->{$key} = nethvoiceV2DashboardLiveFields($item, $rule['map']);
        } else {
            $fields->{nethvoiceV2DashboardSnakeCase((string) $key)} = nethvoiceV2DashboardLiveFields($item, $rule['fields'][$key]);
        }
    }

    return $fields;
}

function nethvoiceV2DashboardLive(Response $response, string $source): Response
{
    [$status, $body] = dashboardLiveResponse($source, 'dashboardCtiGet');
    if ($status === 503) {
        nethvoiceV2Fail(503, 'the CTI server is not reachable');
    }
    if ($status !== 200) {
        nethvoiceV2Fail(502, 'the CTI server answered with an error');
    }

    return nethvoiceV2Ok($response, "live $source", [$source => nethvoiceV2DashboardLiveFields($body, DASHBOARD_LIVE_RULES[$source])]);
}

function nethvoiceV2DashboardCounters(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'dashboard counters', ['counters' => dashboardCounters('countUsers')]);
}

function nethvoiceV2DashboardCalls(Request $request, Response $response, array $args): Response
{
    $query = nethvoiceV2Query($request, ['range']);
    if (array_key_exists('range', $query) && !array_key_exists($query['range'], DASHBOARD_CALLS_RANGES)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('range', 'out_of_range', $query['range'])]);
    }
    $report = dashboardCallsReport(null);
    $calls = [
        'total' => (int) $report['total'],
        'answered' => (int) $report['answered'],
        'missed' => (int) $report['missed'],
        'invalid' => (int) $report['invalid'],
        'calls_by_hour' => array_values($report['calls_by_hour']),
    ];
    if (array_key_exists('range', $query)) {
        $history = dashboardQueueCallsReport($query['range']);
        $calls += [
            'range' => $query['range'],
            'history_start' => $history['history_start'],
            'queue_count' => $history['queue_count'],
            'queues' => $history['queues'],
        ];
    }

    return nethvoiceV2Ok($response, 'calls of today', ['calls' => $calls]);
}

function nethvoiceV2DashboardSystem(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'system information', ['system' => dashboardSystemReport()]);
}

function nethvoiceV2DashboardPhones(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'phones summary', ['phones' => dashboardPhonesReport()]);
}

function nethvoiceV2LiveExtensions(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2DashboardLive($response, 'extensions');
}

function nethvoiceV2LiveTrunks(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2DashboardLive($response, 'trunks');
}

function nethvoiceV2LiveUsers(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2DashboardLive($response, 'users');
}
