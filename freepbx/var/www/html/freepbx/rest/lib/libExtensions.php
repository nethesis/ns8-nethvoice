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

require_once __DIR__.'/libPhoneKeyLabels.php';
require_once __DIR__.'/libUsageFacts.php';

define('NETHVOICE_CODECS_SOFTPHONE', 'opus,g722,ulaw,alaw,h264,vp8');
define('NETHVOICE_CODECS_PHONE', 'g722,ulaw,alaw,h264,vp8');

// nethvoice-db-init stores the softphone list, NETHVOICE_SOFTPHONE_CODECS
// once validated or the default, where it can change without a restart.
function getSoftphoneCodecs() {
    $codecs = FreePBX::Database()->query("SELECT `value` FROM `admin` WHERE `variable` = 'softphone_codecs'")->fetchColumn();
    return $codecs ?: NETHVOICE_CODECS_SOFTPHONE;
}

function setExtensionCodecs($extension, $codecs) {
    return setSipData($extension, 'allow', $codecs);
}

function extensionExists($e, $extensions)
{
    foreach ($extensions as $extension) {
        if ($extension['extension'] == $e) {
            return true;
        }
    }
    return false;
}

function isExtensionNumber($extension) {
    return (is_string($extension) || is_int($extension)) && preg_match('/^[0-9]+$/D', (string) $extension) === 1;
}

function getExtensionSecret($extension) {
    $stmt = FreePBX::Database()->prepare('SELECT data FROM `sip` WHERE id = ? AND keyword="secret"');
    $stmt->execute(array($extension));
    $line = $stmt->fetchColumn();
    return !empty($line) ? $line : false;
}

function createExtension($mainextensionnumber,$delete=false){
    try {
        global $astman;
        $fpbx = FreePBX::create();
        $dbh = FreePBX::Database();

        if ($delete) {
            $stmt = $dbh->prepare('SELECT `extension` FROM `rest_devices_phones` WHERE `extension` LIKE ? AND `type` = "temporaryphysical"');
            $stmt->execute(array('9_'.$mainextensionnumber));
            $res = $stmt->fetchAll();
            if (count($res) >0 ) {
                foreach ($res as $extension) {
                    // delete temporary extension
                    deletePhysicalExtension($extension[0]);
                    deleteExtension($extension[0]);
                }
            }
        }

        //get main extension details
        $mainextensions = $fpbx->Core->getAllUsers();
        foreach ($mainextensions as $ve) {
            if ($ve['extension'] == $mainextensionnumber) {
                $mainextension = $ve;
                break;
            }
        }

        $stmt = $dbh->prepare("SELECT * FROM `rest_devices_phones` WHERE `extension` = ?");
        $stmt->execute(array($mainextensionnumber));
        $res = $stmt->fetchAll();
        if (count($res)===0) {
           //Main extension isn't already used use mainextension as extension
           $extension = $mainextensionnumber;

           //set callgroup and pickupgroup to 1
           $sql = 'UPDATE IGNORE `sip` SET `data` = "1" WHERE `id` = ? AND (`keyword` = "namedcallgroup" OR `keyword` = "namedpickupgroup")';
           $stmt = $dbh->prepare($sql);
           $stmt->execute(array($extension));

           setExtensionCodecs($extension, NETHVOICE_CODECS_PHONE);
        } else {
            //create new extension
            //get first free physical extension number for this main extension
            $extensions = $fpbx->Core->getAllUsersByDeviceType();
            for ($i=91; $i<=98; $i++) {
                if (!extensionExists($i.$mainextensionnumber, $extensions)) {
                    $extension = $i.$mainextensionnumber;
                    break;
                }
            }
            //error if there aren't available extension numbers
            if (!isset($extension)) {
                throw new Exception("There aren't available extension numbers");
            }

            //delete extension
            deletePhysicalExtension($extension);
            deleteExtension($extension);

            //create physical extension
            $data['name'] = $mainextension['name'];
            $mainextdata = $fpbx->Core->getUser($mainextension['extension']);
            $data['outboundcid'] = $mainextdata['outboundcid'];
            $data['vm'] = 'no';
            $res = $fpbx->Core->processQuickCreate('pjsip', $extension, $data);
            if (!$res['status']) {
                throw new Exception("Error creating extension");
            }
            //Set cid_masquerade (CID Num Alias)
            $astman->database_put("AMPUSER",$extension."/cidnum",$mainextensionnumber);

            // Inherit context, ringing time, call group, pickup group, and optional destinations from mainextension
            include_once __DIR__.'/libBulk.php';
            post_context([$extension],get_context($mainextensionnumber));
            post_ringtime([$extension],get_ringtime($mainextensionnumber));
            $sql = 'SELECT `data` FROM `sip` WHERE `id`=? AND `keyword`="namedcallgroup"';
            $sth = $dbh->prepare($sql);
            $sth->execute([$mainextensionnumber]);
            $maincallgroup = $sth->fetchColumn();
            if ($maincallgroup === false) {
                $maincallgroup = '';
            }
            $sql = 'UPDATE `sip` SET `data`= ? WHERE `id`=? AND `keyword`="namedcallgroup"';
            $sth = $dbh->prepare($sql);
            $sth->execute([$maincallgroup,$extension]);
            $sql = 'SELECT `data` FROM `sip` WHERE `id`=? AND `keyword`="namedpickupgroup"';
            $sth = $dbh->prepare($sql);
            $sth->execute([$mainextensionnumber]);
            $mainpickupgroup = $sth->fetchColumn();
            if ($mainpickupgroup === false) {
                $mainpickupgroup = '';
            }
            $sql = 'UPDATE `sip` SET `data`= ? WHERE `id`=? AND `keyword`="namedpickupgroup"';
            $sth = $dbh->prepare($sql);
            $sth->execute([$mainpickupgroup,$extension]);
            setExtensionCodecs($extension, NETHVOICE_CODECS_PHONE);

            post_noanswerdest([$extension],get_noanswerdest($mainextensionnumber));
            post_busydest([$extension],get_busydest($mainextensionnumber));
            post_notreachabledest([$extension],get_notreachabledest($mainextensionnumber));

            //Add device to main extension devices
            $existingdevices = $astman->database_get("AMPUSER", $mainextensionnumber."/device");
            if (empty($existingdevices)) {
                $astman->database_put("AMPUSER", $mainextensionnumber."/device", $extension);
            } else {
                $existingdevices_array = explode('&', $existingdevices);
                if (!in_array($extension, $existingdevices_array)) {
                    $existingdevices_array[]=$extension;
                    $existingdevices = implode('&', $existingdevices_array);
                    $astman->database_put("AMPUSER", $mainextensionnumber."/device", $existingdevices);
                }
            }
        }

        //set accountcode = mainextension
        $sql = 'UPDATE IGNORE `sip` SET `data` = ? WHERE `id` = ? AND `keyword` = "accountcode"';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($mainextensionnumber,$extension));
        // Set accountcode also in astdb
        $astman->database_put("AMPUSER",$extension."/accountcode",$mainextensionnumber);

        // disable directmedia
        $sql = 'UPDATE IGNORE `sip` SET `data` = "no" WHERE `id` = ? AND `keyword` = "direct_media"';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));

        // Set callerid
        setSipData($extension,'callerid',$mainextension['name']. " <{$mainextension['extension']}>");

        // Set extension context based on cti profile
        setExtensionCustomContextProfile($extension);

        return $extension;
    } catch (Exception $e) {
       error_log($e->getMessage());
       return false;
    }
}

