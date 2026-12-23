<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

# Revokes at once every access of an administrator of the new interface, for
# the cluster administrator who replaced the NethVoice administrator (or must
# lock one out) and cannot wait for a session key to expire or for the
# restart that applies the new NETHVOICE_ADMIN_USER. Command line only, as the
# asterisk user: Apache denies rest/lib too.
#
#   php adminRevoke.php <username>
#   php adminRevoke.php --clear
#
# <username> loses its session key, its cached sections, its verified second
# factor and its API keys; its FreePBX GUI sessions are deleted, and so is its
# FreePBX account unless a full access grant still gives it one. When it is the
# NethVoice administrator of NETHVOICE_ADMIN_USER, the marker
# /var/lib/nethvoice/admins/revoked-administrator.json is written first: while
# it names NETHVOICE_ADMIN_USER nobody is the administrator (no sign-in, no
# limited administrator either), and it is removed by itself once
# NETHVOICE_ADMIN_USER names someone else. --clear removes it by hand.
# A granted administrator signs in again unless its grant is removed in Admin
# control.
#
# From the node, for the instance nethvoice1:
#
#   runagent -m nethvoice1 podman exec freepbx /usr/sbin/runuser -u asterisk -- \
#       php /var/www/html/freepbx/rest/lib/adminRevoke.php alice
#
# Exit codes: 0 revoked (or marker removed), 1 any other failure (nothing
# may have been revoked: run it again), 2 invalid arguments, 3 the marker could
# not be written or removed (the sessions and the API keys were revoked anyway:
# the administrator can sign in again until the marker is written).

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit(1);
}

const ADMIN_REVOKE_EXIT = [
    'revoked' => 0,
    'failed' => 1,
    'invalid_arguments' => 2,
    'marker_failed' => 3,
];
const ADMIN_REVOKE_USAGE = "Usage: adminRevoke.php <username> | adminRevoke.php --clear\n";

/**
 * $args are the arguments after the script name, $administrator the raw NETHVOICE_ADMIN_USER (the marker
 * must name it also when it is already revoked), $revoke(username) revokes the sessions and API keys
 * (Admins::revokeAccess), $endFreepbx(username) deletes the FreePBX sessions. Returns a key of ADMIN_REVOKE_EXIT.
 */
function adminRevokeRun(array $args, string $administrator, callable $revoke, callable $endFreepbx, string $marker = ADMIN_REVOKED_FILE, $err = STDERR): string
{
    if ($args === ['--clear']) {
        if (!adminRevokedClear($marker)) {
            fwrite($err, "Cannot remove the revoked administrator marker $marker\n");
            return 'marker_failed';
        }
        fwrite($err, "The revoked administrator marker is removed\n");
        return 'revoked';
    }
    if (count($args) !== 1 || !is_string($args[0]) || !adminNameAllowed($args[0])) {
        fwrite($err, ADMIN_REVOKE_USAGE);
        return 'invalid_arguments';
    }
    $username = $args[0];
    $administrator = trim($administrator);
    $isAdministrator = $administrator !== '' && strcasecmp($username, $administrator) === 0;
    // The marker first: a sign-in between the two steps would otherwise get a fresh session.
    $marked = !$isAdministrator || adminRevokedWrite($administrator, $marker);
    if (!$marked) {
        fwrite($err, "Cannot write the revoked administrator marker $marker: $username can sign in again\n");
    }
    $sessions = $revoke($username);
    $freepbx = $endFreepbx($username);
    fwrite($err, sprintf(
        "%s: %s, API keys revoked, %d FreePBX session(s) deleted%s\n",
        $username,
        $sessions ? 'session ended' : 'no session',
        $freepbx,
        $isAdministrator ? ($marked ? '; nobody is the NethVoice administrator until NETHVOICE_ADMIN_USER changes' : '') : '; not the NethVoice administrator: remove its grant in Admin control to keep it out'
    ));
    return $marked ? 'revoked' : 'marker_failed';
}

// The test defines it to load the functions above without running anything.
if (defined('ADMIN_REVOKE_TEST')) {
    return;
}

try {
    $restAutoloader = require __DIR__ . '/../vendor/autoload.php';
    interface_exists('Psr\\Http\\Message\\ResponseFactoryInterface');
    interface_exists('Psr\\Http\\Message\\ResponseInterface');
    interface_exists('Psr\\Http\\Message\\ServerRequestInterface');
    interface_exists('Psr\\Http\\Server\\MiddlewareInterface');
    interface_exists('Psr\\Http\\Server\\RequestHandlerInterface');

    $bootstrap_settings['freepbx_error_handler'] = false;
    define('FREEPBX_IS_AUTH', 1);
    require_once '/etc/freepbx.conf';
    $restAutoloader->unregister();
    $restAutoloader->register(true);

    require_once __DIR__ . '/libUsers.php';
    require_once __DIR__ . '/libAdmins.php';
    require_once __DIR__ . '/libFreepbxSession.php';

    $environment = $_ENV['NETHVOICE_ADMIN_USER'] ?? getenv('NETHVOICE_ADMIN_USER');
    $result = adminRevokeRun(
        array_slice($argv ?? [], 1),
        is_string($environment) ? $environment : '',
        fn(string $username) => adminsDefault()->revokeAccess($username),
        fn(string $username) => freepbxSessionEndAll($username)
    );
} catch (\Throwable $e) {
    fwrite(STDERR, 'The revocation failed: ' . $e->getMessage() . "\n");
    exit(1);
}
exit(ADMIN_REVOKE_EXIT[$result] ?? 1);
