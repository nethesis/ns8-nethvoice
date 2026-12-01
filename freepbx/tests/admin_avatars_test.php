<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Profile pictures of the administrators: validation by content, one picture per account, the routes of the account and the headers of the image, against SQLite.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/Permissions.php';
chdir($rest);

use Slim\Psr7\Factory\ResponseFactory;
use Slim\Psr7\Factory\ServerRequestFactory;

class FakeApp {
    public array $routes = [];
    public function __call($method, $args) { $this->routes[strtoupper($method) . ' ' . $args[0]] = $args[1]; }
}

class FreePBX {
    public static ?PDO $db = null;
    public static function Database() { return self::$db; }
}

preg_match_all('/^function (?:domainAdminsResponse|domainAdminsCaller)\(.*?^}$/ms', (string) file_get_contents($rest . '/modules/admins.php'), $helpers);
if (count($helpers[0]) !== 2) {
    fwrite(STDERR, "the response helpers of modules/admins.php were not found\n");
    exit(1);
}
eval('use Psr\\Http\\Message\\ServerRequestInterface as Request; use Psr\\Http\\Message\\ResponseInterface as Response; ' . implode("\n", $helpers[0]));

$app = new FakeApp();
require $rest . '/modules/account.php';
$accountRoutes = array_keys($app->routes);

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const WEBP = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
const GIF = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function pngOfSize(int $width, int $height): string {
    $data = base64_decode(PNG);
    return base64_encode(substr($data, 0, 16) . pack('NN', $width, $height) . substr($data, 24));
}

function freshDatabase(): PDO {
    $db = new PDO('sqlite::memory:');
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->exec('CREATE TABLE rest_admin_avatars (username TEXT NOT NULL COLLATE NOCASE PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL, updated_at TEXT NOT NULL)');
    FreePBX::$db = $db;
    return $db;
}

function rows(PDO $db): array {
    return $db->query('SELECT username, mime, length(image) AS size FROM rest_admin_avatars ORDER BY username')->fetchAll(PDO::FETCH_ASSOC);
}

function call(FakeApp $app, string $method, string $username, $body = null) {
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest/me/avatar')
        ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $username);
    if ($body !== null) {
        $request = $request->withParsedBody($body);
    }
    return $app->routes["$method /me/avatar"]($request, (new ResponseFactory())->createResponse());
}

$tests = [];

$tests['the account routes of the picture are registered'] = function () use ($accountRoutes) {
    check($accountRoutes === ['GET /me/password', 'POST /me/change-password', 'GET /me/avatar', 'PUT /me/avatar', 'DELETE /me/avatar'], 'unexpected routes: ' . json_encode($accountRoutes));
    foreach (['GET', 'PUT', 'DELETE'] as $method) {
        check((NETHVOICE_ROUTE_RULES["$method /me/avatar"] ?? null) === NETHVOICE_LOOKUP, "$method /me/avatar must be open to every administrator for their own account");
        check(nethvoiceIsDomainOnlyPath('/me/avatar'), 'the picture must belong to accounts of the user domain');
        foreach (['/freepbx/rest/%6De/avatar', '/freepbx/rest/m%65/avatar', '/freepbx/rest/%61dmins'] as $encoded) {
            check(nethvoiceIsDomainOnlyPath($encoded), "an encoded path must not skip the domain-only check: $encoded");
        }
        check(!nethvoiceApiKeyAllows('write', $method, '/me/avatar'), 'an API key must not reach the picture');
    }
};

$tests['PNG, JPEG and WebP pictures are stored with the type read from their content'] = function () {
    $db = freshDatabase();
    $avatars = adminAvatarsDefault();
    foreach (['image/png' => PNG, 'image/jpeg' => JPEG, 'image/webp' => WEBP] as $mime => $image) {
        check($avatars->save('alice', ['image' => $image]) === [204, null, []], "a $mime picture must be accepted");
        $stored = $avatars->get('alice');
        check($stored === ['mime' => $mime, 'image' => base64_decode($image)], "the $mime picture must be read back as it was sent");
    }
    check(count(rows($db)) === 1, 'an account keeps one picture: ' . json_encode(rows($db)));
};