function useExtensionAsWebRTC($extension) {
    try {
        $dbh = FreePBX::Database();

        //disable call waiting
        global $astman;
        $astman->database_del("CW",$extension);

        setExtensionCodecs($extension, getSoftphoneCodecs());

        //Set SIP options
        // Set rewrite contact = no
        setSipData($extension,'rewrite_contact','yes');
        // disable SRTP
        setSipData($extension,'media_encryption','no');
        // Set outbound proxy
        setSipData($extension,'outbound_proxy','');
        // Set force_rport to yes
        setSipData($extension,'force_rport','yes');
        // Set rtp_symmetric to yes
        setSipData($extension,'rtp_symmetric','yes');
        // Set transport to udp
        setSipData($extension,'transport','0.0.0.0-udp');

        // insert WebRTC extension in password table
        $extension_secret = getExtensionSecret($extension);
        $sql = 'SELECT id FROM rest_devices_phones WHERE extension = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        $res = $stmt->fetchAll();
        $uidquery = 'SELECT userman_users.id'.
                ' FROM userman_users'.
                ' WHERE userman_users.default_extension = ? LIMIT 1';
        if (empty($res)) {
            $sql = 'INSERT INTO `rest_devices_phones`'.
                ' SET user_id = ('. $uidquery. '), extension = ?, secret= ?, type = "webrtc", mac = NULL, line = NULL';
            $stmt = $dbh->prepare($sql);

            if ($stmt->execute(array(getMainExtension($extension),$extension,$extension_secret))) {
                return true;
            }
        } else {
            $sql = 'UPDATE `rest_devices_phones`'.
                ' SET user_id = ('. $uidquery. '), secret= ?, type = "webrtc"' .
                ' WHERE extension = ?';
            $stmt = $dbh->prepare($sql);
            if ($stmt->execute(array(getMainExtension($extension),$extension_secret,$extension))) {
                return true;
            }
        }
    } catch (Exception $e) {
       error_log($e->getMessage());
       return false;
    }
}

function useExtensionAsNethLink($extension) {
    try {
        $dbh = FreePBX::Database();

        //disable call waiting
        global $astman;
        $astman->database_del("CW",$extension);

        setExtensionCodecs($extension, getSoftphoneCodecs());

        //Set SIP options
        // Set rewrite contact = no
        setSipData($extension,'rewrite_contact','yes');
        // disable SRTP
        setSipData($extension,'media_encryption','no');
        // Set outbound proxy
        setSipData($extension,'outbound_proxy','');
        // Set force_rport to yes
        setSipData($extension,'force_rport','yes');
        // Set rtp_symmetric to yes
        setSipData($extension,'rtp_symmetric','yes');
        // Set transport to udp
        setSipData($extension,'transport','0.0.0.0-udp');

        // insert NethLink extension in password table
        $extension_secret = getExtensionSecret($extension);
        $sql = 'SELECT id FROM rest_devices_phones WHERE extension = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        $res = $stmt->fetchAll();
        $uidquery = 'SELECT userman_users.id'.
                ' FROM userman_users'.
                ' WHERE userman_users.default_extension = ? LIMIT 1';
        if (empty($res)) {
            $sql = 'INSERT INTO `rest_devices_phones`'.
                ' SET user_id = ('. $uidquery. '), extension = ?, secret= ?, type = "nethlink", mac = NULL, line = NULL';
            $stmt = $dbh->prepare($sql);

            if ($stmt->execute(array(getMainExtension($extension),$extension,$extension_secret))) {
                return true;
            }
        } else {
            $sql = 'UPDATE `rest_devices_phones`'.
                ' SET user_id = ('. $uidquery. '), secret= ?, type = "nethlink"' .
                ' WHERE extension = ?';
            if ($stmt->execute(array(getMainExtension($extension),$extension_secret,$extension))) {
                return true;
            }
        }
    } catch (Exception $e) {
       error_log($e->getMessage());
       return false;
    }
}

