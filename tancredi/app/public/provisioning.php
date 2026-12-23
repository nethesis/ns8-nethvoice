<?php

/*
 * Copyright (C) 2020 Nethesis S.r.l.
 * http://www.nethesis.it - nethserver@nethesis.it
 *
 * This script is part of NethServer.
 *
 * NethServer is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License,
 * or any later version.
 *
 * NethServer is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with NethServer.  If not, see COPYING.
 */

require_once __DIR__ . '/../vendor/autoload.php';
require_once __DIR__ . '/../src/init.php';

use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Message\ResponseInterface as Response;
use Slim\Exception\HttpMethodNotAllowedException;
use Slim\Exception\HttpNotFoundException;
use Slim\Factory\AppFactory;
use DI\ContainerBuilder;
use Slim\Psr7\Stream;

$containerBuilder = new ContainerBuilder();
$containerBuilder->addDefinitions([
    'config' => function() {
        global $config;
        return $config;
    },
    'logger' => function($c) {
        return \Tancredi\LoggerFactory::createLogger('provisioning', $c);
    },
    'storage' => function($c) {
        return new \Tancredi\Entity\FileStorage($c->get('logger'), $c->get('config'));
    }
]);

$container = $containerBuilder->build();
AppFactory::setContainer($container);
$app = AppFactory::create();
$app->setBasePath(rtrim($config['provisioning_url_path'], '/'));
$app->addRoutingMiddleware();

// Register the client IP address for logging
$upstreamProxies = array_map('trim', explode(',', isset($config['upstream_proxies']) ? $config['upstream_proxies'] : ''));
$app->add(new \RKA\Middleware\IpAddress( ! empty($upstreamProxies), $upstreamProxies));

// Provisioning URLs and bodies can both contain credentials.
$app->add(new \Tancredi\LoggingMiddleware($container->get('logger'), logDetails: false));
// Determine whether to display error details based on configuration or environment
$displayErrorDetails = false;
if (isset($config['debug'])) {
    $displayErrorDetails = (bool)$config['debug'];
} elseif (getenv('APP_DEBUG') !== false) {
    $displayErrorDetails = filter_var(getenv('APP_DEBUG'), FILTER_VALIDATE_BOOLEAN);
}
$errorMiddleware = $app->addErrorMiddleware($displayErrorDetails, true, false);
// Slim routes ordinary misses through its exception handler. Keep its HTTP
// response (including Allow on 405) without logging or exposing a trace.
$errorHandler = $errorMiddleware->getDefaultErrorHandler();
$errorHandler->setLogErrorRenderer(fn (Throwable $error) => formatProvisioningError($error));
$errorMiddleware->setErrorHandler(
    [HttpNotFoundException::class, HttpMethodNotAllowedException::class],
    fn (Request $request, Throwable $error) => $errorHandler($request, $error, false, false, false)
);

$app->get('/check/ping', function(Request $request, Response $response, array $args) use ($app) {
    $cfgFile = getenv('tancredi_conf') ?: '/etc/tancredi.conf';
    $response->getBody()->write(json_encode(filemtime($cfgFile)));
    return $response->withHeader('Content-Type', 'application/json')->withStatus(200);
});

$app->get('/{token}/{filetype:backgrounds|firmware|ringtones|screensavers}/{filename}', function(Request $request, Response $response, array $args) use ($app) {
    global $config;
    $container = $app->getContainer();

    $filename = $args['filename'];
    $token = $args['token'];
    if (getPhoneIdFromToken($token, $container, $request) === false) {
        return $response->withStatus(404);
    }

    $realfile = resolveStaticAssetPath($args['filetype'], $filename);
    if ($realfile === FALSE) {
        // File not found
        return $response->withStatus(404);
    }

    $response = $response->withHeader('Content-Type', 'application/octet-stream');

    if(isset($config['file_reader']) && $config['file_reader'] == 'apache') {
        return $response->withHeader('X-Sendfile', $realfile);
    } elseif(isset($config['file_reader']) && $config['file_reader'] == 'nginx') {
        return $response->withHeader('X-Accel-Redirect', $realfile);
    } else {
        return $response->withBody(new Stream(fopen($realfile, 'r')));
    }
});