$tests['anything but a small PNG, JPEG or WebP image is refused'] = function () {
    $db = freshDatabase();
    $avatars = adminAvatarsDefault();
    $cases = [
        'no body' => [null, 400, 'invalid_request'],
        'a list' => [[PNG], 400, 'invalid_request'],
        'a number' => [['image' => 42], 400, 'invalid_request'],
        'an extra field' => [['image' => PNG, 'mime' => 'image/png'], 400, 'invalid_request'],
        'an empty image' => [['image' => ''], 400, 'image_invalid'],
        'invalid base64' => [['image' => 'not base64!'], 400, 'image_invalid'],
        'a data URL' => [['image' => 'data:image/png;base64,' . PNG], 400, 'image_invalid'],
        'a GIF' => [['image' => GIF], 400, 'image_invalid'],
        'an SVG' => [['image' => base64_encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')], 400, 'image_invalid'],
        'HTML' => [['image' => base64_encode('<html><script>alert(1)</script></html>')], 400, 'image_invalid'],
        'HTML after a PNG signature' => [['image' => base64_encode("\x89PNG\r\n\x1a\n<html><script>alert(1)</script></html>")], 400, 'image_invalid'],
        'a truncated PNG' => [['image' => base64_encode(substr(base64_decode(PNG), 0, 12))], 400, 'image_invalid'],
        'a wide picture' => [['image' => pngOfSize(513, 10)], 413, 'image_too_large'],
        'a tall picture' => [['image' => pngOfSize(10, 513)], 413, 'image_too_large'],
        'a heavy picture' => [['image' => base64_encode(base64_decode(PNG) . str_repeat("\0", ADMIN_AVATARS_MAX_BYTES))], 413, 'image_too_large'],
        'a long text' => [['image' => str_repeat('A', 300000)], 413, 'image_too_large'],
    ];
    foreach ($cases as $name => [$body, $status, $code]) {
        $result = $avatars->save('alice', $body);
        check($result[0] === $status && $result[1]['code'] === $code, "$name: unexpected answer " . json_encode($result));
        check($code === 'invalid_request' || $result[1]['field'] === 'image', "$name: the error must point to the image");
    }
    check(rows($db) === [], 'nothing may be stored: ' . json_encode(rows($db)));
    check($avatars->save('alice', ['image' => pngOfSize(512, 512)])[0] === 204, 'a picture of 512 x 512 pixels must be accepted');
};

$tests['each administrator reads, replaces and removes only their own picture'] = function () {
    $db = freshDatabase();
    $avatars = adminAvatarsDefault();
    check($avatars->save('alice', ['image' => PNG])[0] === 204, 'alice must store her picture');
    check($avatars->get('bob') === null, 'bob must not see the picture of alice');
    check($avatars->save('bob', ['image' => JPEG])[0] === 204, 'bob must store his picture');
    check($avatars->remove('bob') === [204, null, []], 'bob must remove his picture');
    check($avatars->remove('bob') === [204, null, []], 'removing a missing picture is not an error');
    check($avatars->get('alice')['mime'] === 'image/png', 'the picture of alice must stay');
    check(rows($db) === [['username' => 'alice', 'mime' => 'image/png', 'size' => strlen(base64_decode(PNG))]], 'unexpected rows: ' . json_encode(rows($db)));
    check($avatars->save('', ['image' => PNG])[1]['code'] === 'invalid_request' && $avatars->get('') === null && $avatars->remove('')[0] === 400, 'an account without a name has no picture');
};

$tests['a stored row that is not an image is never served'] = function () {
    $db = freshDatabase();
    $db->prepare('INSERT INTO rest_admin_avatars (username, mime, image, updated_at) VALUES (?, ?, ?, ?)')->execute(['alice', 'text/html', '<script>alert(1)</script>', '2026-01-01 00:00:00']);
    $db->prepare('INSERT INTO rest_admin_avatars (username, mime, image, updated_at) VALUES (?, ?, ?, ?)')->execute(['bob', 'image/png', '<script>alert(1)</script>', '2026-01-01 00:00:00']);
    check(adminAvatarsDefault()->get('alice') === null && adminAvatarsDefault()->get('bob') === null, 'only images may be served');
};

$tests['the routes use the signed-in administrator and serve the image safely'] = function () use ($app) {
    freshDatabase();
    $empty = call($app, 'GET', 'alice');
    check($empty->getStatusCode() === 204 && (string) $empty->getBody() === '', 'no picture answers 204');
    check($empty->getHeaderLine('Cache-Control') === 'no-store', 'the empty answer must not be cached');

    $saved = call($app, 'PUT', 'alice', ['image' => WEBP]);
    check($saved->getStatusCode() === 204, 'the picture must be saved: ' . $saved->getStatusCode());
    $refused = call($app, 'PUT', 'alice', ['image' => GIF]);
    check($refused->getStatusCode() === 400 && json_decode((string) $refused->getBody(), true)['code'] === 'image_invalid', 'a GIF must be refused');
    check($refused->getHeaderLine('Content-Type') === 'application/json;charset=utf-8', 'errors are JSON');

    $image = call($app, 'GET', 'alice');
    check($image->getStatusCode() === 200 && (string) $image->getBody() === base64_decode(WEBP), 'the stored picture must be served');
    check($image->getHeaderLine('Content-Type') === 'image/webp', 'the type must come from the content');
    check($image->getHeaderLine('Content-Length') === (string) strlen(base64_decode(WEBP)), 'the length must be set');
    check($image->getHeaderLine('X-Content-Type-Options') === 'nosniff', 'the browser must not sniff the picture');
    check($image->getHeaderLine('Content-Security-Policy') === "default-src 'none'; sandbox", 'the picture must not run anything');
    check($image->getHeaderLine('Content-Disposition') === 'inline', 'the picture is shown, not downloaded');
    check($image->getHeaderLine('Cache-Control') === 'private, no-store', 'the picture must not be cached by shared caches');

    check(call($app, 'GET', 'bob')->getStatusCode() === 204, 'bob must not get the picture of alice');
    check(call($app, 'DELETE', 'bob')->getStatusCode() === 204 && call($app, 'GET', 'alice')->getStatusCode() === 200, 'bob must not remove the picture of alice');
    check(call($app, 'DELETE', 'alice')->getStatusCode() === 204 && call($app, 'GET', 'alice')->getStatusCode() === 204, 'alice must remove her picture');
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n";
    }
}
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
