<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the cases of one section against the v1 REST modules with real libraries and recording fakes, then compares status, headers, body and side effects with the recorded golden file.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

$section = $argv[1] ?? '';
$record = in_array('--record', $argv, true);
if (preg_match('/^[a-z][a-z0-9-]*$/D', $section) !== 1 || !is_file(__DIR__ . "/$section.php")) {
    fwrite(STDERR, "usage: php harness.php SECTION [--record]\n");
    exit(2);
}

require __DIR__ . '/sandbox.php';

$definition = require __DIR__ . "/$section.php";
check(is_array($definition) && is_array($definition['modules'] ?? null) && is_array($definition['cases'] ?? null), "$section.php must return modules and cases");

[$sandbox, $run] = characterizationSandbox($section, $definition['modules']);
foreach ($definition['stubs'] ?? [] as $stub) {
    require_once __DIR__ . '/' . $stub;
}

$app = AppFactory::create();
$app->setBasePath('/freepbx/rest');
$app->addBodyParsingMiddleware();
$app->add(function (Request $request, RequestHandlerInterface $handler): Response {
    $route = $request->getAttribute(RouteContext::ROUTE);
    if ($route !== null && $request->getAttribute('route') === null) {
        $request = $request->withAttribute('route', $route);
    }
    return $handler->handle($request);
});
$app->addRoutingMiddleware();
$app->addErrorMiddleware(false, false, false);
foreach ($definition['modules'] as $module) {
    require "$sandbox/rest/modules/$module";
}
foreach ($definition['libraries'] ?? [] as $library) {
    require_once "$sandbox/rest/lib/$library";
}

$results = [];
foreach ($definition['cases'] as $case) {
    $name = $case['name'];
    check(!isset($results[$name]), "case $name is defined twice");
    Recorder::reset($case);
    foreach ($case['files'] ?? [] as $relative => $contents) {
        file_put_contents("$run/$relative", $contents);
    }
    $previousEnv = $_ENV;
    $_ENV = array_merge($_ENV, $case['env'] ?? []);
    $request = (new ServerRequestFactory())->createServerRequest($case['method'], '/freepbx/rest' . $case['path'])
        ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, ($case['as'] ?? 'superadmin') === 'superadmin' ? ['superadmin'] : ['users'])
        ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $case['username'] ?? 'boss');
    if (array_key_exists('body', $case)) {
        $request = $request->withHeader('Content-Type', 'application/json')
            ->withBody((new StreamFactory())->createStream(json_encode($case['body'])));
    }
    try {
        $response = $app->handle($request);
        $result = [
            'status' => $response->getStatusCode(),
            'content_type' => $response->getHeaderLine('Content-Type'),
            'body' => (string) $response->getBody(),
        ];
    } catch (Throwable $exception) {
        $result = ['exception' => get_class($exception)];
    }
    $_ENV = $previousEnv;
    foreach (array_keys($case['files'] ?? []) as $relative) {
        @unlink("$run/$relative");
    }
    $result['effects'] = Recorder::$log;
    if (!empty($case['inspect_files'])) {
        $files = [];
        foreach (array_diff(scandir($run), ['.', '..']) as $entry) {
            if (!str_ends_with($entry, '.lock')) {
                $files[$entry] = (string) file_get_contents("$run/$entry");
                @unlink("$run/$entry");
            }
        }
        ksort($files);
        $result['files'] = $files;
    }
    if ($case['mask'] ?? []) {
        $result = json_decode(preg_replace(array_keys($case['mask']), array_values($case['mask']), json_encode($result, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)), true);
    }
    $results[$name] = $result;
}

$golden = __DIR__ . "/$section.golden.json";
$encoded = json_encode($results, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
if ($record) {
    file_put_contents($golden, $encoded);
    printf("RECORDED: %s, %d cases\n", basename($golden), count($results));
    exit(0);
}
check(is_file($golden), "$section has no golden file: run php harness.php $section --record before changing the v1 modules");
$expected = json_decode((string) file_get_contents($golden), true);
$failures = [];
foreach ($expected as $name => $want) {
    if (!array_key_exists($name, $results)) {
        $failures[] = "$name: the case was removed";
    } elseif ($results[$name] !== $want) {
        $failures[] = "$name: expected " . json_encode($want, JSON_UNESCAPED_SLASHES) . "\n    got " . json_encode($results[$name], JSON_UNESCAPED_SLASHES);
    }
}
foreach (array_diff(array_keys($results), array_keys($expected)) as $name) {
    $failures[] = "$name: the case has no recorded answer, record it before changing the v1 modules";
}
check(!$failures, "v1 $section characterization changed:\n  " . implode("\n  ", $failures));
printf("PASS: v1 %s characterization, %d cases\n", $section, count($results));
