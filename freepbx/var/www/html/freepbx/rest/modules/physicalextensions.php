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

include_once('lib/libExtensions.php');
include_once('lib/libPhones.php');

$app->get('/physicalextensions', function (Request $request, Response $response, $args) {
    $physicalextensions = FreePBX::create()->Core->getAllUsersByDeviceType('pjsip');
    return jsonResponse($response, $physicalextensions, 200);
});

$app->get('/physicalextensions/{extension}', function (Request $request, Response $response, $args) {
    $route = $request->getAttribute('route');
    $extension = $route->getArgument('extension');
    $physicalextensions = FreePBX::create()->Core->getAllUsersByDeviceType('pjsip');
    foreach ($physicalextensions as $e) {
        if ($e['extension'] == $extension) {
            return jsonResponse($response, $e, 200);
        }
    }
    return $response->withStatus(404);
});

$app->post('/physicalextensions', function (Request $request, Response $response, $args) {
    try {
        $params = $request->getParsedBody();
        $mac = str_replace('-',':',$params['mac']);
        if (!nethvoiceRequestIsSuperadmin($request) && !empty($mac) && (!is_string($mac) || preg_match('/^[0-9A-Fa-f]{12}$/', str_replace(array(':', '.'), '', $mac)) !== 1)) {
            return jsonResponse($response, array("status"=>"Invalid MAC address"), 400);
        }
        $model = $params['model'];
        $web_user = $params['web_user'];
        $web_password = $params['web_password'];
        $line = $params['line'];
        $clear_temporary = $params['clear_temporary'];

        $delete = false;
        if (isset($clear_temporary)) {
            $delete = true;
        }

        if (empty($params['mainextension'])) {
            if (phonesAddToInventory($mac, $model)) {
                return $response->withStatus(200);
            } else {
                return jsonResponse($response, array("status"=>"Error adding phone"), 500);
            }
        }

        if (!nethvoiceRequestIsSuperadmin($request) && !isExtensionNumber($params['mainextension'])) {
            return jsonResponse($response, array("status"=>"Invalid extension"), 400);
        }
        if (!nethvoiceRequestHasSection($request, 'phones')) {
            $web_password = getDefaultPhoneWebPassword();
            if ($web_password === '') {
                return jsonResponse($response, array("status"=>"Default phone web password not available"), 500);
            }
        }
        [$assigned, $extension] = phonesAssignToMainExtension($params['mainextension'],$mac,$model,$line,$web_user,$web_password,$delete);
        if ($assigned === false) {
            return jsonResponse($response, array("status"=>$extension), 500);
        }
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return jsonResponse($response, array('extension' => $extension), 200);
   } catch (Exception $e) {
       error_log($e->getMessage());
       return jsonResponse($response, array("status"=>$e->getMessage()), 500);
   }
});

$app->delete('/physicalextensions/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $id = $route->getArgument('id');
        $extension = $id;
        // A MAC address (AA-BB-CC-DD-EE-FF) or an extension number, nothing else reaches the PBX.
        $isMac = preg_match('/^[A-F0-9]{2}(?:-[A-F0-9]{2}){5}$/D', $id) === 1;
        if (!$isMac && !isExtensionNumber($id)) {
            return jsonResponse($response, array('message' => 'Invalid extension or MAC address'), 400);
        }
        if ($isMac) {
            // $id provided is a mac address, get extension from rest_devices_phone
            $id = str_replace('-',':',$id);
            $res = phonesRemoveFromInventory($id);
            if ($res === false || $res === null) {
                system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
                return $response->withStatus(200);
            } else {
                $extension = $res;
            }
        }
        if (phonesDeleteExtension($extension)) {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
            return $response->withStatus(200);
        } else {
            throw new Exception("Error deleting extension");
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

$app->post('/physicalextensions/adminpw', function (Request $request, Response $response, $args) {
    $params = $request->getParsedBody();
    $adminpw = $params['password'];
    phonesSetWebPassword($adminpw);
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    return $response->withStatus(200);
});

$app->patch('/physicalextensions/{mac}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $params = $request->getParsedBody();
        $mac = $route->getArgument('mac');
        $model = $params['model'];

        if (preg_match('/[A-F0-9]{2}-[A-F0-9]{2}-[A-F0-9]{2}-[A-F0-9]{2}-[A-F0-9]{2}-[A-F0-9]{2}/', $mac) !== 1) {
            return jsonResponse($response, array("status"=>"Invalid MAC address"), 500);
        }

        if (empty($model)) {
            $model = NULL;
        }

        $mac = str_replace('-',':',$mac);
        phonesSetModel($mac, $model);
        return $response->withStatus(200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, array("status"=>$e->getMessage()), 500);
    }
});

