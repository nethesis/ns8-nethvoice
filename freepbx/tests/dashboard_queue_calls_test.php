<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Check the calls per hour of each queue shown by the dashboard: the queue log query, the hourly buckets, the series and the cache.

function check($condition, $message) {
    if (!$condition) throw new RuntimeException($message);
}

class FakeQueueStatement {
    public function __construct(private string $sql) {}
    public function execute($parameters = []) {
        FakeQueueDatabase::$executed[] = [$this->sql, $parameters];
        return true;
    }
    public function fetchAll($mode = null) {
        check($mode === PDO::FETCH_ASSOC, 'the queue queries must be read as rows');
        return $this->sql === DASHBOARD_QUEUE_NAMES_QUERY ? FakeQueueDatabase::$names : FakeQueueDatabase::$entries;
    }
}

class FakeQueueDatabase {
    public static array $executed = [];
    public static array $names = [];
    public static array $entries = [];
    public function prepare($sql) { return new FakeQueueStatement($sql); }
    public function query($sql) {
        check($sql === DASHBOARD_CALLS_OLDEST_QUERY, 'unexpected query');
        return new class {
            public function fetchColumn() { return '2026-01-01 00:00:00'; }
        };
    }
}

class FreePBX {
    public static function Database() { return new FakeQueueDatabase(); }
}

define('ADMINPHONE_ACCOUNTCODE', 'nv-admin');
require __DIR__ . '/../var/www/html/freepbx/rest/lib/libDashboard.php';

$temporary = rtrim(getenv('TMPDIR') ?: '/tmp', '/') . '/dashboard_queue_calls_test_' . getmypid();
mkdir($temporary, 0700);
putenv("TMPDIR=$temporary");

$sql = DASHBOARD_QUEUE_CALLS_PER_HOUR_QUERY;
check(substr_count($sql, "event = 'ENTERQUEUE'") === 2, 'a call must be counted when it enters a queue, in both queue logs');
check(str_contains($sql, 'FROM asteriskcdrdb.queue_log') && str_contains($sql, 'FROM asteriskcdrdb.queue_log_history'), 'the entries moved to the history by the reports must be counted too');
check(substr_count($sql, 'time >= ? AND time < ?') === 2, 'both queue logs must be read by their indexed time');
check(str_contains($sql, 'UNION ALL') && str_contains($sql, 'COUNT(DISTINCT callid)'), 'an entry copied to the history and not deleted yet must be counted once');
check(str_ends_with($sql, 'GROUP BY local_hour, queue') && substr_count($sql, 'LEFT(time, 13) AS local_hour') === 2, 'the entries must be grouped by local hour and queue in one query');
check(substr_count($sql, '?') === 4, 'the query must have the read period of both queue logs');
check(DASHBOARD_QUEUE_NAMES_QUERY === 'SELECT extension, descr FROM asterisk.queues_config', 'the names must come from the queues');

$rome = new DateTimeZone('Europe/Rome');
$at = fn($local) => (new DateTimeImmutable($local, $rome))->getTimestamp();

check(dashboardQueueBucketValid([]) && dashboardQueueBucketValid(['401' => 2, 402 => 1]), 'an hour may have no queues or the calls of each queue');
foreach ([null, 3, ['401' => 0], ['401' => '2'], ['' => 1], ['401' => -1]] as $invalid) {
    check(!dashboardQueueBucketValid($invalid), 'an invalid hour must be refused: ' . json_encode($invalid));
}

$first = $at('2026-11-18 08:00');
$asked = [];
$rows = [
    ['local_hour' => '2026-11-18 07', 'queue' => '401', 'calls' => '9'],
    ['local_hour' => '2026-11-18 08', 'queue' => '401', 'calls' => '2'],
    ['local_hour' => '2026-11-18 08', 'queue' => '402', 'calls' => '1'],
    ['local_hour' => '2026-11-18 10', 'queue' => '402', 'calls' => 5],
    ['local_hour' => '2026-11-18 10', 'queue' => '', 'calls' => '3'],
    ['local_hour' => '2026-11-18 11', 'queue' => '403', 'calls' => '0'],
    ['local_hour' => '2026-11-18 13', 'queue' => '401', 'calls' => '4'],
];
$query = function ($since, $until) use (&$asked, &$rows) {
    $asked[] = [$since, $until];
    return $rows;
};
$buckets = dashboardCountQueueCallsPerHour($query, $first, $first, $first + 3 * 3600, $rome);
check($asked === [['2026-11-18 08:00:00', '2026-11-18 13:00:00']], 'the queue log must be read from the first counted hour, in the PBX local time');
check($buckets === [
    $first => ['401' => 2, '402' => 1],
    $first + 3600 => [],
    $first + 7200 => ['402' => 5],
    $first + 10800 => [],
], 'every hour must have the calls of each queue, without empty queues, zeros or other hours');

