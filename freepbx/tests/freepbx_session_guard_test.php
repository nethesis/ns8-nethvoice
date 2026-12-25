<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// The FreePBX GUI session opened by the NethVoice administrator ends with its REST session
// (freepbxSessionGuard.php, prepended by Apache), the revoked administrator marker and adminRevoke.php,
// and the Apache and PHP settings that protect the session cookie. The ends of the REST session
// (sign-out, expiry, enrollment, reset, suspension, replacement) are in admins_test.php.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/lib/libFreepbxSession.php';
const ADMIN_REVOKE_TEST = true;
require $rest . '/lib/adminRevoke.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

const ROW = ['password_sha1' => 'k3y', 'sections' => 'nethvoice:superadmin', 'key_issued_at' => '2026-12-10 08:00:00', 'two_factor_verified_at' => '2026-12-10 08:00:01', 'freepbx_account' => 'pbx-bob', 'freepbx_sections' => '*'];

// A stored session as FreePBX writes it (serialize_handler php), with a fresh id.
function stored(array $data): string {
    $id = bin2hex(random_bytes(13));
    $encoded = '';
    foreach ($data as $key => $value) {
        $encoded .= $key . '|' . serialize($value);
    }
    file_put_contents(sessionFile($id), $encoded);
    return $id;
}

function sessionFile(string $id): string {
    return ini_get('session.save_path') . '/sess_' . $id;
}

// One web request in its own process, as under Apache: the guard, then FreePBX starting its session.
if (getenv('FREEPBX_SESSION_GUARD_REQUEST') !== false) {
    ob_start();
    $request = json_decode((string) getenv('FREEPBX_SESSION_GUARD_REQUEST'), true);
    ini_set('session.save_path', $request['save_path']);
    ini_set('session.use_cookies', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.use_strict_mode', '1');
    if ($request['cookie'] !== null) {
        $_COOKIE[session_name()] = $request['cookie'];
    }
    $lookups = [];
    $lookup = function ($username) use ($request, &$lookups) {
        $lookups[] = $username;
        if ($request['row'] === 'throw') {
            throw new PDOException('down');
        }
        return $request['row'];
    };
    $owners = [];
    $owner = function ($username) use ($request, &$owners) {
        $owners[] = $username;
        return $request['owners'][strtolower($username)] ?? null;
    };
    $kept = @freepbxSessionGuard($lookup, $request['administrator'], $request['now'], fn($username) => $request['grants'][strtolower($username)] ?? null, $owner);
    $result = ['kept' => $kept, 'session_set' => isset($_SESSION), 'status' => session_status(), 'cookie' => $_COOKIE[session_name()] ?? null, 'lookups' => $lookups, 'owners' => $owners];
    // What FreePBX config.php does next.
    if (!isset($_SESSION)) {
        session_start();
    }
    $result += ['id' => session_id(), 'data' => $_SESSION];
    ob_end_clean();
    echo json_encode($result);
    exit(0);
}

function request(?string $cookie, $row, string $administrator, int $now, array $grants = [], array $owners = []): array {
    $request = json_encode(['save_path' => ini_get('session.save_path'), 'cookie' => $cookie, 'row' => $row, 'administrator' => $administrator, 'now' => $now, 'grants' => (object) $grants, 'owners' => (object) $owners]);
    $output = shell_exec('FREEPBX_SESSION_GUARD_REQUEST=' . escapeshellarg($request) . ' ' . escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__FILE__) . ' 2>/dev/null');
    $result = json_decode((string) $output, true);
    check(is_array($result), 'the request failed: ' . $output);
    return $result;
}

$directory = sys_get_temp_dir() . '/freepbx-session-guard-' . bin2hex(random_bytes(6));
mkdir("$directory/admins", 0700, true);
mkdir("$directory/sessions", 0700, true);
ini_set('session.save_path', "$directory/sessions");
register_shutdown_function(function () use ($directory) {
    foreach ([...glob("$directory/*/*") ?: [], ...glob("$directory/*/.*") ?: []] as $file) {
        if (is_file($file)) { unlink($file); }
    }
    @rmdir("$directory/admins");
    @rmdir("$directory/sessions");
    @rmdir($directory);
});

