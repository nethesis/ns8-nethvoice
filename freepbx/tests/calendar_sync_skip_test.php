#!/usr/bin/env php
<?php

/**
 * Regression tests for calendar_sync_skip.php.
 *
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

ob_start();
require_once __DIR__ . '/../var/lib/asterisk/bin/calendar_sync_skip.php';
ob_end_clean();

function calendar_sync_test_assert(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function calendar_sync_test_calendar(string $id, array $calendar): array
{
    return ['id' => 'calendars', 'key' => $id, 'val' => json_encode($calendar), 'type' => 'json-arr'];
}

function calendar_sync_test_last(string $id, $timestamp): array
{
    return ['id' => 'calendar-sync', 'key' => $id, 'val' => (string) $timestamp, 'type' => null];
}

$now = 1764770000;
$tests = [];

$tests['no calendars'] = static function () use ($now): void {
    calendar_sync_test_assert(!calendar_sync_needed([], $now), 'sync needed without calendars');
};

$tests['local calendars are skipped'] = static function () use ($now): void {
    $rows = [calendar_sync_test_calendar('a', ['name' => 'Office', 'type' => 'local', 'timezone' => 'Europe/Rome'])];
    calendar_sync_test_assert(!calendar_sync_needed($rows, $now), 'sync needed for a local calendar');
};

$tests['remote calendar never synchronized'] = static function () use ($now): void {
    $rows = [calendar_sync_test_calendar('a', ['name' => 'Holidays', 'type' => 'ical', 'next' => '86400'])];
    calendar_sync_test_assert(calendar_sync_needed($rows, $now), 'new remote calendar not due');
};

$tests['remote calendar interval'] = static function () use ($now): void {
    $calendar = calendar_sync_test_calendar('a', ['name' => 'Holidays', 'type' => 'ical', 'next' => '600']);
    calendar_sync_test_assert(
        !calendar_sync_needed([$calendar, calendar_sync_test_last('a', $now - 540)], $now),
        'remote calendar due one timer period before the end of its interval'
    );
    calendar_sync_test_assert(
        calendar_sync_needed([$calendar, calendar_sync_test_last('a', $now - 541)], $now),
        'remote calendar not due within one timer period of the end of its interval'
    );
};

$tests['calendar due during the FreePBX bootstrap'] = static function (): void {
    // Last sync 12:00:46, interval 5 minutes: the module finds it due from
    // 12:05:47, so the 12:05:45 run must not skip the bootstrap
    $lastSync = (new DateTimeImmutable('2026-08-07 12:00:46'))->getTimestamp();
    $calendar = calendar_sync_test_calendar('a', ['name' => 'Team', 'type' => 'caldav', 'next' => '300']);
    $rows = [$calendar, calendar_sync_test_last('a', $lastSync)];
    calendar_sync_test_assert(
        calendar_sync_needed($rows, (new DateTimeImmutable('2026-08-07 12:05:45'))->getTimestamp()),
        'calendar due 2 s after the check was skipped'
    );
    calendar_sync_test_assert(
        !calendar_sync_needed($rows, (new DateTimeImmutable('2026-08-07 12:04:45'))->getTimestamp()),
        'calendar due 61 s after the check was not skipped'
    );
};

$tests['empty interval defaults to 300 seconds'] = static function () use ($now): void {
    foreach (['', '0', null] as $next) {
        $calendar = calendar_sync_test_calendar('a', ['name' => 'Team', 'type' => 'caldav', 'next' => $next]);
        calendar_sync_test_assert(
            !calendar_sync_needed([$calendar, calendar_sync_test_last('a', $now - 240)], $now),
            'empty interval is shorter than 300 seconds'
        );
        calendar_sync_test_assert(
            calendar_sync_needed([$calendar, calendar_sync_test_last('a', $now - 241)], $now),
            'empty interval is longer than 300 seconds'
        );
    }
};

$tests['one due calendar is enough'] = static function () use ($now): void {
    $rows = [
        calendar_sync_test_calendar('a', ['name' => 'Office', 'type' => 'local']),
        calendar_sync_test_calendar('b', ['name' => 'Holidays', 'type' => 'ical', 'next' => '86400']),
        calendar_sync_test_last('b', $now - 60),
        calendar_sync_test_calendar('c', ['name' => 'Outlook', 'type' => 'oauth', 'next' => '60']),
        calendar_sync_test_last('c', $now - 61),
    ];
    calendar_sync_test_assert(calendar_sync_needed($rows, $now), 'due calendar ignored');
};

$tests['unreadable calendars are due'] = static function () use ($now): void {
    $rows = [
        ['id' => 'calendars', 'key' => 'a', 'val' => '7f0c0b9e-2b6c-4a43-9a3c-0b5c4c1d2e3f', 'type' => 'blob'],
    ];
    calendar_sync_test_assert(calendar_sync_needed($rows, $now), 'blob calendar not due');
    $rows = [['id' => 'calendars', 'key' => 'a', 'val' => '{', 'type' => 'json-arr']];
    calendar_sync_test_assert(calendar_sync_needed($rows, $now), 'invalid JSON calendar not due');
    $rows = [
        calendar_sync_test_calendar('a', ['name' => 'Holidays', 'type' => 'ical', 'next' => 'daily']),
        calendar_sync_test_last('a', $now),
    ];
    calendar_sync_test_assert(calendar_sync_needed($rows, $now), 'non-numeric interval not due');
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "PASS: $name\n";
    } catch (Throwable $exception) {
        $failures++;
        fwrite(STDERR, "FAIL: $name: {$exception->getMessage()}\n");
    }
}

exit($failures === 0 ? 0 : 1);