$asked = [];
$rows = [
    ['local_hour' => '2026-10-25 02', 'queue' => '401', 'calls' => '2'],
    ['local_hour' => '2026-10-25 03', 'queue' => '401', 'calls' => '1'],
];
$dst = $at('2026-10-25 01:00');
$buckets = dashboardCountQueueCallsPerHour($query, $dst, $dst, $dst + 3 * 3600, $rome);
check($buckets[$dst + 3600] === ['401' => 2] && $buckets[$dst + 7200] === [] && $buckets[$dst + 10800] === ['401' => 1], 'the repeated hour of the change to winter time must be counted once, in its first occurrence');

$asked = [];
$rows = [];
$week = $at('2026-11-11 14:00');
dashboardCountQueueCallsPerHour($query, $week, $week, $week + 167 * 3600, $rome);
check(count($asked) === 8 && $asked[0][0] === '2026-11-11 14:00:00' && end($asked)[1] === '2026-11-18 15:00:00', 'a week must be read one day per query');

$buckets = [
    $first => ['401' => 2, '402' => 1],
    $first + 3600 => [],
    $first + 7200 => ['402' => 5, '410' => 1],
    $first + 10800 => ['403' => 1, '401' => 1],
];
$names = ['401' => 'Sales', '402' => 'Support', '403' => '  ', '404' => 'Unused'];
$queues = dashboardQueueCallsSeries($buckets, $first, 4, null, $names);
check(array_column($queues, 'id') === ['402', '401', '403', '410'], 'the queues must be ordered by calls, then by number, and queues without calls left out');
check(array_column($queues, 'total') === [6, 3, 1, 1], 'each queue must have its calls of the range');
check(array_column($queues, 'name') === ['Support', 'Sales', null, null], 'a queue without a name or deleted must have no name');
check(array_keys($queues[0]) === ['id', 'name', 'total', 'series'] && array_keys($queues[0]['series'][0]) === ['time', 'calls'], 'a queue must have its id, name, total and series of time and calls');
check(array_column($queues[0]['series'], 'time') === [$first, $first + 3600, $first + 7200, $first + 10800], 'each point must be the start of its hour, oldest first');
check(array_column($queues[0]['series'], 'calls') === [1, 0, 5, 0] && array_column($queues[1]['series'], 'calls') === [2, 0, 0, 1], 'every hour must have the calls of the queue, 0 without calls');
$partial = dashboardQueueCallsSeries($buckets, $first, 4, $first + 3600 + 1200, $names);
check(array_column($partial[0]['series'], 'calls') === [null, 0, 5, 0] && $partial[0]['total'] === 6, 'hours ended before the oldest call must be null');
check(dashboardQueueCallsSeries([], $first, 4, null, $names) === [], 'no calls must give no queues');
check(dashboardQueueCallsSeries([$first - 3600 => ['401' => 7]], $first, 4, null, $names) === [], 'the calls before the range must be ignored');
$tied = dashboardQueueCallsSeries([$first => ['1000' => 1, '900' => 1, '99' => 1]], $first, 1, null, []);
check(array_column($tied, 'id') === ['99', '900', '1000'], 'queues with the same calls must be ordered by number');

