<?php
#
# Copyright (C) 2017 Nethesis S.r.l.
# http://www.nethesis.it - nethserver@nethesis.it
#
# This script is part of NethServer.
#
# NethServer is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License,
# or any later version.
#
# NethServer is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with NethServer.  If not, see COPYING.
#

include_once('lib/libUsers.php');
include_once('lib/libExtensions.php');
include_once('lib/libMiddleware.php');
include_once('lib/libSecurity.php');
include_once('lib/libUsersAdmin.php');
include_once('lib/libAdmins.php');
include_once('lib/libCsvImport.php');

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

function usersAdminResponse(Response $response, array $result): Response {
    [$status, $payload] = $result;
    return $payload === null ? $response->withStatus($status) : jsonResponse($response, $payload, $status);
}

function usersAdminCaller(Request $request): array {
    return [
        'username' => (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, ''),
        'superadmin' => nethvoiceRequestIsSuperadmin($request),
    ];
}

$app->get('/users/domain', function (Request $request, Response $response, $args) {
    return jsonResponse($response, usersAdminDomainStatus(usersAdminDefaultClient()), 200);
});

$app->get('/users/domain/accounts', function (Request $request, Response $response, $args) {
    return usersAdminResponse($response, usersAdminListAccounts(usersAdminDefaultClient()));
});

$app->put('/users/{username}/account/password', function (Request $request, Response $response, $args) {
    return usersAdminResponse($response, usersAdminChangePassword(usersAdminDefaultClient(), (string) $args['username'], nethvoiceRequestBody($request), usersAdminCaller($request)));
});

$app->patch('/users/{username}/account', function (Request $request, Response $response, $args) {
    $body = nethvoiceRequestBody($request);
    $result = usersAdminUpdateAccount(usersAdminDefaultClient(), (string) $args['username'], $body, usersAdminCaller($request), 'usersAdminSynchronize', 'usersAdminApplyDisplayName');
    if ($result[0] === 200 && is_array($body) && ($body['locked'] ?? null) === true) {
        adminsDefault()->sync();
        revokeMiddlewareSessions((string) $args['username']);
    }
    return usersAdminResponse($response, $result);
});

$app->delete('/users/{username}/account', function (Request $request, Response $response, $args) {
    $username = (string) $args['username'];
    $prepared = preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) === 1 && prepareUserRemoval($username);
    $result = usersAdminDeleteAccount(usersAdminDefaultClient(), $username, usersAdminCaller($request), 'usersAdminSynchronize', 'usersAdminDeleteNethvoiceData');
    if ($result[0] === 200) {
        adminsDefault()->userDeleted($username);
    } elseif ($prepared) {
        discardUserRemoval($username);
    }
    return usersAdminResponse($response, $result);
});

