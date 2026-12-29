<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const TRUNKS_VOIP_CODECS = ['alaw', 'ulaw', 'g729'];
const TRUNKS_VOICE_AGENT_PROVIDER = 'satellite-agent';
const TRUNKS_VOICE_AGENT_CONTEXT = 'voice-agent-trunk-hangup';

function trunksVoipCodecs(): array
{
    return array_map(fn($codec) => ['codec' => $codec, 'enabled' => true], TRUNKS_VOIP_CODECS);
}

function trunksHostNetworks()
{
    if (!empty($_ENV['NETHVOICE_HOST_LOCAL_NETWORKS'])) {
        return json_decode($_ENV['NETHVOICE_HOST_LOCAL_NETWORKS']);
    }
    return [];
}

function trunksManagedByAgents($trunk, $details = null): bool
{
    return (is_array($trunk) ? ($trunk['provider'] ?? null) : null) === TRUNKS_VOICE_AGENT_PROVIDER
        || (is_array($details) ? ($details['context'] ?? null) : null) === TRUNKS_VOICE_AGENT_CONTEXT;
}

function trunksProviders(): array
{
    $sql = 'SELECT `providers`.*, `defaults`.`data` AS `codecs`, `servers`.`data` AS `sip_server` '
         . 'FROM `rest_pjsip_providers` AS `providers` '
         . 'LEFT JOIN `rest_pjsip_trunks_defaults` AS `defaults` '
         . "ON `defaults`.`provider_id` = `providers`.`id` AND `defaults`.`keyword` = 'codecs' "
         . 'LEFT JOIN `rest_pjsip_trunks_defaults` AS `servers` '
         . "ON `servers`.`provider_id` = `providers`.`id` AND `servers`.`keyword` = 'sip_server' "
         . 'ORDER BY `providers`.`description`';
    $sth = FreePBX::Database()->prepare($sql);
    $sth->execute();
    return $sth->fetchAll(\PDO::FETCH_ASSOC);
}

function trunksIsPjsip($trunkid): bool
{
    $sql = 'SELECT COUNT(*) AS n FROM `trunks` WHERE `trunkid` = ? AND `tech` = "pjsip"';
    $sth = FreePBX::Database()->prepare($sql);
    $res = $sth->execute([$trunkid]);
    $n = (int) $sth->fetchColumn();
    return $res && $n == 1;
}

function trunksDelete($trunkid): void
{
    FreePBX::Core()->deleteTrunk($trunkid);
    FreePBX::Nethcti3()->delConfig('disable_topos_header', $trunkid);
    FreePBX::Nethcti3()->delConfig('disable_srtp_header', $trunkid);
}

function trunksUpdate($trunkid, $params): void
{
    $dbh = FreePBX::Database();

    if (isset($params['username'])) {
        $sql = 'UPDATE `pjsip` SET `data` = ? WHERE `id` = ? AND `keyword` IN (?,?,?)';
        $sth = $dbh->prepare($sql);
        $res = $sth->execute([$params['username'],$trunkid,'username','contact_user','from_user']);
        if (!$res) {
            throw new Exception("Error updating username for $trunkid");
        }
    }

    if (isset($params['password']) && trim((string) $params['password']) !== '') {
        $sql = 'UPDATE `pjsip` SET `data` = ? WHERE `id` = ? AND `keyword` = ?';
        $sth = $dbh->prepare($sql);
        $res = $sth->execute([$params['password'],$trunkid,'secret']);
        if (!$res) {
            throw new Exception("Error updating secret for $trunkid");
        }
    }

    if (isset($params['phone'])) {
        if (!isset($params['username'])) {
            $sql = 'UPDATE `pjsip` SET `data` = ? WHERE `id` = ? AND `keyword` IN (?,?)';
            $sth = $dbh->prepare($sql);
            $res = $sth->execute([$params['phone'],$trunkid,'contact_user','from_user']);
            if (!$res) {
                throw new Exception("Error updating contact_user and from_user with phone for $trunkid");
            }
        }
        $sql = 'UPDATE `trunks` SET `outcid` = ? WHERE `trunkid` = ?';
        $sth = $dbh->prepare($sql);
        $res = $sth->execute([$params['phone'],$trunkid]);
        if (!$res) {
            throw new Exception("Error updating outcid for trunk $trunkid");
        }
    }

    if (isset($params['codecs'])) {
        $codecs = $params['codecs'];
        if (empty($params['forceCodec'])) {
            $sql = 'SELECT `data` FROM `rest_pjsip_trunks_defaults` WHERE `keyword` = "codecs" AND `provider_id` IN ( SELECT `provider_id` FROM `rest_pjsip_trunks_defaults` WHERE `keyword` = "sip_server" AND `data` IN ( SELECT `data` FROM `pjsip` WHERE `keyword` = "sip_server" AND `id` = ?))';
            $sth = $dbh->prepare($sql);
            $res = $sth->execute([$trunkid]);
            if (!$res) {
                throw new Exception('Error getting default codecs for provider');
            }
            $default_codecs = $sth->fetchColumn();
            if ($default_codecs !== false && $default_codecs !== '') {
                $codecs = array_merge($codecs, explode(',', $default_codecs));
            }
        }

        $newcodecs = implode(',', array_unique(array_filter($codecs, 'strlen')));
        $sql = 'UPDATE `pjsip` SET `data` = ? WHERE `id` = ? AND `keyword` = "codecs"';
        $sth = $dbh->prepare($sql);
        $res = $sth->execute([$newcodecs,$trunkid]);
        if (!$res) {
            throw new Exception('Error updating codecs');
        }
    }
}

