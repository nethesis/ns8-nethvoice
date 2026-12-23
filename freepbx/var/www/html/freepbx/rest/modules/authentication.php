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

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

require_once __DIR__ . '/../lib/libAdmins.php';
require_once __DIR__ . '/../lib/libFreepbxSession.php';
require_once __DIR__ . '/../lib/libUsageFacts.php';

/*
* /login - POST
*
* @param user
* @param password
*
* @return { "success" : true } if authentication is valid
* @return { "success" : false } otherwise
*/
$app->get('/login', function (Request $request, Response $response) {
    /*Login success - set auth cookie: a session of the previous wizard, not bound to a NethVoice session*/
    freepbxOpenSession();
    if ($request->getAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE) === 'session') {
        usageFactsLegacyWizardUsed((string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, ''));
    }
    return jsonResponse($response, ['success' => true]);
});

$app->get('/logout', function (Request $request, Response $response) {
    freepbxEndSession();
    adminsDefault()->signOut((string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, ''));
    return jsonResponse($response, ['success' => true]);
});

$app->post('/testauth', function (Request $request, Response $response, $args) { 
    $params = $request->getParsedBody();
    $username = $params['username'];
    $password = $params['password'];

    if(!empty($username)) {
        if (!is_string($username)) {
            return $response->withStatus(401);
        }
        $throttle = adminsSignInThrottle();
        if (!$throttle->available()) {
            return jsonResponse($response, ['code' => 'throttle_unavailable', 'message' => ADMINS_SIGNIN_MESSAGES['throttle_unavailable']], 503);
        }
        $address = adminsClientAddress($request);
        $account = adminsAccountKey(FreePBX::Database(), $username);
        $retry = $throttle->retryAfter($address, $account);
        if ($retry !== null) {
            return jsonResponse($response->withHeader('Retry-After', (string) $retry), ['code' => 'too_many_attempts', 'message' => ADMINS_SIGNIN_MESSAGES['too_many_attempts']], 429);
        }
        // not logged in, and have provided a user/pass: the session starts only once they are right
        include_once(__DIR__.'/../../admin/libraries/ampuser.class.php');
        $user = new ampuser($username);
        if ($user->checkPassword($password) && $user->checkSection('*') && !freepbxAccountManaged(FreePBX::Database(), $username)) {
            $throttle->succeed($address, $account);
            // An account with the second factor of the administration interface (two-factor.json, not the one of
            // NethVoice CTI) must not get in with the password only: 403, and 503 while that state is unknown.
            $twoFactor = strtolower($account) === 'admin' || str_starts_with(strtolower($account), 'support-') ? false : twoFactorDefault()->status($account);
            if ($twoFactor !== false) {
                freepbxEndSession();
                $code = $twoFactor === null ? 'two_factor_unavailable' : 'two_factor_enabled';
                return jsonResponse($response, ['code' => $code, 'message' => TWO_FACTOR_MESSAGES[$code]], $twoFactor === null ? 503 : 403);
            }
            if (session_status() !== PHP_SESSION_ACTIVE) {
                session_start();
            }
            $_SESSION['AMP_user'] = $user;
            unset($_SESSION[FREEPBX_SESSION_BINDING]);
            @session_regenerate_id(true);
            unset($no_auth);
            require(__DIR__.'/../config.inc.php');
            $secret = $config['settings']['secretkey'];
            return jsonResponse($response, ['result' => $secret], 200);
        }
        $throttle->fail($address, $account);
    }
    freepbxEndSession();
    $no_auth = true;
    return $response->withStatus(401);
});
