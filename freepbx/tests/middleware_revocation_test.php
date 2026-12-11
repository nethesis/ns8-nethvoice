<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Revocation of CTI users in the middleware: a lock ends the sessions and keeps 2FA, a removal also clears 2FA.

require __DIR__ . '/../var/www/html/freepbx/rest/lib/libMiddleware.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

$dir = sys_get_temp_dir() . '/middleware-revocation-' . getmypid();
mkdir($dir);
$log = "$dir/calls.log";
file_put_contents("$dir/router.php", '<?php file_put_contents(' . var_export($log, true) . ', $_SERVER["REQUEST_METHOD"] . " " . $_SERVER["REQUEST_URI"] . " " . ($_SERVER["HTTP_AUTHORIZATION"] ?? "") . "\n", FILE_APPEND); http_response_code(204);');
$port = 20000 + getmypid() % 20000;
$server = proc_open([PHP_BINARY, '-S', "127.0.0.1:$port", "$dir/router.php"], [['pipe', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']], $pipes);
for ($i = 0; $i < 50 && @fsockopen('127.0.0.1', $port) === false; $i++) {
    usleep(100000);
}

try {
    $_ENV['NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN'] = 'qa-token';
    $_ENV['NETHVOICE_MIDDLEWARE_PORT'] = (string) $port;

    check(revokeMiddlewareSessions('Giacomo') === true, 'the lock revocation must succeed');
    check(revokeMiddlewareUser('giacomo') === true, 'the removal revocation must succeed');
    check(revokeMiddlewareSessions('../admin') === true && revokeMiddlewareUser('a b') === true, 'an invalid name is skipped');

    $calls = file($log, FILE_IGNORE_NEW_LINES);
    check($calls === [
        'DELETE /admin/tokens/persistent/giacomo/all Bearer qa-token',
        'DELETE /admin/2fa/giacomo Bearer qa-token',
    ], 'unexpected middleware calls: ' . json_encode($calls));

    unset($_ENV['NETHVOICE_MIDDLEWARE_PORT']);
    check(revokeMiddlewareSessions('giacomo') === false, 'without the middleware port the revocation fails');
} finally {
    proc_terminate($server);
    array_map('unlink', glob("$dir/*"));
    rmdir($dir);
}

echo "PASS: middleware revocation, lock keeps 2FA and removal clears it\n";
