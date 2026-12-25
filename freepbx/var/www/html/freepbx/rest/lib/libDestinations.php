<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

/**
 * FreePBX::Modules()->getDestinations() without the edit links.
 *
 * FreePBX looks up the edit link of every destination whose module does not
 * give one, with one or more queries per destination. The lists of the v2 API
 * use destination, description, category and name only: this returns the same
 * entries, keyed and ordered the same way, without the edit_url field.
 */
function nethvoiceDestinationsWithoutLinks(): array
{
    $modules = FreePBX::Modules();
    $destinations = FreePBX::Destinations();
    $final = [];
    foreach ($modules->getActiveModules() as $rawname => $data) {
        if (!$modules->checkStatus($rawname)) {
            continue;
        }
        try {
            $list = $destinations->getModuleDestinations($rawname, '');
            $out = [];
            if (!empty($list)) {
                $module = $modules->getInfo($rawname)[$rawname];
                foreach ($list as $destination) {
                    // Same category as FreePBX Destinations::getCategoryAndId().
                    $category = isset($destination['category']) ? $destination['category'] : $module['displayname'];
                    $category = str_replace('&', function_exists('_') ? _('and') : 'and', str_replace(['|'], '', $category));
                    $out[$destination['destination']] = $destination;
                    $out[$destination['destination']]['module'] = $rawname;
                    $out[$destination['destination']]['name'] = $category;
                }
            }
        } catch (\Exception $e) {
            continue;
        }
        $final = array_merge($final, $out);
    }

    return $final;
}