$cacheFile = "$temporary/queue-calls-cache.json";
$asked = [];
$namesRead = 0;
$readNames = function () use (&$namesRead, &$names) {
    $namesRead++;
    return $names;
};
$history = fn($now) => dashboardQueueCallsHistory('24h', $now, $rome, $query, fn() => '2026-11-01 09:12:00', $readNames, $cacheFile);
$now = $at('2026-11-18 10:20');
$rows = [
    ['local_hour' => '2026-11-17 11', 'queue' => '401', 'calls' => '2'],
    ['local_hour' => '2026-11-18 09', 'queue' => '402', 'calls' => '3'],
    ['local_hour' => '2026-11-18 10', 'queue' => '401', 'calls' => '1'],
];
$result = $history($now);
check(array_keys($result) === ['history_start', 'queue_count', 'queues'], 'the history must have its start, the number of queues and the queues');
check($result['history_start'] === $at('2026-11-01 09:12:00'), 'the history must start at the oldest call');
check($result['queue_count'] === 4, 'the number of queues must count every configured queue');
check(array_column($result['queues'], 'id') === ['401', '402'] && array_column($result['queues'], 'total') === [3, 3], 'the queues must have their calls of the range');
check(count($result['queues'][0]['series']) === 24 && $result['queues'][0]['series'][0]['time'] === $at('2026-11-17 11:00') && end($result['queues'][0]['series'])['time'] === $at('2026-11-18 10:00'), 'the 24 hours range must end with the current hour');
check($asked === [['2026-11-17 11:00:00', '2026-11-18 12:00:00']], 'the first request must read the whole period');

$asked = [];
$names['401'] = 'Sales team';
$cached = $history($now + 120);
check($asked === [] && $cached['queues'][0]['name'] === 'Sales team' && $namesRead === 2, 'a cached history must not read the queue log again, but the names must be current');

$asked = [];
$rows = [['local_hour' => '2026-11-18 09', 'queue' => '402', 'calls' => '3'], ['local_hour' => '2026-11-18 10', 'queue' => '401', 'calls' => '4']];
$refreshed = $history($now + 400);
check($asked === [['2026-11-18 04:00:00', '2026-11-18 12:00:00']], 'a stale cache must read only the last six hours');
check(array_column($refreshed['queues'], 'total') === [6, 3] && $refreshed['queues'][0]['id'] === '401', 'a refresh must keep the older hours and replace the recent ones');

file_put_contents($cacheFile, json_encode(['zone' => 'Europe/Rome', 'time' => $now, 'full_time' => $now, 'current' => $at('2026-11-18 10:00'), 'history_start' => null, 'buckets' => array_fill_keys(range($at('2026-11-17 11:00'), $at('2026-11-18 10:00'), 3600), 3)]));
$asked = [];
$history($now + 60);
check(count($asked) === 1, 'a cache of total calls must not be read as calls per queue');

$calls = "$temporary/calls-cache.json";
$entry = ['zone' => 'Europe/Rome', 'time' => $now, 'current' => $at('2026-11-18 10:00'), 'history_start' => null, 'buckets' => array_fill_keys(range($at('2026-11-17 11:00'), $at('2026-11-18 10:00'), 3600), ['401' => 1])];
file_put_contents($calls, json_encode($entry));
check(dashboardReadCallsCache($calls, $rome, $at('2026-11-17 11:00'), $at('2026-11-18 10:00'), $now) === null, 'a cache of calls per queue must not be read as total calls');
check(dashboardReadCallsCache($calls, $rome, $at('2026-11-17 11:00'), $at('2026-11-18 10:00'), $now, 'dashboardQueueBucketValid') !== null, 'a cache of calls per queue must be read back');

FakeQueueDatabase::$entries = [['local_hour' => (new DateTimeImmutable())->format('Y-m-d H'), 'queue' => '401', 'calls' => '2']];
FakeQueueDatabase::$names = [['extension' => '401', 'descr' => 'Sales'], ['extension' => '402', 'descr' => 'Support']];
$report = dashboardQueueCallsReport('24h');
check($report['queue_count'] === 2 && count($report['queues']) === 1 && $report['queues'][0]['name'] === 'Sales', 'the report must read the queue log and the names of the queues');
check(end($report['queues'][0]['series'])['calls'] === 2, 'the current hour must have its calls');
[$read, $parameters] = FakeQueueDatabase::$executed[0];
check($read === DASHBOARD_QUEUE_CALLS_PER_HOUR_QUERY && count($parameters) === 4 && $parameters[0] === $parameters[2] && $parameters[1] === $parameters[3], 'both queue logs must be read in the same period');
check(is_file("$temporary/nethvoice-dashboard-queue-calls-24h.json"), 'the queue history must be cached per range, apart from the total calls');

array_map('unlink', glob("$temporary/*"));
rmdir($temporary);

echo "dashboard queue calls tests passed\n";