function trunksCreate(array $params)
{
    $dbh = FreePBX::Database();

    $sql = 'SELECT trunkid FROM trunks';
    $sth = $dbh->prepare($sql);
    $sth->execute();
    $trunkid = 1;
    while ($res = $sth->fetchColumn()) {
        if ($res > $trunkid) {
            break;
        }
        $trunkid++;
    }
    if ($res == $trunkid) {
        $trunkid++;
    }

    $params['name'] = (empty($params['name'])) ? $params['provider'] : $params['name'];
    $sql = "INSERT INTO `trunks` (`trunkid`,`tech`,`channelid`,`name`,`outcid`,`keepcid`,`maxchans`,`failscript`,`dialoutprefix`,`usercontext`,`provider`,`disabled`,`continue`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)";
    $sth = $dbh->prepare($sql);
    $sth->execute(array(
        $trunkid,
        'pjsip',
        $params['name'],
        $params['name'],
        $params['phone'],
        'off',
        '',
        '',
        '',
        '',
        $params['provider'],
        'off',
        'off'
    ));

    $sql = 'SELECT `keyword`,`data` FROM `rest_pjsip_trunks_defaults` WHERE `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)';
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $pjsip_data = $sth->fetchAll(\PDO::FETCH_ASSOC);

    $pjsip_data[] = array( "keyword" => "contact_user", "data" => $params['username']);
    $pjsip_data[] = array( "keyword" => "extdisplay", "data" => "OUT_".$trunkid);
    $pjsip_data[] = array( "keyword" => "from_user", "data" => $params['username']);
    $pjsip_data[] = array( "keyword" => "sv_channelid", "data" => $params['name']);
    $pjsip_data[] = array( "keyword" => "sv_trunk_name", "data" => $params['name']);
    $pjsip_data[] = array( "keyword" => "trunk_name", "data" => $params['name']);
    $pjsip_data[] = array( "keyword" => "username", "data" => $params['username']);
    $pjsip_data[] = array( "keyword" => "secret", "data" => $params['password']);
    $outbound_proxy_id = array_search('outbound_proxy', array_column($pjsip_data, 'keyword'));
    if ($outbound_proxy_id === false) {
        $pjsip_data[] = array( "keyword" => "outbound_proxy", "data" => 'sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr');
    } elseif (empty($pjsip_data[$outbound_proxy_id]['data']) || $pjsip_data[$outbound_proxy_id]['data'] == 'sip:127.0.0.1:5060') {
        $pjsip_data[$outbound_proxy_id]['data'] = 'sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr';
    }

    if (!empty($params['codecs'])) {
        foreach ($pjsip_data as $index => $data) {
            if ($data['keyword'] !== "codecs") {
                continue;
            } else {
                $default_codecs = array_filter(explode(',', $data['data']), 'strlen');
                unset($pjsip_data[$index]);
            }
        }
        if ($params['forceCodec']) {
            $pjsip_data[] = array( "keyword" => "codecs", "data" => implode(',',$params['codecs']));
        } else {
            $pjsip_data[] = array( "keyword" => "codecs", "data" => implode(',',array_unique(array_merge($params['codecs'],$default_codecs ?? array()))));
        }
    }

    $sql = 'SELECT `keyword`,`data` FROM `rest_pjsip_trunks_specialopts` WHERE `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)';
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $dynamic_data = $sth->fetchAll(\PDO::FETCH_ASSOC);
    foreach ($dynamic_data as $d) {
        foreach ($pjsip_data as $index => $s) {
            if ($s["keyword"] === $d["keyword"]) {
                unset($pjsip_data[$index]);
            }
        }
        $data = $d["data"];
        $data = str_replace('$PHONE',$params['phone'],$data);
        $data = str_replace('$USERNAME',$params['username'],$data);
        $pjsip_data[] = array( "keyword" => $d["keyword"], "data" => $data);
    }

    $insert_data = array();
    $insert_qm = array();
    foreach ($pjsip_data as $data) {
        $insert_data = array_merge($insert_data,[$trunkid,$data['keyword'],$data['data'],0]);
        $insert_qm[] = '(?,?,?,?)';
    }
    $sql = 'INSERT INTO `pjsip` (`id`,`keyword`,`data`,`flags`) VALUES '.implode(',',$insert_qm).' ON DUPLICATE KEY UPDATE `keyword`=VALUES(`keyword`), `data`=VALUES(`data`)';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute($insert_data);
    if (!$res) {
        return false;
    }
    $sql = "SELECT `value` FROM `rest_pjsip_trunks_custom_flags` WHERE `keyword` = 'disable_topos_header' AND `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)";
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $disable_topos_header = $sth->fetchColumn();
    $disable_topos_header = ($disable_topos_header === false) ? 0 : $disable_topos_header;
    Freepbx::Nethcti3()->setConfig('disable_topos_header', $disable_topos_header, $trunkid);

    $sql = "SELECT `value` FROM `rest_pjsip_trunks_custom_flags` WHERE `keyword` = 'disable_srtp_header' AND `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)";
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $disable_srtp = $sth->fetchColumn();
    $disable_srtp = ($disable_srtp === false) ? 0 : $disable_srtp;
    Freepbx::Nethcti3()->setConfig('disable_srtp_header', $disable_srtp, $trunkid);

    return $trunkid;
}