function useExtensionAsCustomPhysical($extension, $secret = false, $type = 'physical', $web_user = null ,$web_password = null) {
    try {
        //disable call waiting
        global $astman;
        $astman->database_del("CW",$extension);
        $dbh = FreePBX::Database();

        // Overwrite sip password with the one provided
        if ($secret != false) {
            $sql = 'UPDATE `sip` SET `data` = ? WHERE `id` = ? AND `keyword` = "secret"';
            $stmt = $dbh->prepare($sql);
            $stmt->execute(array($secret,$extension));
        } else {
            $secret = getExtensionSecret($extension);
        }

        // insert created physical extension in password table
        $sql = 'INSERT INTO `rest_devices_phones` SET user_id = ( '.
               'SELECT userman_users.id FROM userman_users WHERE userman_users.default_extension = ? '.
               '), extension = ?, secret= ?, web_user = ?, web_password = ?, type = ?';
        $stmt = $dbh->prepare($sql);
        $res = $stmt->execute(array(getMainExtension($extension),$extension,$secret,$web_user,$web_password,$type));
        if (!$res) {
            throw new Exception("Error creating custom device");
        }

        setExtensionCodecs($extension, NETHVOICE_CODECS_PHONE);
        // Set rewrite contact = no
        setSipData($extension,'rewrite_contact','no');
        // disable SRTP
        setSipData($extension,'media_encryption','no');
        // Set outbound proxy
        setSipData($extension,'outbound_proxy','sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr');
        // Set force_rport to no
        setSipData($extension,'force_rport','no');
        // Set rtp_symmetric to no
        setSipData($extension,'rtp_symmetric','no');
        // Set transport to udp
        setSipData($extension,'transport','0.0.0.0-udp');

        return true;
     } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function useExtensionAsMobileApp($extension) {
    try {
        //disable call waiting
        global $astman;
        $astman->database_del("CW",$extension);
        $dbh = FreePBX::Database();

        $secret = getExtensionSecret($extension);

        // insert created physical extension in password table
        $sql = 'INSERT INTO `rest_devices_phones` SET user_id = ( '.
               'SELECT userman_users.id FROM userman_users WHERE userman_users.default_extension = ? '.
               '), extension = ?, secret = ?, type = "mobile"';
        $stmt = $dbh->prepare($sql);
        $res = $stmt->execute(array(getMainExtension($extension),$extension,$secret));
        if (!$res) {
            throw new Exception("Error creating custom device");
        }

        setExtensionCodecs($extension, getSoftphoneCodecs());
        // Set force_rport to no
        setSipData($extension,'force_rport','no');
        // Set maximum_expiration
        setSipData($extension,'maximum_expiration','7200');
        // disable SRTP
        setSipData($extension,'media_encryption','no');
        // Set outbound proxy
        setSipData($extension,'outbound_proxy','sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr');
        // Set qualifyfreq
        setSipData($extension,'qualifyfreq','60');
        // Set rewrite contact = no
        setSipData($extension,'rewrite_contact','no');
        // Set rtp_symmetric to no
        setSipData($extension,'rtp_symmetric','no');
        // Set transport to udp
        setSipData($extension,'transport','0.0.0.0-udp');

        return true;
     } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function useExtensionAsPhysical($extension,$mac,$model,$line=false,$web_user = null,$web_password = null) {
    $provisioningEngine = getProvisioningEngine();
    if ($provisioningEngine == 'freepbx') {
        return legacy_useExtensionAsPhysical($extension,$mac,$model,$line,$web_user,$web_password);
    } elseif ($provisioningEngine == 'tancredi') {
        return tancredi_useExtensionAsPhysical($extension,$mac,$model,$line,$web_user,$web_password);
    } else {
        throw new Exception('Unknown provisioning!');
    }
}

function legacy_useExtensionAsPhysical($extension,$mac,$model,$line=false, $web_user = null ,$web_password = null) {
    try {
        require_once(__DIR__. '/../lib/modelRetrieve.php');
        //disable call waiting
        global $astman;
        $astman->database_del("CW",$extension);

        // insert created physical extension in password table
        $dbh = FreePBX::Database();
        $stmt = $dbh->prepare('SELECT data FROM `sip` WHERE id = ? AND keyword = "secret"');
        $stmt->execute(array($extension));
        $extension_secret = $stmt->fetchColumn();
        if ($extension_secret === false) {
            throw new RuntimeException('Extension secret not found');
        }
        $vendor = getVendorFromMac($mac);
        $stmt = $dbh->prepare('SELECT COUNT(*) AS num FROM `rest_devices_phones` WHERE mac = ?');
        $stmt->execute(array($mac));
        $res = (int) $stmt->fetchColumn();
        if ($res == 0) {
            addPhone($mac, $vendor, $model);
        }
        if ( isset($line) && $line ) {
            $sql = 'UPDATE `rest_devices_phones` SET user_id = ( '.
                   'SELECT userman_users.id FROM userman_users WHERE userman_users.default_extension = ? '.
                   '), extension = ?, secret= ?, web_user = ?, web_password = ?, type = "physical" WHERE mac = ? AND line = ?';
            $stmt = $dbh->prepare($sql);
            $res = $stmt->execute(array(getMainExtension($extension),$extension,$extension_secret,$web_user,$web_password,$mac,$line));
        } else {
            $sql = 'UPDATE `rest_devices_phones` SET user_id = ( '.
                   'SELECT userman_users.id FROM userman_users WHERE userman_users.default_extension = ? '.
                   '), extension = ?, secret= ?, web_user = ?, web_password = ?, type = "physical" WHERE mac = ?';
            $stmt = $dbh->prepare($sql);
            $res = $stmt->execute(array(getMainExtension($extension),$extension,$extension_secret,$web_user,$web_password,$mac));
        }

        if ($res) {
            setExtensionCodecs($extension, NETHVOICE_CODECS_PHONE);
            // Add extension to endpointman
            $endpoint = FreePBX::endpointmanager();
            $mainextension = FreePBX::create()->Core->getUser(getMainExtension($extension));
            $mainextension_name = $mainextension['name'] ?? getMainExtension($extension);
            // Get model id by mac
            $brand = $endpoint->get_brand_from_mac($mac);
            $models = $endpoint->models_available(null, $brand['id']);
            $model_id = null;
            foreach ($models as $m) {
                if ($m['text'] === $model) {
                    $model_id = $m['value'];
                    break;
                }
            }
            if (!$model_id) {
                throw new Exception('model not found');
            } else {
                $stmt = $dbh->prepare('SELECT id FROM endpointman_mac_list WHERE mac = ?');
                $stmt->execute(array(preg_replace('/:/', '', $mac)));
                $mac_id = $stmt->fetchColumn();
                if ($mac_id) {
                     // add line if device already exist
                    $endpoint->add_line($mac_id, $line, $extension, $mainextension_name);
                } else {
                    // add device to endpointman module
                    $mac_id = $endpoint->add_device($mac, $model_id, $extension, null, $line, $mainextension_name);
                }
            }
        } else {
            throw new Exception("Error adding device");
        }
        return true;
     } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function tancredi_useExtensionAsPhysical($extension,$mac,$model,$line=false,$web_user = null ,$web_password = null) {
    //disable call waiting
    global $astman;
    $astman->database_del("CW",$extension);

    // insert created physical extension in password table
    $dbh = FreePBX::Database();
    $stmt = $dbh->prepare('SELECT data FROM `sip` WHERE id = ? AND keyword = "secret"');
    $stmt->execute(array($extension));
    $extension_secret = $stmt->fetchColumn();
    if ($extension_secret === false) {
        error_log('Extension secret not found');
        return false;
    }
    $vendor = getVendorFromMac($mac);
    $stmt = $dbh->prepare('SELECT COUNT(*) AS num FROM `rest_devices_phones` WHERE mac = ?');
    $stmt->execute(array($mac));
    $res = (int) $stmt->fetchColumn();
    if ($res == 0) {
        addPhone($mac, $vendor, $model);
    }
    $sql = 'UPDATE `rest_devices_phones` SET user_id = ( '.
           'SELECT userman_users.id FROM userman_users WHERE userman_users.default_extension = ? '.
           '), extension = ?, secret= ?, web_user = ?, web_password = ?, type = "physical" WHERE mac = ?';
    $stmt = $dbh->prepare($sql);
    $res = $stmt->execute(array(getMainExtension($extension),$extension,$extension_secret,$web_user,$web_password,$mac));
    if ($res) {
        setExtensionCodecs($extension, NETHVOICE_CODECS_PHONE);
        // Set rewrite contact = no
        setSipData($extension,'rewrite_contact','no');
        // disable SRTP
        setSipData($extension,'media_encryption','no');
        // Set outbound proxy
        setSipData($extension,'outbound_proxy','sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr');
        // Set force_rport to no
        setSipData($extension,'force_rport','no');
        // Set rtp_symmetric to no
        setSipData($extension,'rtp_symmetric','no');
        // Set transport to udp
        setSipData($extension,'transport','0.0.0.0-udp');

        return true;
    }
    return false;
}

/*
* Get vendor from MAC address
*/
function getVendorFromMac($mac) {
    $mac = strtoupper(str_replace([':', '-'], '', $mac)); // MAC format sanitization
    $vendors_ranges = json_decode(file_get_contents(__DIR__. '/../lib/macAddressMap.json'), true);
    foreach ($vendors_ranges as $vendor => $ranges) {
        foreach ($ranges as $range) {
            $startMac = strtoupper(str_replace([':', '-'], '', $range["start"]));
            $endMac   = strtoupper(str_replace([':', '-'], '', $range["end"]));
            $macVal   = hexdec($mac);
            $startVal = hexdec($startMac);
            $endVal   = hexdec($endMac);
            if ($macVal >= $startVal && $macVal <= $endVal) {
                return $vendor;
            }
        }
    }
    return null;
}

/*
* Register device with Falconieri RPS
*/
function setFalconieriRPS($mac, $provisioningUrl, $lk = null, $secret = null) {
    $vendor = getVendorFromMac($mac);
    if($vendor == 'Snom') {
        $provider = 'snom';
    } elseif($vendor == 'Gigaset') {
        $provider = 'gigaset';
    } elseif($vendor == 'Fanvil'|| $vendor == 'Nethesis') {
        $provider = 'fanvil';
    } elseif($vendor == 'Yealink/Dreamwave') {
        $provider = 'yealink';
    } else {
        return array("httpCode" => 400, "error" => "provider_not_supported");
    }

    //get LK
    $lk = $_ENV['SUBSCRIPTION_SYSTEMID'];

    //get secret
    $secret = $_ENV['SUBSCRIPTION_SECRET'];

    $mac = strtr(strtoupper($mac), ':', '-'); // MAC format sanitization
    $queryUrl = "https://rps.nethesis.it/providers/{$provider}/{$mac}";
    $data = json_encode(array("url" => $provisioningUrl), JSON_UNESCAPED_SLASHES);

    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $queryUrl);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 15);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PUT');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, TRUE);

    curl_setopt($ch, CURLOPT_POSTFIELDS, $data);
    curl_setopt($ch, CURLOPT_USERPWD, $lk . ':' . $secret);
    curl_setopt($ch, CURLOPT_HEADER, FALSE);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array(
        "Content-Type: application/json;charset=utf-8",
        "Accept: application/json;charset=utf-8",
    ));

    $response = curl_exec($ch);
    if (curl_errno($ch)) {
       error_log(__FILE__.':'.__LINE__.' curl error: '.curl_error($ch));
    }
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $result = array_merge(array('httpCode' => $httpCode), (array) json_decode($response, TRUE));
    if ($httpCode == 200) {
        error_log(sprintf('[NOTICE] Registered MAC %s with Falconieri RPS. Raw response: %s', $mac, $response ?: '<empty>'));
    } else {
        error_log(sprintf('[ERROR] Unexpected HTTP response from Falconieri RPS gateway: %s - %s', $httpCode, $response ?: '<empty>'));
        error_log(sprintf('[ERROR] ...To replay the request run: curl -v %s --basic --user %s -H \'Content-Type: application/json\' -X PUT --data %s',
            escapeshellarg($queryUrl),
            escapeshellarg("$lk:$secret"),
            escapeshellarg($data)
        ));
    }
    return $result;
}

function tancrediFirstAccessUrl($mac, $client) {
    $compactMac = str_replace(array(':', '-'), '', strtoupper(trim((string) $mac)));
    if (!preg_match('/^[0-9A-F]{12}$/D', $compactMac)) {
        return null;
    }
    $path = 'phones/'.implode('-', str_split($compactMac, 2));
    $phone = $client->getMany(array($path))[$path] ?? null;
    $url = is_array($phone) ? ($phone['provisioning_url1'] ?? null) : null;
    return is_string($url) && $url !== '' ? $url : null;
}

