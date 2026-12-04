<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Slim\App;
use Slim\Interfaces\RouteCollectorProxyInterface;

require_once __DIR__ . '/lib/Middleware.php';

function nethvoiceV2Mount(App $app, ?string $root = null, bool $loadModules = true): array
{
    $root = $root ?? __DIR__;
    $tables = nethvoiceV2LoadRouteTables($root . '/routes');
    if ($loadModules) {
        foreach (array_keys($tables) as $section) {
            $module = $root . '/modules/' . $section . '.php';
            if (!is_file($module)) {
                throw new RuntimeException("v2 routes of $section have no module");
            }
            require_once $module;
        }
    }
    $app->group(NETHVOICE_V2_PREFIX, function (RouteCollectorProxyInterface $group) use ($tables) {
        foreach ($tables as $routes) {
            foreach ($routes as $route) {
                $handler = $route['handler'];
                $group->map([$route['method']], $route['path'], function (ServerRequestInterface $request, ResponseInterface $response, array $args) use ($handler): ResponseInterface {
                    if (!function_exists($handler)) {
                        throw new RuntimeException("missing v2 handler $handler");
                    }

                    return $handler($request, $response, $args);
                });
            }
        }
    })->add(new NethvoiceV2ErrorMiddleware($app->getResponseFactory()));

    return $tables;
}