function bound(string $username = 'Bob', array $row = ROW): array {
    return ['AMP_user' => freepbxAccountName($username), FREEPBX_SESSION_BINDING => freepbxSessionBindingOf($username, $row['password_sha1'], $row['key_issued_at'])];
}

// The AMP_user object of FreePBX as the guard reads it: its class is not loaded before FreePBX.
function ampUser(string $username): object {
    return unserialize('O:7:"ampuser":1:{s:8:"username";s:' . strlen($username) . ':"' . $username . '";}');
}

$tests = [];

$tests['the guard keeps the sessions of the previous wizard and the valid ones of the administrator'] = function () {
    $now = strtotime('2026-12-10 09:00:00 UTC');
    foreach (['previous wizard' => [['AMP_user' => 'admin'], []], 'administrator' => [bound(), ['Bob']]] as $label => [$data, $lookups]) {
        $id = stored($data);
        $result = request($id, ROW, 'bob', $now);
        check($result['kept'] === true && $result['session_set'] === false && $result['status'] === PHP_SESSION_NONE, "$label: kept, and FreePBX must start the session itself: " . json_encode($result));
        check($result['lookups'] === $lookups, "$label: only bound sessions are looked up: " . json_encode($result['lookups']));
        check($result['id'] === $id && $result['data'] === $data && $result['cookie'] === $id, "$label: FreePBX must find the same session: " . json_encode($result));
    }
    $result = request(null, 'throw', 'Bob', $now);
    check($result['kept'] === true && $result['lookups'] === [] && $result['data'] === [], 'without a cookie nothing is checked');
};

$tests['the guard keeps a session that is in use beyond the idle time since the sign-in'] = function () {
    $now = strtotime('2026-12-10 08:00:00 UTC') + NETHVOICE_ADMIN_KEY_IDLE + 3600;
    $used = ['key_used_at' => gmdate('Y-m-d H:i:s', $now - 3600)] + ROW;
    check(freepbxSessionAllowed(bound(), fn() => $used, 'Bob', $now), 'a session used an hour ago must be kept');
    check(!freepbxSessionAllowed(bound(), fn() => ROW, 'Bob', $now), 'a session never used since the sign-in must end');
};

$tests['the guard destroys a session whose REST session is over'] = function () {
    $now = strtotime('2026-12-10 09:00:00 UTC');
    $cases = [
        'signed out or rotated' => [['password_sha1' => 'other'] + ROW, 'Bob', $now],
        'reissued' => [['key_issued_at' => '2026-12-10 08:30:00'] + ROW, 'Bob', $now],
        'expired' => [ROW, 'Bob', $now + NETHVOICE_ADMIN_KEY_LIFETIME],
        'expired while in use' => [['key_used_at' => gmdate('Y-m-d H:i:s', $now + NETHVOICE_ADMIN_KEY_LIFETIME - 60)] + ROW, 'Bob', $now + NETHVOICE_ADMIN_KEY_LIFETIME],
        'idle' => [ROW, 'Bob', $now + NETHVOICE_ADMIN_KEY_IDLE],
        'suspended' => [['sections' => ''] + ROW, 'Bob', $now],
        'enrolling' => [['sections' => NETHVOICE_TWO_FACTOR_SETUP_SECTIONS] + ROW, 'Bob', $now],
        'second factor reset' => [['two_factor_verified_at' => null] + ROW, 'Bob', $now],
        'forgotten' => [null, 'Bob', $now],
        'administrator replaced' => [ROW, 'carol', $now],
        'administrator revoked' => [ROW, '', $now],
        'database down' => ['throw', 'Bob', $now],
    ];
    foreach ($cases as $label => [$row, $administrator, $at]) {
        $id = stored(bound());
        $result = request($id, $row, $administrator, $at);
        check($result['kept'] === false && $result['session_set'] === false && $result['cookie'] === null, "$label: must end: " . json_encode($result));
        check(!is_file(sessionFile($id)), "$label: the stored session must be deleted");
        check($result['id'] !== $id && $result['data'] === [], "$label: FreePBX must start a new, signed-out session: " . json_encode($result));
    }
    $forged = request('forged0123456789abcdefabc', ROW, 'Bob', $now);
    check($forged['id'] !== 'forged0123456789abcdefabc', 'an unknown session id is never adopted (strict mode)');
};

