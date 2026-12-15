<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libUsageFacts.php';

const CSV_IMPORT_STATUS = '/var/run/nethvoice/csvimport.code';
const CSV_IMPORT_MAX_BASE64_LENGTH = 131072;
const CSV_IMPORT_START_GRACE_SECONDS = 30;
const CSV_IMPORT_KEEP_SECONDS = 86400;
const CSV_IMPORT_ID_PATTERN = '/^[a-f0-9]{16}$/D';
const CSV_IMPORT_STOPPED = 'CSV import stopped unexpectedly';
const CSV_IMPORT_NOT_ACTIVE = 'No csv import active';
const CSV_IMPORT_PASSWORD_COLUMN = 3;
const USERS_MOBILE_MAX_LENGTH = 20;

function csvExportCell($value): string
{
    $value = (string) $value;
    if (preg_match('/^[+-]?[0-9][0-9 ().\/-]*$/', $value) === 1) {
        return $value;
    }
    return preg_match('/^[=+\-@\t\r]/', $value) === 1 ? "'" . $value : $value;
}

function csvImportCell($value): string
{
    $value = (string) $value;
    return preg_match('/^\'[=+\-@\t\r]/', $value) === 1 ? substr($value, 1) : $value;
}

function csvImportRow(array $cells, bool $keepPassword): array
{
    foreach ($cells as $index => $cell) {
        $cells[$index] = $keepPassword && $index === CSV_IMPORT_PASSWORD_COLUMN ? (string) $cell : csvImportCell($cell);
    }
    return $cells;
}

function csvImportWeakPassword(string $password, $policy): bool
{
    if (!is_array($policy)) {
        return !preg_match('/^.{8}/su', $password) || !preg_match('/[A-Z]/', $password) || !preg_match('/[a-z]/', $password)
            || !preg_match('/[0-9]/', $password) || !preg_match('/[^A-Za-z0-9\s]/', $password);
    }
    $strength = is_array($policy['strength'] ?? null) ? $policy['strength'] : null;
    if ($strength === null || ($strength['enforced'] ?? null) !== true) {
        return false;
    }
    if (is_int($strength['password_min_length'] ?? null) && mb_strlen($password, 'UTF-8') < $strength['password_min_length']) {
        return true;
    }
    if (($strength['complexity_check'] ?? null) !== true) {
        return false;
    }
    $classes = 0;
    foreach (['/[A-Z]/', '/[a-z]/', '/[0-9]/', '/[^A-Za-z0-9]/'] as $class) {
        $classes += preg_match($class, $password);
    }
    return $classes < 3;
}

function csvImportAddUserConflict($response): bool
{
    $data = is_string($response) ? json_decode($response, true) : null;
    $errors = is_array($data) && is_array($data['error'] ?? null) ? array_filter($data['error'], 'is_array') : [];
    return in_array('user_already_exists', array_column($errors, 'error'), true);
}

function csvImportAddUserProblem($response): string
{
    $data = is_string($response) ? json_decode($response, true) : null;
    if (!is_array($data)) {
        return 'create_failed';
    }
    $errors = is_array($data['error'] ?? null) ? array_filter($data['error'], 'is_array') : [];
    $message = $data['message'] ?? null;
    if (in_array('user_already_exists', array_column($errors, 'error'), true)) {
        return 'create_failed';
    }
    if (in_array('password', array_column($errors, 'field'), true) || (is_string($message) && str_starts_with($message, 'error_password'))) {
        return 'weak_password';
    }
    return 'create_failed';
}

function csvImportProcessAlive(int $pid): bool
{
    return $pid > 0 && is_dir('/proc/' . $pid);
}

function csvImportReadStatus(string $file): ?array
{
    if (!is_file($file)) {
        return null;
    }
    $status = json_decode((string) @file_get_contents($file), true);
    return is_array($status) ? $status : null;
}

