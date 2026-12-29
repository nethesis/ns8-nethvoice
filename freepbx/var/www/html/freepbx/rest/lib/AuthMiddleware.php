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
require_once __DIR__ . '/libAdminStore.php';
require_once __DIR__ . '/libFreepbxAccounts.php';

const NETHVOICE_NOT_ENABLED = ['code' => 'not_enabled', 'message' => 'Not found'];
const NETHVOICE_TWO_FACTOR_SETUP_REQUIRED = ['code' => 'two_factor_setup_required', 'message' => 'Set up two-factor authentication to continue'];

class AuthMiddleware implements MiddlewareInterface
{
    private $secret = NULL;
    private ResponseFactoryInterface $responseFactory;
    private $apiKeys;
    private $access;
    private $administrator;

    public function __construct($secret, ResponseFactoryInterface $responseFactory, ?callable $apiKeys = null, ?callable $access = null, ?callable $administrator = null) {
        $this->secret = $secret;
        $this->responseFactory = $responseFactory;
        $this->apiKeys = $apiKeys ?? fn() => apiKeysDefault();
        $this->access = $access ?? fn(string $username) => adminAccess($username);
        $this->administrator = $administrator ?? 'nethvoiceAdministrator';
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
        $path = $request->getUri()->getPath();
        // Without the NethVoice administrator the new interface does not exist: refuse before any lookup.
        if (nethvoiceIsDomainOnlyPath($path) && ($this->administrator)() === '') {
            return $this->jsonResponse(NETHVOICE_NOT_ENABLED, 404);
        }
        if (strtoupper($request->getMethod()) === 'OPTIONS') {
            return $this->responseFactory->createResponse(204);
        }
        if (in_array($path, ['/freepbx/rest/testauth', '/freepbx/rest/signin'], true)) {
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

        $stmt = $dbh->prepare("SELECT a.*, d.username AS nethvoice_managed, d.key_issued_at AS nethvoice_key_issued_at, d.key_used_at AS nethvoice_key_used_at, d.two_factor_verified_at AS nethvoice_two_factor_verified_at FROM ampusers a LEFT JOIN rest_domain_admins d ON d.username = a.username WHERE a.username = ?");
        $stmt->execute(array($given_user));
        $user = $stmt->fetch(\PDO::FETCH_ASSOC) ?: array();
        $password_sha1 = $user['password_sha1'] ?? '';
        $username = $user['username'] ?? '';
        $managed = ($user['nethvoice_managed'] ?? null) !== null;
        $permissions = $username && !$managed ? nethvoicePermissionsFor($user) : [];

        if (!$username || (!$managed && (!$permissions || !nethvoiceLocalAccountAllowed($permissions, $path) || freepbxAccountManaged($dbh, $username)))) {
            return $this->jsonResponse(['error' => 'Forbidden: invalid user'], 403);
        }
        $hash = sha1($username . $password_sha1 . $this->secret);
        if (!hash_equals($hash, $given_secret)) {
            return $this->jsonResponse(['error' => 'Forbidden: wrong secret key'], 403);
        }
        if (!$managed) {
            return $handler->handle(
                $request
                    ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $username)
                    ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $permissions)
                    ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, nethvoiceReadOnlySections($user['sections'] ?? ''))
                    ->withAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE, 'session')
                    ->withAttribute('nethvoice_admin', $username)
            );
        }
        $now = time();
        if (nethvoiceAdminKeyExpired($user['nethvoice_key_issued_at'] ?? null, $now, $user['nethvoice_key_used_at'] ?? null)) {
            return $this->jsonResponse(['error' => 'Unauthorized: session expired', 'code' => 'session_expired'], 401);
        }
        // Permissions come from NETHVOICE_ADMIN_USER and the administrators file at every request;
        // empty sections mark a session suspended by the re-read job (account locked in the user domain).
        $sections = (string) ($user['sections'] ?? '');
        $access = $sections === '' ? null : ($this->access)($username);
        if ($access === null) {
            return $this->jsonResponse(['error' => 'Forbidden: invalid user'], 403);
        }
        // Pending follows the live access: a mandatory second factor that was not verified when the key was
        // issued restricts the session to the enrollment, whatever the cached sections say (the requirement
        // can appear by a change of NETHVOICE_ADMIN_USER or of the administrators file).
        $verified = !in_array($user['nethvoice_two_factor_verified_at'] ?? null, [null, ''], true);
        $setup = $sections === NETHVOICE_TWO_FACTOR_SETUP_SECTIONS || ($access['two_factor_required'] && !$verified);
        if ($setup && !nethvoiceTwoFactorSetupAllows($request->getMethod(), $path)) {
            return $this->jsonResponse(NETHVOICE_TWO_FACTOR_SETUP_REQUIRED, 403);
        }
        nethvoiceAdminKeyTouch($dbh, (string) $user['nethvoice_managed'], (string) $user['nethvoice_key_issued_at'], $user['nethvoice_key_used_at'] ?? null, $now);

        return $handler->handle(
            $request
                ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, $username)
                ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $access['permissions'])
                ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, $access['read_only'])
                ->withAttribute(NETHVOICE_ADMINISTRATOR_ATTRIBUTE, $access['administrator'])
                ->withAttribute(NETHVOICE_TWO_FACTOR_REQUIRED_ATTRIBUTE, $access['two_factor_required'])
                ->withAttribute(NETHVOICE_TWO_FACTOR_SETUP_ATTRIBUTE, $setup)
                ->withAttribute(NETHVOICE_FREEPBX_ATTRIBUTE, ($access['freepbx'] ?? false) === true)
                ->withAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE, 'domain_admin')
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
