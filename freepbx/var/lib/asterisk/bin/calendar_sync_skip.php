#!/usr/bin/env php
<?php

/**
 * Exit 0 when "fwconsole calendar --sync" has nothing to do, so the
 * every-minute timer can skip the FreePBX bootstrap. Any other exit
 * status, errors included, means that the sync must run.
 *
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The module checks the calendars after the FreePBX bootstrap, some seconds
// after this check: also run it for calendars that become due within one
// timer period, so the sync is never later than without this check
const CALENDAR_SYNC_MARGIN = 60;

/**
 * Apply the rule of Calendar::sync() in the FreePBX Calendar module: local
 * calendars are never synchronized, a remote calendar is due when its last
 * sync plus its "next" interval (300 s if empty) is in the past. A calendar
 * that cannot be read is due.
 */
function calendar_sync_is_due($calendar, $lastSync, int $now): bool
{
    if (!is_array($calendar)) {
        return true;
    }
    if (($calendar['type'] ?? null) === 'local') {
        return false;
    }

    $last = !empty($lastSync) ? $lastSync : 0;
    $next = !empty($calendar['next']) ? $calendar['next'] : 300;
    if (!is_numeric($last) || !is_numeric($next)) {
        return true;
    }

    return ($last + $next) < $now + CALENDAR_SYNC_MARGIN;
}

/**
 * Return true when any calendar is due. $rows are the "calendars" and
 * "calendar-sync" rows of the module key-value store.
 */
function calendar_sync_needed(array $rows, int $now): bool
{
    $calendars = [];
    $lastSync = [];
    foreach ($rows as $row) {
        if ($row['id'] === 'calendars') {
            // Values larger than the column are kept in kvblobstore: due
            $calendars[$row['key']] = $row['type'] === 'json-arr'
                ? json_decode((string) $row['val'], true)
                : null;
        } elseif ($row['id'] === 'calendar-sync') {
            $lastSync[$row['key']] = $row['val'];
        }
    }

    foreach ($calendars as $id => $calendar) {
        if (calendar_sync_is_due($calendar, $lastSync[$id] ?? null, $now)) {
            return true;
        }
    }

    return false;
}

function calendar_sync_is_direct_execution(): bool
{
    $script = $_SERVER['SCRIPT_FILENAME'] ?? '';
    return $script !== '' && realpath($script) === realpath(__FILE__);
}

if (calendar_sync_is_direct_execution()) {
    try {
        // Read the database directly: the FreePBX bootstrap is what this
        // check avoids
        $database = new PDO(
            sprintf(
                'mysql:host=%s;port=%s;dbname=%s',
                getenv('AMPDBHOST'),
                getenv('NETHVOICE_MARIADB_PORT'),
                getenv('AMPDBNAME')
            ),
            getenv('AMPDBUSER'),
            getenv('AMPDBPASS'),
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
        );
        $rows = $database->query(
            "SELECT `id`, `key`, `val`, `type` FROM kvstore_FreePBX_modules_Calendar"
            . " WHERE `id` IN ('calendars', 'calendar-sync')"
        )->fetchAll(PDO::FETCH_ASSOC);

        exit(calendar_sync_needed($rows, time()) ? 1 : 0);
    } catch (Throwable $exception) {
        fwrite(STDERR, 'Calendar sync check failed: ' . $exception->getMessage() . PHP_EOL);
        exit(1);
    }
}
