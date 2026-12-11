<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;

if (!defined('ADMINPHONE_ACCOUNTCODE')) {
    include_once __DIR__ . '/libAdminPhone.php';
}

const DASHBOARD_CALLS_QUERY = "SELECT
        MAX(disposition = 'ANSWERED') AS answered,
        MAX(disposition IN ('NO ANSWER', 'BUSY')) AS missed,
        HOUR(MIN(calldate)) AS hour
    FROM asteriskcdrdb.cdr
    WHERE calldate >= ? AND calldate < ? AND dst NOT LIKE '*%'
    GROUP BY COALESCE(NULLIF(linkedid, ''), uniqueid)
    HAVING MAX(accountcode = ? OR peeraccount = ?) = 0";

function dashboardSummarizeCalls(array $calls, int $hours): array
{
    $summary = [
        'total' => 0,
        'answered' => 0,
        'missed' => 0,
        'invalid' => 0,
        'calls_by_hour' => array_fill(0, $hours, 0),
    ];

    foreach ($calls as $call) {
        $summary['total']++;
        if ((int) $call['answered']) {
            $summary['answered']++;
        } elseif ((int) $call['missed']) {
            $summary['missed']++;
        } else {
            $summary['invalid']++;
        }

        $hour = (int) $call['hour'];
        if ($hour >= 0 && $hour < $hours) {
            $summary['calls_by_hour'][$hour]++;
        }
    }

    return $summary;
}

function dashboardParseRelease(?string $imageUrl): ?string
{
    $reference = explode('@', trim((string) $imageUrl), 2)[0];
    $separator = strrpos($reference, ':');
    if ($separator === false || strpos($reference, '/', $separator) !== false) {
        return null;
    }
    $tag = substr($reference, $separator + 1);
    return $tag === '' ? null : $tag;
}

function dashboardParseUptime(string $uptime): int
{
    $seconds = explode(' ', trim($uptime))[0];
    if (!is_numeric($seconds)) {
        throw new UnexpectedValueException('Invalid uptime');
    }
    return max(0, (int) floor((float) $seconds));
}

function dashboardParseLoadAverage(string $loadavg): float
{
    $load = explode(' ', trim($loadavg))[0];
    if (!is_numeric($load)) {
        throw new UnexpectedValueException('Invalid load average');
    }
    return max(0.0, (float) $load);
}

function dashboardParseMemoryUsedPercent(string $meminfo): float
{
    $values = [];
    foreach (explode("\n", $meminfo) as $line) {
        if (preg_match('/^(\w+):\s+(\d+)/', $line, $matches)) {
            $values[$matches[1]] = (int) $matches[2];
        }
    }
    $total = $values['MemTotal'] ?? 0;
    $available = $values['MemAvailable'] ?? null;
    if ($total <= 0 || $available === null) {
        throw new UnexpectedValueException('Invalid memory information');
    }
    $used = min($total, max(0, $total - $available));
    return round($used / $total * 100, 1);
}

function dashboardReadProcFile(string $path): string
{
    $content = @file_get_contents($path);
    if ($content === false) {
        throw new RuntimeException("Cannot read $path");
    }
    return $content;
}

function dashboardSystemInfo(?string $imageUrl, string $procDirectory = '/proc'): array
{
    return [
        'release' => dashboardParseRelease($imageUrl),
        'uptime_seconds' => dashboardParseUptime(dashboardReadProcFile("$procDirectory/uptime")),
        'load_average' => dashboardParseLoadAverage(dashboardReadProcFile("$procDirectory/loadavg")),
        'memory_used_percent' => dashboardParseMemoryUsedPercent(dashboardReadProcFile("$procDirectory/meminfo")),
    ];
}

const DASHBOARD_PHONE_STATUSES = ['provisioned', 'pending', 'unassigned', 'failed', 'unknown'];
const DASHBOARD_PHONES_CACHE_TTL = 30;
const DASHBOARD_PHONES_CONCURRENCY = 20;

function dashboardNormalizeMac($mac): ?string
{
    $compact = strtoupper(str_replace([':', '-', '.'], '', trim((string) $mac)));
    return preg_match('/^[0-9A-F]{12}$/', $compact) ? $compact : null;
}

