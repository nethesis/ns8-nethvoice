<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const USAGE_FACTS_LEGACY_WIZARD_TOUCH_AFTER = 300;

function usageFactsRun(string $label, callable $work): bool
{
    try {
        $work(FreePBX::Database());
        return true;
    } catch (\Throwable $e) {
        error_log('[WARNING][USAGE] cannot save ' . $label . ': ' . $e->getMessage());
        return false;
    }
}

function usageFactsLegacyWizardUsed(string $username, ?int $now = null): bool
{
    $now = $now ?? time();
    return usageFactsRun('the use of the previous wizard', function ($dbh) use ($username, $now) {
        $dbh->prepare('INSERT INTO rest_legacy_wizard_usage (username, used_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE used_at = IF(used_at <= ?, VALUES(used_at), used_at)')
            ->execute([$username, gmdate('Y-m-d H:i:s', $now), gmdate('Y-m-d H:i:s', $now - USAGE_FACTS_LEGACY_WIZARD_TOUCH_AFTER)]);
    });
}

function usageFactsSetupCompleted(string $by, ?int $now = null): bool
{
    $now = $now ?? time();
    return usageFactsRun('the interface that completed the setup', function ($dbh) use ($by, $now) {
        $dbh->prepare('REPLACE INTO rest_setup_completion (id, completed_by, completed_at) VALUES (1, ?, ?)')
            ->execute([$by, gmdate('Y-m-d H:i:s', $now)]);
    });
}
