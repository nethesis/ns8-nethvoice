<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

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

function setupWizardStore($step, $status): bool
{
    sql('TRUNCATE `rest_wizard`');
    $dbh = FreePBX::Database();
    $sql = "SET STATEMENT sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'NO_AUTO_VALUE_ON_ZERO') FOR REPLACE INTO `rest_wizard` (`step`,`status`) VALUES (?,?)";
    $stmt = $dbh->prepare($sql);
    return (bool) $stmt->execute(array($step,$status));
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
