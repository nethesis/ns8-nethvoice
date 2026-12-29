<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

function gatewaysList(): array
{
    $gateways = array();

    $query = 'SELECT `gateway_config`.*,'.
      ' `gateway_config`.model_id AS model,'.
      ' `gateway_models`.manufacturer'.
      ' FROM `gateway_config`'.
      ' LEFT JOIN `gateway_models` ON `gateway_models`.id = `gateway_config`.model_id';
    $res = sql($query, "getAll", \PDO::FETCH_ASSOC);

    if ($res) {
        foreach ($res as $gateway) {
            $gateway['isConfigured'] = true;

            $trunksMeta = array(
              'fxo' => array('`gateway_config_fxo`.trunk AS linked_trunk', '`gateway_config_fxo`.number'),
              'fxs' => array('`gateway_config_fxs`.extension AS linked_extension'),
              'pri' => array('`gateway_config_pri`.trunk AS linked_trunk'),
              'isdn' => array('`gateway_config_isdn`.trunk AS name', '`gateway_config_isdn`.protocol AS type'),
            );

            foreach ($trunksMeta as $trunkPrefix=>$trunkAttr) {
                $sql = 'SELECT '. implode(',', $trunksMeta[$trunkPrefix]).
                       ' FROM `gateway_config`'.
                       ' JOIN `gateway_config_'. $trunkPrefix. '` ON `gateway_config_'. $trunkPrefix. '`.config_id = `gateway_config`.id'.
                       ' WHERE `gateway_config`.mac = ?';
                $sth = FreePBX::Database()->prepare($sql);
                $sth->execute(array($gateway['mac']));
                $obj = $sth->fetchAll(\PDO::FETCH_ASSOC);

                if ($obj) {
                    $gateway['trunks_'. $trunkPrefix] = $obj;
                }
            }

            $gateway['isConnected'] = array_key_exists($gateway['mac'], $gateways);

            $gateways[$gateway['mac']] = $gateway['isConnected'] ?
              array_merge($gateways[$gateway['mac']], $gateway) :
              $gateway;
        }
    }

    return array_values($gateways);
}

function gatewayModelsByManufacturer(): array
{
    $dbh = FreePBX::Database();
    $sql = "SELECT * FROM gateway_models";
    $models = $dbh->sql($sql, "getAll", \PDO::FETCH_ASSOC);
    $res=array();
    foreach ($models as $model) {
        if (!array_key_exists($model['manufacturer'], $res)) {
            $res[$model['manufacturer']] = array();
        }
        $model['proxy'] = 'sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr';
        $model['ipv4_green'] = $_ENV['NETHVOICE_HOST'];
        array_push($res[$model['manufacturer']], $model);
    }
    return $res;
}

function gatewayDelete($id): bool
{
    $sql = "SELECT `name`,`mac` FROM `gateway_config` WHERE `id` = ?";
    $sth = FreePBX::Database()->prepare($sql);
    $sth->execute(array($id));
    $res = $sth->fetch(\PDO::FETCH_ASSOC);
    if ($res === false) {
        return false;
    }
    system("php /var/www/html/freepbx/rest/lib/tftpDeleteConfig.php ".escapeshellarg($res['name'])." ".escapeshellarg($res['mac']), $ret);
    if ($ret !== 0) {
        throw new RuntimeException('Unable to delete gateway provisioning files');
    }
    $sql = "SELECT `trunk` FROM `gateway_config_fxo` WHERE `config_id` = ? UNION SELECT `physical_extension` FROM `gateway_config_fxs` WHERE `config_id` = ? UNION SELECT `trunk` FROM `gateway_config_isdn` WHERE `config_id` = ? UNION SELECT `trunk` FROM `gateway_config_pri` WHERE `config_id` = ?";
    $sth = FreePBX::Database()->prepare($sql);
    $sth->execute(array($id,$id,$id,$id));
    while ($row = $sth->fetch(\PDO::FETCH_ASSOC)) {
        \FreePBX::Core()->deleteTrunk($row['trunk']);
        \FreePBX::Core()->deleteTrunkDialRulesByID($row['trunk']);
        $routing = new \FreePBX\modules\Core\Components\Outboundrouting();
        $routing->deleteTrunkRouteById($row['trunk']);
        deletePhysicalExtension($row['trunk']);
        deleteExtension($row['trunk']);
    }

    $sql = "DELETE IGNORE FROM `gateway_config` WHERE `id` = ?";
    $sth = FreePBX::Database()->prepare($sql);
    $sth->execute(array($id));
    return true;
}

function gatewayConfiguration($id): ?array
{
    $sth = FreePBX::Database()->prepare('SELECT * FROM `gateway_config` WHERE `id` = ?');
    $sth->execute(array($id));
    $config = $sth->fetch(\PDO::FETCH_ASSOC);
    return $config === false ? null : $config;
}

function gatewayModel($id): ?array
{
    $sth = FreePBX::Database()->prepare('SELECT * FROM `gateway_models` WHERE `id` = ?');
    $sth->execute(array($id));
    $model = $sth->fetch(\PDO::FETCH_ASSOC);
    return $model === false ? null : $model;
}

function gatewayMacInUse(string $mac, $exceptId = null): bool
{
    $sth = FreePBX::Database()->prepare('SELECT `id` FROM `gateway_config` WHERE UPPER(`mac`) = ?');
    $sth->execute(array(strtoupper($mac)));
    while (($row = $sth->fetch(\PDO::FETCH_ASSOC)) !== false) {
        if ($exceptId === null || (string) $row['id'] !== (string) $exceptId) {
            return true;
        }
    }
    return false;
}

function gatewayTrunkIds(): array
{
    $sth = FreePBX::Database()->prepare('SELECT `trunk` FROM `gateway_config_fxo` UNION SELECT `trunk` FROM `gateway_config_isdn` UNION SELECT `trunk` FROM `gateway_config_pri`');
    $sth->execute();
    return array_map('strval', $sth->fetchAll(\PDO::FETCH_COLUMN));
}
