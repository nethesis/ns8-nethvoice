<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// The Tancredi field filter checks the body the handlers read after the Slim body parsing middleware:
// no media type, header or key variant may carry a superadmin variable past it.

require __DIR__ . '/../var/www/html/freepbx/rest/vendor/autoload.php';
require __DIR__ . '/../../tancredi/usr/share/tancredi/src/Entity/NethVoiceAuth.php';

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Middleware\BodyParsingMiddleware;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Psr7\Response;
use Tancredi\Entity\NethVoiceAuth;

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

const USERS = ['admin' => '*', 'phoner' => 'nethvoice:phones'];

class TestAuth extends NethVoiceAuth
{
    protected function findUser(string $username): array
    {
        return isset(USERS[$username]) ? [['username' => $username, 'password_sha1' => sha1($username), 'sections' => USERS[$username], 'nethvoice_managed' => $username === 'admin' ? null : $username, 'nethvoice_key_issued_at' => gmdate('Y-m-d H:i:s')]] : [];
    }
}

// The route handler behind the Slim body parsing middleware, as in api-v1.php: records what it reads.
class ParsedBodyHandler implements RequestHandlerInterface
{
    public int $calls = 0;
    public $seen = null;

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        return (new BodyParsingMiddleware())->process($request, new class($this) implements RequestHandlerInterface {
            public function __construct(private ParsedBodyHandler $outer)
            {
            }

            public function handle(ServerRequestInterface $request): ResponseInterface
            {
                $this->outer->calls++;
                $this->outer->seen = $request->getParsedBody();

                return (new Response(200))->withHeader('Content-Type', 'application/json');
            }
        });
    }
}

$auth = new TestAuth(['secret' => 'tancredi-secret', 'static_token' => 'static-token']);
$factory = new ServerRequestFactory();

function send($auth, $factory, string $user, string $method, string $path, ?string $body, $types = [], ?ParsedBodyHandler $handler = null): array
{
    $request = $factory->createServerRequest($method, 'http://localhost/tancredi/api/v1' . $path)
        ->withHeader('User', $user)->withHeader('Secretkey', sha1($user . sha1($user) . 'tancredi-secret'));
    foreach ((array) $types as $type) {
        $request = $request->withAddedHeader('Content-Type', $type);
    }
    if ($body !== null) {
        $request = $request->withBody((new StreamFactory())->createStream($body));
    }
    $handler ??= new ParsedBodyHandler();
    $status = $auth->process($request, $handler)->getStatusCode();

    return [$status, $handler];
}

// The bypass of the review: media types the Slim middleware parses, the old filter did not.
$form = 'variables%5Bhostname%5D=evil.example.org';
$json = '{"variables":{"hostname":"evil.example.org"}}';
foreach ([
    [$form, 'application/vnd.x+x-www-form-urlencoded'],
    [$form, 'x/y+x-www-form-urlencoded'],
    [$form, 'application/x-www-form-urlencoded+x-www-form-urlencoded'],
    [$json, 'application/vnd.x+json'],
    [$json, 'text/plain'],
    [$json, 'application/json; charset=utf-16'],
    [$json, 'application/json; foo=bar'],
    [$form, 'application/x-www-form-urlencoded; boundary=x'],
    ['<r><variables><hostname>evil</hostname></variables></r>', 'application/xml'],
    ['<r><variables><hostname>evil</hostname></variables></r>', 'text/xml'],
    ['<r><variables><hostname>evil</hostname></variables></r>', 'application/vnd.x+xml'],
    [$json, 'multipart/form-data; boundary=x'],
    [$json, ''],
    [$json, []],
    [$json, ['application/json', 'application/x-www-form-urlencoded']],
    [$form, ['application/x-www-form-urlencoded', 'application/json']],
] as [$body, $types]) {
    foreach (['PATCH /models/fanvil-X5', 'POST /phones', 'PATCH /phones/AC-CD-EF-01-02-03'] as $route) {
        [$method, $path] = explode(' ', $route);
        [$status, $handler] = send($auth, $factory, 'phoner', $method, $path, $body, $types);
        check(in_array($status, [403, 415], true) && $handler->calls === 0, "$route with " . json_encode($types) . " reached the handler ($status)");
    }
}
// Top-level variables of /defaults, including the form name mangling of PHP (a dot becomes an underscore).
foreach ([
    ['hostname=evil.example.org', 'application/x-www-form-urlencoded'],
    ['outbound.proxy_1=evil.example.org', 'application/x-www-form-urlencoded'],
    ['outbound proxy_1=evil.example.org', 'application/x-www-form-urlencoded; charset=UTF-8'],
    ['{"HostName":"evil.example.org"}', 'application/json'],
    ['{"LDAP_PASSWORD":"x"}', 'application/json'],
    ['{"Outbound_Proxy_1":"evil.example.org"}', 'application/json'],
    ['{" hostname ":"evil.example.org"}', 'application/json'],
    ['{"nested":{"deeper":[{"tok1":"x"}]}}', 'application/json'],
    ['provisioning_url1=x', 'application/x-www-form-urlencoded'],
] as [$body, $type]) {
    [$status, $handler] = send($auth, $factory, 'phoner', 'PATCH', '/defaults', $body, $type);
    check(in_array($status, [403, 415], true) && $handler->calls === 0, "PATCH /defaults $body as $type reached the handler ($status)");
}
// Query parameters of a write are checked as well.
[$status, $handler] = send($auth, $factory, 'phoner', 'PATCH', '/defaults?hostname=x', '{"language":"it"}', 'application/json');
check($status === 403 && $handler->calls === 0, 'a superadmin variable in the query string of a write must be refused');