function useExtensionAsGSWaveApp($extension,$mac,$model) {
    try {
        //disable call waiting
        global $astman;
        $astman->database_del("CW",$extension);

        // insert created physical extension in password table
        $extension_secret = getExtensionSecret($extension);
        $dbh = FreePBX::Database();
        $sql = 'UPDATE `rest_devices_phones` SET user_id = ( '.
               'SELECT userman_users.id FROM userman_users WHERE userman_users.default_extension = ? '.
               '), extension = ?, secret= ?, type = "physical" WHERE mac = ?';
        $stmt = $dbh->prepare($sql);
        $res = $stmt->execute(array(getMainExtension($extension),$extension,$extension_secret,$mac));

        if ($res) {
            // Add extension to endpointman
            $endpoint = \FreePBX::Endpointmanager();
            $mainextension = FreePBX::create()->Core->getUser(getMainExtension($extension));
            $mainextension_name = $mainextension['name'] ?? getMainExtension($extension);
            // brand id hardcoded to "App"
            $brand = array('id' => 23, 'name' => 'App');
            $models = $endpoint->models_available(null, $brand['id']);
            $model_id = null;
            foreach ($models as $m) {
                if ($m['text'] === $model) {
                    $model_id = $m['value'];
                    break;
                }
            }
            if (!$model_id) {
                throw new Exception('model not found');
            } else {
                // add device to endpointman module
                $mac_id = $endpoint->add_device($mac, $model_id, $extension, null, null, $mainextension_name);
            }
        } else {
            throw new Exception("Error adding device");
        }

        setExtensionCodecs($extension, NETHVOICE_CODECS_PHONE);

        //Allows unencrypted SRTP
        $sql = 'UPDATE IGNORE `sip` SET `data` = ? WHERE `id` = ? AND `keyword` = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array('yes',$extension,'media_encryption_optimistic'));

        return true;
     } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function isMainExtension($extension) {
    try {
        if ($extension == "") {
            throw new Exception("Error: empty extension");
        }
        $dbh = FreePBX::Database();
        $sql = 'SELECT `username` FROM `userman_users` WHERE `default_extension` = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        $res = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (isset($res) && !empty($res)) {
            return true;
        } else {
            return false;
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return -1;
    }
}

function getMainExtension($extension) {
    try {
        if (isMainExtension($extension)) {
            return $extension;
        } else {
            return substr($extension, 2);
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return -1;
    }
}

// Resolve only an exact, unambiguous main extension, never a secondary device.
function getMainExtensionUser($extension) {
    if (!preg_match('/\A[0-9]{1,20}\z/D', $extension)) {
        return null;
    }
    $stmt = FreePBX::Database()->prepare('SELECT id, username, default_extension FROM userman_users WHERE default_extension = ? LIMIT 2');
    $stmt->execute([$extension]);
    $users = $stmt->fetchAll(\PDO::FETCH_ASSOC);
    return count($users) === 1 ? $users[0] : null;
}

// Expose availability only; mailbox passwords and addresses stay in FreePBX.
function getMainExtensionVoicemailEnabled($extension) {
    global $astman;
    if (!preg_match('/\A[0-9]{1,20}\z/D', $extension)) {
        throw new InvalidArgumentException('invalid_main_extension');
    }
    $stmt = FreePBX::Database()->prepare('SELECT voicemail FROM users WHERE extension = ? LIMIT 2');
    $stmt->execute([$extension]);
    $contexts = $stmt->fetchAll(\PDO::FETCH_COLUMN);
    $context = count($contexts) === 1 ? $contexts[0] : null;
    if (!is_string($context) || in_array($context, ['', 'novm', 'disabled'], true)
        || !preg_match('/\A[A-Za-z0-9_.-]{1,50}\z/D', $context)) return false;
    try {
        $mailbox = $astman->GetVar(null, 'VM_INFO('.$extension.'@'.$context.',exists)');
        return ($mailbox['Response'] ?? '') === 'Success' && ($mailbox['Value'] ?? '') === '1';
    } catch (Throwable $error) {
        return false;
    }
}

// Synthesized deposits use local mailbox storage only.
function getAgentVoicemailDepositEnabled(string $extension): bool {
    try {
        $voicemail = FreePBX::create()->Voicemail;
        $mailbox = $voicemail->getMailbox($extension, false);
        if (!is_array($mailbox)) return false;
        $general = $voicemail->getVoicemail(false)['general'] ?? [];
        $attach = $mailbox['options']['attachextrecs'] ?? $general['attachextrecs'] ?? '';
        return !in_array(strtolower((string)$attach), ['yes','true','on','1','y','t'], true);
    } catch (Throwable $error) {
        return false;
    }
}

// A callback must authenticate with a configured, non-default mailbox PIN.
function getAgentCallbackMailbox(string $extension): ?string {
    try {
        $box = FreePBX::create()->Voicemail->getMailbox($extension, false);
        $pin = $box['pwd'] ?? '';
        if (!is_string($pin) || !preg_match('/^[0-9]{4,16}$/D', $pin) || $pin === $extension
            || preg_match('/^(.)\1+$/D', $pin) || in_array($pin, ['1234','4321','12345','123456'], true)) return null;
        return $box['vmcontext'] ?? null;
    } catch (Throwable $error) {
        return null;
    }
}

// Read live main-extension hints and forwarding flags without the AstDB cache.
function getMainExtensionPresence($extension) {
    global $astman;
    if (!preg_match('/\A[0-9]{1,20}\z/D', $extension)) {
        throw new InvalidArgumentException('invalid_main_extension');
    }
    $values = [];
    foreach (['DND', 'CF'] as $family) {
        // Channel-less AMI GetVar(DB(...)) can return empty despite a set key.
        $result = $astman->Command('database get '.$family.' '.$extension);
        if (($result['Response'] ?? '') !== 'Success' || !isset($result['data'])) {
            throw new RuntimeException('extension_presence_unavailable');
        }
        if (preg_match('/^Value: (.*)$/m', $result['data'], $match)) {
            $values[$family] = trim($match[1]);
        } elseif (strpos($result['data'], 'Database entry not found.') !== false) {
            $values[$family] = '';
        } else {
            throw new RuntimeException('extension_presence_unavailable');
        }
    }
    $state = $astman->ExtensionState($extension, 'ext-local');
    if (($state['Response'] ?? '') !== 'Success' || !isset($state['Status'])) {
        throw new RuntimeException('extension_state_unavailable');
    }
    $presence = [0=>'online', 1=>'busy', 2=>'busy', 4=>'offline', 8=>'ringing', 9=>'busy', 16=>'busy', 17=>'busy'][(string)$state['Status']] ?? 'unknown';
    if ($values['DND'] === 'YES') {
        $presence = 'dnd';
    } elseif ($values['CF'] !== '') {
        // Native voicemail forwarding uses the same CF key with * or vmu.
        $presence = preg_match('/\A(?:\*|vmu)/', $values['CF']) ? 'voicemail' : 'callforward';
    }
    return ['effective_presence'=>$presence, 'device_state'=>(string)$state['Status']];
}


function deleteExtension($extension,$wipemain=false) {
    try {
        global $astman;
        $dbh = FreePBX::Database();
        if (isMainExtension($extension) === false || $wipemain) {
            $mainextension = substr($extension, 2);
            // clean extension
            $fpbx = FreePBX::create();
            $fpbx->Core->delUser($extension);
            $fpbx->Core->delDevice($extension);

            //Remove device from main extension
            $existingdevices = $astman->database_get("AMPUSER", $mainextension."/device");
            if (!empty($existingdevices)) {
                $existingdevices_array = explode('&', $existingdevices);
                $arraykey = array_search($extension,$existingdevices_array);
                if ($arraykey !== FALSE ) {
                    unset($existingdevices_array[$arraykey]);
                    $existingdevices = implode('&', $existingdevices_array);
                    $astman->database_put("AMPUSER", $mainextension."/device", $existingdevices);
                }
            }
        } else {
            setSipData($extension,'media_encryption','no');
            setSipData($extension,'transport','');
            setSipData($extension,'qualifyfreq','60');
            setSipData($extension,'rewrite_contact','yes');
            setSipData($extension,'maximum_expiration','7200');
        }
        $sql = 'UPDATE rest_devices_phones SET user_id = NULL, extension = NULL, secret = NULL WHERE extension = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        $sql = 'DELETE FROM `rest_devices_phones` WHERE user_id IS NULL AND mac IS NULL';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array());
        $sql = 'DELETE FROM `pin` WHERE extension = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        return true;
    } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function deletePhysicalExtension($extension) {
    try {
        if (getProvisioningEngine() == 'freepbx') {
            $dbh = FreePBX::Database();
            $mac = $dbh->sql('SELECT `mac` FROM `rest_devices_phones` WHERE `extension` = "'.$extension.'"', "getOne");
            // Remove endpoint from endpointman
            $endpoint = FreePBX::endpointmanager();
            $mac_id = $dbh->sql('SELECT id FROM endpointman_mac_list WHERE mac = "'.preg_replace('/:/', '', $mac).'"', "getOne");
            if (!empty($mac_id)) {
                $luid = $dbh->sql('SELECT luid FROM endpointman_line_list WHERE mac_id = "'.$mac_id.'" AND ext = "'.$extension.'"', "getOne");
                $endpoint->delete_line($luid, true);
            }
        }
        return true;
    } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function getMobileAppExtension($mainextension) {
    return _getTypeExtension($mainextension,"mobile");
}

function getWebRTCExtension($mainextension) {
    return _getTypeExtension($mainextension,"webrtc");
}

function getNethLinkExtension($mainextension) {
    return _getTypeExtension($mainextension,"nethlink");
}

function getWebRTCMobileExtension($mainextension) {
    return _getTypeExtension($mainextension,"webrtc_mobile");
}

function getNethLinkMobileExtension($mainextension) {
    return _getTypeExtension($mainextension,"nethlink_mobile");
}

function _getTypeExtension($mainextension,$type) {
    $dbh = FreePBX::Database();
    $uidquery = 'SELECT userman_users.id'.
       ' FROM userman_users'.
       ' WHERE userman_users.default_extension = ?';
    $sql = 'SELECT extension FROM `rest_devices_phones` WHERE user_id = ('. $uidquery. ') AND type = ? AND `extension`';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($mainextension,$type));
    $extension = $stmt->fetchColumn();
    return ($extension === false) ? null : $extension;
}

function getUserExtensionNumbers($mainextension) {
    $fpbx = FreePBX::create();
    $extensions = array($mainextension);
    $pattern = '/^9[0-9]' . preg_quote((string) $mainextension, '/') . '$/';
    foreach ($fpbx->Core->getAllUsers() as $ext) {
        if (preg_match($pattern, (string) $ext['extension']) && !is_array($fpbx->Userman->getUserByDefaultExtension((string) $ext['extension']))) {
            $extensions[] = $ext['extension'];
        }
    }
    return $extensions;
}

function releaseUserExtensions($uid, $mainextension) {
    $dbh = FreePBX::Database();
    $mainextension = trim((string) $mainextension);

    if ($mainextension !== '' && $mainextension !== 'none') {
        foreach (getUserExtensionNumbers($mainextension) as $extension) {
            deletePhysicalExtension($extension);
            deleteExtension($extension,true);
        }
    }

    $sql = 'UPDATE rest_devices_phones'.
      ' SET user_id = NULL'.
      ', extension = NULL'.
      ', secret = NULL'.
      ' WHERE user_id = ? AND mac IS NOT NULL';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($uid));

    $sql = 'DELETE FROM rest_devices_phones'.
      ' WHERE user_id = ? AND mac IS NULL';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($uid));

    $sql = 'DELETE FROM rest_cti_users_groups'.
      ' WHERE user_id = ?';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($uid));
}