$tests['the guard keeps the session of a full access administrator only while the access and the account last'] = function () {
    $now = strtotime('2026-12-10 09:00:00 UTC');
    $row = ['sections' => 'nethvoice:users;nethvoice:trunks', 'freepbx_account' => 'pbx-alice'] + ROW;
    $full = ['alice' => ['administrator' => false, 'permissions' => NETHVOICE_SECTIONS, 'read_only' => [], 'two_factor_required' => false, 'freepbx' => true]];
    $id = stored(bound('alice', $row));
    $result = request($id, $row, 'Bob', $now, $full);
    check($result['kept'] === true && $result['lookups'] === ['alice'] && $result['id'] === $id, 'kept: ' . json_encode($result));
    $unverified = ['two_factor_verified_at' => null] + $row;
    check(request(stored(bound('alice', $row)), $unverified, 'Bob', $now, $full)['kept'] === true, 'a second factor the access does not require');
    $required = ['alice' => ['two_factor_required' => true] + $full['alice']];
    check(request(stored(bound('alice', $row)), $unverified, 'Bob', $now, $required)['kept'] === false, 'a second factor the access requires');
    $cases = [
        'read-only' => [$row, ['alice' => ['freepbx' => false, 'read_only' => NETHVOICE_SECTIONS] + $full['alice']]],
        'no access' => [$row, []],
        'account gone' => [['freepbx_account' => null, 'freepbx_sections' => null] + $row, $full],
        'account of someone else' => [['freepbx_account' => 'pbx-bob'] + $row, $full],
        'account sections changed' => [['freepbx_sections' => 'nethvoice:users'] + $row, $full],
    ];
    foreach ($cases as $label => [$current, $grants]) {
        $id = stored(bound('alice', $row));
        $result = request($id, $current, 'Bob', $now, $grants);
        check($result['kept'] === false && !is_file(sessionFile($id)) && $result['data'] === [], "$label: must end: " . json_encode($result));
    }
    $id = stored(bound('alice', $row));
    check(request($id, $row, '', $now, $full)['kept'] === false, 'nobody keeps it while the administrator is revoked');
    $legacy = bound('Bob');
    unset($legacy[FREEPBX_SESSION_BINDING]['account']);
    check(request(stored($legacy), ROW, 'Bob', $now)['kept'] === false, 'a binding of an earlier build, which ran as admin, ends');
};

$tests['the guard ends a session of the previous wizard that runs as a FreePBX account'] = function () {
    $now = strtotime('2026-12-10 09:00:00 UTC');
    $id = stored(['AMP_user' => ampUser('pbx-bob')]);
    $result = request($id, 'throw', 'Bob', $now, [], ['pbx-bob' => 'Bob']);
    check($result['kept'] === false && $result['owners'] === ['pbx-bob'] && !is_file(sessionFile($id)) && $result['lookups'] === [], 'must end: ' . json_encode($result));
    $id = stored(['AMP_user' => ampUser('pbx-tech')]);
    $result = request($id, 'throw', 'Bob', $now);
    check($result['kept'] === true && $result['owners'] === ['pbx-tech'] && is_file(sessionFile($id)), 'a local account that only shares the prefix is kept: ' . json_encode($result));
    $id = stored(['AMP_user' => ampUser('admin')]);
    $result = request($id, 'throw', 'Bob', $now);
    check($result['kept'] === true && $result['owners'] === [] && $result['lookups'] === [], 'the local admin costs no lookup: ' . json_encode($result));
};

$tests['adminRevoke.php deletes only the FreePBX sessions bound to the user'] = function () {
    array_map('unlink', glob(ini_get('session.save_path') . '/sess_*') ?: []);
    $bob = stored(bound('Bob'));
    $alice = stored(bound('alice'));
    $legacy = stored(['AMP_user' => 'admin']);
    $robert = stored(bound('Bobby'));
    $previous = ['AMP_user' => 'admin', FREEPBX_SESSION_BINDING => ['username' => 'Bob', 'key' => 'k', 'issued_at' => 'x']];
    $earlier = stored($previous);
    check(freepbxSessionEndAll('BOB') === 2 && !is_file(sessionFile($earlier)), 'the session of Bob and one of an earlier build');
    check(!is_file(sessionFile($bob)) && is_file(sessionFile($alice)) && is_file(sessionFile($legacy)) && is_file(sessionFile($robert)), 'the other sessions stay');
};

