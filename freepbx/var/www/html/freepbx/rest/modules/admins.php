<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

include_once('lib/libUsers.php');
include_once('lib/libAdmins.php');
include_once('lib/libMiddleware.php');

use \Psr\Http\Message\ServerRequestInterface as Request;
use \Psr\Http\Message\ResponseInterface as Response;

function adminsResponse(Response $response, array $result): Response
{
    foreach ($result[2] ?? [] as $name => $value) {
        $response = $response->withHeader($name, $value);
    }
    return $result[1] === null ? $response->withStatus($result[0]) : jsonResponse($response, $result[1], $result[0]);
}

function adminsClientAddress(Request $request): string
{
    return nethvoiceRequestClientAddress($request);
}

$app->post('/signin', function (Request $request, Response $response) {
    return adminsResponse($response, adminsDefault()->signIn(nethvoiceRequestBody($request), adminsClientAddress($request)));
});
