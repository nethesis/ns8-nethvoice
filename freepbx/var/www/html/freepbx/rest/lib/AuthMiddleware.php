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

use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;

require_once __DIR__ . '/Permissions.php';
require_once __DIR__ . '/libApiKeys.php';

const NETHVOICE_AUTH_KIND_ATTRIBUTE = 'nethvoice_auth_kind';

class AuthMiddleware implements MiddlewareInterface
{
    private $secret = NULL;
    private ResponseFactoryInterface $responseFactory;
    private $apiKeys;

    public function __construct($secret, ResponseFactoryInterface $responseFactory, ?callable $apiKeys = null) {
        $this->secret = $secret;
        $this->responseFactory = $responseFactory;
        $this->apiKeys = $apiKeys ?? fn() => apiKeysDefault();
    }

    /**
     * Authentication middleware invokable class
     *
     * @param  \Psr\Http\Message\ServerRequestInterface $request  PSR7 request
     * @param  \Psr\Http\Server\RequestHandlerInterface $handler  Next middleware
     *
     * @return \Psr\Http\Message\ResponseInterface
     */
    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        $isTestAuthPath = in_array($request->getUri()->getPath(), ['/freepbx/rest/testauth', '/freepbx/rest/signin'], true);
        if (strtoupper($request->getMethod()) === 'OPTIONS') {
            return $this->responseFactory->createResponse(204);
        }
        if ($isTestAuthPath) {
            return $handler->handle($request);
        }
        $token = apiKeysBearer($request->getHeaderLine('Authorization'));
        if ($token !== null) {
            return $this->processApiKey($request, $handler, $token);
        }

        if (!$request->hasHeader('Secretkey') || !$request->hasHeader('User')) {
            return $this->jsonResponse(['error' => 'Forbidden: no credentials'], 403);
        }

        $dbh = FreePBX::Database();
        $given_user = $request->getHeaderLine('User');
        $given_secret = $request->getHeaderLine('Secretkey');

        $stmt = $dbh->prepare("SELECT a.*, d.username AS nethvoice_managed, d.key_issued_at AS nethvoice_key_issued_at FROM ampusers a LEFT JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?");
        $stmt->execute(array($given_user));
        $user = $stmt->fetch(\PDO::FETCH_ASSOC) ?: array();
        $password_sha1 = $user['password_sha1'] ?? '';
        $username = $user['username'] ?? '';
        $permissions = $username ? nethvoicePermissionsFor($user) : [];

        if (!$username || !$permissions || !nethvoiceLocalAccountAllowed($user, $permissions, $request->getUri()->getPath())) {
            return $this->jsonResponse(['error' => 'Forbidden: invalid user'], 403);
        }
        $hash = sha1($username . $password_sha1 . $this->secret);
        if (!hash_equals($hash, $given_secret)) {
            return $this->jsonResponse(['error' => 'Forbidden: wrong secret key'], 403);
        }
        if (($user['nethvoice_managed'] ?? null) !== null && nethvoiceAdminKeyExpired($user['nethvoice_key_issued_at'] ?? null, time())) {
            return $this->jsonResponse(['error' => 'Unauthorized: session expired', 'code' => 'session_expired'], 401);
        }

        return $handler->handle(
            $request
                ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $username)
                ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $permissions)
                ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, nethvoiceReadOnlySections($user['sections'] ?? ''))
                ->withAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE, ($user['nethvoice_managed'] ?? null) !== null ? 'domain_admin' : 'session')
                ->withAttribute('nethvoice_admin', $username)
        );
    }

    private function processApiKey(ServerRequestInterface $request, RequestHandlerInterface $handler, string $token): ResponseInterface
    {
        $result = ($this->apiKeys)()->authenticate(
            $token,
            apiKeysClientAddress($request),
            strtoupper($request->getMethod()),
            $request->getUri()->getPath()
        );
        if ($result['status'] === 429) {
            return $this->jsonResponse(['error' => 'Too many requests'], 429)->withHeader('Retry-After', (string) $result['retry']);
        }
        if ($result['status'] !== 200) {
            return $this->jsonResponse(['error' => API_KEYS_INVALID_MESSAGE], 401);
        }

        return $handler->handle(
            $request
                ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $result['username'])
                ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $result['permissions'])
                ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, $result['read_only'] ?? [])
                ->withAttribute(NETHVOICE_API_KEY_ATTRIBUTE, $result['key'])
                ->withAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE, 'api_key')
        );
    }

    private function jsonResponse(array $payload, int $status): ResponseInterface
    {
        $response = $this->responseFactory->createResponse();
        $json = json_encode($payload);
        if ($json === false) {
            throw new RuntimeException('Unable to encode middleware JSON response: ' . json_last_error_msg());
        }

        $response->getBody()->write($json);

        return $response
            ->withHeader('Content-Type', 'application/json;charset=utf-8')
            ->withStatus($status);
    }
}
