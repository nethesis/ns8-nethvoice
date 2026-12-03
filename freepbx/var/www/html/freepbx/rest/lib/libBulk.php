<?php
#
# Copyright (C) 2017 Nethesis S.r.l.
# http://www.nethesis.it - nethserver@nethesis.it
#
# This script is part of NethServer.
#
# NethServer is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License,
# or any later version.
#
# NethServer is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with NethServer.  If not, see COPYING.
#

include_once '/var/www/html/freepbx/rest/lib/libCTI.php';

function getAllExtensions($mainextension) {
    $extensions = array($mainextension);
    foreach (FreePBX::create()->Core->getAllUsers() as $ext) {
            if (substr($ext['extension'], 2) === $mainextension) {
                $extensions[] = $ext['extension'];
            }
        }
    return $extensions;
}

function getSipTableData($id,$keyword){
    $dbh = FreePBX::Database();
    $sql = 'SELECT `data` FROM `sip` WHERE `id`=? AND `keyword`=?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($id,$keyword));
    $data = $sth->fetchColumn();
    return ($data === false) ? null : $data;
}

function writeSipTableData($id,$keyword,$value){
    $dbh = FreePBX::Database();
    $sql = 'UPDATE `sip` SET `data`=? WHERE (`id`=? OR `id` LIKE ?) AND `keyword`=?';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute(array($value,$id,"9%$id",$keyword));
    if ($res === FALSE) {
        return $sth->errorInfo()[2] ?? 'unknown database error';
    }
    return true;
}

function get_displayname($mainextension) {
    //change device displayname
    $dbh = FreePBX::Database();
    $sql = 'SELECT `name` FROM `users` WHERE `extension`=?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($mainextension));
    $displayname = $sth->fetchColumn();
    if ($displayname === false) {
        return null;
    }
    $displayname = str_replace($mainextension,preg_replace('/./','?',$mainextension),$displayname);
    $displayname = str_replace(substr($mainextension,-3),preg_replace('/./','?',substr($mainextension,-3)),$displayname);
    $displayname = str_replace(substr($mainextension,-2),preg_replace('/./','?',substr($mainextension,-2)),$displayname);
    $displayname = str_replace(substr($mainextension,-1),preg_replace('/./','?',substr($mainextension,-1)),$displayname);
    return $displayname;
}

function get_context($mainextension) {
    return getSipTableData($mainextension,'context');
}

function get_profile($mainextension) {
    $dbh = FreePBX::Database();
    // Get CTI Profile id
    $sql = 'SELECT rest_users.profile_id FROM rest_users JOIN userman_users ON rest_users.user_id = userman_users.id WHERE userman_users.default_extension = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute([$mainextension]);
    $profile_id = $sth->fetchColumn();
    if (empty($profile_id)) {
        return -1;
    }
    return $profile_id;
}

function get_callwaiting($mainextension) {
    $astman = FreePBX::create()->astman;
    if ($astman->connected()) {
        $cw = $astman->database_get("CW",$mainextension);
        if ($cw === "ENABLED") {
            return true;
        } else {
            return false;
        }
    }
    return -1;
}

function get_ringtime($mainextension) {
    $astman = FreePBX::create()->astman;
    if ($astman->connected()) {
        $rt = $astman->database_get("AMPUSER",$mainextension.'/ringtimer');
        return $rt;
    }
    return -1;
}

function get_callgroup($mainextension) {
    return getSipTableData($mainextension,'namedcallgroup');
}

function get_pickupgroup($mainextension) {
    return getSipTableData($mainextension,'namedpickupgroup');
}

function get_noanswerdest($mainextension) {
    $dbh = FreePBX::Database();
    $sql = 'SELECT `noanswer_dest` FROM `users` WHERE `extension` = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($mainextension));
    $data = $sth->fetchColumn();
    return ($data === false) ? null : $data;
}

function get_busydest($mainextension) {
    $dbh = FreePBX::Database();
    $sql = 'SELECT `busy_dest` FROM `users` WHERE `extension` = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($mainextension));
    $data = $sth->fetchColumn();
    return ($data === false) ? null : $data;
}

