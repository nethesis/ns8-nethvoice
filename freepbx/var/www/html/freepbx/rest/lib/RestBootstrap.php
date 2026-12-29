<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

// Request-independent parts of rest/index.php that are cheap to skip or to cache.

use FastRoute\DataGenerator\GroupCountBased;
use FastRoute\RouteCollector as FastRouteCollector;
use FastRoute\RouteParser\Std;
use Slim\Interfaces\RouteCollectorInterface;
use Slim\Routing\Dispatcher;
use Slim\Routing\FastRouteDispatcher;

const NETHVOICE_REST_BASE_PATH = '/freepbx/rest';
const NETHVOICE_REST_ROUTE_CACHE_DIR = '/var/run/nethvoice';

/**
 * Whether the request URI is under /freepbx/rest/v2, decoded as the Slim router
 * decodes it. v2 handlers load their own libraries and no v1 route starts with
 * /v2, so these requests do not need the v1 modules.
 */
function nethvoiceRestIsV2Path(string $requestUri): bool
{
    $path = rawurldecode((string) parse_url($requestUri, PHP_URL_PATH));
    $prefix = NETHVOICE_REST_BASE_PATH . '/v2';

    return $path === $prefix || str_starts_with($path, $prefix . '/');
}

/**
 * Slim dispatcher that keeps the FastRoute tables in a file.
 *
 * Building the tables (one regular expression per group of routes) costs
 * milliseconds on every request. The file name is the hash of the routes, so a
 * different set of routes (another version, v2-only requests) gets its own file
 * and a stale one is never read. The file holds plain data, read with
 * unserialize() without classes; without a writable directory the tables are
 * built as before.
 */
class NethvoiceCachedRouteDispatcher extends Dispatcher
{
    private RouteCollectorInterface $routes;
    private string $directory;
    private ?FastRouteDispatcher $tables = null;

    public function __construct(RouteCollectorInterface $routeCollector, string $directory = NETHVOICE_REST_ROUTE_CACHE_DIR)
    {
        parent::__construct($routeCollector);
        $this->routes = $routeCollector;
        $this->directory = $directory;
    }

    protected function createDispatcher(): FastRouteDispatcher
    {
        if ($this->tables !== null) {
            return $this->tables;
        }

        $basePath = $this->routes->getBasePath();
        $definitions = [];
        foreach ($this->routes->getRoutes() as $route) {
            $definitions[] = [$route->getMethods(), $basePath . $route->getPattern(), $route->getIdentifier()];
        }

        $file = $this->directory . '/rest-routes-' . sha1(serialize($definitions)) . '.cache';
        $data = is_file($file) ? @unserialize((string) @file_get_contents($file), ['allowed_classes' => false]) : false;
        if (!is_array($data) || count($data) !== 2 || !is_array($data[0] ?? null) || !is_array($data[1] ?? null)) {
            $collector = new FastRouteCollector(new Std(), new GroupCountBased());
            foreach ($definitions as [$methods, $pattern, $identifier]) {
                $collector->addRoute($methods, $pattern, $identifier);
            }
            $data = $collector->getData();
            $this->store($file, $data);
        }

        return $this->tables = new FastRouteDispatcher($data);
    }

    private function store(string $file, array $data): void
    {
        if (!is_dir($this->directory) || !is_writable($this->directory)) {
            return;
        }
        $temporary = $file . '.' . getmypid() . '.tmp';
        if (@file_put_contents($temporary, serialize($data)) === false || !@rename($temporary, $file)) {
            @unlink($temporary);
        }
    }
}
