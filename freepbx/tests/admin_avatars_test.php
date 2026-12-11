<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Profile pictures of the administrators: validation by content, one picture per account and the rules of the routes, against SQLite.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/Permissions.php';
require $rest . '/lib/libAdminAvatars.php';

class FreePBX {
    public static ?PDO $db = null;
    public static function Database() { return self::$db; }
}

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

$tests = [];

$tests['the picture belongs to the session of an account of the user domain'] = function () {
    foreach (['GET', 'PUT', 'DELETE'] as $method) {
        // /v2 refuses every local account; v1 has no /me or /admins any more
        check(nethvoiceIsDomainOnlyPath('/v2/me/avatar') && nethvoiceIsDomainOnlyPath('/freepbx/rest/v2/me/avatar') && !nethvoiceIsDomainOnlyPath('/me/avatar') && nethvoiceIsDomainOnlyPath('/signin'), 'only /signin is reserved to the user domain in version 1');
        foreach (['/freepbx/rest/%73ignin', '/freepbx/rest/s%69gnin'] as $encoded) {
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