function hasMainExtension($user) {
    return is_array($user) && !empty($user['default_extension']) && $user['default_extension'] !== 'none';
}

function getUserMainExtension($username) {
    $user = FreePBX::create()->Userman->getUserByUsername($username);
    return hasMainExtension($user) ? (string) $user['default_extension'] : null;
}

function mainExtensionReassignRefusal($mainextension, $username, $caller, $client = null) {
    include_once __DIR__ . '/libUsersAdmin.php';
    $caller = array('username' => (string) $caller, 'superadmin' => false);
    $source = FreePBX::create()->Userman->getUserByDefaultExtension(trim((string) $mainextension));
    $usernames = array((string) $username);
    if (is_array($source) && !empty($source['username'])) {
        array_unshift($usernames, (string) $source['username']);
    }
    $client = $client ?? usersAdminDefaultClient();
    foreach (array_unique($usernames) as $target) {
        $error = usersAdminTargetError($target, $caller, true) ?? ($client->isConfigured() ? usersAdminProtectedTargetError($client, $target, $caller) : null);
        if ($error !== null) {
            return $error;
        }
    }
    return null;
}

function reassignMainExtension($mainextension, $username, &$keyLabels = null, $tancredi = null) {
    $fpbx = FreePBX::create();
    $dbh = FreePBX::Database();
    $mainextension = trim((string) $mainextension);

    $source = $fpbx->Userman->getUserByDefaultExtension($mainextension);
    if (!is_array($source) || !isset($source['id'])) {
        return [array('message' => 'Main extension not found'), 404];
    }
    $target = $fpbx->Userman->getUserByUsername(trim((string) $username));
    if (!is_array($target) || !isset($target['id'])) {
        return [array('message' => 'User not found'), 404];
    }
    if ((int) $target['id'] === (int) $source['id']) {
        return [array('message' => 'The user already has this main extension'), 422];
    }
    if (hasMainExtension($target)) {
        return [array('message' => 'The user already has a main extension'), 422];
    }

    $status = updateUsermanUser($source['username']);
    if (!is_array($status) || empty($status['status'])) {
        return [array('message' => 'Cannot release the main extension'), 500];
    }

    $moveDevices = $dbh->prepare('UPDATE rest_devices_phones SET user_id = ? WHERE user_id = ?');
    $moveDevices->execute(array($target['id'], $source['id']));

    $status = updateUsermanUser($target['username'], $mainextension);
    if (!is_array($status) || empty($status['status'])) {
        $moveDevices->execute(array($source['id'], $target['id']));
        updateUsermanUser($source['username'], $mainextension);
        return [array('message' => 'Cannot assign the main extension'), 500];
    }

    $sql = 'INSERT IGNORE INTO rest_cti_users_groups (user_id, group_id)'.
      ' SELECT ?, group_id FROM rest_cti_users_groups WHERE user_id = ?';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($target['id'], $source['id']));
    $stmt = $dbh->prepare('DELETE FROM rest_cti_users_groups WHERE user_id = ?');
    $stmt->execute(array($source['id']));

    $stmt = $dbh->prepare('SELECT profile_id FROM rest_users WHERE user_id = ?');
    $stmt->execute(array($target['id']));
    $profile = $stmt->fetchColumn();
    if (empty($profile)) {
        $stmt->execute(array($source['id']));
        $profile = $stmt->fetchColumn();
    }
    if (!empty($profile)) {
        setCTIUserProfile($target['id'], $profile);
    }

    applyMainExtensionOwner($target, $mainextension);

    $keyLabels = updateReassignedKeyLabels(
        $mainextension,
        !empty($source['displayname']) ? $source['displayname'] : $source['username'],
        !empty($target['displayname']) ? $target['displayname'] : $target['username'],
        $tancredi
    );

    return true;
}

function applyMainExtensionOwner($target, $mainextension) {
    $fpbx = FreePBX::create();
    $dbh = FreePBX::Database();
    $extensions = array($mainextension);
    $stmt = $dbh->prepare('SELECT extension FROM rest_devices_phones WHERE user_id = ? AND extension IS NOT NULL AND extension != ""');
    $stmt->execute(array($target['id']));
    $extensions = array_merge($extensions, $stmt->fetchAll(\PDO::FETCH_COLUMN));
    $displayname = !empty($target['displayname']) ? $target['displayname'] : $target['username'];
    FreePBX::Nethcti3()->setExtensionsDisplayName($extensions, $displayname, $mainextension);

    $voicemail = $fpbx->Voicemail;
    $mailbox = $voicemail->getMailbox($mainextension, false);
    if (is_array($mailbox)) {
        $mailbox['name'] = $displayname;
        $mailbox['email'] = isset($target['email']) ? (string) $target['email'] : '';
        $voicemail->updateMailbox($mainextension, $mailbox, false);
    }
}

defined('NETHVOICE_REMOVED_USER_GROUPS') || define('NETHVOICE_REMOVED_USER_GROUPS', '/var/run/nethvoice/removed-user-groups.json');

