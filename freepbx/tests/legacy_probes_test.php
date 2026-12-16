<?php
// The wizard probes legacy NS7 services even on a new installation.
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;

$rest = __DIR__.'/../var/www/html/freepbx/rest';
require $rest.'/vendor/autoload.php';
require $rest.'/lib/JsonResponse.php';
$app = AppFactory::create();

// Omit the live FreePBX bootstrap and simulate the container on hosts with sudo.
$lib = file_get_contents($rest.'/lib/libMigration.php');
$lib = substr($lib, strpos($lib, 'function oldDatabasePassword()'));
$routes = file_get_contents($rest.'/modules/migration.php');
$config = file_get_contents($rest.'/modules/configuration.php');
eval(str_replace('/usr/bin/sudo', '/missing/sudo', $lib));
eval('?>'.preg_replace('/^include_once.*$/m', '', $routes));
eval('?>'.str_replace('/usr/bin/sudo', '/missing/sudo', $config));

$factory = new ServerRequestFactory();
foreach (['/migration/ismigration' => false, '/configuration/mode' => ['result' => 'unknown']] as $path => $expected) {
    $response = $app->handle($factory->createServerRequest('GET', $path));
    if ($response->getStatusCode() !== 200 || json_decode((string)$response->getBody(), true) !== $expected) {
        throw new RuntimeException("Unexpected legacy probe result for $path");
    }
}
echo "PASS: Wizard probes without NS7 services\n";