function dashboardPhoneAssignments(array $rows): array
{
    $assignments = [];
    foreach ($rows as $row) {
        $mac = dashboardNormalizeMac($row['mac'] ?? null);
        if ($mac === null) {
            continue;
        }
        $assignments[$mac] = $assignments[$mac] ?? [];
        $extension = trim((string) ($row['extension'] ?? ''));
        if ($extension !== '') {
            $assignments[$mac][] = $extension;
        }
    }
    return $assignments;
}

function dashboardRegisteredExtensions(array $astdbKeys): array
{
    $registered = [];
    foreach ($astdbKeys as $key) {
        if (preg_match('#^/registrar/contact/([^;/]+);@#', (string) $key, $matches)) {
            $registered[$matches[1]] = true;
        }
    }
    return $registered;
}

function dashboardPhoneStatus(array $extensions, $details, array $registered): string
{
    if (!$extensions) {
        return 'unassigned';
    }
    foreach ($extensions as $extension) {
        if (isset($registered[$extension])) {
            return 'provisioned';
        }
    }
    if (!is_array($details) || empty($details['tok2'])) {
        return 'unknown';
    }
    if (!empty($details['tok1'])) {
        return 'pending';
    }
    return 'failed';
}

function dashboardSummarizePhones(array $inventory, array $assignments, array $details, array $registered): array
{
    $summary = array_fill_keys(DASHBOARD_PHONE_STATUSES, 0);
    foreach ($inventory as $phone) {
        $mac = dashboardNormalizeMac(is_array($phone) ? ($phone['mac'] ?? null) : null);
        $status = $mac === null
            ? 'unknown'
            : dashboardPhoneStatus($assignments[$mac] ?? [], $details[$mac] ?? null, $registered);
        $summary[$status]++;
    }
    $summary['total'] = count($inventory);
    return $summary;
}

function dashboardFetchJson(array $urls, array $headers, int $timeout): array
{
    $multi = curl_multi_init();
    $handles = [];
    foreach ($urls as $key => $url) {
        $handle = curl_init($url);
        curl_setopt_array($handle, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_CONNECTTIMEOUT => 2,
            CURLOPT_TIMEOUT => $timeout,
        ]);
        curl_multi_add_handle($multi, $handle);
        $handles[$key] = $handle;
    }

    do {
        $status = curl_multi_exec($multi, $running);
        if ($running && curl_multi_select($multi, 1.0) === -1) {
            usleep(10000);
        }
    } while ($running && $status === CURLM_OK);

    $results = [];
    foreach ($handles as $key => $handle) {
        $body = curl_multi_getcontent($handle);
        $decoded = curl_getinfo($handle, CURLINFO_HTTP_CODE) === 200 && is_string($body)
            ? json_decode($body, true)
            : null;
        $results[$key] = is_array($decoded) ? $decoded : null;
        curl_multi_remove_handle($multi, $handle);
        curl_close($handle);
    }
    curl_multi_close($multi);
    return $results;
}

// Tancredi on its local port, as TancrediKeyLabelsClient and nethcti3 reach it: never through the public
// host name, which may not resolve from inside the container.
function dashboardTancrediSettings(): array
{
    global $config;
    $port = getenv('TANCREDIPORT') ?: ($config['settings']['tancredi_port'] ?? '');
    $secret = $config['settings']['secretkey'] ?? ($_ENV['NETHVOICESECRETKEY'] ?? getenv('NETHVOICESECRETKEY'));
    $passwordHash = FreePBX::Database()
        ->query("SELECT `password_sha1` FROM `ampusers` WHERE `username` = 'admin'")
        ->fetchColumn();
    if (empty($port) || !ctype_digit((string) $port) || empty($secret) || empty($passwordHash)) {
        throw new RuntimeException('Missing Tancredi credentials');
    }
    return [
        'url' => "http://127.0.0.1:$port/tancredi/api/v1",
        'headers' => [
            'Accept: application/json;charset=utf-8',
            'user: admin',
            'secretkey: ' . sha1("admin{$passwordHash}{$secret}"),
        ],
    ];
}

// Every phone of the inventory of the database counted as unknown: the summary when Tancredi cannot answer.
function dashboardUnknownPhones(array $assignments): array
{
    $summary = array_fill_keys(DASHBOARD_PHONE_STATUSES, 0);
    $summary['unknown'] = count($assignments);
    $summary['total'] = count($assignments);
    return $summary;
}

/**
 * The phone summary. Tancredi unreachable or not configured degrades to a partial summary (the phones of
 * the database, all unknown), never to an error: a partial summary is not cached. $settings and $fetch
 * are for the test.
 */
