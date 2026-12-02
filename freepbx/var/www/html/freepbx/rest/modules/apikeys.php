<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

include_once('lib/libApiKeys.php');
include_once('lib/libDomainAdmins.php');

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

$app->get('/me/api-keys', function (Request $request, Response $response) {
    return domainAdminsResponse($response, apiKeysDefault()->list(domainAdminsCaller($request)));
});

$app->post('/me/api-keys', function (Request $request, Response $response) {
    $caller = domainAdminsCaller($request);
    $address = domainAdminsClientAddress($request);
    return domainAdminsResponse($response, apiKeysDefault()->create(
        $caller,
        nethvoiceRequestBody($request),
        fn($password) => domainAdminsDefault()->verifyPassword($caller, $password, $address),
        (bool) array_diff(nethvoiceRequestPermissions($request), nethvoiceRequestReadOnly($request))
    ));
});

$app->delete('/me/api-keys/{id}', function (Request $request, Response $response, $args) {
    return domainAdminsResponse($response, apiKeysDefault()->revoke(domainAdminsCaller($request), (string) $args['id']));
});