# Get final wizard report for created users
$app->get('/final', function (Request $request, Response $response, $args) {
    try {
        $dbh = FreePBX::Database();
        $sql = ' SELECT u.username, u.displayname, r.password, u.default_extension
                 FROM userman_users u JOIN rest_users r ON r.user_id = u.id
                 WHERE u.default_extension != "none"
                 ORDER BY u.default_extension ';
        $final = $dbh->sql($sql, 'getAll', \PDO::FETCH_ASSOC);
        //get voicemail password
        $vm = FreePBX::Voicemail();
        foreach ($final as $key => $value) {
            $vmpwd = $vm->getVoicemailBoxByExtension($value['default_extension'])['pwd'];
            if (isset($vmpwd) && !is_null($vmpwd)) {
                $final[$key]['voicemailpwd'] = $vmpwd;
            } else {
                $final[$key]['voicemailpwd'] = '';
            }
        }
        return jsonResponse($response, $final, 200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

# Count all users

$app->get('/users/count', function (Request $request, Response $response, $args) {
    return jsonResponse($response, countUsers(),200);
});

# Check if userman is syncing

$app->get('/users/sync', function (Request $request, Response $response, $args) {
    return jsonResponse($response, usersSyncRunning(), 200);
});

# List all users

$app->get('/users/{all}', function (Request $request, Response $response, $args) {
    $all = $args['all'];
    if($all == "true") {
        if (!nethvoiceRequestHasSection($request, 'users') || nethvoiceRequestUsesReadKey($request)) {
            return nethvoiceForbidden($response);
        }
        if (usersAdminStartSynchronization()) {
            triggerMiddlewareProfilesReloadAfterUserSync();
        }
    }
    $users = array_values(getAllUsers($all));
    if (!nethvoiceRequestIsSuperadmin($request)) {
        $users = nethvoiceWithoutUserSecrets($users);
    }
    return jsonResponse($response, $users, 200);
});


# Create or edit a system user inside OpenLDAP
# Should be used only in legacy mode.
#
# JSON body:
#
# {"username" : "myuser", "fullname" : "my full name"}


$app->post('/users', function (Request $request, Response $response, $args) {
    $params = $request->getParsedBody();
    $username = $params['username'];
    $fullname = $params['fullname'];
    if ( ! $username || ! $fullname || preg_match('/^[0-9]/',$username)
        || (!nethvoiceRequestIsSuperadmin($request) && is_string($username) && preg_match('/[\x00-\x1F\x7F]/', $username) === 1)
        || (!nethvoiceRequestIsSuperadmin($request) && is_string($fullname) && preg_match('/[\x00-\x1F\x7F]/', $fullname) === 1)) {
        return jsonResponse($response, ['result' => 'User name or full name invalid'], 422);
    }
    if (!is_executable('/usr/bin/sudo') || !is_executable('/sbin/e-smith/signal-event')) {
        return $response->withStatus(422);
    }
    $username = strtolower($username);
    if ( userExists($username) ) {
        exec("/usr/bin/sudo /sbin/e-smith/signal-event user-modify ".escapeshellarg($username)." ".escapeshellarg($fullname)." '/bin/false'", $out, $ret);
    } else {
        exec("/usr/bin/sudo /sbin/e-smith/signal-event user-create ".escapeshellarg($username)." ".escapeshellarg($fullname)." '/bin/false'", $out, $ret);
    }
    if ( $ret === 0 ) {
        syncUsersAndReloadMiddlewareInBackground();
        return $response->withStatus(201);
    } else {
        return $response->withStatus(422);
    }
});


# Set the password of a given user
# Should be used only in legacy mode.
#
# JSON body:
#
# {"password" : "mypassword"}

$app->post('/users/{username}/password', function (Request $request, Response $response, $args) {
    $params = $request->getParsedBody();
    $username = strtolower($args['username']);
    $password = $params['password'];

    if ($username === 'admin') { # change freepbx admin password
        $dbh = FreePBX::Database();
        $sql = 'UPDATE ampusers SET password_sha1 = sha1(?) WHERE username = \'admin\'';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($password));
    } else {
        if ( ! userExists($username) ) {
            return jsonResponse($response, ['result' => "$username user doesn't exist"], 422);
        } else {
            if (!is_executable('/usr/bin/sudo') || !is_executable('/sbin/e-smith/signal-event')) {
                return $response->withStatus(422);
            }
            $tmp = tempnam("/tmp","ASTPWD");
            file_put_contents($tmp, $password);

            exec("/usr/bin/sudo /sbin/e-smith/signal-event password-modify ".escapeshellarg($username)." ".escapeshellarg($tmp), $out, $ret);
            if ($ret === 0) {
                setPassword($username, $password);
                return $response->withStatus(201);
            }
        }
        return $response->withStatus(422);
    }
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    return $response->withStatus(201);
});

# Return the password givent user in clear text
# Should be used only in legacy mode.

$app->get('/users/{username}/password', function (Request $request, Response $response, $args) {
    $params = $request->getParsedBody();
    $username = strtolower($args['username']);
    $password = getPassword($username);
    if ($password) {
        return jsonResponse($response, ['result' => $password]);
    } else {
        return $response->withStatus(404);
    }
});


#
# Sync users from user provider to FreePBX db.
#

$app->post('/users/sync', function (Request $request, Response $response, $args) {
    if (usersAdminStartSynchronization()) {
        triggerMiddlewareProfilesReloadAfterUserSync();
    }
    return $response->withStatus(200);
});


#
# Import users from csv long running task
#
$app->post('/csv/csvimport', function (Request $request, Response $response, $args) {
    try {
        // With an external user domain the users are created in the account provider: the import would create none.
        if (!usersAdminDefaultClient()->isConfigured()) {
            [$status, $payload] = usersAdminError(409, 'domain_not_manageable');
            return jsonResponse($response, $payload, $status);
        }
        $params = $request->getParsedBody();
        $base64csv = is_array($params) && is_string($params['file'] ?? null) ? preg_replace('/^data:[a-z\.\-\/]*;base64,/','',$params['file']) : '';
        $options = array();
        if (!nethvoiceRequestIsSuperadmin($request)) {
            $options[] = '--caller=' . (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');
            $options[] = 'restricted';
        }
        if (is_array($params) && ($params['rfc4180'] ?? false) === true) {
            $options[] = 'rfc4180';
        }
        $options[] = '--origin=csv_legacy';
        [$status, $payload] = csvImportStart($base64csv, $options, function ($arguments) {
            system("/usr/local/bin/php /var/www/html/freepbx/rest/lib/csvimport.php ".$arguments." > /dev/null 2>&1 &");
        }, '/var/run/nethvoice/csvimport.code');
        return jsonResponse($response, $payload, $status);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

$app->get('/csv/csvimport', function (Request $request, Response $response, $args) {
    try {
        $id = $request->getQueryParams()['id'] ?? null;
        [$status, $payload] = csvImportStatus($id, '/var/run/nethvoice/csvimport.code');
        return jsonResponse($response, $payload, $status);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});

$app->get('/csv/csvexport', function (Request $request, Response $response, $args) {
    try {
        return jsonResponse($response, base64_encode(usersCsvExport()),200);
    } catch (Exception $e) {
        error_log($e->getMessage());
        return $response->withStatus(500);
    }
});