function csvImportWriteStatus(string $file, array $status): bool
{
    $temporary = $file . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($temporary, json_encode($status)) === false) {
        @unlink($temporary);
        return @file_put_contents($file, json_encode($status)) !== false;
    }
    if (!@rename($temporary, $file)) {
        @unlink($temporary);
        return false;
    }
    return true;
}

function csvImportWithLock(string $statusFile, callable $work)
{
    $lock = @fopen($statusFile . '.lock', 'c');
    if ($lock !== false && !@flock($lock, LOCK_EX)) {
        fclose($lock);
        $lock = false;
    }
    try {
        return $work();
    } finally {
        if ($lock !== false) {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
}

function csvImportRunning(array $status, callable $alive, int $now): bool
{
    if (isset($status['exitcode'])) {
        return false;
    }
    if (isset($status['pid']) && is_int($status['pid'])) {
        return (bool) $alive($status['pid']);
    }
    if (isset($status['started_at']) && is_int($status['started_at'])) {
        return $now - $status['started_at'] < CSV_IMPORT_START_GRACE_SECONDS;
    }
    return true;
}

function csvImportStopped(array $status): array
{
    $problems = [['code' => 'stopped']];
    foreach (is_array($status['created'] ?? null) ? $status['created'] : [] as $account) {
        if (is_array($account) && is_int($account['line'] ?? null) && is_string($account['username'] ?? null)) {
            $problems[] = ['code' => 'account_created', 'line' => $account['line'], 'username' => $account['username']];
        }
    }
    return ['exitcode' => 1, 'errors' => CSV_IMPORT_STOPPED, 'progress' => -1, 'problems' => $problems]
        + array_intersect_key($status, ['id' => true]);
}

function csvImportArchivePath(string $statusFile, string $id): string
{
    return $statusFile . '.' . $id;
}

function csvImportPayloadPath(string $statusFile, string $id): string
{
    return $statusFile . '.' . $id . '.csv';
}

function csvImportCleanup(string $statusFile, int $now): void
{
    foreach (glob($statusFile . '.*') ?: [] as $file) {
        if (preg_match('/\.[a-f0-9]{16}(\.csv)?$/D', $file) === 1 && is_file($file) && $now - (int) @filemtime($file) > CSV_IMPORT_KEEP_SECONDS) {
            @unlink($file);
        }
    }
}

function csvImportStart($base64, array $options, callable $spawn, string $statusFile = CSV_IMPORT_STATUS, ?callable $alive = null, ?int $now = null): array
{
    if (!is_string($base64) || $base64 === '') {
        return [400, ['code' => 'invalid_request', 'message' => 'Invalid or empty CSV input']];
    }
    if (strlen($base64) > CSV_IMPORT_MAX_BASE64_LENGTH) {
        return [413, ['code' => 'file_too_large', 'message' => 'The CSV file is too large']];
    }
    $alive = $alive ?? 'csvImportProcessAlive';
    $now = $now ?? time();
    return csvImportWithLock($statusFile, function () use ($base64, $options, $spawn, $statusFile, $alive, $now) {
        $current = csvImportReadStatus($statusFile);
        if ($current !== null && csvImportRunning($current, $alive, $now)) {
            return [409, ['code' => 'import_running', 'message' => 'Another CSV import is running']];
        }
        if ($current !== null && !isset($current['exitcode'])) {
            $current = csvImportStopped($current);
        }
        if ($current !== null && is_string($current['id'] ?? null) && preg_match(CSV_IMPORT_ID_PATTERN, $current['id']) === 1) {
            csvImportWriteStatus(csvImportArchivePath($statusFile, $current['id']), $current);
        }
        csvImportCleanup($statusFile, $now);
        $id = bin2hex(random_bytes(8));
        $payload = csvImportPayloadPath($statusFile, $id);
        if (@file_put_contents($payload, $base64) === false) {
            return [500, ['code' => 'import_failed', 'message' => 'Cannot start the CSV import']];
        }
        @chmod($payload, 0600);
        @unlink($statusFile);
        csvImportWriteStatus($statusFile, ['id' => $id, 'progress' => 0, 'started_at' => $now]);
        $arguments = array_merge(['--file=' . $payload, '--id=' . $id], $options);
        $spawn(implode(' ', array_map('escapeshellarg', $arguments)));
        return [200, ['id' => $id]];
    });
}

function csvImportState($id, string $statusFile = CSV_IMPORT_STATUS, ?callable $alive = null, ?int $now = null): ?array
{
    $alive = $alive ?? 'csvImportProcessAlive';
    $now = $now ?? time();
    if ($id !== null && (!is_string($id) || preg_match(CSV_IMPORT_ID_PATTERN, $id) !== 1)) {
        return null;
    }
    return csvImportWithLock($statusFile, function () use ($id, $statusFile, $alive, $now) {
        $file = $statusFile;
        $status = csvImportReadStatus($file);
        if ($id !== null && ($status === null || ($status['id'] ?? null) !== $id)) {
            $file = csvImportArchivePath($statusFile, $id);
            $status = csvImportReadStatus($file);
        }
        if ($status === null) {
            return null;
        }
        if (!isset($status['exitcode']) && !csvImportRunning($status, $alive, $now)) {
            $status = csvImportStopped($status);
        }
        if (!isset($status['exitcode'])) {
            return ['state' => 'running', 'progress' => $status['progress'] ?? 0];
        }
        @unlink($file);
        if ($file === $statusFile && $id === null && is_string($status['id'] ?? null) && preg_match(CSV_IMPORT_ID_PATTERN, $status['id']) === 1) {
            csvImportWriteStatus(csvImportArchivePath($statusFile, $status['id']), $status);
        }
        if ($status['exitcode'] != 0) {
            return ['state' => 'failed', 'progress' => $status['progress'] ?? 0, 'errors' => (string) ($status['errors'] ?? ''), 'problems' => is_array($status['problems'] ?? null) ? $status['problems'] : null];
        }
        return ['state' => 'completed', 'progress' => $status['progress'] ?? 100];
    });
}

function csvImportStatus($id, string $statusFile = CSV_IMPORT_STATUS, ?callable $alive = null, ?int $now = null): array
{
    $state = csvImportState($id, $statusFile, $alive, $now);
    if ($state === null) {
        return [422, ['status' => CSV_IMPORT_NOT_ACTIVE]];
    }
    if ($state['state'] === 'failed') {
        $body = ['status' => $state['errors']];
        if ($state['problems'] !== null) {
            $body['problems'] = $state['problems'];
        }
        return [500, $body];
    }
    return [200, ['result' => $state['progress']]];
}

function csvImportArguments(array $arguments): array
{
    $parsed = ['payload' => null, 'id' => null, 'caller' => '', 'restricted' => false, 'rfc4180' => false, 'createOnly' => false, 'file' => null, 'origin' => null];
    foreach ($arguments as $index => $argument) {
        $argument = (string) $argument;
        if (str_starts_with($argument, '--file=')) {
            $parsed['file'] = substr($argument, 7);
        } elseif (str_starts_with($argument, '--id=')) {
            $id = substr($argument, 5);
            $parsed['id'] = preg_match(CSV_IMPORT_ID_PATTERN, $id) === 1 ? $id : null;
        } elseif (str_starts_with($argument, '--caller=')) {
            $parsed['caller'] = substr($argument, 9);
        } elseif ($argument === 'restricted') {
            $parsed['restricted'] = true;
        } elseif ($argument === 'rfc4180') {
            $parsed['rfc4180'] = true;
        } elseif ($argument === 'create-only') {
            $parsed['createOnly'] = true;
        } elseif (str_starts_with($argument, '--origin=')) {
            $origin = substr($argument, 9);
            $parsed['origin'] = in_array($origin, USAGE_FACTS_USER_ORIGINS, true) ? $origin : null;
        } elseif ($index === 0) {
            $parsed['payload'] = $argument;
        }
    }
    if ($parsed['file'] !== null) {
        $parsed['payload'] = is_file($parsed['file']) ? (string) @file_get_contents($parsed['file']) : '';
        @unlink($parsed['file']);
    }
    return $parsed;
}

function usersCsvExport(): string
{
    $csvarray = array();

    $users = getAllUsers();

    // Get mobiles
    $dbh = FreePBX::Database();
    $sql = 'SELECT rest_users.mobile, userman_users.username, userman_users.id'.
      ' FROM rest_users'.
      ' JOIN userman_users ON userman_users.id = rest_users.user_id'.
      ' WHERE rest_users.mobile != \'\' AND rest_users.mobile IS NOT NULL';
    $mobiles = $dbh->sql($sql, 'getAll', \PDO::FETCH_ASSOC);

    // Voicemails
    $tmp = FreePBX::Voicemail()->getVoicemail();
    $voicemails = (isset($tmp['default']) && is_array($tmp['default'])) ? $tmp['default'] : array();

    // CTI Groups
    $sql = 'SELECT rest_cti_users_groups.user_id, rest_cti_groups.name'.
        ' FROM rest_cti_groups'.
        ' JOIN rest_cti_users_groups ON rest_cti_users_groups.group_id = rest_cti_groups.id';
    $sth = $dbh->prepare($sql);
    $sth->execute();
    $res = $sth->fetchAll(PDO::FETCH_ASSOC);
    $user_groups = array();
    foreach ($res as $ug) {
        if (!isset($user_groups[$ug['user_id']])) $user_groups[$ug['user_id']] = array();
        $user_groups[$ug['user_id']][] = $ug['name'];
    }

    // CTI Profiles
    $sql = 'SELECT id,name FROM rest_cti_profiles';
    $sth = $dbh->prepare($sql);
    $sth->execute();
    $res = $sth->fetchAll(PDO::FETCH_ASSOC);
    $profiles = array();
    foreach ($res as $r) {
        $profiles[$r['id']] = $r['name'];
    }

    foreach ($users as $u) {
        if (!isset($u['username'])) continue;
        $row = array();
        $userid = $u['id'];
        $row[] = $u['username'];
        $row[] = $u['displayname'];
        $row[] = $u['default_extension'];
        $row[] = getPassword($u['username']);
        // mobile cellphone
        $mobile = NULL;
        foreach ($mobiles as $m) {
            if ((string) $m['id'] === (string) $u['id']) {
                $mobile = $m['mobile'];
                break;
            }
        }
        $row[] = $mobile;
        // voicemail
        if (isset($voicemails[$u['default_extension']])) {
            $row[] = 'TRUE';
        } else {
            $row[] = 'FALSE';
        }
        // WebRTC extension
        $webrtc = 'FALSE';
        if (isset($u['devices'])) {
            foreach ($u['devices'] as $device) {
                if ($device['type'] === 'webrtc') {
                    $webrtc = 'TRUE';
                }
            }
        }
        $row[] = $webrtc;
        // pipe separated CTI Groups
        if (isset($user_groups[$u['id']])) {
            $row[] = implode('|', $user_groups[$u['id']]);
        } else {
            $row[] = '';
        }
        // CTI Profile
        if (isset($u['profile']) && !empty($u['profile'])) {
            $row[] = $profiles[$u['profile']] ?? '';
        } else {
            $row[] = '';
        }
        $csvarray[] = $row;
    }

    $handle = fopen('php://temp', 'r+');
    foreach ($csvarray as $row) {
        fputcsv($handle, array_map('csvExportCell', $row), ',', '"', '', "\r\n");
    }
    rewind($handle);
    $csvstring = stream_get_contents($handle);
    fclose($handle);
    return $csvstring;
}