$app->get('/{token}/{filename}', function(Request $request, Response $response, array $args) use ($app) {
    global $config;
    $container = $app->getContainer();
    $logger = $container->get('logger');
    $storage = $container->get('storage');

    $filename = $args['filename'];
    $token = $args['token'];
    $id = getPhoneIdFromToken($token, $container, $request);
    if ($id === false) {
        return $response->withStatus(404);
    }

    $scope = \Tancredi\Entity\Scope::getPhoneScope($id, $storage, $logger, TRUE);
    // Get template variable name from file
    $data = getDataFromFilename($filename, $logger);
    $scope_data = array_merge($scope, $scope['variables']);
    unset($scope_data['variables']);

    if (empty($data['template'])) {
        $logger->debug('Template not found for "{filename}". It does not match our patterns.d/ rules', $data);
        return $response->withStatus(404);
    } elseif(empty($scope_data[$data['template']])) {
        $logger->error('Template not found for "{filename}". The variable "{template}" from pattern "{pattern_name}" is not set properly', $data);
        return $response->withStatus(500);
    }

    // Load filters
    if (array_key_exists('runtime_filters',$config) and !empty($config['runtime_filters'])) {
        foreach (explode(',',$config['runtime_filters']) as $filter) {
            $filter = "\\Tancredi\\Entity\\" . $filter;
            $filterObj = new $filter($config, $logger);
            $scope_data = $filterObj($scope_data);
        }
    }

    // Add provisioning_complete variable
    if ($token === $scope_data['tok2']) {
        $scope_data['provisioning_complete'] = '1';
    } else {
        $scope_data['provisioning_complete'] = '';
    }

    return renderProvisioningResponse($request, $response, $data, $scope_data, $logger);
});

$app->get('/{filename}', function(Request $request, Response $response, array $args) use ($app) {
    global $config;
    $container = $app->getContainer();
    $logger = $container->get('logger');
    $storage = $container->get('storage');

    $filename = $args['filename'];

    $data = getDataFromFilename($filename, $logger);

    if (empty($data['scopeid'])) {
        $logger->debug(sprintf('Scope not found for "%s"', $filename));
        return $response->withStatus(404);
    }

    $id = $data['scopeid'];
    // Convert mac address to uppercase if id is a mac address
    if (preg_match('/[a-f0-9]{2}-[a-f0-9]{2}-[a-f0-9]{2}-[a-f0-9]{2}-[a-f0-9]{2}-[a-f0-9]{2}/',$id) != FALSE) {
        $id = strtoupper($id);
    }

    // Firmware patterns can name a model. Only phones have provisioning tokens.
    if ($storage->getScopeMeta($id, 'scopeType') !== 'phone') {
        $logger->debug(sprintf('Phone "%s" not found for "%s"', $id, $filename));
        return $response->withStatus(404);
    }

    // Instantiate scope
    $scope = \Tancredi\Entity\Scope::getPhoneScope($id, $storage, $logger, TRUE);
    // Get template variable name from file
    $scope_data = array_merge($scope, $scope['variables']);
    unset($scope_data['variables']);

    if (empty($data['template'])) {
        $logger->debug('Template not found for "{filename}". It does not match our patterns.d/ rules', $data);
        return $response->withStatus(404);
    } elseif(empty($scope_data[$data['template']])) {
        $logger->error('Template not found for "{filename}". The variable "{template}" from pattern "{pattern_name}" is not set properly', $data);
        return $response->withStatus(500);
    }

    // Load filters
    if (array_key_exists('runtime_filters',$config) and !empty($config['runtime_filters'])) {
        foreach (explode(',',$config['runtime_filters']) as $filter) {
            $filter = "\\Tancredi\\Entity\\" . $filter;
            $filterObj = new $filter($config, $logger);
            $scope_data = $filterObj($scope_data);
        }
    }

    // Remove secrets from scope data
    foreach ($scope_data as $key => $value) {
        if (strpos($key, 'account_') !== FALSE ||
            strpos($key, 'ldap_user') !== FALSE ||
            strpos($key, 'ldap_password') !== FALSE ||
            strpos($key, 'adminpw') !== FALSE ||
            strpos($key, 'userpw') !== FALSE ||
            strpos($key, 'door_rtsp_password') !== FALSE ||
            strpos($key, 'door_dtmf_code') !== FALSE) {
            $scope_data[$key] = '';
        }
    }
    if (!empty($scope_data['cap_door_phone'])) {
        // Door phones: no token at all. The first access token would give
        // the full configuration (relay codes, passwords) to anyone who
        // reads the MAC on the device label. A door phone gets its
        // tokenized URL (provisioning_url1) from RPS or from the
        // administrator, never from this file.
        $scope_data['tok1'] = '';
        $scope_data['tok2'] = '';
        $scope_data['provisioning_url1'] = '';
        $scope_data['provisioning_url2'] = '';
    } else {
        // Use token 1 instead of token 2
        $scope_data['tok2'] = $scope_data['tok1'];
        $scope_data['provisioning_url2'] = $scope_data['provisioning_url1'];
    }

    // Add provisioning_complete variable
    $scope_data['provisioning_complete'] = '';

    return renderProvisioningResponse($request, $response, $data, $scope_data, $logger);
});

