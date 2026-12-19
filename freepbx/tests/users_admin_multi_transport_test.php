<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Send several users-admin requests at once to a local fake provider and check what it receives and answers.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/lib/libUsersAdmin.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function setUserPortalCurlDefaults($ch, $headers = array()) {
    if (!empty($headers)) {
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    }
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 15);
}

const DELAY_SECONDS = 1;

$directory = sys_get_temp_dir() . '/users-admin-multi-' . getmypid();
mkdir($directory);
file_put_contents("$directory/router.php", '<?php
$directory = ' . var_export($directory, true) . ';
$handler = basename($_SERVER["REQUEST_URI"]);
file_put_contents("$directory/$handler.json", json_encode([
    "method" => $_SERVER["REQUEST_METHOD"],
    "authorization" => $_SERVER["HTTP_AUTHORIZATION"] ?? null,
    "type" => $_SERVER["CONTENT_TYPE"] ?? null,
    "body" => file_get_contents("php://input"),
]));
sleep(' . DELAY_SECONDS . ');
if ($handler === "list-groups") {
    http_response_code(401);
    echo json_encode(["code" => 401, "message" => "Token is expired"]);
    return;
}
echo json_encode(["status" => "success", "handler" => $handler]);
');
$servers = [];
$ports = [];
foreach (['list-users', 'list-groups', 'get-password-policy'] as $handler) {
    $socket = stream_socket_server('tcp://127.0.0.1:0');
    $ports[$handler] = (int) substr(strrchr(stream_socket_get_name($socket, false), ':'), 1);
    fclose($socket);
    $servers[] = proc_open([PHP_BINARY, '-S', "127.0.0.1:{$ports[$handler]}", "$directory/router.php"], [['pipe', 'r'], ['file', '/dev/null', 'w'], ['pipe', 'w']], $pipes);
}
$port = $ports['list-users'];
register_shutdown_function(function () use ($servers, $directory) {
    foreach ($servers as $server) {
        proc_terminate($server);
        proc_close($server);
    }
    array_map('unlink', glob("$directory/*"));
    rmdir($directory);
});
$deadline = microtime(true) + 10;
foreach ($ports as $candidate) {
    while (@fsockopen('127.0.0.1', $candidate) === false) {
        check(microtime(true) < $deadline, 'the fake provider did not start');
        usleep(50000);
    }
}

$base = "http://127.0.0.1:$port/api";
$start = microtime(true);
$urls = array_combine(array_keys($ports), array_map(fn($handler, $port) => "http://127.0.0.1:$port/api/$handler", array_keys($ports), $ports));
$results = usersAdminCurlMultiTransport($urls, 'invented-token');
$elapsed = microtime(true) - $start;
check(array_keys($results) === ['list-users', 'list-groups', 'get-password-policy'], 'the answers must keep the request keys: ' . json_encode(array_keys($results)));
check($results['list-users'] === ['status' => 200, 'body' => json_encode(['status' => 'success', 'handler' => 'list-users'])], 'unexpected list-users answer: ' . json_encode($results['list-users']));
check($results['list-groups'] === ['status' => 401, 'body' => json_encode(['code' => 401, 'message' => 'Token is expired'])], 'the status of a refused request must be kept: ' . json_encode($results['list-groups']));
check($results['get-password-policy']['status'] === 200, 'unexpected get-password-policy answer');
check($elapsed < 2 * DELAY_SECONDS, sprintf('three requests of %d s each must run at the same time, took %.2f s', DELAY_SECONDS, $elapsed));
foreach (['list-users', 'list-groups', 'get-password-policy'] as $handler) {
    $request = json_decode((string) file_get_contents("$directory/$handler.json"), true);
    check($request === ['method' => 'POST', 'authorization' => 'Bearer invented-token', 'type' => 'application/json', 'body' => '{}'], "$handler: the provider received " . json_encode($request));
}

$closed = max($ports) === 65535 ? min($ports) - 1 : max($ports) + 1;
$results = usersAdminCurlMultiTransport(['list-users' => "http://127.0.0.1:$closed/api/list-users", 'list-groups' => "http://127.0.0.1:{$ports['list-groups']}/api/list-groups"], 'invented-token');
check($results['list-users'] === ['status' => 0, 'body' => ''], 'an unreachable provider must answer status 0: ' . json_encode($results['list-users']));
check($results['list-groups']['status'] === 401, 'a reachable provider must still answer next to an unreachable one');
check(usersAdminCurlMultiTransport([], 'invented-token') === [], 'no request must give no answer');

$client = new UsersAdminClient($base, fn() => 'invented-token', fn() => ['status' => 0, 'body' => ''], null, 'usersAdminCurlMultiTransport');
$answers = $client->callAll(['list-users', 'list-groups']);
check($answers === ['list-users' => ['status' => 200, 'data' => ['status' => 'success', 'handler' => 'list-users']], 'list-groups' => ['status' => 401, 'data' => ['code' => 401, 'message' => 'Token is expired']]], 'unexpected client answers: ' . json_encode($answers));

echo "PASS: users-admin requests run at the same time, keep their keys, statuses and bodies, and an unreachable provider answers status 0\n";