$app->post('/mobileapp', function (Request $request, Response $response, $args) {
    try {
        $params = $request->getParsedBody();
        $mainextension = $params['mainextension'];
        if (!nethvoiceRequestIsSuperadmin($request) && !isExtensionNumber($mainextension)) {
            return jsonResponse($response, array("status"=>"Invalid extension"), 400);
        }
        $fpbx = FreePBX::create();

        $extension = createExtension($mainextension,false);

        if ($extension === false ) {
            return jsonResponse($response, array("status"=>"Error creating extension"), 500);
        }

        if (useExtensionAsMobileApp($extension) === false) {
            return jsonResponse($response, array("status"=>"Error associating mobile app extension"), 500);
        }

        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return jsonResponse($response, array('extension'=>$extension), 201);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

$app->get('/mobileapp/{mainextension}', function (Request $request, Response $response, $args) {
    $route = $request->getAttribute('route');
    $mainextension = $route->getArgument('mainextension');

    $extension = getMobileAppExtension($mainextension);
    if (!empty($extension)) {
        return jsonResponse($response, $extension, 200);
    } else {
        return jsonResponse($response, null,200);
    }
});

$app->delete('/mobileapp/{extension}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $extension = $route->getArgument('extension');
        $mainextension = getMainExtension($extension);
        if (!is_string($extension) || $mainextension === -1 || (string) getMobileAppExtension($mainextension) !== $extension) {
            return jsonResponse($response, array('message' => 'Mobile app extension not found'), 404);
        }
        if (deleteExtension($extension)) {
            system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
            return $response->withStatus(204);
        } else {
            throw new Exception ("Error deleting extension");
        }
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* Set displayname on main extension and all its devices (extensions)  */
$app->post('/extension/{mainextension}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $mainextension = $route->getArgument('mainextension');
        $params = $request->getParsedBody();
        $displayname = $params['displayname'];
        if (!nethvoiceRequestIsSuperadmin($request) && is_string($displayname) && preg_match('/[\x00-\x1F\x7F]/', $displayname) === 1) {
            return $response->withStatus(400);
        }
        //get extensions
        $extensions = [$mainextension];
        foreach (FreePBX::create()->Core->getAllUsers() as $ext) {
            if (substr($ext['extension'], -strlen($mainextension)) === $mainextension) {
                $extensions[] = $ext['extension'];
            }
        }
        FreePBX::Nethcti3()->setExtensionsDisplayName($extensions, $displayname, $mainextension);
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return $response->withStatus(204);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

/* get extension displayname */
$app->get('/extension/{extension}/displayname', function (Request $request, Response $response, $args) {
    try {
        global $astman;
        $route = $request->getAttribute('route');
        $extension = $route->getArgument('extension');
        if (!isExtensionNumber($extension)) {
            return jsonResponse($response, array('message' => 'Invalid extension'), 400);
        }
        //get displayname
        $displayname = $astman->database_get("AMPUSER",$extension."/cidname");
        return jsonResponse($response, array('displayname' => $displayname), 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});