function renderProvisioningResponse(Request $request, Response $response, $data, $scope_data, $logger): Response {
    $scope_data['provisioning_user_agent'] = $request->getHeaderLine('User-Agent');
    $template = $scope_data[$data['template']];

    $response = $response->withHeader('Cache-Control', 'private');
    try {
        $response = $response->withHeader('Content-Type', $data['content_type']);
        $payload = renderTwigTemplate($template, $scope_data);
    } catch (Throwable $e) {
        $logger->error(formatProvisioningError($e, $template));
        $response->getBody()->write("Internal server error\n\nSee the application log for details.\n");
        return $response->withHeader('Content-Type', 'text/plain')->withStatus(500);
    }

    $logger->info('Serving request from {address} {ua} ({mac})', [
        'address' => $request->getAttribute('ip_address'),
        'ua' => $scope_data['provisioning_user_agent'],
        'mac' => $scope_data['mac'],
    ]);
    $response->getBody()->write($payload);
    return $response;
}

function formatProvisioningError(Throwable $error, $template = null): string {
    // Exception messages and traces can contain tokens or configuration data.
    $message = sprintf('Provisioning failed: %s in %s:%d', $error::class, basename($error->getFile()), $error->getLine());
    if ($error instanceof \Twig\Error\Error) {
        $name = $error->getSourceContext()?->getName() ?? $template;
        if (is_string($name) && preg_match('/\A[\w.-]+\.(?:tmpl|macros)\z/', basename($name))) {
            $message .= ' rendering ' . basename($name);
            if ($error->getTemplateLine() > 0) {
                $message .= ':' . $error->getTemplateLine();
            }
        }
    }
    return $message;
}

function getPhoneIdFromToken($token, $container, Request $request) {
    $id = \Tancredi\Entity\TokenManager::getIdFromToken($token);
    if ($id === false || $container->get('storage')->getScopeMeta($id, 'scopeType') !== 'phone') {
        $container->get('logger')->info('Invalid token request from {address} {ua}', [
            'address' => $request->getAttribute('ip_address'),
            'ua' => $request->getHeaderLine('User-Agent'),
        ]);
        return false;
    }
    return $id;
}

