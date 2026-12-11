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

include_once(__DIR__. '/../lib/libExtensions.php');

$app->get('/voicemails', function (Request $request, Response $response, $args) {
    try {
        return jsonResponse($response, voicemailBoxes(), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());

        return $response->withStatus(500);
    }
});

$app->get('/voicemails/{extension}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $extension = $route->getArgument('extension');
        $res = FreePBX::Voicemail()->getVoicemail();
        $voicemails = (isset($res['default']) && is_array($res['default'])) ? $res['default'] : array();

        if (!array_key_exists($extension, $voicemails)) {
          return jsonResponse($response, null,200);
        }

        return jsonResponse($response, $voicemails[$extension], 200);
    } catch (Exception $e) {
        error_log($e->getMessage());

        return $response->withStatus(500);
    }
});

$app->post('/voicemails', function (Request $request, Response $response, $args) {
    $dbh = FreePBX::Database();
    try {
        $params = $request->getParsedBody();
        if (!voicemailSetState($params['extension'], $params['state'] == 'yes')) {
            return jsonResponse($response, array('status' => 'Extension '.$params['extension']." doesn't exist"), 400);
        }

        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');

        return jsonResponse($response, array('status' => true), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());

        return $response->withStatus(500);
    }
});