function getUserCtiGroups($username) {
    $stmt = FreePBX::Database()->prepare('SELECT rest_cti_users_groups.user_id, rest_cti_users_groups.group_id FROM rest_cti_users_groups JOIN userman_users ON userman_users.id = rest_cti_users_groups.user_id WHERE userman_users.username = ?');
    $stmt->execute(array($username));
    $groups = array();
    foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
        $groups[(int) $row['user_id']][] = (int) $row['group_id'];
    }
    return $groups;
}

function updateRemovedUserGroups(callable $change) {
    $handle = @fopen(NETHVOICE_REMOVED_USER_GROUPS, 'c+');
    if ($handle === false) {
        return null;
    }
    try {
        if (!flock($handle, LOCK_EX)) {
            return null;
        }
        @chmod(NETHVOICE_REMOVED_USER_GROUPS, 0600);
        $pending = json_decode((string) stream_get_contents($handle), true);
        $pending = is_array($pending) ? $pending : array();
        $result = $change($pending);
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, json_encode((object) $pending));
        fflush($handle);
        flock($handle, LOCK_UN);
        return $result;
    } finally {
        fclose($handle);
    }
}

function keepRemovedUserGroups($username, $groups) {
    updateRemovedUserGroups(function (&$pending) use ($username, $groups) {
        foreach ($groups as $uid => $ids) {
            $pending[(string) (int) $uid] = array('username' => (string) $username, 'groups' => array_values(array_map('intval', $ids)));
        }
    });
}

function prepareUserRemoval($username) {
    $user = FreePBX::create()->Userman->getUserByUsername($username);
    if (!is_array($user) || !isset($user['id'])) {
        return false;
    }
    $uid = (int) $user['id'];
    $groups = getUserCtiGroups($username)[$uid] ?? array();
    return updateRemovedUserGroups(function (&$pending) use ($uid, $username, $groups) {
        $pending[(string) $uid] = array('username' => (string) $username, 'groups' => array_values(array_map('intval', $groups)), 'removing' => true);
        return true;
    }) === true;
}

function discardUserRemoval($username) {
    if (!is_file(NETHVOICE_REMOVED_USER_GROUPS)) {
        return;
    }
    updateRemovedUserGroups(function (&$pending) use ($username) {
        foreach ($pending as $uid => $entry) {
            if (is_array($entry) && ($entry['username'] ?? null) === (string) $username && !empty($entry['removing'])) {
                unset($pending[$uid]);
            }
        }
    });
}

function userRemovalPrepared($uid, $username) {
    if (!is_file(NETHVOICE_REMOVED_USER_GROUPS)) {
        return false;
    }
    $pending = json_decode((string) @file_get_contents(NETHVOICE_REMOVED_USER_GROUPS), true);
    $entry = is_array($pending) ? ($pending[(string) (int) $uid] ?? null) : null;
    return is_array($entry) && ($entry['username'] ?? null) === (string) $username && !empty($entry['removing']);
}

function takeRemovedUserGroups($uid, $username) {
    if (!is_file(NETHVOICE_REMOVED_USER_GROUPS)) {
        return array();
    }
    $groups = updateRemovedUserGroups(function (&$pending) use ($uid, $username) {
        $entry = $pending[(string) (int) $uid] ?? null;
        if (!is_array($entry) || ($entry['username'] ?? null) !== $username || !is_array($entry['groups'] ?? null)) {
            return array();
        }
        unset($pending[(string) (int) $uid]);
        return array_values(array_map('intval', $entry['groups']));
    });
    return is_array($groups) ? $groups : array();
}

function orphanUserExtensions($uid, $user, $lock = true) {
    $dbh = FreePBX::Database();
    $uid = (int) $uid;
    $username = is_array($user) && isset($user['username']) ? trim((string) $user['username']) : '';
    $mainextension = is_array($user) && isset($user['default_extension']) ? trim((string) $user['default_extension']) : '';
    $removedGroups = takeRemovedUserGroups($uid, $username);

    if ($username === '' || $mainextension === '' || $mainextension === 'none') {
        releaseUserExtensions($uid, 'none');
        $stmt = $dbh->prepare('DELETE FROM rest_users WHERE user_id = ?');
        $stmt->execute(array($uid));
        return false;
    }

    $stmt = $dbh->prepare('SELECT id FROM rest_orphan_extensions WHERE extension = ?');
    $stmt->execute(array($mainextension));
    if ($stmt->fetchColumn() === false) {
        $stmt = $dbh->prepare('SELECT extension, type, mac FROM rest_devices_phones WHERE user_id = ? AND extension IS NOT NULL AND extension != ""');
        $stmt->execute(array($uid));
        $devices = array();
        foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $device) {
            $devices[] = array(
                'extension' => (string) $device['extension'],
                'type' => (string) $device['type'],
                'mac' => empty($device['mac']) ? null : (string) $device['mac'],
            );
        }

        $secrets = array();
        $stmt = $dbh->prepare('SELECT data FROM sip WHERE id = ? AND keyword = "secret"');
        foreach (getUserExtensionNumbers($mainextension) as $extension) {
            $stmt->execute(array($extension));
            $secret = $stmt->fetchColumn();
            if ($secret !== false) {
                $secrets[$extension] = (string) $secret;
            }
        }

        $stmt = $dbh->prepare('SELECT profile_id FROM rest_users WHERE user_id = ?');
        $stmt->execute(array($uid));
        $profile = $stmt->fetchColumn();
        $stmt = $dbh->prepare('SELECT group_id FROM rest_cti_users_groups WHERE user_id = ?');
        $stmt->execute(array($uid));
        $groups = array_map('intval', $stmt->fetchAll(\PDO::FETCH_COLUMN));
        if ($groups === array()) {
            $groups = $removedGroups;
        }

        $stmt = $dbh->prepare('INSERT INTO rest_orphan_extensions (user_id, username, displayname, extension, devices, secrets, profile_id, cti_groups, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        $recorded = $stmt->execute(array(
            $uid,
            $username,
            isset($user['displayname']) ? (string) $user['displayname'] : '',
            $mainextension,
            json_encode($devices),
            json_encode($secrets),
            empty($profile) ? null : (int) $profile,
            json_encode($groups),
            time(),
        ));
        if ($recorded === false) {
            throw new \RuntimeException('Cannot record the extensions of removed user '.$username);
        }

        if ($lock) {
            foreach (array_keys($secrets) as $extension) {
                setSipData($extension, 'secret', bin2hex(random_bytes(16)));
            }
        }

        $stmt = $dbh->prepare('DELETE FROM rest_cti_users_groups WHERE user_id = ?');
        $stmt->execute(array($uid));
        $stmt = $dbh->prepare('DELETE FROM rest_users WHERE user_id = ?');
        $stmt->execute(array($uid));
    }

    $twin = FreePBX::create()->Userman->getUserByUsername($username);
    if (is_array($twin) && isset($twin['id']) && (int) $twin['id'] !== $uid) {
        reattachOrphanExtension($twin);
    }
    return true;
}

function reattachOrphanExtension($target) {
    if (!is_array($target) || !isset($target['id']) || empty($target['username']) || hasMainExtension($target)) {
        return false;
    }
    if (!checkTableExists('rest_orphan_extensions')) {
        return false;
    }
    $dbh = FreePBX::Database();
    $uid = (int) $target['id'];

    $stmt = $dbh->prepare('SELECT * FROM rest_orphan_extensions WHERE username = ? ORDER BY removed_at DESC, id DESC');
    $stmt->execute(array($target['username']));
    $orphan = $stmt->fetch(\PDO::FETCH_ASSOC);
    if (!is_array($orphan)) {
        return false;
    }
    $mainextension = (string) $orphan['extension'];
    $previous = (int) $orphan['user_id'];

    $moveDevices = $dbh->prepare('UPDATE rest_devices_phones SET user_id = ? WHERE user_id = ?');
    $moveDevices->execute(array($uid, $previous));

    $status = updateUsermanUser($target['username'], $mainextension);
    if (!is_array($status) || empty($status['status'])) {
        $moveDevices->execute(array($previous, $uid));
        return false;
    }

    $secrets = json_decode((string) $orphan['secrets'], true);
    foreach (is_array($secrets) ? $secrets : array() as $extension => $secret) {
        setSipData((string) $extension, 'secret', (string) $secret);
    }

    $groups = json_decode((string) $orphan['cti_groups'], true);
    $stmt = $dbh->prepare('INSERT IGNORE INTO rest_cti_users_groups (user_id, group_id) VALUES (?, ?)');
    foreach (is_array($groups) ? $groups : array() as $group) {
        $stmt->execute(array($uid, (int) $group));
    }

    $stmt = $dbh->prepare('SELECT profile_id FROM rest_users WHERE user_id = ?');
    $stmt->execute(array($uid));
    if (empty($stmt->fetchColumn()) && !empty($orphan['profile_id'])) {
        $stmt = $dbh->prepare('INSERT INTO rest_users (user_id, profile_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE profile_id = VALUES(profile_id)');
        $stmt->execute(array($uid, (int) $orphan['profile_id']));
    }

    applyMainExtensionOwner($target, $mainextension);

    $stmt = $dbh->prepare('DELETE FROM rest_orphan_extensions WHERE id = ?');
    $stmt->execute(array($orphan['id']));
    return $mainextension;
}

