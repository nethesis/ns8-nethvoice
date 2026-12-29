<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libExtensions.php';

function phonesAddToInventory($mac, $model)
{
    $vendor = getVendorFromMac($mac);

    return !empty($mac) && addPhone($mac, $vendor, $model);
}

function phonesAssignToMainExtension($mainextension, $mac, $model, $line, $web_user, $web_password, $delete)
{
    $extension = createExtension($mainextension, $delete);
    if ($extension === false) {
        return [false, 'Error creating extension'];
    }

    if (!empty($mac) && !empty($model)) {
        if ($model === 'GS Wave') {
            if (useExtensionAsGSWaveApp($extension, $mac, $model) === false) {
                return [false, 'Error associating app extension'];
            }
        } elseif (useExtensionAsPhysical($extension, $mac, $model, $line, $web_user, $web_password) === false) {
            return [false, 'Error associating physical extension'];
        }
    } elseif (!empty($mac) && getProvisioningEngine() === 'tancredi') {
        if (useExtensionAsPhysical($extension, $mac, $model, $line) === false) {
            return [false, 'Error associating physical extension without model'];
        }
    } elseif (useExtensionAsCustomPhysical($extension, false, 'physical', $web_user, $web_password) === false) {
        return [false, 'Error creating custom extension'];
    }

    return [true, $extension];
}

function phonesRemoveFromInventory($mac)
{
    $dbh = FreePBX::Database();
    $stmt = $dbh->prepare('SELECT `extension` FROM `rest_devices_phones` WHERE `mac` = ? LIMIT 1');
    $stmt->execute(array($mac));
    $extension = $stmt->fetchColumn();
    $stmt = $dbh->prepare('DELETE FROM `rest_devices_phones` WHERE `mac` = ?');
    $stmt->execute(array($mac));

    return $extension;
}

function phonesDeleteExtension($extension)
{
    return deletePhysicalExtension($extension) && deleteExtension($extension);
}

function phonesSetWebPassword($password)
{
    $stmt = FreePBX::Database()->prepare('UPDATE rest_devices_phones SET web_user = "admin", web_password = ? WHERE type = "physical" AND mac IS NOT NULL');
    $stmt->execute(array($password));
}

function phonesSetModel($mac, $model)
{
    $stmt = FreePBX::Database()->prepare('UPDATE `rest_devices_phones` SET `model` = ? WHERE `mac` = ?');
    $stmt->execute(array($model, $mac));
}

function phonesReconfigureExtension($extension)
{
    global $astman;
    // The extension goes into an AMI command line: digits only, no line breaks or spaces.
    if ((!is_string($extension) && !is_int($extension)) || preg_match('/^[0-9]+$/D', (string) $extension) !== 1) {
        throw new InvalidArgumentException('Invalid extension');
    }
    $res = $astman->send_request('Command', array('Command' => "pjsip send notify generic-reload endpoint $extension"));
    $data = is_array($res) ? ($res['data'] ?? '') : '';
    if (!is_array($res) || ($res['Response'] ?? '') !== 'Success' || preg_match('/failed.$/m', $data) || preg_match('/^Unable/m', $data)) {
        throw new RuntimeException('Error reconfiguring extension ' . $extension . ': ' . $data);
    }
}

function phonesSetEncryption($extension, $srtp)
{
    $stmt = FreePBX::Database()->prepare('UPDATE rest_devices_phones SET srtp = ? WHERE extension = ?');
    $stmt->execute(array($srtp, $extension));
}

function phonesInventoryEntry($mac)
{
    $stmt = FreePBX::Database()->prepare('SELECT `model`, `extension` FROM `rest_devices_phones` WHERE `mac` = ?');
    $stmt->execute(array($mac));
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows) {
        return null;
    }
    $models = array_values(array_filter(array_map(fn($row) => (string) ($row['model'] ?? ''), $rows), fn($model) => $model !== ''));
    $extensions = array_values(array_unique(array_filter(array_map(fn($row) => (string) ($row['extension'] ?? ''), $rows), fn($extension) => $extension !== '')));

    return ['model' => $models[0] ?? null, 'extensions' => $extensions];
}
