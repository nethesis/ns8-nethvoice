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

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

function redactTrunkDetails($details) {
    if (!is_array($details)) {
        return $details;
    }
    foreach (array_keys($details) as $keyword) {
        if (preg_match('/^(secret|md5_cred|auth_)/i', (string) $keyword)) {
            unset($details[$keyword]);
        }
    }
    return $details;
}

/**
 * @api {get} /trunks/count  Retrieve count of all trunks
 */
$app->get('/trunks/count', function (Request $request, Response $response, $args) {
    try {
        $result = array();
        $trunks = FreePBX::Core()->listTrunks();
        foreach($trunks as $trunk) {
            array_push($result, $trunk);
        }
        return jsonResponse($response, count($result),200);
    }
    catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }
});

/**
 * @api {get} /trunks  Retrieve all trunks
 */
$app->get('/trunks', function (Request $request, Response $response, $args) {
    try {
        $result = array();
        $trunks = FreePBX::Core()->listTrunks();
        foreach($trunks as $trunk) {
            // Get trunk username
            $details = FreePBX::Core()->getTrunkDetails($trunk['trunkid']);
            $trunk['username'] = $details['username'];
            $trunk['details'] = nethvoiceRequestIsSuperadmin($request) ? $details : redactTrunkDetails($details);
            array_push($result, $trunk);
        }
        return jsonResponse($response, $result,200);
    }
    catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }
});

/**
 * @api {get} /trunks/{tech}  Retrieve all trunks by technology
 */
$app->get('/trunks/{tech}', function (Request $request, Response $response, $args) {
    try {
        $result = array();
        $trunks = FreePBX::Core()->listTrunks();
        $tech = $args['tech'];
        $tech = strtolower($tech);

        foreach($trunks as $trunk) {
            if (strtolower($trunk['tech']) == $tech) {
                // Get trunk username
                $details = FreePBX::Core()->getTrunkDetails($trunk['trunkid']);
                $trunk['username'] = $details['username'];
                array_push($result, $trunk);
            }
        }
        return jsonResponse($response, $result,200);
    }
    catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }
});

/**
 * @api {delete} /trunks/{trunkid} Delete a trunk
 */
$app->delete('/trunks/{trunkid}', function (Request $request, Response $response, $args) {
  $trunkid = $args['trunkid'];
  try {
    $owned=FreePBX::Core()->getTrunkByID($trunkid);
    if (($owned['provider']??null)==='satellite-agent') return jsonResponse($response,['error'=>'managed_by_agents'],409);
    FreePBX::Core()->deleteTrunk($trunkid);
    // Delete disable_topos_header configuration for this trunk
    FreePBX::Nethcti3()->delConfig('disable_topos_header', $trunkid);
	// Delete disable_srtp_header configuration for this trunk
    FreePBX::Nethcti3()->delConfig('disable_srtp_header', $trunkid);
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    return $response->withStatus(200);
  } catch (Exception $e) {
    error_log($e->getMessage());
    return $response->withStatus(500);
  }
});

/**
 * @api {patch} /trunks/{trunkid} Change trunk parameters
 * parameters:
 * {
 *    "username":"foobar",        # Trunk username
 *    "password":"53cr37",        # Trunk secret
 *    "phone":"0123456789",        # Phone number
 *    "codecs":["ulaw","g729"],        # Favourite codecs
 *    "forceCodec":true            # Boolean, if true allows only favourite codecs
 * }
 */