function listOrphanExtensions() {
    if (!checkTableExists('rest_orphan_extensions')) {
        return array();
    }
    $dbh = FreePBX::Database();
    $stmt = $dbh->prepare('SELECT username, displayname, extension, devices, removed_at FROM rest_orphan_extensions ORDER BY removed_at DESC, extension');
    $stmt->execute(array());
    $orphans = array();
    foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
        $devices = json_decode((string) $row['devices'], true);
        $orphans[] = array(
            'username' => (string) $row['username'],
            'displayname' => (string) $row['displayname'],
            'extension' => (string) $row['extension'],
            'devices' => is_array($devices) ? $devices : array(),
            'removed_at' => gmdate('Y-m-d\TH:i:s\Z', (int) $row['removed_at']),
        );
    }
    return $orphans;
}

function releaseOrphanExtensions($extensions) {
    if (!checkTableExists('rest_orphan_extensions')) {
        return [array('message' => 'Extension not found'), 404];
    }
    $dbh = FreePBX::Database();
    $select = $dbh->prepare('SELECT user_id, extension FROM rest_orphan_extensions WHERE extension = ?');
    $orphans = array();
    foreach (array_unique($extensions) as $extension) {
        $select->execute(array($extension));
        $orphan = $select->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($orphan)) {
            return [array('message' => 'Extension '.$extension.' does not belong to a removed user'), 404];
        }
        $orphans[] = $orphan;
    }

    $delete = $dbh->prepare('DELETE FROM rest_orphan_extensions WHERE extension = ?');
    foreach ($orphans as $orphan) {
        releaseUserExtensions((int) $orphan['user_id'], (string) $orphan['extension']);
        usageFactsForgetOrphan((string) $orphan['extension']);
        $delete->execute(array($orphan['extension']));
    }
    return true;
}

function deleteRemovedUserExtensions($username) {
    $user = FreePBX::create()->Userman->getUserByUsername($username);
    if (is_array($user) && isset($user['id'])) {
        return false;
    }
    usageFactsForgetUser((string) $username);
    if (!checkTableExists('rest_orphan_extensions')) {
        return true;
    }
    $stmt = FreePBX::Database()->prepare('SELECT extension FROM rest_orphan_extensions WHERE username = ?');
    $stmt->execute(array($username));
    $extensions = array_map('strval', $stmt->fetchAll(\PDO::FETCH_COLUMN));
    return $extensions === array() || releaseOrphanExtensions($extensions) === true;
}

function createMainExtensionForUser($username,$mainextension,$outboundcid='',$origin=null) {
    $fpbx = FreePBX::create();
    $dbh = FreePBX::Database();

    //Update user to add this extension as default extension
    //get uid
    $user = $fpbx->Userman->getUserByUsername($username);
    if (!is_array($user) || !isset($user['id'])) {
        return [array('message'=>'User not found' ), 404];
    }
    $uid = $user['id'];

    //Delete user old extension and all his extensions
    $sql = 'SELECT `default_extension` FROM `userman_users` WHERE `username` = ?';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array($username));
    $res = $stmt->fetch(\PDO::FETCH_ASSOC);
    $currentmain = (is_array($res) && !empty($res['default_extension'])) ? $res['default_extension'] : null;
    if (!empty($mainextension) && $mainextension != 'none' && (string) $mainextension === (string) $currentmain && !empty($fpbx->Core->getUser($mainextension))) {
        if ((string) $outboundcid !== '') {
            $stmt = $dbh->prepare('UPDATE users SET outboundcid = ? WHERE extension = ?');
            $stmt->execute(array($outboundcid, $mainextension));
            global $astman;
            $astman->database_put('AMPUSER', $mainextension.'/outboundcid', $outboundcid);
        }
        return true;
    }
    if (!empty($mainextension) && $mainextension != 'none' && (string) $mainextension !== (string) $currentmain) {
        $free = checkFreeExtension($mainextension);
        if ($free !== true ) {
            return [array('message'=>$free ), 422];
        }
    }
    $groups = array();
    if (is_array($res) && !empty($res['default_extension'])) {
        $stmt = $dbh->prepare('SELECT group_id FROM rest_cti_users_groups WHERE user_id = ?');
        $stmt->execute(array($uid));
        $groups = $stmt->fetchAll(\PDO::FETCH_COLUMN);
        releaseUserExtensions($uid, $res['default_extension']);
        $status = updateUsermanUser($username);
    }

    //exit if extension is empty
    error_log(print_r($mainextension,true));
    if (!isset($mainextension) || empty($mainextension) || $mainextension=='none') {
        return [array('message'=>'No extension specified' ), 200];
    }

    //Make sure extension is not in use
    $free = checkFreeExtension($mainextension);
    if ($free !== true ) {
        return [array('message'=>$free ), 422];
    }

    if (isset($user['displayname']) && $user['displayname'] != '') {
        $data['name'] = $user['displayname'];
    } else {
        $data['name'] = $user['username'];
    }

    $data['outboundcid']=$outboundcid;
    //create main extension
    $data['vm'] = 'no';
    $res = $fpbx->Core->processQuickCreate('pjsip', $mainextension, $data);
    if (!$res['status']) {
        return [array('message'=>$res['message']), 500];
    }

    //disable call waiting
    global $astman;
    $astman->database_del("CW",$mainextension);

    //update user with $extension as default extension
    $res = updateUsermanUser($username,$mainextension);
    if (!$res['status']) {
        //Can't assign extension to user, delete extension
        deleteExtension($mainextension);
        $fpbx = FreePBX::create();
        $fpbx->Core->delUser($extension);
        $fpbx->Core->delDevice($extension);

        return [array('message'=>$res['message']), 500];
    }
    $stmt = $dbh->prepare('INSERT IGNORE INTO rest_cti_users_groups (user_id, group_id) VALUES (?, ?)');
    foreach ($groups as $group) {
        $stmt->execute(array($uid, (int) $group));
    }
    if ($origin !== null && ($currentmain === null || $currentmain === 'none')) {
        usageFactsUserOrigin((string) $username, (string) $origin);
    }
    return true;
}

function checkTableExists($table) {
    try {
        $dbh = FreePBX::Database();
        $sql = 'SHOW TABLES LIKE ?';
        $sth = $dbh->prepare($sql);
        $sth->execute(array($table));
        if($sth->fetch(\PDO::FETCH_ASSOC)) {
            return true;
        }
        return false;
    } catch (Exception $e) {
        error_log($e->getMessage());
        return false;
    }
}

