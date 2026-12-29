<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

function outboundRoutesList(): array
{
    $routes = [];
    $allRoutes = FreePBX::Core()->getAllRoutes();
    foreach($allRoutes as $route) {
        $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
        $route_trunks = $routing->getRouteTrunksById($route['route_id']);
        $route['trunks'] = [];
        foreach($route_trunks as $trunkID) {
            $trunk = core_trunks_getDetails($trunkID);
            $route['trunks'][] = array("trunkid" => $trunkID, "name" => $trunk['name']);
        }
        $routes[] = $route;
    }
    return $routes;
}

function outboundRoutesDefaults(): array
{
    $dbh = FreePBX::Database();
    $sql = "SELECT DISTINCT `locale` FROM `outbound_routes_locales`";
    $locales = $dbh->sql($sql,"getAll",\PDO::FETCH_ASSOC);
    $sql = "SELECT DISTINCT `key` FROM `outbound_routes_locales`";
    $keys = $dbh->sql($sql,"getAll",\PDO::FETCH_ASSOC);

    $trunks = array();
    $alltrunks = FreePBX::Core()->listTrunks();
    foreach($alltrunks as $tr) {
        if ($tr["name"] == "DAHDI/g0" && $tr["trunkid"] == "1" && $tr["tech"] == "dahdi" && $tr["channelid"] == "g0") {
            continue;
        }
        array_push($trunks, array("name" => $tr["name"], "trunkid" => $tr["trunkid"]));
    }

    $res = array();
    foreach($locales as $locale) {
        if (!array_key_exists($locale["locale"], $res)) {
            $res[$locale["locale"]] = array();
        }
        foreach($keys as $key) {
            array_push($res[$locale["locale"]], array(
                    "name" => $key["key"]."_".$locale["locale"],
                    "trunks" => $trunks
                )
            );
        }
    }
    return $res;
}

function outboundRoutesLocales(): array
{
    return FreePBX::Database()->sql("SELECT DISTINCT `locale` FROM `outbound_routes_locales`","getAll",\PDO::FETCH_COLUMN);
}

function outboundRoutesLocaleRows(string $locale): array
{
    $sth = FreePBX::Database()->prepare("SELECT * FROM `outbound_routes_locales` where locale=?");
    $sth->execute(array($locale));
    return $sth->fetchAll(\PDO::FETCH_ASSOC);
}

function outboundRoutesUpdate(array $routes): void
{
    $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
    foreach($routes as $index => $route) {
        $trunks = array();
        foreach($route["trunks"] as $tr) {
            array_push($trunks, $tr["trunkid"]);
        }
        $routing->setOrder($route["route_id"], strval($index));
        $routing->updateTrunks($route["route_id"], $trunks, true);
    }
}

function outboundRoutesSetTrunks($routeId, array $trunkIds): void
{
    $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
    $routing->updateTrunks($routeId, $trunkIds, true);
}

function outboundRoutesAddDefaults($locale, array $routes, array $dblocales, $seq = 'new'): void
{
    $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
    foreach($routes as $route) {

        $trunks = array();
        foreach($route["trunks"] as $tr) {
            array_push($trunks, $tr["trunkid"]);
        }

        $patterns = array();
        foreach($dblocales as $dbloc) {
            if ($dbloc["locale"] == $locale && $route["name"] == $dbloc["key"]."_".$locale) {
                array_push($patterns, array(
                    "match_pattern_prefix" => $dbloc["prefix_value"],
                    "match_pattern_pass" => $dbloc["pattern_value"],
                    "match_cid" => "",
                    "prepend_digits" => ""
                ));
            }
        }
        $routing->add(
            $route["name"],
            "",
            "",
            "",
            "",
            "",
            "default",
            NULL,
            $patterns,
            $trunks,
            $seq,
            ""
        );
    }
}

const OUTBOUND_ROUTES_DEFAULT_KINDS = ['national', 'cellphone', 'international', 'toll'];

function outboundRoutesSortDefaultNames(array $names): array
{
    $rank = function ($name) {
        $kind = substr((string) $name, 0, (int) strrpos((string) $name, '_'));
        $index = array_search($kind, OUTBOUND_ROUTES_DEFAULT_KINDS, true);
        return $index === false ? count(OUTBOUND_ROUTES_DEFAULT_KINDS) : $index;
    };
    $positions = array_flip(array_values($names));
    usort($names, fn($a, $b) => [$rank($a), $positions[$a]] <=> [$rank($b), $positions[$b]]);

    return $names;
}

function outboundRoutesDefaultKind(string $name): ?string
{
    return preg_match('/^(.+)_([a-z]{2,})$/D', $name, $match) === 1 ? $match[1] : null;
}

function outboundRoutesUntouchedLocale(array $routes): ?string
{
    if (!$routes || preg_match('/_([a-z]{2,})$/D', (string) ($routes[0]['name'] ?? ''), $match) !== 1) {
        return null;
    }
    $locale = $match[1];
    $expected = [];
    foreach (outboundRoutesLocaleRows($locale) as $row) {
        $expected[$row['key'] . '_' . $locale][] = [(string) $row['prefix_value'], (string) $row['pattern_value']];
    }
    if (count($routes) !== count($expected)) {
        return null;
    }
    $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
    foreach ($routes as $route) {
        $name = (string) ($route['name'] ?? '');
        if (!isset($expected[$name])) {
            return null;
        }
        foreach (['outcid', 'password', 'emergency_route', 'intracompany_route', 'dest'] as $field) {
            if (trim((string) ($route[$field] ?? '')) !== '') {
                return null;
            }
        }
        $patterns = [];
        foreach ($routing->getRoutePatternsById($route['route_id']) ?: [] as $pattern) {
            if ((string) ($pattern['match_cid'] ?? '') !== '' || (string) ($pattern['prepend_digits'] ?? '') !== '') {
                return null;
            }
            $patterns[] = [(string) ($pattern['match_pattern_prefix'] ?? ''), (string) ($pattern['match_pattern_pass'] ?? '')];
        }
        $defaults = $expected[$name];
        sort($patterns);
        sort($defaults);
        if ($patterns !== $defaults) {
            return null;
        }
        unset($expected[$name]);
    }

    return $locale;
}

function outboundRoutesReplaceDefaults(string $locale, array $names, array $trunkIds): void
{
    $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
    $kept = [];
    foreach (FreePBX::Core()->getAllRoutes() ?: [] as $route) {
        $kind = outboundRoutesDefaultKind((string) ($route['name'] ?? ''));
        if ($kind !== null && !array_key_exists($kind, $kept)) {
            $kept[$kind] = array_map('intval', $routing->getRouteTrunksById($route['route_id']) ?: []);
        }
        $routing->deleteById($route['route_id']);
    }
    $routes = [];
    foreach ($names as $name) {
        $trunks = $kept[outboundRoutesDefaultKind($name)] ?? $trunkIds;
        $routes[] = ['name' => $name, 'trunks' => array_map(fn($id) => ['trunkid' => $id], $trunks)];
    }
    outboundRoutesAddDefaults($locale, $routes, outboundRoutesLocaleRows($locale), 'bottom');
}

function inboundRoutesDelete($extension, $cidnum): bool
{
    $res = FreePBX::Core()->getDID($extension, $cidnum);

    if ($res === false) {
        return false;
    }

    FreePBX::Core()->delDID($extension, $cidnum);

    try {
        visualplan_move_layout($extension . '/' . $cidnum, null);
    } catch (Throwable $e) {
        error_log('Visualplan: cannot remove the layout (' . get_class($e) . ')');
    }
    return true;
}