function dashboardLoadPhoneSummary(?callable $settings = null, ?callable $fetch = null, ?array $rows = null, ?array $registered = null): array
{
    global $astman;
    $settings = $settings ?? 'dashboardTancrediSettings';
    $fetch = $fetch ?? 'dashboardFetchJson';
    $rows = $rows ?? FreePBX::Database()
        ->query('SELECT `mac`, `extension` FROM `rest_devices_phones` WHERE `mac` IS NOT NULL')
        ->fetchAll(PDO::FETCH_ASSOC);
    $assignments = dashboardPhoneAssignments($rows);

    try {
        $tancredi = $settings();
        $results = $fetch(['phones' => "{$tancredi['url']}/phones"], $tancredi['headers'], 5);
        $inventory = is_array($results) ? ($results['phones'] ?? null) : null;
    } catch (Throwable $e) {
        error_log('[WARNING][DASHBOARD] phone summary: ' . $e->getMessage());
        return dashboardUnknownPhones($assignments);
    }
    if (!is_array($inventory)) {
        error_log('[WARNING][DASHBOARD] phone summary: cannot read the phones from Tancredi');
        return dashboardUnknownPhones($assignments);
    }

    $urls = [];
    foreach ($inventory as $phone) {
        $mac = dashboardNormalizeMac(is_array($phone) ? ($phone['mac'] ?? null) : null);
        if ($mac !== null && !empty($assignments[$mac])) {
            $urls[$mac] = "{$tancredi['url']}/phones/" . implode('-', str_split($mac, 2));
        }
    }
    $details = [];
    foreach (array_chunk($urls, DASHBOARD_PHONES_CONCURRENCY, true) as $chunk) {
        $details += $fetch($chunk, $tancredi['headers'], 5);
    }

    if ($registered === null) {
        $registered = [];
        try {
            if (empty($astman->memAstDB)) {
                $astman->LoadAstDB();
            }
            $registered = dashboardRegisteredExtensions(array_keys((array) $astman->getDBCache()));
        } catch (Throwable $e) {
            error_log('[WARNING][DASHBOARD] phone summary: cannot read the registrations: ' . $e->getMessage());
        }
    }

    return dashboardSummarizePhones($inventory, $assignments, $details, $registered);
}

function dashboardCachedPhoneSummary(callable $load, string $cacheFile, int $ttl, ?int $now = null): array
{
    $now = $now ?? time();
    $cached = @file_get_contents($cacheFile);
    if ($cached !== false) {
        $entry = json_decode($cached, true);
        if (is_array($entry) && is_int($entry['time'] ?? null) && is_array($entry['summary'] ?? null)
            && is_int($entry['summary']['total'] ?? null)
            && $now - $entry['time'] >= 0 && $now - $entry['time'] < $ttl) {
            return $entry['summary'];
        }
    }

    $summary = $load();
    if (($summary['unknown'] ?? 0) > 0) {
        return $summary;
    }
    $temporary = @tempnam(dirname($cacheFile), 'phones');
    if ($temporary !== false) {
        if (@file_put_contents($temporary, json_encode(['time' => $now, 'summary' => $summary])) === false
            || !@rename($temporary, $cacheFile)) {
            @unlink($temporary);
        }
    }
    return $summary;
}

const DASHBOARD_CALLS_RANGES = ['24h' => 24, '7d' => 168, '15d' => 360];
const DASHBOARD_CALLS_HISTORY_TTL = 300;
const DASHBOARD_CALLS_MARGIN = 21600;
const DASHBOARD_CALLS_CHUNK = 86400;
const DASHBOARD_CALLS_FULL_REFRESH = 86400;
const DASHBOARD_CALLS_PER_HOUR_QUERY = "SELECT DATE_FORMAT(started, '%Y-%m-%d %H') AS local_hour, COUNT(*) AS calls
    FROM (
        SELECT COALESCE(NULLIF(linkedid, ''), uniqueid) AS id, MIN(calldate) AS started
        FROM asteriskcdrdb.cdr
        WHERE calldate >= ? AND calldate < ? AND dst NOT LIKE '*%'
        GROUP BY id
        HAVING MAX(accountcode = ? OR peeraccount = ?) = 0
    ) AS calls
    WHERE (NOT EXISTS (
        SELECT 1 FROM asteriskcdrdb.cdr AS leg
        WHERE leg.linkedid = calls.id AND (leg.calldate < ? OR leg.calldate >= ?)
    ) OR NOT EXISTS (
        SELECT 1 FROM asteriskcdrdb.cdr AS leg
        WHERE leg.linkedid = calls.id AND leg.linkedid <> ''
            AND (leg.calldate < ? OR leg.calldate >= ?) AND leg.dst NOT LIKE '*%'
            AND (leg.calldate < ? OR leg.accountcode = ? OR leg.peeraccount = ?)
    )) AND NOT EXISTS (
        SELECT 1 FROM asteriskcdrdb.cdr AS leg
        WHERE leg.uniqueid = calls.id AND leg.linkedid = ''
            AND (leg.calldate < ? OR leg.calldate >= ?) AND leg.dst NOT LIKE '*%'
            AND (leg.calldate < ? OR leg.accountcode = ? OR leg.peeraccount = ?)
    )
    GROUP BY local_hour";
