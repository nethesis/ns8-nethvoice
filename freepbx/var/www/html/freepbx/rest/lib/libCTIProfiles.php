<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const CTI_PROFILES_LOCK = '/var/run/nethvoice/contextLock';
const CTI_PROFILES_LOCK_SECONDS = 5;
const CTI_PROFILES_LOCKED = 'Another profile change is in progress, retry in a few seconds';

function ctiProfileCreateCheck($profile): array
{
    $name = isset($profile['name']) && is_string($profile['name']) ? trim($profile['name']) : '';
    if ($name === '') {
        return [422, 'Profile name cannot be empty', $profile];
    }
    $dbh = FreePBX::Database();
    $sth = $dbh->prepare('SELECT COUNT(*) FROM `rest_cti_profiles` WHERE `name` = ?');
    $sth->execute(array($name));
    if ($sth->fetchColumn() > 0) {
        return [409, 'A profile with this name already exists', $profile];
    }
    $profile['name'] = $name;

    return [null, null, $profile];
}

function ctiProfileUpdateCheck($id, $profile): array
{
    $current = getCTIPermissionProfiles($id);
    if (!is_array($current) || !isset($current['name'])) {
        return [404, 'CTI profile not found', $profile];
    }
    $name = isset($profile['name']) && is_string($profile['name']) ? trim($profile['name']) : $current['name'];
    if ($name === '') {
        return [422, 'Profile name cannot be empty', $profile];
    }
    if ($name !== $current['name']) {
        if ($current['name'] === 'Hotel' || $name === 'Hotel') {
            return [422, 'Hotel profile name cannot be changed', $profile];
        }
        $dbh = FreePBX::Database();
        $sth = $dbh->prepare('SELECT COUNT(*) FROM `rest_cti_profiles` WHERE `name` = ? AND `id` != ?');
        $sth->execute(array($name, $id));
        if ($sth->fetchColumn() > 0) {
            return [409, 'A profile with this name already exists', $profile];
        }
    }
    $profile['name'] = $name;

    return [null, null, $profile];
}

function ctiProfileWithLock(callable $work, string $sharedLock = CTI_PROFILES_LOCK, int $timeoutSeconds = CTI_PROFILES_LOCK_SECONDS): ?array
{
    if (!file_exists(dirname($sharedLock)) || !is_writable(dirname($sharedLock))) {
        throw new Exception('Can\'t acquire lock');
    }
    if (file_exists($sharedLock) && filemtime($sharedLock) > time()-$timeoutSeconds) {
        return null;
    }
    if (file_exists($sharedLock)) {
        @unlink($sharedLock);
    }
    $handle = @fopen($sharedLock, 'x');
    if ($handle === false) {
        return null;
    }
    fclose($handle);

    try {
        return [$work()];
    } finally {
        @unlink($sharedLock);
    }
}
