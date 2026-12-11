<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// The one helper that decides the client address and whether a request came through the proxy
// (rest/lib/libClientAddress.php), and its users in the REST API.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/libClientAddress.php';

use Slim\Psr7\Factory\ServerRequestFactory;

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

// Address: X-Real-Ip only from loopback and only when it is an address.
check(nethvoiceClientAddressOf('127.0.0.1', '198.51.100.7') === '198.51.100.7', 'the proxy sets the client address');
check(nethvoiceClientAddressOf('::1', ' 2001:db8::1 ') === '2001:db8::1', 'IPv6 loopback and trimmed header');
check(nethvoiceClientAddressOf('203.0.113.9', '198.51.100.7') === '203.0.113.9', 'a remote peer cannot choose its address');
check(nethvoiceClientAddressOf('127.0.0.1', 'x') === '127.0.0.1' && nethvoiceClientAddressOf('127.0.0.1', null) === '127.0.0.1', 'an invalid or missing header keeps the peer');

// Proxy and local: any presence of either header means "came through the proxy", never local.
foreach ([
    [['REMOTE_ADDR' => '127.0.0.1'], false, true],
    [['REMOTE_ADDR' => '::1'], false, true],
    [['REMOTE_ADDR' => '127.0.0.1', 'HTTP_X_REAL_IP' => '198.51.100.7'], true, false],
    [['REMOTE_ADDR' => '127.0.0.1', 'HTTP_X_FORWARDED_FOR' => '198.51.100.7'], true, false],
    [['REMOTE_ADDR' => '127.0.0.1', 'HTTP_X_FORWARDED_FOR' => ''], true, false],
    [['REMOTE_ADDR' => '127.0.0.1', 'HTTP_X_REAL_IP' => 'garbage'], true, false],
    [['REMOTE_ADDR' => '203.0.113.9'], false, false],
    [[], false, false],
] as [$server, $proxy, $local]) {
    check(nethvoiceViaProxy($server) === $proxy, 'via proxy: ' . json_encode($server));
    check(nethvoiceIsLocalRequest($server) === $local, 'local: ' . json_encode($server));
}
check(nethvoiceClientAddress(['REMOTE_ADDR' => '127.0.0.1', 'HTTP_X_REAL_IP' => '198.51.100.7']) === '198.51.100.7', 'server array address');

// PSR-7 requests, as the REST API sees them.
$factory = new ServerRequestFactory();
$proxied = $factory->createServerRequest('POST', '/freepbx/rest/signin', ['REMOTE_ADDR' => '127.0.0.1'])->withHeader('X-Real-Ip', '198.51.100.7')->withHeader('X-Forwarded-For', '198.51.100.7');
$local = $factory->createServerRequest('POST', '/freepbx/rest/signin', ['REMOTE_ADDR' => '127.0.0.1']);
check(nethvoiceRequestClientAddress($proxied) === '198.51.100.7' && nethvoiceRequestViaProxy($proxied) && !nethvoiceRequestIsLocal($proxied), 'proxied request');
check(nethvoiceRequestClientAddress($local) === '127.0.0.1' && !nethvoiceRequestViaProxy($local) && nethvoiceRequestIsLocal($local), 'local request');
check(nethvoiceRequestIsLocal($local->withHeader('X-Forwarded-For', '')) === false, 'an empty forwarded header is still the proxy');

// The REST API uses the helper for throttling and audit.
require $rest . '/lib/libAdmins.php';
check(apiKeysClientAddress($proxied) === '198.51.100.7' && apiKeysClientAddress($local) === '127.0.0.1', 'API keys use the helper');
check(adminsTrustedAddress('127.0.0.1', '198.51.100.7') === '198.51.100.7' && adminsTrustedAddress('203.0.113.9', '198.51.100.7') === '203.0.113.9', 'sign-in uses the helper');

echo "PASS: client address and proxy detection\n";