const DASHBOARD_CALLS_OLDEST_QUERY = 'SELECT MIN(calldate) FROM asteriskcdrdb.cdr';
const DASHBOARD_QUEUE_CALLS_PER_HOUR_QUERY = "SELECT local_hour, queue, COUNT(DISTINCT callid) AS calls
    FROM (
        SELECT LEFT(time, 13) AS local_hour, queuename AS queue, callid
        FROM asteriskcdrdb.queue_log
        WHERE event = 'ENTERQUEUE' AND time >= ? AND time < ?
        UNION ALL
        SELECT LEFT(time, 13) AS local_hour, queuename AS queue, callid
        FROM asteriskcdrdb.queue_log_history
        WHERE event = 'ENTERQUEUE' AND time >= ? AND time < ?
    ) AS entries
    GROUP BY local_hour, queue";
const DASHBOARD_QUEUE_NAMES_QUERY = 'SELECT extension, descr FROM asterisk.queues_config';

function dashboardCallsRange(array $query): ?string
{
    if (!array_key_exists('range', $query)) {
        return null;
    }
    $range = $query['range'];
    if (!is_string($range) || !array_key_exists($range, DASHBOARD_CALLS_RANGES)) {
        throw new InvalidArgumentException('Invalid range');
    }
    return $range;
}

function dashboardFirstBucket(int $now, int $offset, int $hours): int
{
    $hourStart = $now - (($now + $offset) % 3600 + 3600) % 3600;
    return $hourStart - ($hours - 1) * 3600;
}

function dashboardLocalTime(int $time, DateTimeZone $zone, string $format = 'Y-m-d H:00:00'): string
{
    return (new DateTimeImmutable("@$time"))->setTimezone($zone)->format($format);
}

function dashboardUnixTime(?string $localTime, DateTimeZone $zone): ?int
{
    if ($localTime === null) {
        return null;
    }
    try {
        return max(0, (new DateTimeImmutable($localTime, $zone))->getTimestamp());
    } catch (Exception $e) {
        return null;
    }
}

function dashboardCallsWindows(int $from, int $current, DateTimeZone $zone): array
{
    $since = dashboardLocalTime($from, $zone);
    $until = dashboardLocalTime($current + 7200, $zone);
    if ($current - $from < DASHBOARD_CALLS_CHUNK) {
        return [[$since, $until]];
    }
    $format = 'Y-m-d H:i:s';
    $last = dashboardLocalTime($current, $zone);
    $windows = [];
    $midnight = (new DateTimeImmutable(substr($since, 0, 10), new DateTimeZone('UTC')))->getTimestamp();
    for ($midnight += 86400; gmdate($format, $midnight) <= $last; $midnight += 86400) {
        $boundary = gmdate($format, $midnight);
        $windows[] = [$since, $boundary];
        $since = $boundary;
    }
    $windows[] = [$since, $until];
    return $windows;
}

function dashboardCountCallsPerHour(callable $query, int $first, int $from, int $current, DateTimeZone $zone): array
{
    $hours = [];
    for ($time = $first; $time <= $current; $time += 3600) {
        $hours[dashboardLocalTime($time, $zone, 'Y-m-d H')] ??= $time;
    }
    $buckets = array_fill_keys(range($from, $current, 3600), 0);
    foreach (dashboardCallsWindows($from, $current, $zone) as [$since, $until]) {
        foreach ($query($since, $until) as $hour => $calls) {
            $time = $hours[$hour] ?? null;
            if ($time !== null && $time >= $from) {
                $buckets[$time] += max(0, (int) $calls);
            }
        }
    }
    return $buckets;
}

