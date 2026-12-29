<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libUsageFacts.php';

const SETUP_WIZARD_FINAL_STEP = 13;
const SETUP_WIZARD_NOTIFICATIONS = ['restart_nethcti-server', 'restart_nethcti-middleware'];
const SETUP_WIZARD_KVSTORE_ID = 'setup';

function setupWizardRows()
{
    $dbh = FreePBX::Database();
    $sql = 'SELECT * FROM rest_wizard';
    return $dbh->sql($sql, 'getAll', \PDO::FETCH_ASSOC);
}

function setupWizardRestartServices(): void
{
    system("/usr/sbin/asterisk -rx 'core restart when convenient' >/dev/null 2>&1");
    foreach (SETUP_WIZARD_NOTIFICATIONS as $notification) {
        if (@file_put_contents('/notify/'.$notification, '') === false) {
            throw new RuntimeException('Unable to create notification '.$notification);
        }
    }
}

function setupWizardInProgress($status): bool
{
    return $status === true || $status === 1 || in_array(strtolower(trim((string) $status)), ['true', '1'], true);
}

function setupWizardOpen(): bool
{
    try {
        $rows = setupWizardRows();
    } catch (\Throwable $e) {
        return false;
    }
    $row = is_array($rows) && $rows ? reset($rows) : null;

    return !is_array($row) || setupWizardInProgress($row['status'] ?? null);
}

function setupWizardStore($step, $status, ?string $completedBy = null): bool
{
    $completing = $completedBy !== null && ($status === false || (is_string($status) && strtolower(trim($status)) === 'false')) && setupWizardOpen();
    sql('TRUNCATE `rest_wizard`');
    $dbh = FreePBX::Database();
    $sql = "SET STATEMENT sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'NO_AUTO_VALUE_ON_ZERO') FOR REPLACE INTO `rest_wizard` (`step`,`status`) VALUES (?,?)";
    $stmt = $dbh->prepare($sql);
    $stored = (bool) $stmt->execute(array($step,$status));
    if ($stored && $completing) {
        usageFactsSetupCompleted($completedBy);
    }
    return $stored;
}

function setupWizardClear(): void
{
    sql('TRUNCATE `rest_wizard`');
}

function setupWizardCountry(): ?string
{
    try {
        $country = FreePBX::Nethcti3()->getConfig('country', SETUP_WIZARD_KVSTORE_ID);
    } catch (Throwable $e) {
        error_log('Setup: cannot read the PBX country (' . get_class($e) . ')');
        return null;
    }

    return is_string($country) && $country !== '' ? $country : null;
}

function setupWizardStoreCountry(string $country): void
{
    FreePBX::Nethcti3()->setConfig('country', $country, SETUP_WIZARD_KVSTORE_ID);
}
