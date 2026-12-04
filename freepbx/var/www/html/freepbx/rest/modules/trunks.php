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

include_once('lib/libTrunks.php');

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
    trunksDelete($trunkid);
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

        if (!trunksIsPjsip($trunkid)) {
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

        trunksUpdate($trunkid, $params);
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

    if (trunksCreate($params) === false) {
        return $response->withStatus(500);
    }

    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    return $response->withStatus(200);
});
