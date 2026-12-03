<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const NETHVOICE_PARAMURL_NAME_MAX_LENGTH = 50;

function nethvoiceParamUrlHost(string $url): string
{
    $url = trim($url);
    $host = parse_url($url, PHP_URL_HOST);
    if (!is_string($host) || $host === '') {
        $host = parse_url('http://' . $url, PHP_URL_HOST);
    }

    return is_string($host) && $host !== '' ? strtolower($host) : $url;
}

function nethvoiceDefaultParamUrlNames(array $rows): array
{
    $hosts = [];
    $count = [];
    foreach ($rows as $row) {
        $host = nethvoiceParamUrlHost((string) $row['url']);
        $hosts[$row['id']] = $host;
        $count[$host] = ($count[$host] ?? 0) + 1;
    }

    $names = [];
    foreach ($rows as $row) {
        if ((string) $row['name'] !== '') {
            continue;
        }
        $host = $hosts[$row['id']];
        $suffix = $count[$host] > 1 ? ' (' . ($row['profile'] ?? $row['profile_id']) . ')' : '';
        $room = max(0, NETHVOICE_PARAMURL_NAME_MAX_LENGTH - mb_strlen($suffix));
        $name = mb_substr(mb_substr($host, 0, $room) . $suffix, 0, NETHVOICE_PARAMURL_NAME_MAX_LENGTH);
        if ($name !== '') {
            $names[$row['id']] = $name;
        }
    }

    return $names;
}

function nethvoiceFillParamUrlNames($db): void
{
    $rows = $db->query('SELECT u.id, u.profile_id, u.url, u.name, p.name AS profile FROM rest_cti_profiles_paramurl AS u LEFT JOIN rest_cti_profiles AS p ON p.id = u.profile_id ORDER BY u.id')->fetchAll(PDO::FETCH_ASSOC);
    $names = nethvoiceDefaultParamUrlNames($rows);
    if (!$names) {
        return;
    }
    $sth = $db->prepare("UPDATE rest_cti_profiles_paramurl SET name = ? WHERE id = ? AND name = ''");
    foreach ($names as $id => $name) {
        $sth->execute([$name, $id]);
    }
}

function nethvoiceIsValidParamUrlName(string $name): bool
{
    return trim($name) !== ''
        && preg_match('//u', $name) === 1
        && mb_strlen($name) <= NETHVOICE_PARAMURL_NAME_MAX_LENGTH
        && preg_match('/[\x00-\x1F\x7F]/', $name) !== 1;
}

function nethvoiceParamUrlNamesInput($data, bool $restricted): ?array
{
    if (!is_array($data) || !array_key_exists('names', $data)) {
        return [];
    }
    if (!is_array($data['names'])) {
        return null;
    }
    foreach ($data['names'] as $name) {
        if (!is_string($name) || ($restricted && !nethvoiceIsValidParamUrlName($name))) {
            return null;
        }
    }

    return $data['names'];
}

function nethvoiceSaveParamUrlNames($db, array $profiles, array $names): void
{
    $sth = null;
    foreach ($profiles as $profile) {
        if (!(is_int($profile) || is_string($profile)) || !isset($names[$profile])) {
            continue;
        }
        $sth ??= $db->prepare('UPDATE rest_cti_profiles_paramurl SET name = ? WHERE profile_id = ?');
        $sth->execute([$names[$profile], $profile]);
    }
    nethvoiceFillParamUrlNames($db);
}

function nethvoiceParamUrlNamesByProfile($db): array
{
    $names = [];
    foreach ($db->query('SELECT profile_id, name FROM rest_cti_profiles_paramurl')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $names[(string) $row['profile_id']] = (string) $row['name'];
    }

    return $names;
}

const NETHVOICE_PARAMURL_URL_MAX_LENGTH = 255;

function nethvoiceParamUrlRows($db): array
{
    $sth = $db->prepare('SELECT id, profile_id, url, only_queues, name FROM rest_cti_profiles_paramurl ORDER BY id');
    $sth->execute();

    return array_map(fn($row) => [
        'id' => (int) $row['id'],
        'profile_id' => (int) $row['profile_id'],
        'url' => (string) $row['url'],
        'only_queues' => (bool) (int) $row['only_queues'],
        'name' => (string) $row['name'],
    ], $sth->fetchAll(PDO::FETCH_ASSOC) ?: []);
}

function nethvoiceParamUrlRow($db, int $id): ?array
{
    foreach (nethvoiceParamUrlRows($db) as $row) {
        if ($row['id'] === $id) {
            return $row;
        }
    }

    return null;
}

function nethvoiceIsValidParamUrl($url): bool
{
    if (!is_string($url) || $url === '' || trim($url) !== $url || mb_strlen($url) > NETHVOICE_PARAMURL_URL_MAX_LENGTH
        || preg_match('/[\x00-\x20\x7F]/', $url) === 1) {
        return false;
    }
    $scheme = parse_url($url, PHP_URL_SCHEME);
    $host = parse_url($url, PHP_URL_HOST);

    return in_array(strtolower((string) $scheme), ['http', 'https'], true) && is_string($host) && $host !== '';
}

function nethvoiceCreateParamUrl($db, int $profileId, string $url, bool $onlyQueues, string $name): int
{
    $db->prepare('INSERT INTO rest_cti_profiles_paramurl (profile_id, url, only_queues, name) VALUES (?, ?, ?, ?)')
        ->execute([$profileId, $url, $onlyQueues ? 1 : 0, $name]);

    return (int) $db->lastInsertId();
}

function nethvoiceUpdateParamUrl($db, int $id, int $profileId, string $url, bool $onlyQueues, string $name): void
{
    $db->prepare('UPDATE rest_cti_profiles_paramurl SET profile_id = ?, url = ?, only_queues = ?, name = ? WHERE id = ?')
        ->execute([$profileId, $url, $onlyQueues ? 1 : 0, $name, $id]);
}

function nethvoiceDeleteParamUrl($db, int $id): void
{
    $db->prepare('DELETE FROM rest_cti_profiles_paramurl WHERE id = ?')->execute([$id]);
}