function dashboardRefreshStart(array $entry, int $first, DateTimeZone $zone): int
{
    $from = max($first, $entry['current'] - DASHBOARD_CALLS_MARGIN);
    $repeated = $from - 3600;
    if ($repeated >= $first && dashboardLocalTime($repeated, $zone) === dashboardLocalTime($from, $zone)) {
        return $repeated;
    }
    return $from;
}

function dashboardCallsBucketValid($bucket): bool
{
    return is_int($bucket) && $bucket >= 0;
}

function dashboardQueueBucketValid($bucket): bool
{
    if (!is_array($bucket)) {
        return false;
    }
    foreach ($bucket as $queue => $calls) {
        if ((string) $queue === '' || !is_int($calls) || $calls < 1) {
            return false;
        }
    }
    return true;
}

function dashboardReadCallsCache(
    string $cacheFile,
    DateTimeZone $zone,
    int $first,
    int $current,
    int $now,
    ?callable $valid = null
): ?array {
    $valid ??= 'dashboardCallsBucketValid';
    $cached = @file_get_contents($cacheFile);
    $entry = $cached === false ? null : json_decode($cached, true);
    if (!is_array($entry) || ($entry['zone'] ?? null) !== $zone->getName()
        || !is_int($entry['time'] ?? null) || !is_int($entry['current'] ?? null)
        || !is_array($entry['buckets'] ?? null) || !array_key_exists('history_start', $entry)
        || !(is_int($entry['history_start']) || $entry['history_start'] === null)
        || $entry['time'] > $now || $entry['current'] > $current
        || ($current - $entry['current']) % 3600 !== 0) {
        return null;
    }
    for ($time = $first; $time <= $entry['current']; $time += 3600) {
        if (!$valid($entry['buckets'][$time] ?? null)) {
            return null;
        }
    }
    return $entry;
}

function dashboardWriteCallsCache(string $cacheFile, array $entry): void
{
    $temporary = @tempnam(dirname($cacheFile), 'calls');
    if ($temporary === false) {
        return;
    }
    if (@file_put_contents($temporary, json_encode($entry)) === false || !@rename($temporary, $cacheFile)) {
        @unlink($temporary);
    }
}

function dashboardLockCallsCache(string $cacheFile)
{
    $lock = @fopen("$cacheFile.lock", 'c');
    if ($lock === false) {
        return null;
    }
    if (@flock($lock, LOCK_EX | LOCK_NB, $wouldBlock)) {
        return $lock;
    }
    if ($wouldBlock) {
        @flock($lock, LOCK_SH);
    }
    fclose($lock);
    return null;
}

