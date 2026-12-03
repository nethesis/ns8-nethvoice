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

function outboundRoutesAddDefaults($locale, array $routes, array $dblocales): void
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
            "new",
            ""
        );
    }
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