function get_notreachabledest($mainextension) {
    $dbh = FreePBX::Database();
    $sql = 'SELECT `chanunavail_dest` FROM `users` WHERE `extension` = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($mainextension));
    $data = $sth->fetchColumn();
    return ($data === false) ? null : $data;
}

function get_outboundcid($mainextension) {
    $dbh = FreePBX::Database();
    $sql = 'SELECT `outboundcid` FROM `users` WHERE `extension` = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($mainextension));
    $data = $sth->fetchColumn();
    if ($data === false) {
        return null;
    }
    // Only remove outer <> if format is simple <number>
    // For alphanumeric format "name" <number>, return as is
    if (preg_match('/^<\d+>$/', $data)) {
        return preg_replace('/^<|>$/', '', $data);
    }
    return $data;
}

function post_displayname($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        $displayname = preg_replace('/\?\?\?\?/',$mainextension,$data);
        $displayname = preg_replace('/\?\?\?/',substr($mainextension,-3),$displayname);
        $displayname = preg_replace('/\?\?/',substr($mainextension,-2),$displayname);
        $displayname = preg_replace('/\?/',substr($mainextension,-1),$displayname);
        //change caller ID
        $res = writeSipTableData($mainextension,'callerid',$displayname." <$mainextension>");
        if ($res !== true) {
            $err .= __FUNCTION__." ".$res."\n";
        }
        foreach (getAllExtensions($mainextension) as $extension) {
            //change device displayname
            $dbh = FreePBX::Database();
            $sql = 'UPDATE `users` SET `name`=? WHERE `extension`=?';
            $sth = $dbh->prepare($sql);
            $res = $sth->execute(array($displayname,$extension));
            if ($res === FALSE) {
                $err .= __FUNCTION__." ".$sth->errorInfo()[2];
            }
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_context($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        $res = writeSipTableData($mainextension,'context',$data);
        if ($res !== true) {
            $err .= __FUNCTION__." ".$res."\n";
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_profile($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    $dbh = FreePBX::Database();
    foreach ($mainextensions as $mainextension) {
        // Get user_id for mainextension
        $sql = "SELECT id FROM userman_users WHERE default_extension = ?";
        $sth = $dbh->prepare($sql);
        $sth->execute([$mainextension]);
        $user_id = $sth->fetchColumn();
        if ($user_id === false) {
            $err .= __FUNCTION__." Can't retrieve user_id for extension $mainextension\n";
            continue;
        }
        // Set CTI Profile
        $res = setCTIUserProfile($user_id,$data);
        if ($res !== True) {
            $err .= __FUNCTION__." ".$res['error']."\n";
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_callgroup($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        foreach (getAllExtensions($mainextension) as $extension) {
            $res = writeSipTableData($extension,'namedcallgroup',$data);
            if ($res !== true) {
                $err .= __FUNCTION__." ".$res."\n";
            }
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_pickupgroup($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        foreach (getAllExtensions($mainextension) as $extension) {
            $res = writeSipTableData($extension,'namedpickupgroup',$data);
            if ($res !== true) {
                $err .= __FUNCTION__." ".$res."\n";
            }
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_callwaiting($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    $astman = FreePBX::create()->astman;
    if ($astman->connected()) {
        foreach ($mainextensions as $mainextension) {
            foreach (getAllExtensions($mainextension) as $extension) {
                if ($data === true) {
                    $astman->database_put("CW",$extension,'ENABLED');
                } else {
                    $astman->database_del("CW",$extension);
                }
            }
        }
    } else {
        return __FUNCTION__." [ERROR] Astman not connected";
    }
    return true;
}

function post_ringtime($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    $astman = FreePBX::create()->astman;
    if ($astman->connected()) {
        foreach ($mainextensions as $mainextension) {
            foreach (getAllExtensions($mainextension) as $extension) {
                $astman->database_put("AMPUSER",$extension.'/ringtimer',$data);
            }
        }
    } else {
        return __FUNCTION__." [ERROR] Astman not connected";
    }
    return true;
}

function writeUserTableData($extension,$field,$data){
    $dbh = FreePBX::Database();
    $sql = "UPDATE `users` SET `$field` = ? WHERE `extension` = ?";
    $sth = $dbh->prepare($sql);
    $res = $sth->execute(array($data,$extension));
    return $res;
}

function post_noanswerdest($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        $res = writeUserTableData($mainextension,'noanswer_dest',$data);
        if ($res !== true) {
            $err .= __FUNCTION__." ".$res."\n";
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_busydest($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        $res = writeUserTableData($mainextension,'busy_dest',$data);
        if ($res !== true) {
            $err .= __FUNCTION__." ".$res."\n";
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_notreachabledest($mainextensions,$data) {
    if (is_null($data)) {
        return true;
    }
    foreach ($mainextensions as $mainextension) {
        $res = writeUserTableData($mainextension,'chanunavail_dest',$data);
        if ($res !== true) {
            $err .= __FUNCTION__." ".$res."\n";
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

function post_outboundcid($mainextensions,$data) {
    global $astman;
    if (is_null($data)) {
        return true;
    }
    // Only wrap with <> if the value doesn't already contain <>
    // "3333" <0721405516> -> stays as is
    // <0721405516> -> stays as is
    // 0721405516 -> becomes <0721405516>
    if (strpos($data, '<') === false) {
        $outboundcid = '<'.$data.'>';
    } else {
        $outboundcid = $data;
    }
    foreach ($mainextensions as $mainextension) {
        foreach (getAllExtensions($mainextension) as $extension) {
            $res = writeUserTableData($extension,'outboundcid',$outboundcid);
            if ($res !== true) {
                $err .= __FUNCTION__." ".$res."\n";
            }
            $astman->database_put("AMPUSER",$extension."/outboundcid",$data);
        }
    }
    if (isset($err)) {
        return $err;
    }
    return true;
}

const BULK_SETTINGS = array('displayname',
    'profile',
    'callwaiting',
    'ringtime',
    'callgroup',
    'pickupgroup',
    'noanswerdest',
    'busydest',
    'notreachabledest'
);

function bulkSettingsRead(array $mainextensions): array {
    $r = array();
    $blkfunc_get = BULK_SETTINGS;
    $blkfunc_get[] = 'outboundcid';
    foreach ($blkfunc_get as $action){
        $function = 'get_'.$action;
        unset($oldValue);
        foreach ($mainextensions as $mainextension) {
            $temp = $function($mainextension);
            if (!isset($oldValue)) {
                $oldValue = $temp;
            } elseif ($oldValue !== $temp) {
                 $r[$action] = null;
                 unset($oldValue);
                 break;
            }
        }
        if (isset($oldValue)) {
            $r[$action] = $oldValue;
        }
    }
    return $r;
}

function bulkSettingsApply(array $mainextensions, array $params): string {
    $err = '';
    foreach ($params as $action => $data) {
        if (in_array($action,BULK_SETTINGS,true)) {
            $function = 'post_'.$action;
            $res = $function($mainextensions,$data);
            if ($res !== true) {
                $err .= $res."\n";
            }
        }
    }
    if (isset($params['outboundcid_fixed']) && !is_null($params['outboundcid_fixed'])) {
        if (!isset($params['outboundcid_variable']) || $params['outboundcid_variable'] == 0 || $params['outboundcid_variable'] == '') {
            $res = post_outboundcid($mainextensions,$params['outboundcid_fixed']);
            if ($res !== true) {
                $err .= $res."\n";
            }
        } else {
            foreach ($mainextensions as $mainextension) {
                $res = post_outboundcid(array($mainextension), $params['outboundcid_fixed'].substr($mainextension,-$params['outboundcid_variable']));
                if ($res !== true) {
                    $err .= $res."\n";
                }
            }
        }
    }
    return $err;
}

function bulkDestinations() {
    include_once('/etc/freepbx.conf');
    include_once('/var/www/html/freepbx/admin/modules/announcement/functions.inc.php');
    include_once('/var/www/html/freepbx/admin/modules/daynight/functions.inc.php');
    include_once('/var/www/html/freepbx/admin/modules/queues/functions.inc.php');
    include_once('/var/www/html/freepbx/admin/modules/ringgroups/functions.inc.php');
    include_once('/var/www/html/freepbx/admin/modules/timeconditions/functions.inc.php');
    include_once('/var/www/html/freepbx/admin/modules/voicemail/functions.inc.php');
    return drawselects('app-blackhole,hangup,1','unavailable_destination',false,false,'',false,true,true);
}