$tests['the revoked administrator marker removes the administrator, fails closed and clears itself'] = function () use ($directory) {
    $marker = "$directory/admins/revoked-administrator.json";
    check(nethvoiceAdministratorOf(' Bob ', $marker) === 'Bob', 'without a marker the variable decides');
    check(nethvoiceAdministratorOf('admin', $marker) === '' && nethvoiceAdministratorOf('', $marker) === '', 'reserved and empty names are nobody');
    check(adminRevokedWrite('Bob', $marker) && (fileperms($marker) & 0777) === 0600, 'the marker is written privately');
    check(adminRevokedRead($marker) === 'Bob', 'and read back');
    check(nethvoiceAdministratorOf('bob', $marker) === '', 'while it names the administrator, nobody is the administrator');
    check(nethvoiceAdministratorOf('', $marker) === '' && is_file($marker), 'without an administrator the marker stays');

    file_put_contents($marker, '{"username": "../x"}');
    check(@nethvoiceAdministratorOf('carol', $marker) === '', 'an invalid marker counts as a revocation');
    file_put_contents($marker, 'not json');
    check(@nethvoiceAdministratorOf('carol', $marker) === '', 'an unreadable marker counts as a revocation');
    check(adminRevokedWrite('Bob', $marker), 'rewritten');
    chmod($marker, 0666);
    check(@nethvoiceAdministratorOf('carol', $marker) === '', 'a marker writable by others counts as a revocation');
    chmod($marker, 0600);

    check(@nethvoiceAdministratorOf('carol', $marker) === 'carol' && !file_exists($marker), 'another administrator clears the marker');
    check(nethvoiceAdministratorOf('bob', $marker) === 'bob', 'and the old name is the administrator again only if chosen again');

    check(!adminRevokedWrite('Bob', "$directory/missing/revoked-administrator.json"), 'a marker that cannot be written is reported');
    check(!adminRevokedWrite('admin', $marker), 'reserved names are never written');

    // bound to the user domain: after a domain change the same name may be another person
    check(adminRevokedWrite('Bob', $marker) && json_decode(file_get_contents($marker), true)['domain'] === adminStoreDomain(), 'the marker records the user domain');
    $data = json_decode(file_get_contents($marker), true);
    file_put_contents($marker, json_encode(['domain' => 'old.example.org'] + $data));
    $foreign = false;
    check(adminRevokedRead($marker, $foreign) === '' && $foreign, 'a marker of another user domain reads as no marker');
    check(@nethvoiceAdministratorOf('bob', $marker) === 'bob' && !file_exists($marker), 'and it is removed');
    file_put_contents($marker, json_encode(['domain' => 'old.example.org'] + $data));
    chmod($marker, 0600);
    check(@adminRevokedClear($marker, null, true) && !file_exists($marker), 'the housekeeping removes it also without an administrator');
    file_put_contents($marker, json_encode(['username' => 'Bob']));
    chmod($marker, 0600);
    check(adminRevokedRead($marker) === 'Bob' && @adminRevokedClear($marker, null, true) === false && is_file($marker), 'a marker without a domain applies, and is not removed as foreign');
    file_put_contents($marker, json_encode(['username' => 'Bob', 'domain' => 5]));
    check(@adminRevokedRead($marker) === null, 'an invalid domain counts as a revocation');
    unlink($marker);
};

