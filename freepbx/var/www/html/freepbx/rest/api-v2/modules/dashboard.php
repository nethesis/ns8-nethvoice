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
require_once __DIR__ . '/../../lib/libCTIGroups.php';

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

function nethvoiceV2DashboardLiveData(string $source)
{
    [$status, $body] = dashboardLiveResponse($source, 'dashboardCtiGet');
    if ($status === 503) {
        nethvoiceV2Fail(503, 'the CTI server is not reachable');
    }
    if ($status !== 200) {
        nethvoiceV2Fail(502, 'the CTI server answered with an error');
    }

    return nethvoiceV2DashboardLiveFields($body, DASHBOARD_LIVE_RULES[$source]);
}

function nethvoiceV2DashboardLive(Response $response, string $source): Response
{
    return nethvoiceV2Ok($response, "live $source", [$source => nethvoiceV2DashboardLiveData($source)]);
}

function nethvoiceV2DashboardCounters(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'dashboard counters', ['counters' => dashboardCounters('countUsers')]);
}

function nethvoiceV2DashboardTodayCalls(): array
{
    $report = dashboardCallsReport(null);

    return [
        'total' => (int) $report['total'],
        'answered' => (int) $report['answered'],
        'missed' => (int) $report['missed'],
        'invalid' => (int) $report['invalid'],
        'calls_by_hour' => array_values($report['calls_by_hour']),
    ];
}

function nethvoiceV2DashboardCalls(Request $request, Response $response, array $args): Response
{
    $query = nethvoiceV2Query($request, ['range']);
    if (array_key_exists('range', $query) && !array_key_exists($query['range'], DASHBOARD_CALLS_RANGES)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('range', 'out_of_range', $query['range'])]);
    }
    $calls = nethvoiceV2DashboardTodayCalls();
    if (array_key_exists('range', $query)) {
        $history = dashboardQueueCallsReport($query['range']);
        $calls += [
            'range' => $query['range'],
            'history_start' => $history['history_start'],
            'queue_count' => $history['queue_count'],
            'series_start' => $history['queues'][0]['series'][0]['time'] ?? null,
            'queues' => array_map(fn($queue) => array_replace($queue, ['series' => array_values(array_filter(
                $queue['series'],
                fn($point) => ($point['calls'] ?? 0) > 0
            ))]), $history['queues']),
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

/**
 * Everything the dashboard shows at its first load, in one request: the same
 * data as /dashboard/counters, /dashboard/calls, /dashboard/system,
 * /dashboard/phones, the number of /groups and /live/{extensions,trunks,users}.
 * A part that cannot be read is null and the dashboard reads it from its own
 * route; when the CTI server is not reachable the other live parts are not tried.
 */
function nethvoiceV2DashboardOverview(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $parts = [
        'counters' => fn() => dashboardCounters('countUsers'),
        'groups' => fn() => count(ctiGroupsList(FreePBX::Database())),
        'calls' => 'nethvoiceV2DashboardTodayCalls',
        'system' => 'dashboardSystemReport',
        'phones' => 'dashboardPhonesReport',
        'live_extensions' => fn() => nethvoiceV2DashboardLiveData('extensions'),
        'live_trunks' => fn() => nethvoiceV2DashboardLiveData('trunks'),
        'live_users' => fn() => nethvoiceV2DashboardLiveData('users'),
    ];
    $overview = [];
    $ctiUnreachable = false;
    foreach ($parts as $name => $read) {
        $overview[$name] = null;
        if ($ctiUnreachable && str_starts_with($name, 'live_')) {
            continue;
        }
        try {
            $overview[$name] = $read();
        } catch (NethvoiceV2Error $e) {
            $ctiUnreachable = $ctiUnreachable || $e->status() === 503;
            nethvoiceV2Log('WARNING', NETHVOICE_V2_DASHBOARD_COMPONENT, "overview: $name not available");
        } catch (Throwable $e) {
            nethvoiceV2Log('ERROR', NETHVOICE_V2_DASHBOARD_COMPONENT, "overview: $name failed: " . $e->getMessage());
        }
    }

    return nethvoiceV2Ok($response, 'dashboard overview', ['overview' => $overview]);
}