function dashboardUnlockCallsCache($lock): void
{
    if ($lock !== null) {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function dashboardCallsCacheFresh(?array $entry, int $current, int $now, int $ttl): bool
{
    return $entry !== null && $entry['current'] === $current && abs($now - $entry['time']) < $ttl;
}

function dashboardCallsSeries(array $buckets, int $first, int $hours, ?int $historyStart): array
{
    $series = [];
    for ($index = 0; $index < $hours; $index++) {
        $time = $first + $index * 3600;
        $before = $historyStart !== null && $time + 3600 <= $historyStart;
        $series[] = ['time' => $time, 'calls' => $before ? null : ($buckets[$time] ?? 0)];
    }
    return $series;
}

function dashboardHourlyBuckets(
    int $hours,
    int $now,
    DateTimeZone $zone,
    callable $count,
    callable $valid,
    callable $oldest,
    string $cacheFile,
    int $ttl
): array {
    $first = dashboardFirstBucket($now, $zone->getOffset(new DateTimeImmutable("@$now")), $hours);
    $current = $first + ($hours - 1) * 3600;
    $entry = dashboardReadCallsCache($cacheFile, $zone, $first, $current, $now, $valid);

    if (!dashboardCallsCacheFresh($entry, $current, $now, $ttl)) {
        $lock = dashboardLockCallsCache($cacheFile);
        try {
            $entry = dashboardReadCallsCache($cacheFile, $zone, $first, $current, $now + $ttl - 1, $valid);
            if (!dashboardCallsCacheFresh($entry, $current, $now, $ttl)) {
                $full = $entry === null || !is_int($entry['full_time'] ?? null)
                    || $now - $entry['full_time'] >= DASHBOARD_CALLS_FULL_REFRESH;
                $from = $full ? $first : dashboardRefreshStart($entry, $first, $zone);
                $buckets = [];
                for ($time = $first; $time < $from; $time += 3600) {
                    $buckets[$time] = $entry['buckets'][$time];
                }
                $buckets += $count($first, $from, $current);
                $entry = [
                    'zone' => $zone->getName(),
                    'time' => $now,
                    'full_time' => $full ? $now : $entry['full_time'],
                    'current' => $current,
                    'history_start' => dashboardUnixTime($oldest(), $zone),
                    'buckets' => $buckets,
                ];
                dashboardWriteCallsCache($cacheFile, $entry);
            }
        } finally {
            dashboardUnlockCallsCache($lock);
        }
    }

    return [$entry, $first];
}

function dashboardCallsHistory(
    string $range,
    int $now,
    DateTimeZone $zone,
    callable $query,
    callable $oldest,
    string $cacheFile,
    int $ttl = DASHBOARD_CALLS_HISTORY_TTL
): array {
    $hours = DASHBOARD_CALLS_RANGES[$range];
    [$entry, $first] = dashboardHourlyBuckets(
        $hours,
        $now,
        $zone,
        fn(int $first, int $from, int $current) => dashboardCountCallsPerHour($query, $first, $from, $current, $zone),
        'dashboardCallsBucketValid',
        $oldest,
        $cacheFile,
        $ttl
    );

    return [
        'source' => 'cdr',
        'history_start' => $entry['history_start'],
        'series' => dashboardCallsSeries($entry['buckets'], $first, $hours, $entry['history_start']),
    ];
}

function dashboardCountQueueCallsPerHour(callable $query, int $first, int $from, int $current, DateTimeZone $zone): array
{
    $hours = [];
    for ($time = $first; $time <= $current; $time += 3600) {
        $hours[dashboardLocalTime($time, $zone, 'Y-m-d H')] ??= $time;
    }
    $buckets = array_fill_keys(range($from, $current, 3600), []);
    foreach (dashboardCallsWindows($from, $current, $zone) as [$since, $until]) {
        foreach ($query($since, $until) as $row) {
            $time = $hours[$row['local_hour'] ?? ''] ?? null;
            $queue = (string) ($row['queue'] ?? '');
            $calls = (int) ($row['calls'] ?? 0);
            if ($time !== null && $time >= $from && $queue !== '' && $calls > 0) {
                $buckets[$time][$queue] = ($buckets[$time][$queue] ?? 0) + $calls;
            }
        }
    }
    return $buckets;
}

function dashboardQueueCallsSeries(array $buckets, int $first, int $hours, ?int $historyStart, array $names): array
{
    $totals = [];
    for ($index = 0; $index < $hours; $index++) {
        foreach ($buckets[$first + $index * 3600] ?? [] as $queue => $calls) {
            $totals[(string) $queue] = ($totals[(string) $queue] ?? 0) + $calls;
        }
    }
    uksort($totals, fn($a, $b) => $totals[$b] <=> $totals[$a] ?: strnatcmp((string) $a, (string) $b));

    $queues = [];
    foreach ($totals as $queue => $total) {
        $series = [];
        for ($index = 0; $index < $hours; $index++) {
            $time = $first + $index * 3600;
            $before = $historyStart !== null && $time + 3600 <= $historyStart;
            $series[] = ['time' => $time, 'calls' => $before ? null : ($buckets[$time][$queue] ?? 0)];
        }
        $name = $names[(string) $queue] ?? null;
        $queues[] = [
            'id' => (string) $queue,
            'name' => is_string($name) && trim($name) !== '' ? $name : null,
            'total' => $total,
            'series' => $series,
        ];
    }
    return $queues;
}

function dashboardQueueCallsHistory(
    string $range,
    int $now,
    DateTimeZone $zone,
    callable $query,
    callable $oldest,
    callable $names,
    string $cacheFile,
    int $ttl = DASHBOARD_CALLS_HISTORY_TTL
): array {
    $hours = DASHBOARD_CALLS_RANGES[$range];
    [$entry, $first] = dashboardHourlyBuckets(
        $hours,
        $now,
        $zone,
        fn(int $first, int $from, int $current) => dashboardCountQueueCallsPerHour($query, $first, $from, $current, $zone),
        'dashboardQueueBucketValid',
        $oldest,
        $cacheFile,
        $ttl
    );
    $configured = $names();

    return [
        'history_start' => $entry['history_start'],
        'queue_count' => count($configured),
        'queues' => dashboardQueueCallsSeries($entry['buckets'], $first, $hours, $entry['history_start'], $configured),
    ];
}

function dashboardQueryCallsPerHour(string $since, string $until): array
{
    $admin = [ADMINPHONE_ACCOUNTCODE, ADMINPHONE_ACCOUNTCODE];
    $outside = [$since, $until, $since, ...$admin];
    $statement = FreePBX::Database()->prepare(DASHBOARD_CALLS_PER_HOUR_QUERY);
    $statement->execute([$since, $until, ...$admin, $since, $until, ...$outside, ...$outside]);
    return $statement->fetchAll(PDO::FETCH_KEY_PAIR);
}

function dashboardQueryQueueCallsPerHour(string $since, string $until): array
{
    $statement = FreePBX::Database()->prepare(DASHBOARD_QUEUE_CALLS_PER_HOUR_QUERY);
    $statement->execute([$since, $until, $since, $until]);
    return $statement->fetchAll(PDO::FETCH_ASSOC);
}

function dashboardQueryQueueNames(): array
{
    $statement = FreePBX::Database()->prepare(DASHBOARD_QUEUE_NAMES_QUERY);
    $statement->execute([]);
    $names = [];
    foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $names[(string) $row['extension']] = (string) ($row['descr'] ?? '');
    }
    return $names;
}

function dashboardQueryOldestCall(): ?string
{
    $oldest = FreePBX::Database()->query(DASHBOARD_CALLS_OLDEST_QUERY)->fetchColumn();
    return is_string($oldest) ? $oldest : null;
}

function dashboardCallsReport(?string $range): array
{
    $now = new DateTimeImmutable();
    $start = $now->setTime(0, 0);
    $statement = FreePBX::Database()->prepare(DASHBOARD_CALLS_QUERY);
    $statement->execute([
        $start->format('Y-m-d H:i:s'),
        $start->modify('+1 day')->format('Y-m-d H:i:s'),
        ADMINPHONE_ACCOUNTCODE,
        ADMINPHONE_ACCOUNTCODE,
    ]);
    $calls = $statement->fetchAll(PDO::FETCH_ASSOC);
    $summary = dashboardSummarizeCalls($calls, (int) $now->format('G') + 1);

    if ($range !== null) {
        $history = dashboardCallsHistory(
            $range,
            $now->getTimestamp(),
            $now->getTimezone(),
            'dashboardQueryCallsPerHour',
            'dashboardQueryOldestCall',
            sys_get_temp_dir() . "/nethvoice-dashboard-calls-$range.json"
        );
        $summary = array_merge($summary, ['range' => $range], $history);
    }

    return $summary;
}

function dashboardQueueCallsReport(string $range): array
{
    $now = new DateTimeImmutable();

    return dashboardQueueCallsHistory(
        $range,
        $now->getTimestamp(),
        $now->getTimezone(),
        'dashboardQueryQueueCallsPerHour',
        'dashboardQueryOldestCall',
        'dashboardQueryQueueNames',
        sys_get_temp_dir() . "/nethvoice-dashboard-queue-calls-$range.json"
    );
}

function dashboardSystemReport(): array
{
    $imageUrl = $_ENV['IMAGE_URL'] ?? getenv('IMAGE_URL');

    return dashboardSystemInfo($imageUrl === false ? null : $imageUrl);
}

function dashboardPhonesReport(): array
{
    return dashboardCachedPhoneSummary(
        'dashboardLoadPhoneSummary',
        sys_get_temp_dir() . '/nethvoice-dashboard-phones.json',
        DASHBOARD_PHONES_CACHE_TTL
    );
}

function dashboardCounters(callable $users): array
{
    $core = FreePBX::Core();

    return [
        'users' => (int) $users(),
        'trunks' => count($core->listTrunks()),
        'inbound_routes' => count($core->getAllDIDs('extension')),
        'outbound_routes' => count($core->getAllRoutes()),
    ];
}

const DASHBOARD_LIVE_SOURCES = [
    'extensions' => '/astproxy/extensions',
    'trunks' => '/astproxy/trunks',
    'users' => '/user/endpoints/all',
];
const DASHBOARD_LIVE_TIMEOUT = 4;
const DASHBOARD_LIVE_UNREACHABLE = 'The CTI server is not reachable';
const DASHBOARD_LIVE_FAILED = 'The CTI server answered with an error';
const DASHBOARD_LIVE_CHANNEL = ['nullable' => true, 'fields' => ['channelStatus' => 'scalar']];
const DASHBOARD_LIVE_RULES = [
    'extensions' => ['map' => ['fields' => [
        'exten' => 'scalar',
        'name' => 'scalar',
        'status' => 'scalar',
        'conversations' => ['map' => ['fields' => [
            'id' => 'scalar',
            'linkedId' => 'scalar',
            'duration' => 'scalar',
            'direction' => 'scalar',
            'connected' => 'scalar',
            'throughQueue' => 'scalar',
            'throughTrunk' => 'scalar',
            'counterpartNum' => 'scalar',
            'counterpartName' => 'scalar',
        ]]],
        'dnd' => 'scalar',
        'cf' => 'scalar',
        'codecs' => ['list' => 'scalar'],
        'ip' => 'scalar',
        'port' => 'scalar',
        'sipuseragent' => 'scalar',
        'chanType' => 'scalar',
    ]]],
    'trunks' => ['map' => ['fields' => [
        'name' => 'scalar',
        'status' => 'scalar',
        'registration' => 'scalar',
        'conversations' => ['map' => ['fields' => [
            'id' => 'scalar',
            'duration' => 'scalar',
            'direction' => 'scalar',
            'connected' => 'scalar',
            'chSource' => DASHBOARD_LIVE_CHANNEL,
            'chDest' => DASHBOARD_LIVE_CHANNEL,
            'internalNum' => 'scalar',
            'internalName' => 'scalar',
            'externalNum' => 'scalar',
            'externalName' => 'scalar',
            'throughQueue' => 'scalar',
        ]]],
    ]]],
    'users' => ['map' => ['fields' => [
        'name' => 'scalar',
        'username' => 'scalar',
        'mainPresence' => 'scalar',
        'endpoints' => ['fields' => [
            'mainextension' => ['list' => ['fields' => ['id' => 'scalar']]],
            'extension' => ['list' => ['fields' => ['id' => 'scalar', 'type' => 'scalar']]],
        ]],
    ]]],
];

function dashboardLiveKeep($value, $rule): array
{
    if ($rule === 'scalar') {
        return $value === null || is_scalar($value) ? [$value] : [];
    }
    if ($value === null && !empty($rule['nullable'])) {
        return [null];
    }
    if (isset($rule['list'])) {
        if (!is_array($value)) {
            return [];
        }
        $kept = [];
        foreach ($value as $item) {
            array_push($kept, ...dashboardLiveKeep($item, $rule['list']));
        }
        return [$kept];
    }
    if ($value === [] || $value instanceof stdClass) {
        $value = (array) $value;
    } else {
        return [];
    }
    $kept = new stdClass();
    if (isset($rule['map'])) {
        foreach ($value as $key => $item) {
            foreach (dashboardLiveKeep($item, $rule['map']) as $allowed) {
                $kept->{$key} = $allowed;
            }
        }
        return [$kept];
    }
    foreach ($rule['fields'] as $field => $fieldRule) {
        if (array_key_exists($field, $value)) {
            foreach (dashboardLiveKeep($value[$field], $fieldRule) as $allowed) {
                $kept->{$field} = $allowed;
            }
        }
    }
    return [$kept];
}

function dashboardLiveResponse(string $source, callable $fetch): array
{
    $answer = $fetch(DASHBOARD_LIVE_SOURCES[$source]);
    if ($answer === null) {
        return [503, ['message' => DASHBOARD_LIVE_UNREACHABLE]];
    }
    $data = $answer['status'] === 200 ? json_decode((string) $answer['body']) : null;
    if (!$data instanceof stdClass) {
        error_log("live $source: unexpected answer from the CTI server, HTTP {$answer['status']}");
        return [502, ['message' => DASHBOARD_LIVE_FAILED]];
    }
    return [200, dashboardLiveKeep($data, DASHBOARD_LIVE_RULES[$source])[0]];
}

function dashboardCtiGet(string $path): ?array
{
    return ctiServerRequest($path, null, DASHBOARD_LIVE_TIMEOUT);
}

function dashboardLiveJson(Response $response, string $source): Response
{
    try {
        [$status, $body] = dashboardLiveResponse($source, 'dashboardCtiGet');
        return jsonResponse($response, $body, $status);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, ['message' => 'An error occurred'], 500);
    }
}