$app->patch('/trunks/{trunkid}', function (Request $request, Response $response, $args) {
    try {
        $params = $request->getParsedBody();
        $trunkid = $args['trunkid'];

        if (empty($trunkid)) {
            error_log("missing argument $trunkid");
            return jsonResponse($response, ['error'=>"missing argument $trunkid"],400);
        }

        $owned = FreePBX::Core()->getTrunkByID($trunkid);
        if (($owned['provider'] ?? null) === 'satellite-agent') {
            return jsonResponse($response, ['error' => 'managed_by_agents'], 409);
        }

        // Make sure that trunk to patch is a pjsip trunk
        $dbh = FreePBX::Database();
        $sql = 'SELECT COUNT(*) AS n FROM `trunks` WHERE `trunkid` = ? AND `tech` = "pjsip"';
        $sth = $dbh->prepare($sql);
        $res = $sth->execute([$trunkid]);
        $n = (int) $sth->fetchColumn();
        if (!$res || $n != 1) {
            throw new Exception("Can't patch trunk $trunkid");
        }

        // Validate the complete payload before applying any updates.
        if (isset($params['codecs'])) {
            if (!is_array($params['codecs'])) {
                return jsonResponse($response, ['error'=>'codecs must be an array'],400);
            }
            foreach ($params['codecs'] as $codec) {
                if (!is_string($codec)) {
                    return jsonResponse($response, ['error'=>'codecs must contain strings'],400);
                }
            }
        }
        $controls = false;
        if (is_array($params)) {
            array_walk_recursive($params, function ($value) use (&$controls) {
                $controls = $controls || (is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) === 1);
            });
        }
        if ($controls && !nethvoiceRequestIsSuperadmin($request)) {
            return jsonResponse($response, ['error'=>'Invalid control character'],400);
        }

        // Change username
        if (isset($params['username'])) {
            $sql = 'UPDATE `pjsip` SET `data` = ? WHERE `id` = ? AND `keyword` IN (?,?,?)';
            $sth = $dbh->prepare($sql);
            $res = $sth->execute([$params['username'],$trunkid,'username','contact_user','from_user']);
            if (!$res) {
                throw new Exception("Error updating username for $trunkid");
            }
        }

        // Change secret
        if (isset($params['password']) && trim((string) $params['password']) !== '') {
            $sql = 'UPDATE `pjsip` SET `data` = ? WHERE `id` = ? AND `keyword` = ?';
            $sth = $dbh->prepare($sql);
            $res = $sth->execute([$params['password'],$trunkid,'secret']);
            if (!$res) {
                throw new Exception("Error updating secret for $trunkid");
            }
        }

        // Set Outbound CallerID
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

        // Set codecs
        if (isset($params['codecs'])) {
            $codecs = $params['codecs'];
            if (empty($params['forceCodec'])) {
                // Get the provider defaults associated with this trunk.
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
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return $response->withStatus(204);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, ['error'=>$e->getMessage()],500);
    }
});

/**
 * @api {post} /trunks Create a new trunks
 * parameters:
 * {
 *    "provider":"vivavox",        # provider name
 *    "name":"trunk name",        # User defined trunk name
 *    "username":"foobar",        # Trunk username
 *    "password":"53cr37",        # Trunk secret
 *    "phone":"0123456789",        # Phone number
 *    "codecs":["ulaw","g729"],        # Favourite codecs
 *    "forceCodec":true            # Boolean, if true allows only favourite codecs
 * }
 */
