<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

include_once('lib/libDomainAdmins.php');
include_once('lib/libAdminAvatars.php');

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

$app->get('/me/password', function (Request $request, Response $response) {
    return domainAdminsResponse($response, domainAdminsDefault()->passwordStatus());
});

$app->post('/me/change-password', function (Request $request, Response $response) {
    return domainAdminsResponse($response, domainAdminsDefault()->changePassword(
        domainAdminsCaller($request),
        nethvoiceRequestBody($request),
        domainAdminsClientAddress($request)
    ));
});

$app->get('/me/avatar', function (Request $request, Response $response) {
    return adminAvatarsResponse($response, adminAvatarsDefault()->get(domainAdminsCaller($request)));
});

$app->put('/me/avatar', function (Request $request, Response $response) {
    return domainAdminsResponse($response, adminAvatarsDefault()->save(domainAdminsCaller($request), nethvoiceRequestBody($request)));
});

$app->delete('/me/avatar', function (Request $request, Response $response) {
    return domainAdminsResponse($response, adminAvatarsDefault()->remove(domainAdminsCaller($request)));
});