function checkFreeExtension($extension){
    try {
        $dbh = FreePBX::Database();
        $extensions = array();
        $extensions[] = $extension;
        for ($i=90; $i<=99; $i++) {
            $extensions[]=$i.$extension;
        }
        foreach ($extensions as $extension) {
            //Check extensions
            $sql = 'SELECT * FROM `sip` WHERE `id`= ?';
            $sth = $dbh->prepare($sql);
            $sth->execute(array($extension));
            if($sth->fetch(\PDO::FETCH_ASSOC)) {
                throw new Exception("Extension $extension already in use");
            }

            //Check ringgroups
            $sql = 'SELECT * FROM `ringgroups` WHERE `grpnum`= ?';
            $sth = $dbh->prepare($sql);
            $sth->execute(array($extension));
            if($sth->fetch(\PDO::FETCH_ASSOC)) {
               throw new Exception("Extension $extension already in use in groups");
            }

            //check custom featurecodes
            $sql = 'SELECT * FROM `featurecodes` WHERE `customcode` = ?';
            $sth = $dbh->prepare($sql);
            $sth->execute(array($extension));
            if($sth->fetch(\PDO::FETCH_ASSOC)) {
                throw new Exception("Extension $extension already in use as custom code");
            }

            //check default featurecodes
            if (checkTableExists("featurecodes")){
                $sql = 'SELECT * FROM `featurecodes` WHERE `defaultcode` = ? AND (`customcode` IS NULL OR `customcode` = "")';
                $sth = $dbh->prepare($sql);
                $sth->execute(array($extension));
                if($sth->fetch(\PDO::FETCH_ASSOC)) {
                    throw new Exception("Extension $extension already in use as default code");
                }
            }

            //check queues
            $sql = 'SELECT * FROM `queues_details` WHERE `id` = ?';
            $sth = $dbh->prepare($sql);
            $sth->execute(array($extension));
            if($sth->fetch(\PDO::FETCH_ASSOC)) {
                throw new Exception("Extension $extension already in use as queue");
            }

            //check trunks
            $sql = 'SELECT * FROM `trunks` WHERE `channelid` = ?';
            $sth = $dbh->prepare($sql);
            $sth->execute(array($extension));
            if($sth->fetch(\PDO::FETCH_ASSOC)) {
                throw new Exception("Extension $extension already in use as trunk");
            }

            //check parkings
            if (checkTableExists("parkplus")){
                $sql = 'SELECT * FROM `parkplus` WHERE `parkext` = ?';
                $sth = $dbh->prepare($sql);
                $sth->execute(array($extension));
                if($sth->fetch(\PDO::FETCH_ASSOC)) {
                    throw new Exception("Extension $extension already in use as parking");
                }
            }
        }
        return true;
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $e->getMessage();
    }
}

function setSipData($extension,$keyword,$data) {
    $dbh = \FreePBX::Database();
    $sql = 'REPLACE INTO `sip` SET `id` = ?, `keyword` = ?, data = ?';
    $stmt = $dbh->prepare($sql);
    $res = $stmt->execute(array($extension,$keyword,$data));
    return $res;
}

function getSipData() {
    $dbh = \FreePBX::Database();
    $sql = 'SELECT `id`,`keyword`,`data` FROM `sip`';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array());
    $res = $stmt->fetchAll(\PDO::FETCH_ASSOC);

    $result = array();
    foreach ($res as $row) {
        if (!array_key_exists($row['id'],$result)) $result[$row['id']] = array();
        $result[$row['id']][$row['keyword']] = $row['data'];
    }

    return $result;
}

function addPhone($mac, $vendor, $model)
{
    $dbh = FreePBX::Database();
    $multiline_phones = array(
        array('Snom'=>'M300'),
        array('Snom'=>'M700')
    );
    $lines = 0;
    if (in_array(array($vendor => $model), $multiline_phones)){
        $stmt = $dbh->prepare('SELECT max_lines from `endpointman_model_list` WHERE `model`=? AND `brand` = (SELECT `id` FROM `endpointman_brand_list` WHERE `name` = ?)');
        $stmt->execute(array($model, $vendor));
        $line = $stmt->fetchColumn();
        $lines = !empty($line) ? $line : false;
    }
    $stmt = $dbh->prepare('DELETE IGNORE FROM `rest_devices_phones` WHERE `mac` = ?');
    $stmt->execute(array($mac));
    if ($lines === 0) {
        $sql = 'INSERT INTO `rest_devices_phones` (`mac`,`vendor`, `model`) VALUES (?,?,?)';
        $stmt = $dbh->prepare($sql);
        return $stmt->execute(array($mac,$vendor,$model));
    } else {
        $ret = true;
        for ($i=1; $i<=$lines; $i++) {
            $sql = 'INSERT INTO `rest_devices_phones` (`mac`,`vendor`, `model`,`line`) VALUES (?,?,?,?)';
            $stmt = $dbh->prepare($sql);
            if (!$stmt->execute(array($mac,$vendor,$model,$i))) {
                $ret = false ;
            }
        }
        return $ret;
    }
}

function setExtensionCustomContextProfile($extension) {
    $dbh = \FreePBX::Database();
    $sql = 'SELECT profile_id FROM rest_devices_phones JOIN rest_users ON rest_devices_phones.user_id = rest_users.user_id JOIN sip on rest_devices_phones.extension COLLATE utf8mb4_general_ci = sip.id WHERE extension = ? AND sip.keyword = "context" AND (sip.data = "from-internal" OR sip.data LIKE "cti-profile-")';
    $stmt = $dbh->prepare($sql);
    $stmt->execute([$extension]);
    $profile_id = $stmt->fetchColumn();
    if (!empty($profile_id)) {
        setSipData($extension,'context','cti-profile-'.$profile_id);
    }
}

function getProvisioningEngine() {
    return 'tancredi';
}

function getDefaultPhoneWebPassword() {
    try {
        $defaults = (new TancrediKeyLabelsClient())->get('defaults');
    } catch (Throwable $e) {
        error_log('Cannot read the default phone web password from Tancredi: '.$e->getMessage());
        return '';
    }
    return isset($defaults['adminpw']) && is_scalar($defaults['adminpw']) ? (string) $defaults['adminpw'] : '';
}

function updateUsermanUser($username, $mainextension = 'none') {
    global $amp_conf;
    $fpbx = FreePBX::create();
    $uid = $fpbx->Userman->getUserByUsername($username)['id'];
    $u = $fpbx->Userman->getUserByID($uid);
    foreach ($fpbx->Userman->getAllDirectories() as $directory) {
        if ($directory['id'] == $u['auth']) {
            $class = 'FreePBX\modules\Userman\Auth\\'.$directory['driver'];
            if(!class_exists($class)) {
                include($amp_conf['AMPWEBROOT']."/admin/modules/userman/functions.inc/auth/modules/".$directory['driver'].".php");
            }
            $d = new $class($fpbx->Userman, $fpbx, $directory['config']);
            $status = $d->updateUser($uid, $username, $username, $mainextension, null, array(), null, false);
            if ($status['status'] == false) {
                error_log(__FUNCTION__ . 'ERROR: ' . $status['message']);
            }
            return $status;
        }
    }
}

function voicemailBoxes(): array {
    $res = FreePBX::Voicemail()->getVoicemail();
    return (isset($res['default']) && is_array($res['default'])) ? $res['default'] : array();
}

function voicemailSetState($extensionNumber, bool $enabled): bool {
    $dbh = FreePBX::Database();
    $users = FreePBX::create()->Core->getAllUsersByDeviceType();
    foreach ($users as $e) {
        if ($e['extension'] === $extensionNumber) {
            $extension = $e;
            break;
        }
    }

    if (!isset($extension)) {
        return false;
    }

    if ($enabled) {
        $voicemail = FreePBX::create()->Voicemail;
        $mailbox = $voicemail->getMailbox($extension['extension'], false);
        $mainextension = getMainExtension($extension['extension']);
        $user = FreePBX::create()->Userman->getUserByDefaultExtension($mainextension);
        $email = is_array($user) && isset($user['email']) ? $user['email'] : '';
        if ($mailbox === null) {
            $tech = $extension['tech'];
            $data = array();
            $data['name'] = $extension['name'];
            $data['vmpwd'] = sprintf('%04d', random_int(0, 9999));
            $data['email'] = $email;
            $data['vm'] = 'yes';
            $voicemail->processQuickCreate($tech, $extension['extension'], $data);
        } elseif (!isset($mailbox['email']) || $mailbox['email'] !== $email) {
            $mailbox['email'] = $email;
            $voicemail->updateMailbox($extension['extension'], $mailbox, false);
        }
    } else {
        FreePBX::create()->Voicemail->delMailbox($extension['extension']);
        $sql = 'UPDATE `users` SET `voicemail` = "novm" WHERE `extension` = ?';
        $sth = $dbh->prepare($sql);
        $sth->execute(array($extension['extension']));
        global $astman;
        $astman->database_put("AMPUSER",$extension['extension']."/voicemail",'novm');
    }
    return true;
}
