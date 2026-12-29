<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// v2 requests skip the v1 modules, and the cached route tables answer like the ones Slim builds.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/RestBootstrap.php';

use Slim\CallableResolver;
use Slim\Psr7\Factory\ResponseFactory;
use Slim\Routing\Dispatcher;
use Slim\Routing\RouteCollector;
use Slim\Routing\RoutingResults;

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

foreach ([
    '/freepbx/rest/v2' => true,
    '/freepbx/rest/v2/me' => true,
    '/freepbx/rest/v2/users?configured=true' => true,
    '/freepbx/rest/%762/me' => true,
    '/freepbx/rest/v2x/me' => false,
    '/freepbx/rest/signin' => false,
    '/freepbx/rest/users/count' => false,
    '/freepbx/rest/' => false,
    '' => false,
] as $uri => $expected) {
    check(nethvoiceRestIsV2Path($uri) === $expected, "v2 path of '$uri'");
}

$directory = sys_get_temp_dir() . '/rest-routes-' . getmypid();
mkdir($directory);
register_shutdown_function(function () use ($directory) {
    array_map('unlink', glob("$directory/*") ?: []);
    rmdir($directory);
});

function routes(array $extra = []): RouteCollector {
    $collector = new RouteCollector(new ResponseFactory(), new CallableResolver());
    $collector->setBasePath('/freepbx/rest');
    $handler = fn() => null;
    foreach (array_merge([
        ['GET', '/v2/me'],
        ['GET', '/v2/groups/{id}/members'],
        ['PUT', '/v2/groups/{id}/members'],
        ['GET', '/users/{username}'],
        ['POST', '/signin'],
    ], $extra) as [$method, $pattern]) {
        $collector->map([$method], $pattern, $handler);
    }
    return $collector;
}

$requests = [
    ['GET', '/freepbx/rest/v2/me'],
    ['GET', '/freepbx/rest/v2/groups/7/members'],
    ['DELETE', '/freepbx/rest/v2/groups/7/members'],
    ['GET', '/freepbx/rest/users/alice'],
    ['GET', '/freepbx/rest/v2/nope'],
    ['POST', '/freepbx/rest/signin'],
];
$answers = function (Dispatcher $dispatcher) use ($requests) {
    return array_map(function ($request) use ($dispatcher) {
        $result = $dispatcher->dispatch($request[0], $request[1]);
        return [$result->getRouteStatus(), $result->getRouteIdentifier(), $result->getRouteArguments(), $dispatcher->getAllowedMethods($request[1])];
    }, $requests);
};

$expected = $answers(new Dispatcher(routes()));
check($expected[0][0] === RoutingResults::FOUND && $expected[1][2] === ['id' => '7'], 'reference dispatcher');
check($expected[2][0] === RoutingResults::METHOD_NOT_ALLOWED && $expected[4][0] === RoutingResults::NOT_FOUND, 'reference refusals');

// First request builds and stores the tables, the next ones read them.
check($answers(new NethvoiceCachedRouteDispatcher(routes(), $directory)) === $expected, 'answers while building the cache');
$files = glob("$directory/rest-routes-*.cache");
check(count($files) === 1, 'one cache file');
check($answers(new NethvoiceCachedRouteDispatcher(routes(), $directory)) === $expected, 'answers from the cache');
check(glob("$directory/*.tmp") === [], 'no temporary file left');

// Another set of routes gets its own file and never reads the other one.
$more = $answers(new NethvoiceCachedRouteDispatcher(routes([['GET', '/v2/nope']]), $directory));
check($more[4][0] === RoutingResults::FOUND, 'new route found');
check(count(glob("$directory/rest-routes-*.cache")) === 2, 'one file per set of routes');

// A damaged file is rebuilt, a file holding objects is not trusted.
file_put_contents($files[0], 'garbage');
check($answers(new NethvoiceCachedRouteDispatcher(routes(), $directory)) === $expected, 'damaged cache rebuilt');
file_put_contents($files[0], serialize([new ArrayObject(), []]));
check($answers(new NethvoiceCachedRouteDispatcher(routes(), $directory)) === $expected, 'cache with objects rebuilt');

// Without a writable directory the tables are built at every request.
check($answers(new NethvoiceCachedRouteDispatcher(routes(), $directory . '/missing')) === $expected, 'no cache directory');

echo "rest bootstrap tests passed\n";
