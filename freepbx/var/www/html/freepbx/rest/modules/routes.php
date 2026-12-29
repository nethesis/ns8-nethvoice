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

require_once(__DIR__. '/../../admin/modules/core/functions.inc.php');
include_once(__DIR__. '/../lib/libVisualPlan.php');
include_once('lib/libRoutes.php');

/**
 * @api {get} /inboundroutes/count  Retrieve inbound routes (incoming) count
 */
$app->get('/inboundroutes/count', function (Request $request, Response $response, $args) {
    try {
      $routes = FreePBX::Core()->getAllDIDs('extension');
      $destinations = FreePBX::Modules()->getDestinations();
    } catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }

    return jsonResponse($response, count($routes), 200);
});

/**
 * @api {get} /inboundroutes  Retrieve inbound routes (incoming)
 */
$app->get('/inboundroutes', function (Request $request, Response $response, $args) {
    try {
      $routes = FreePBX::Core()->getAllDIDs('extension');
      $destinations = FreePBX::Modules()->getDestinations();
    } catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }

    return jsonResponse($response, array("destinations" => $destinations, "routes" => $routes), 200);
});

/**
 * @api {post} /inboundroutes  Create an inbound routes (incoming)
 */
$app->post('/inboundroutes', function (Request $request, Response $response, $args) {
    $params = $request->getParsedBody();

    if (!nethvoiceRequestIsSuperadmin($request)) {
      if (!is_array($params)
          || !isset($params['extension'])
          || !is_scalar($params['extension'])
          || !isset($params['destination'])
          || !is_string($params['destination'])
          || trim($params['destination']) === '') {
        return jsonResponse($response, array('message' => 'Inbound route extension and destination are required'), 422);
      }
      $controls = false;
      array_walk_recursive($params, function ($value) use (&$controls) {
        $controls = $controls || (is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) === 1);
      });
      if ($controls) {
        return jsonResponse($response, array('message' => 'Invalid control character'), 400);
      }
    }

    try {
      $res = FreePBX::Core()->addDID($params);
    } catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }

    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    return $response->withStatus(200);
});

/**
 * @api {post} /inboundroutes/delete Delete an inbound route
 */
$app->post('/inboundroutes/delete', function (Request $request, Response $response, $args) {
  $params = $request->getParsedBody();
  $extension = $params['extension'];
  $cidnum = $params['cid'] ?? '';

  try {
    if (!inboundRoutesDelete($extension, $cidnum))
      return $response->withStatus(404);
  } catch (Exception $e) {
    error_log($e->getMessage());
    return jsonResponse($response, 'An error occurred', 500);
  }

  system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
  return $response;
});

/**
 * @api {get} /outboundroutes/count  Retrieve inbound routes (incoming) count
 */
$app->get('/outboundroutes/count', function (Request $request, Response $response, $args) {
    try {
      $routes = FreePBX::Core()->getAllRoutes();
    } catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }

    return jsonResponse($response, count($routes), 200);
});

/**
 * @api {get} /outboundroutes  Retrieve outbound routes.
 */
 $app->get('/outboundroutes', function (Request $request, Response $response, $args) {
     try {
       $routes = outboundRoutesList();
       if (!nethvoiceRequestHasSection($request, 'routes')) {
         $routes = array_map(function ($route) {
           unset($route['password']);
           return $route;
         }, $routes);
       }
     } catch (Exception $e) {
       error_log($e->getMessage());
       return jsonResponse($response, 'An error occurred', 500);
     }
     return jsonResponse($response, $routes, 200);
 });

/**
 * @api {get} /outboundroutes/defaults Retrieves defaults outbound routes
 */
 $app->get('/outboundroutes/defaults', function (Request $request, Response $response, $args) {
     try {
        $res = outboundRoutesDefaults();
        return jsonResponse($response, $res,200);

     } catch (Exception $e) {
       error_log($e->getMessage());
       return jsonResponse($response, 'An error occurred', 500);
     }
 });

 /**
 * @api {post} /outboundroutes Creates outbound routes. If the routes passed as argument have not the "route_id", then
 *                             default outbound route will be created into the FreePBX db tables. Otherwise it updates
 *                             the sequences of routes and their trunks.
 */
 $app->post('/outboundroutes', function (Request $request, Response $response, $args) {
    try {
        $params = $request->getParsedBody();
        $controls = false;
        if (is_array($params)) {
            array_walk_recursive($params, function ($value) use (&$controls) {
                $controls = $controls || (is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) === 1);
            });
        }
        if ($controls && !nethvoiceRequestIsSuperadmin($request)) {
            return jsonResponse($response, array('message' => 'Invalid control character'), 400);
        }
        reset($params);
        $locale = key($params);

        // check if the routes are present into the freepbx db
        $route_keys = array_keys($params[$locale][0]);
        $created = false;
        foreach($route_keys as $key) {
            if ($key == "route_id") {
                $created = true;
            }
        }

        if ($created) {
            outboundRoutesUpdate($params[$locale]);
        } else {
            $supported = outboundRoutesLocales();
            $dblocales = array();
            if (in_array($locale, $supported, true)) {
                $dblocales = outboundRoutesLocaleRows($locale);
            } elseif (!nethvoiceRequestIsSuperadmin($request) && preg_match('/["\\\\]/', (string) $locale)) {
                return jsonResponse($response, array('message' => 'Unsupported locale'), 400);
            }

            outboundRoutesAddDefaults($locale, $params[$locale], $dblocales);
        }
        system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
        return $response->withStatus(200);
    } catch (Exception $e) {
      error_log($e->getMessage());
      return jsonResponse($response, 'An error occurred', 500);
    }
});

 /**
  * @api {delete} /outboundroutes/:id Removes the association between the outbound route and the trunk
  */
 $app->delete('/outboundroutes/{route_id}/trunks/{id}', function (Request $request, Response $response, $args) {
    try {
        $route = $request->getAttribute('route');
        $trunk_id = $route->getArgument('id');
        $route_id = $route->getArgument('route_id');
        $sql = "DELETE FROM `outbound_route_trunks` WHERE `route_id`=? AND `trunk_id`=?";
        $sth = FreePBX::Database()->prepare($sql);
        $res = $sth->execute(array($route_id, $trunk_id));
   } catch (Exception $e) {
     error_log($e->getMessage());
     return jsonResponse($response, 'An error occurred', 500);
   }

   system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
   return $response;
 });

/**
* @api {get} /outboundroutes/supportedLocales
*/
$app->get('/outboundroutes/supportedLocales', function (Request $request, Response $response, $args) {
    try{
        $dbh = FreePBX::Database();
        $sql = "SELECT DISTINCT `locale` FROM `outbound_routes_locales`";
        $res = $dbh->sql($sql,"getAll",\PDO::FETCH_NUM);
        $langs = array();
        foreach ($res as $lang){
            $langs[]=$lang[0];
        }
        return jsonResponse($response, array_values($langs),200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return jsonResponse($response, 'An error occurred', 500);
    }
});
