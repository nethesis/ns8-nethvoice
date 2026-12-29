<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const NETHVOICE_V2_PREFIX = '/v2';
const NETHVOICE_V2_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const NETHVOICE_V2_ROUTE_OPTIONS = ['access', 'read_access', 'write_access', 'session_only', 'limited_check', 'limited_filter', 'summary'];
const NETHVOICE_V2_FREEPBX_ACCESS = 'freepbx';
const NETHVOICE_V2_ACCESS_KEYWORDS = ['superadmin', 'lookup', NETHVOICE_V2_FREEPBX_ACCESS];
const NETHVOICE_V2_SECTION_NAME = '/^[a-z][a-z0-9-]*$/D';

function &nethvoiceV2Registry(): array
{
    static $registry = [];

    return $registry;
}

function nethvoiceV2ResetRoutes(): void
{
    $registry = &nethvoiceV2Registry();
    $registry = [];
}

function nethvoiceV2RouteKey(string $method, string $path): string
{
    return strtoupper($method) . ' ' . NETHVOICE_V2_PREFIX . $path;
}

function nethvoiceV2ValidAccess($access, array $sections): bool
{
    $entries = is_string($access) ? [$access] : $access;
    if (!is_array($entries) || !$entries || !array_is_list($entries)) {
        return false;
    }
    foreach ($entries as $entry) {
        if (!is_string($entry) || (!in_array($entry, $sections, true) && !in_array($entry, NETHVOICE_V2_ACCESS_KEYWORDS, true))) {
            return false;
        }
    }

    return count($entries) === 1 || !array_intersect($entries, NETHVOICE_V2_ACCESS_KEYWORDS);
}

function nethvoiceV2RegisterRoutes(string $section, array $table, array $sections = NETHVOICE_SECTIONS): array
{
    if (preg_match(NETHVOICE_V2_SECTION_NAME, $section) !== 1) {
        throw new InvalidArgumentException("invalid v2 section name $section");
    }
    $registry = &nethvoiceV2Registry();
    $added = [];
    foreach ($table as $index => $entry) {
        $where = "v2 routes of $section, entry $index";
        if (!is_array($entry) || count($entry) !== 4 || !array_is_list($entry)) {
            throw new InvalidArgumentException("$where: expected [method, path, handler, options]");
        }
        [$method, $path, $handler, $options] = $entry;
        if (!is_string($method) || !in_array($method, NETHVOICE_V2_METHODS, true)) {
            throw new InvalidArgumentException("$where: invalid method");
        }
        if (!is_string($path) || !str_starts_with($path, '/') || str_starts_with($path, NETHVOICE_V2_PREFIX . '/') || str_ends_with($path, '/')) {
            throw new InvalidArgumentException("$where: invalid path");
        }
        if (!is_string($handler) || preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/D', $handler) !== 1) {
            throw new InvalidArgumentException("$where: the handler must be a function name");
        }
        if (!is_array($options) || array_diff(array_keys($options), NETHVOICE_V2_ROUTE_OPTIONS)) {
            throw new InvalidArgumentException("$where: unknown options");
        }
        if (!nethvoiceV2ValidAccess($options['access'] ?? null, $sections)) {
            throw new InvalidArgumentException("$where: invalid access");
        }
        foreach (['read_access', 'write_access', 'session_only'] as $flag) {
            if (array_key_exists($flag, $options) && $options[$flag] !== true) {
                throw new InvalidArgumentException("$where: $flag can only be true");
            }
        }
        if (isset($options['read_access']) && $method !== 'POST') {
            throw new InvalidArgumentException("$where: read_access is only for POST routes");
        }
        if (isset($options['write_access']) && $method !== 'GET') {
            throw new InvalidArgumentException("$where: write_access is only for GET routes");
        }
        foreach (['limited_check', 'limited_filter'] as $callable) {
            if (array_key_exists($callable, $options) && (!is_string($options[$callable]) || preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/D', $options[$callable]) !== 1)) {
                throw new InvalidArgumentException("$where: $callable must be a function name");
            }
        }
        $key = nethvoiceV2RouteKey($method, $path);
        if (isset($registry[$key])) {
            throw new InvalidArgumentException("$key is registered twice");
        }
        $registry[$key] = [
            'section' => $section,
            'method' => $method,
            'path' => $path,
            'pattern' => NETHVOICE_V2_PREFIX . $path,
            'handler' => $handler,
            'access' => (array) $options['access'],
        ] + array_diff_key($options, ['access' => true]);
        $added[$key] = $registry[$key];
    }

    return $added;
}

function nethvoiceV2LoadRouteTables(string $directory, array $sections = NETHVOICE_SECTIONS): array
{
    $tables = [];
    $files = glob(rtrim($directory, '/') . '/*.php') ?: [];
    sort($files);
    foreach ($files as $file) {
        $section = basename($file, '.php');
        $table = (static fn(string $file) => require $file)($file);
        if (!is_array($table)) {
            throw new InvalidArgumentException(basename($file) . ' must return an array of v2 routes');
        }
        $tables[$section] = nethvoiceV2RegisterRoutes($section, $table, $sections);
    }

    return $tables;
}

function nethvoiceV2Routes(): array
{
    return nethvoiceV2Registry();
}

function nethvoiceV2RouteFor(string $method, string $pattern): ?array
{
    $method = strtoupper($method) === 'HEAD' ? 'GET' : strtoupper($method);

    return nethvoiceV2Registry()[$method . ' ' . $pattern] ?? null;
}