// The handler reads exactly the body that was checked.
foreach ([
    ['{"variables":{"language":"it"}}', 'application/json', ['variables' => ['language' => 'it']]],
    ['{"variables":{"language":"it"}}', 'application/json;charset=utf-8', ['variables' => ['language' => 'it']]],
    ['{"variables":{"language":"it"}}', 'Application/JSON; Charset="UTF-8"', ['variables' => ['language' => 'it']]],
    ['variables%5Blanguage%5D=it', 'application/x-www-form-urlencoded', ['variables' => ['language' => 'it']]],
    ['variables%5Blanguage%5D=it', 'application/x-www-form-urlencoded; charset=UTF-8', ['variables' => ['language' => 'it']]],
    ["variables%5Blanguage%5D=it\0&variables%5Bhostname%5D=x", 'application/x-www-form-urlencoded', ['variables' => ['language' => 'it']]],
] as [$body, $type, $expected]) {
    [$status, $handler] = send($auth, $factory, 'phoner', 'PATCH', '/models/fanvil-X5', $body, $type);
    check($status === 200 && $handler->calls === 1 && $handler->seen === $expected, "PATCH /models with $type: $status " . json_encode($handler->seen));
}
// A pre-parsed form body (PHP $_POST) with a protected key is refused even when the raw body is empty.
$request = $factory->createServerRequest('POST', 'http://localhost/tancredi/api/v1/phones')
    ->withHeader('User', 'phoner')->withHeader('Secretkey', sha1('phoner' . sha1('phoner') . 'tancredi-secret'))
    ->withHeader('Content-Type', 'application/x-www-form-urlencoded')
    ->withParsedBody(['mac' => 'AC-CD-EF-01-02-04', 'variables' => ['hostname' => 'x']]);
$handler = new ParsedBodyHandler();
check($auth->process($request, $handler)->getStatusCode() === 403 && $handler->calls === 0, 'a protected key in the PHP form body must be refused');

// Writes without a body and without a media type keep working (DELETE, POST tok1 is refused by section).
foreach ([['DELETE', '/phones/AC-CD-EF-01-02-03'], ['DELETE', '/models/x-custom'], ['POST', '/firmware']] as [$method, $path]) {
    [$status, $handler] = send($auth, $factory, 'phoner', $method, $path, null);
    check($status === 200 && $handler->calls === 1, "$method $path without a body must pass ($status)");
}
// Multipart only for the file uploads.
foreach (['/firmware', '/backgrounds', '/ringtones', '/screensavers'] as $path) {
    [$status, $handler] = send($auth, $factory, 'phoner', 'POST', $path, null, 'multipart/form-data; boundary=x');
    check($status === 200 && $handler->calls === 1, "the upload to $path must pass ($status)");
}
foreach (['/phones', '/models', '/firmware/x'] as $path) {
    [$status, $handler] = send($auth, $factory, 'phoner', 'POST', $path, null, 'multipart/form-data; boundary=x');
    check($status === 415 && $handler->calls === 0, "multipart to $path must be refused ($status)");
}
[$status, $handler] = send($auth, $factory, 'phoner', 'PATCH', '/firmware', null, 'multipart/form-data; boundary=x');
check($status === 415 && $handler->calls === 0, 'multipart is only for POST uploads');

// Reads are not restricted by media type.
[$status, $handler] = send($auth, $factory, 'phoner', 'GET', '/phones', null, 'text/plain');
check($status === 200 && $handler->calls === 1, 'a read with any media type must pass');

// The superadmin and the old wizard are not filtered.
foreach (['{"hostname":"pbx.example.org"}' => 'application/json', 'hostname=pbx' => 'text/plain'] as $body => $type) {
    [$status, $handler] = send($auth, $factory, 'admin', 'PATCH', '/defaults', $body, $type);
    check($status === 200 && $handler->calls === 1, "the superadmin must PATCH /defaults as $type");
}

echo "PASS: Tancredi field filter on the parsed body, write media types, header and key variants, query string, uploads\n";