$tests['adminRevoke.php revokes, marks only the administrator and reports what it could not do'] = function () use ($directory) {
    $marker = "$directory/admins/revoked-administrator.json";
    $err = fopen('php://memory', 'w+');
    $revoked = [];
    $revoke = function ($username) use (&$revoked) { $revoked[] = $username; return true; };
    $end = fn($username) => 2;

    check(adminRevokeRun(['bob'], ' Bob ', $revoke, $end, $marker, $err) === 'revoked', 'the administrator');
    check(adminRevokedRead($marker) === 'Bob' && $revoked === ['bob'], 'marked with the name of the variable and revoked');
    check(adminRevokeRun(['bob'], 'Bob', $revoke, $end, $marker, $err) === 'revoked' && adminRevokedRead($marker) === 'Bob', 'running it again is harmless');

    check(adminRevokeRun(['--clear'], 'Bob', $revoke, $end, $marker, $err) === 'revoked' && !file_exists($marker), '--clear removes the marker');
    check(adminRevokeRun(['--clear'], 'Bob', $revoke, $end, $marker, $err) === 'revoked', '--clear without a marker is fine');

    $revoked = [];
    check(adminRevokeRun(['alice'], 'Bob', $revoke, $end, $marker, $err) === 'revoked' && !file_exists($marker) && $revoked === ['alice'], 'another user is revoked without a marker');

    $revoked = [];
    check(adminRevokeRun(['bob'], 'Bob', $revoke, $end, "$directory/missing/revoked-administrator.json", $err) === 'marker_failed' && $revoked === ['bob'], 'without the marker the sessions end anyway and the failure is reported');

    $revoked = [];
    foreach ([[], ['a', 'b'], ['admin'], ['support-x'], ['--clear', 'x'], ['../x'], ['']] as $args) {
        check(adminRevokeRun($args, 'Bob', $revoke, $end, $marker, $err) === 'invalid_arguments', 'invalid arguments: ' . json_encode($args));
    }
    check($revoked === [], 'invalid arguments revoke nothing');
    check(ADMIN_REVOKE_EXIT === ['revoked' => 0, 'failed' => 1, 'invalid_arguments' => 2, 'marker_failed' => 3], 'documented exit codes');
    rewind($err);
    check(str_contains(stream_get_contents($err), 'nobody is the NethVoice administrator'), 'the outcome is reported');
};

$tests['the scripts and the guard run only from PHP, never as a URL'] = function () use ($rest) {
    foreach (['adminRevoke.php', 'adminTwoFactorReset.php'] as $script) {
        $source = (string) file_get_contents("$rest/lib/$script");
        check(preg_match("/^<\\?php\\s+(#[^\\n]*\\n\\s*)*if \\(PHP_SAPI !== 'cli'\\) \\{/", $source) === 1, "$script: the SAPI check must come first");
        check(str_ends_with(rtrim($source), ';') && preg_match('/exit\(\w+.*\);\s*$/', $source) === 1, "$script must end with an explicit exit code");
    }
    $guard = (string) file_get_contents("$rest/lib/freepbxSessionGuard.php");
    check(str_contains($guard, "PHP_SAPI !== 'cli'") && str_contains($guard, 'freepbxSessionGuard()'), 'the guard never runs on the command line');
};

$tests['Apache prepends the guard to FreePBX, not to the REST API, and protects the session cookie'] = function () {
    $apache = (string) file_get_contents(__DIR__ . '/../etc/apache2/sites-enabled/000-default.conf');
    check(preg_match('#<Directory /var/www/html/freepbx>\s+php_admin_value auto_prepend_file /var/www/html/freepbx/rest/lib/freepbxSessionGuard\.php\s+</Directory>#', $apache) === 1, 'the guard must be prepended under /var/www/html/freepbx');
    check(preg_match('#<Directory /var/www/html/freepbx/rest>\s+php_admin_value auto_prepend_file none\s+</Directory>#', $apache) === 1, 'the REST API handles its own sessions');
    foreach (['session.use_strict_mode On', 'session.cookie_httponly On', 'session.cookie_secure On'] as $flag) {
        check(str_contains($apache, "php_admin_flag $flag"), "missing $flag");
    }
    check(str_contains($apache, 'php_admin_value session.cookie_samesite Lax'), 'missing SameSite');
    $ini = (string) file_get_contents(__DIR__ . '/../usr/local/etc/php/php.ini');
    check(preg_match('/^expose_php = Off$/m', $ini) === 1, 'expose_php must be Off');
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
