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
#
use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

include_once('lib/libBulk.php');

/* GET /contexts - return all available contexts
Return: {"from-internal":"Standard","foo-bar":"Foo Bar"}
*/
$app->get('/contexts', function (Request $request, Response $response, $args) {
    require_once(__DIR__. '/../../admin/modules/customcontexts/functions.inc.php');
    $contexts = customcontexts_getcontexts();
    array_unshift($contexts , array('from-internal', 'Standard'));
    $results = array();
    foreach ($contexts as $c) {
        $results[$c[0]] = $c[1];
    }
    $results = (object) $results;
    if (!$results) {
        return $response->withStatus(500);
    }
    return jsonResponse($response, $results,200);
});


/*GET /bulk/200,201,202,...  - return all available infos about selected extensions - empty if extensions has differents 
Return example: 
{
    "displayname":"Fooo Bar <%{EXTEN}>",
    "context":"from-internal",
    "callwaiting":true,
    "ringtime":"0",
    "callgroup":3,
    "pickupgroup",
    "noanswerdest":"",
    "busydest":"",
    "notreachabledest":""
}
*/
$app->get('/bulk/{mainextensions}', function (Request $request, Response $response, $args) {
    $route = $request->getAttribute('route');
    $mainextensions = explode(',',$route->getArgument('mainextensions'));
    foreach ($mainextensions as $mainextension) {
        if (!isExtensionNumber($mainextension)) {
            return jsonResponse($response, array('message' => 'Invalid extension'), 400);
        }
    }
    return jsonResponse($response, bulkSettingsRead($mainextensions),200);
});

/*GET /destinations  - return FreePBX available destinations*/
$app->get('/destinations', function (Request $request, Response $response, $args) {
    return jsonResponse($response, bulkDestinations(),200);
});

/* POST /bulk/200,201,202,... 
data: '{
    "displayname":"Fooo Bar <%{EXTEN}>",
    "context":"from-internal",
    "callwaiting":true,
    "ringtime":"0",
    "callgroup":3,
    "pickupgroup":4,
    "noanswerdest":null,
    "busydest":null,
    "notreachabledest":null
}'
*/
$app->post('/bulk/{mainextensions}', function (Request $request, Response $response, $args) {
    try {
        $dbh = FreePBX::Database();
        $route = $request->getAttribute('route');
        $mainextensions = explode(',',$route->getArgument('mainextensions'));
        $params = $request->getParsedBody();
        if (!is_array($params)) {
            return jsonResponse($response, array('status' => false, 'error' => 'Invalid request body'), 400);
        }
        $ringtime = $params['ringtime'] ?? null;
        if (!nethvoiceRequestIsSuperadmin($request) && $ringtime !== null && (!(is_int($ringtime) || is_string($ringtime)) || preg_match('/^[0-9]+$/D', (string) $ringtime) !== 1 || (int) $ringtime > 120)) {
            return jsonResponse($response, array('status' => false, 'error' => 'Invalid ring time'), 400);
        }
        $controls = false;
        array_walk_recursive($params, function ($value) use (&$controls) {
            $controls = $controls || (is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) === 1);
        });
        if ($controls && !nethvoiceRequestIsSuperadmin($request)) {
            return jsonResponse($response, array('status' => false, 'error' => 'Invalid control character'), 400);
        }
        $err = bulkSettingsApply($mainextensions, $params);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        if ($err !== '') {
            throw new Exception($err);
        }
        return jsonResponse($response, array('status' => true), 200);
    } catch (Throwable $e) {
        error_log($e->getMessage());
        return jsonResponse($response, array('status' => false, 'error' => 'Unable to apply bulk settings'), 500);
    }
});