function renderTwigTemplate($template, $scope_data) {
    global $config;
    $loader = new \Twig\Loader\ChainLoader([
        new \Twig\Loader\FilesystemLoader($config['rw_dir'] . 'templates-custom/'),
        new \Twig\Loader\FilesystemLoader($config['ro_dir'] . 'templates/'),
    ]);
    $preg_replace_filter = new \Twig\TwigFilter('preg_replace', function($subject, $pattern, $replacement) {
        return preg_replace($pattern, $replacement, $subject);
    });
    $twig = new \Twig\Environment($loader,['autoescape' => false]);
    $twig->addFilter($preg_replace_filter);
    $payload = $twig->render($template, $scope_data);
    return $payload;
}

function resolveStaticAssetPath($filetype, $filename) {
    global $config;

    foreach ([$config['rw_dir'], $config['ro_dir']] as $base_dir) {
        $directory = rtrim($base_dir, '/') . '/' . $filetype;
        $realdirectory = realpath($directory);
        if ($realdirectory === FALSE) {
            continue;
        }
        $realfile = realpath($directory . '/' . $filename);
        if ($realfile !== FALSE && dirname($realfile) === $realdirectory) {
            return $realfile;
        }
    }

    return FALSE;
}

function getPatternFiles($logger) {
    global $config;

    $pattern_files = array();
    $rw_pattern_files = glob(rtrim($config['rw_dir'], '/') . '/patterns.d/*.ini');
    $ro_pattern_files = glob(rtrim($config['ro_dir'], '/') . '/patterns.d/*.ini');
    $rw_pattern_files = $rw_pattern_files === FALSE ? array() : $rw_pattern_files;
    $ro_pattern_files = $ro_pattern_files === FALSE ? array() : $ro_pattern_files;
    $overridden_pattern_files = array();
    $ro_pattern_files_by_name = array();

    foreach ($ro_pattern_files as $pattern_file) {
        $ro_pattern_files_by_name[basename($pattern_file)] = $pattern_file;
    }

    foreach ($rw_pattern_files as $pattern_file) {
        $pattern_basename = basename($pattern_file);
        if (isset($ro_pattern_files_by_name[$pattern_basename])) {
            $logger->debug(
                'Writable pattern file "{rw_pattern_file}" overrides shipped pattern file "{ro_pattern_file}"',
                array(
                    'rw_pattern_file' => $pattern_file,
                    'ro_pattern_file' => $ro_pattern_files_by_name[$pattern_basename],
                )
            );
        } else {
            $logger->debug('Using writable pattern file "{rw_pattern_file}"', array(
                'rw_pattern_file' => $pattern_file,
            ));
        }

        $pattern_files[] = $pattern_file;
        $overridden_pattern_files[$pattern_basename] = TRUE;
    }

    foreach ($ro_pattern_files as $pattern_file) {
        if (!isset($overridden_pattern_files[basename($pattern_file)])) {
            $logger->debug('Using shipped pattern file "{ro_pattern_file}"', array(
                'ro_pattern_file' => $pattern_file,
            ));
            $pattern_files[] = $pattern_file;
        }
    }

    return $pattern_files;
}

function getDataFromFilename($filename,$logger) {
    $result = array(
        'filename' => $filename,
    );

    foreach (getPatternFiles($logger) as $pattern_file) {
        $patterns = parse_ini_file($pattern_file, true);
        if ($patterns === FALSE) {
            continue;
        }

        foreach ($patterns as $pattern_name => $pattern) {
            if (preg_match('/^'.$pattern['pattern'].'$/', $filename, $tmp)) {
                $result['pattern_name'] = $pattern_name;
                $result['template'] = $pattern['template'];
                $result['scopeid'] = preg_replace('/'.$pattern['pattern'].'/', $pattern['scopeid'] , $filename );
                $result['content_type'] = empty($pattern['content_type']) ? 'text/plain; charset=utf-8' : $pattern['content_type'];
                return $result;
            }
        }
    }

    return $result;
}

// Run app
$app->run();
