<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

include_once('lib/libTwoFactor.php');
include_once('lib/libDomainAdmins.php');
include_once('lib/libTwoFactorAccount.php');

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

$app->get('/me/2fa', function (Request $request, Response $response) {
    $enabled = twoFactorDefault()->status(domainAdminsCaller($request));
    return domainAdminsResponse($response, $enabled === null ? twoFactorError(503, 'two_factor_unavailable') : [200, ['enabled' => $enabled], []]);
});

$app->post('/me/2fa/setup', function (Request $request, Response $response) {
    $twoFactor = twoFactorDefault();
    $caller = domainAdminsCaller($request);
    return domainAdminsResponse($response, twoFactorOwnStatus($twoFactor, $caller, false) ?? $twoFactor->setup($caller));
});

$app->post('/me/2fa/enable', function (Request $request, Response $response) {
    return domainAdminsResponse($response, twoFactorEnable(twoFactorDefault(), domainAdminsCaller($request), nethvoiceRequestBody($request)));
});

$app->post('/me/2fa/disable', function (Request $request, Response $response) {
    $caller = domainAdminsCaller($request);
    $address = domainAdminsClientAddress($request);
    return domainAdminsResponse($response, twoFactorDisable(
        twoFactorDefault(),
        $caller,
        nethvoiceRequestBody($request),
        fn($password) => domainAdminsDefault()->verifyPassword($caller, $password, $address)
    ));
});

$app->delete('/admins/{username}/2fa', function (Request $request, Response $response, $args) {
    return domainAdminsResponse($response, twoFactorReset(twoFactorDefault(), (string) $args['username'], domainAdminsCaller($request)));
});
