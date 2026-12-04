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

function nethvoiceParamUrlDefaultName(string $host, string $suffix): string
{
    $room = max(0, NETHVOICE_PARAMURL_NAME_MAX_LENGTH - mb_strlen($suffix));

    return mb_substr(mb_substr($host, 0, $room) . $suffix, 0, NETHVOICE_PARAMURL_NAME_MAX_LENGTH);
}

function nethvoiceParamUrlProfileSuffix(array $row): string
{
    return ' (' . ($row['profile'] ?? $row['profile_id']) . ')';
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
        $name = nethvoiceParamUrlDefaultName($host, $count[$host] > 1 ? nethvoiceParamUrlProfileSuffix($row) : '');
        if ($name !== '') {
            $names[$row['id']] = $name;
        }
    }

    return $names;
}

function nethvoiceParamUrlNameRows($db): array
{
    return $db->query('SELECT u.id, u.profile_id, u.url, u.name, p.name AS profile FROM rest_cti_profiles_paramurl AS u LEFT JOIN rest_cti_profiles AS p ON p.id = u.profile_id ORDER BY u.id')->fetchAll(PDO::FETCH_ASSOC);
}

function nethvoiceFillParamUrlNames($db): void
{
    $names = nethvoiceDefaultParamUrlNames(nethvoiceParamUrlNameRows($db));
    if (!$names) {
        return;
    }
    $sth = $db->prepare("UPDATE rest_cti_profiles_paramurl SET name = ? WHERE id = ? AND name = ''");
    foreach ($names as $id => $name) {
        $sth->execute([$name, $id]);
    }
}

function nethvoiceStaleParamUrlNames($db, array $profiles, string $url): array
{
    $host = nethvoiceParamUrlHost($url);
    $stale = [];
    foreach (nethvoiceParamUrlNameRows($db) as $row) {
        if (!in_array((string) $row['profile_id'], array_map('strval', $profiles), true) || (string) $row['name'] === '') {
            continue;
        }
        $previous = nethvoiceParamUrlHost((string) $row['url']);
        if ($previous === $host) {
            continue;
        }
        $defaults = [nethvoiceParamUrlDefaultName($previous, ''), nethvoiceParamUrlDefaultName($previous, nethvoiceParamUrlProfileSuffix($row))];
        if (in_array((string) $row['name'], $defaults, true)) {
            $stale[] = (int) $row['id'];
        }
    }

    return $stale;
}

function nethvoiceRefreshParamUrlNames($db, array $stale): void
{
    if ($stale) {
        $db->prepare("UPDATE rest_cti_profiles_paramurl SET name = '' WHERE id IN (" . implode(',', array_fill(0, count($stale), '?')) . ')')
            ->execute(array_values($stale));
    }
    nethvoiceFillParamUrlNames($db);
}

function nethvoiceIsValidParamUrlName(string $name): bool
{
    return trim($name) !== ''
        && preg_match('//u', $name) === 1
        && mb_strlen($name) <= NETHVOICE_PARAMURL_NAME_MAX_LENGTH
        && preg_match('/[\x00-\x1F\x7F]/', $name) !== 1;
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
