<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Share the lists of the users-admin provider between requests for a few seconds and forget them at every change.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/lib/libUsersAdmin.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

$directory = sys_get_temp_dir() . '/users-admin-lists-' . getmypid();
mkdir($directory);
register_shutdown_function(function () use ($directory) {
    array_map('unlink', glob("$directory/*") ?: []);
    rmdir($directory);
});
$file = "$directory/lists.json";

$sent = [];
$users = [['user' => 'alice']];
$reply = function (string $handler) use (&$users) {
    $body = match ($handler) {
        'list-users' => ['status' => 'success', 'users' => $users],
        'list-groups' => ['status' => 'success', 'groups' => [['group' => 'nethvoice-members', 'users' => ['alice']]]],
        default => ['status' => 'success'],
    };
    return ['status' => 200, 'body' => json_encode($body)];
};
$send = function (string $url, array $payload, string $token) use (&$sent, $reply) {
    $sent[] = basename($url);
    return $reply(basename($url));
};
$sendAll = function (array $urls, string $token) use (&$sent, $reply) {
    $results = [];
    foreach ($urls as $handler => $url) {
        $sent[] = $handler;
        $results[$handler] = $reply($handler);
    }
    return $results;
};
$now = 1000.0;
$clock = function () use (&$now) { return $now; };
$client = fn(string $key = 'key', bool $parallel = true) => new UsersAdminClient('https://users-admin.example.org/api', fn() => 'invented-token', $send, null, $parallel ? $sendAll : null, new UsersAdminListCache($file, $key, $clock));

$first = $client()->callAll(['list-users', 'list-groups']);
check($sent === ['list-users', 'list-groups'] && array_keys($first) === ['list-users', 'list-groups'], 'the first request must ask the provider: ' . json_encode($sent));
check((fileperms($file) & 0777) === 0600, 'the lists must be readable only by the web server');

$sent = [];
$now += USERS_ADMIN_LIST_CACHE_SECONDS - 1;
$second = $client()->callAll(['list-groups', 'list-users']);
check($sent === [] && $second['list-users'] === $first['list-users'] && array_keys($second) === ['list-groups', 'list-users'], 'another request within the lifetime must reuse the lists: ' . json_encode($sent));
check($client(parallel: false)->call('list-users') === $first['list-users'] && $sent === [], 'a single call must reuse the list too');
check($client('other-key')->call('list-users')['status'] === 200 && $sent === ['list-users'], 'the lists of another provider must not be reused');

$sent = [];
$now += 1;
$client()->callAll(['list-users', 'list-groups']);
check($sent === ['list-users', 'list-groups'], 'expired lists must be asked again: ' . json_encode($sent));

$sent = [];
$users = [['user' => 'alice'], ['user' => 'bob']];
$writer = $client();
$writer->call('alter-user', ['user' => 'alice', 'display_name' => 'Alice']);
check($sent === ['alter-user'], 'a change must reach the provider');
$now += 0.5;
check(count($writer->call('list-users')['data']['users']) === 2 && $sent === ['alter-user', 'list-users'], 'a change must forget the lists: ' . json_encode($sent));
$sent = [];
$client()->call('get-password-policy');
$client()->call('list-users');
check($sent === ['get-password-policy'], 'reading the policy must keep the lists: ' . json_encode($sent));

$failing = new UsersAdminClient('https://users-admin.example.org/api', fn() => 'invented-token', fn() => ['status' => 502, 'body' => ''], null, null, new UsersAdminListCache("$directory/failing.json", 'key', $clock));
$failing->call('list-groups');
check(!is_file("$directory/failing.json"), 'a failed answer must not be kept');

$sent = [];
$cache = new UsersAdminListCache($file, 'key', $clock);
$startedAt = $now;
usersAdminDropListCacheAt($file, $now + 0.5);
$cache->put('list-users', ['status' => 200, 'data' => ['users' => []]], $startedAt);
check($cache->get('list-users') === null, 'a list read before a change must not be kept after it');
$cache->put('list-users', ['status' => 200, 'data' => ['users' => []]], $now + 1);
check($cache->get('list-users') !== null, 'a list read after a change must be kept');

$held = null;
$probe = function () use ($file, &$held) {
    $other = fopen("$file.lock", 'c');
    $held = !flock($other, LOCK_EX | LOCK_NB);
    fclose($other);
};
$sent = [];
$locking = new UsersAdminClient('https://users-admin.example.org/api', fn() => 'invented-token', function (string $url) use (&$sent, $reply, $probe) {
    $probe();
    $sent[] = basename($url);
    return $reply(basename($url));
}, null, null, new UsersAdminListCache("$directory/locking.json", 'key', $clock));
$locking->callAll(['list-users', 'list-groups']);
check($sent === ['list-users', 'list-groups'] && $held === false, 'reading the lists of another file must not wait for this lock');
$held = null;
$locked = new UsersAdminClient('https://users-admin.example.org/api', fn() => 'invented-token', function (string $url) use ($reply, $probe) {
    $probe();
    return $reply(basename($url));
}, null, null, new UsersAdminListCache($file, 'key', $clock));
$now += USERS_ADMIN_LIST_CACHE_SECONDS;
$locked->call('list-groups');
check($held === true, 'a request that reads the lists must hold the lock, so that the others wait for its answer');
$held = null;
$locked->call('alter-group', ['group' => 'g', 'users' => []]);
check($held === false, 'a change must not hold the lock of the lists');

function usersAdminDropListCacheAt(string $file, float $at): void
{
    (new UsersAdminListCache($file, '', fn() => $at))->drop();
}

echo "PASS: users-admin lists shared between requests, forgotten at every change and after " . USERS_ADMIN_LIST_CACHE_SECONDS . " seconds\n";