$app->post('/trunks', function (Request $request, Response $response, $args) {
  $params = $request->getParsedBody();

    foreach (['provider','username','password','phone','codecs','forceCodec'] as $p) {
        if (!isset($params[$p])) {
            error_log("missing parameter $p");
            return $response->withStatus(400);
        }
    }
    if (!is_array($params['codecs'])) {
        return jsonResponse($response, ['error'=>'codecs must be an array'],400);
    }
    foreach ($params['codecs'] as $codec) {
        if (!is_string($codec)) {
            return jsonResponse($response, ['error'=>'codecs must contain strings'],400);
        }
    }
    $controls = false;
    array_walk_recursive($params, function ($value) use (&$controls) {
        $controls = $controls || (is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) === 1);
    });
    if ($controls && !nethvoiceRequestIsSuperadmin($request)) {
        return jsonResponse($response, ['error'=>'Invalid control character'],400);
    }
    $trunkName = (empty($params['name'])) ? $params['provider'] : $params['name'];
    if (!nethvoiceRequestIsSuperadmin($request) && (!is_scalar($trunkName) || mb_strlen((string) $trunkName, 'UTF-8') > 50)) {
        return jsonResponse($response, ['message'=>'Trunk name must be a string of at most 50 characters'],422);
    }

    $dbh = FreePBX::Database();

    // Get trunk id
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

    // Insert data into trunks table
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

    // Insert data into pjsip table
    // Get static provider data
    $sql = 'SELECT `keyword`,`data` FROM `rest_pjsip_trunks_defaults` WHERE `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)';
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $pjsip_data = $sth->fetchAll(\PDO::FETCH_ASSOC);

    // Add dynamic data
    $pjsip_data[] = array( "keyword" => "contact_user", "data" => $params['username']);
    $pjsip_data[] = array( "keyword" => "extdisplay", "data" => "OUT_".$trunkid);
    $pjsip_data[] = array( "keyword" => "from_user", "data" => $params['username']);
    $pjsip_data[] = array( "keyword" => "sv_channelid", "data" => $params['name']);
    $pjsip_data[] = array( "keyword" => "sv_trunk_name", "data" => $params['name']);
    $pjsip_data[] = array( "keyword" => "trunk_name", "data" => $params['name']);
    $pjsip_data[] = array( "keyword" => "username", "data" => $params['username']);
    $pjsip_data[] = array( "keyword" => "secret", "data" => $params['password']);
    # Add outbound_proxy when missing, and replace it only when empty or set to the loopback sentinel sip:127.0.0.1:5060; preserve explicit provider values
    $outbound_proxy_id = array_search('outbound_proxy', array_column($pjsip_data, 'keyword'));
    if ($outbound_proxy_id === false) {
        $pjsip_data[] = array( "keyword" => "outbound_proxy", "data" => 'sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr');
    } elseif (empty($pjsip_data[$outbound_proxy_id]['data']) || $pjsip_data[$outbound_proxy_id]['data'] == 'sip:127.0.0.1:5060') {
        $pjsip_data[$outbound_proxy_id]['data'] = 'sip:'.$_ENV['PROXY_IP'].':'.$_ENV['PROXY_PORT'].';lr';
    }

    // Set codecs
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

    // Add special pjsip options
    $sql = 'SELECT `keyword`,`data` FROM `rest_pjsip_trunks_specialopts` WHERE `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)';
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $dynamic_data = $sth->fetchAll(\PDO::FETCH_ASSOC);
    foreach ($dynamic_data as $d) {
        // delete parameter in $pjsip_data
        foreach ($pjsip_data as $index => $s) {
            if ($s["keyword"] === $d["keyword"]) {
                unset($pjsip_data[$index]);
            }
        }
        // use replaced string as data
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
        return $response->withStatus(500);
    }
    // Set topos flag if needed
    $sql = "SELECT `value` FROM `rest_pjsip_trunks_custom_flags` WHERE `keyword` = 'disable_topos_header' AND `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)";
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $disable_topos_header = $sth->fetchColumn();
    $disable_topos_header = ($disable_topos_header === false) ? 0 : $disable_topos_header;
    Freepbx::Nethcti3()->setConfig('disable_topos_header', $disable_topos_header, $trunkid);

    // Set disable srtp flag if needed
    $sql = "SELECT `value` FROM `rest_pjsip_trunks_custom_flags` WHERE `keyword` = 'disable_srtp_header' AND `provider_id` IN (SELECT `id` FROM `rest_pjsip_providers` WHERE `provider` = ?)";
    $sth = $dbh->prepare($sql);
    $sth->execute([$params['provider']]);
    $disable_srtp = $sth->fetchColumn();
    $disable_srtp = ($disable_srtp === false) ? 0 : $disable_srtp;
    Freepbx::Nethcti3()->setConfig('disable_srtp_header', $disable_srtp, $trunkid);

    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    return $response->withStatus(200);
});
