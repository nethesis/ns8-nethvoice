<?php namespace upgrade15;

/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * http://www.nethesis.it - nethserver@nethesis.it
 *
 * This script is part of NethServer.
 *
 * NethServer is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License,
 * or any later version.
 *
 * NethServer is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with NethServer.  If not, see COPYING.
 */

/*
 * Hide the "Action URL" key types on the models that do not support them.
 *
 * The Action URL keys (DSS key type 20, GET or POST) are provisioned only on
 * the Nethesis and Fanvil phones, except the older models of the
 * fanvil-X3.tmpl template and the i6x door phones. The model scopes shipped
 * with the image already have the new blacklists: this script updates only
 * the model scopes saved in the writable directory, which replace the
 * shipped ones.
 */

$storage = $container->get('storage');
$logger = $container->get('logger');
$config = $container->get('config');

$both = ['action_url_get', 'action_url_post'];
// Models with the fanvil-X3.tmpl template (older firmware)
$fanvil_x3 = ['fanvil-H2', 'fanvil-H5', 'fanvil-X3', 'fanvil-X3SG-PRO', 'fanvil-X4'];

foreach ($storage->listScopes('model') as $id) {
    if (!file_exists($config['rw_dir'] . 'scopes/' . $id . '.ini')) {
        continue;
    }
    $brand = explode('-', $id)[0];
    if (in_array($brand, ['akuvox', 'gigaset', 'sangoma', 'snom', 'yealink'], true)) {
        $rules = [
            'cap_linekey_type_blacklist' => $both,
            'cap_softkey_type_blacklist' => $both,
            'cap_expkey_type_blacklist' => $both,
        ];
    } elseif (in_array($id, $fanvil_x3, true)) {
        $rules = [
            'cap_linekey_type_blacklist' => $both,
            'cap_softkey_type_blacklist' => $both,
        ];
    } elseif (preg_match('/^fanvil-i6[0-9]$/', $id)) {
        $rules = [
            'cap_linekey_type_blacklist' => $both,
        ];
    } else {
        continue;
    }

    $scope = new \Tancredi\Entity\Scope($id, $storage, $logger);
    $variables = [];
    foreach ($rules as $variable => $types) {
        $current = isset($scope->data[$variable]) ? (string) $scope->data[$variable] : '';
        $list = array_values(array_filter(explode(',', $current), 'strlen'));
        $missing = array_diff($types, $list);
        if ($missing) {
            $variables[$variable] = implode(',', array_merge($list, $missing));
        }
    }
    if ($variables) {
        $scope->setVariables($variables);
        $logger->info(sprintf('Hidden the unsupported Action URL key types of model "%s" in script %s', $id, basename(__FILE__)));
    }
}
