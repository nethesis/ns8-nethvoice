<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Routing\RouteContext;

require_once __DIR__ . '/AuthMiddleware.php';

const NETHVOICE_AUDIT_PREFIX = 'nethvoice-audit: ';
const NETHVOICE_AUDIT_CONTEXT_ATTRIBUTE = 'nethvoice_audit_context';
const NETHVOICE_AUDIT_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
const NETHVOICE_AUDIT_LOGINS = ['/freepbx/rest/testauth' => 'session', '/freepbx/rest/signin' => 'domain_admin'];
const NETHVOICE_AUDIT_LOGOUT = '/freepbx/rest/logout';
const NETHVOICE_AUDIT_LOGOUT_V2 = '/freepbx/rest/v2/sessions/current';
const NETHVOICE_AUDIT_MAX_TEXT = 256;
const NETHVOICE_AUDIT_SKIPPED_ROUTES = [
    '/cti/customer_card/preview',
    '/cti/customer_card/template/preview',
    '/cti/dbconn/test',
    '/cti/sources/test',
    '/cti/streaming/reachability',
    '/phonebook/test',
    '/provisioning/connectivitycheck',
    '/adminphone/session',
    '/v2/admin-phone/sessions',
    '/v2/customer-cards/preview',
    '/v2/customer-card-templates/preview',
    '/v2/db-connections/test',
    '/v2/video-sources/test',
    '/v2/video-sources/reachability',
    '/v2/phonebook-sources/test',
];

class AuditLogContext
{
    public ?ServerRequestInterface $request = null;
}

class AuditLogCapture implements MiddlewareInterface
{
    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        $context = $request->getAttribute(NETHVOICE_AUDIT_CONTEXT_ATTRIBUTE);
        if ($context instanceof AuditLogContext) {
            $context->request = $request;
        }

        return $handler->handle($request);
    }
}

class AuditLogMiddleware implements MiddlewareInterface
{
    private $writer;
    private string $moduleId;

    public function __construct(?callable $writer = null, ?string $moduleId = null)
    {
        $this->writer = $writer ?? fn(string $line) => file_put_contents('php://stdout', $line . "\n");
        $this->moduleId = $moduleId ?? (string) ($_ENV['MODULE_ID'] ?? getenv('MODULE_ID') ?: '');
    }

    public function capture(): MiddlewareInterface
    {
        return new AuditLogCapture();
    }

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        $context = new AuditLogContext();
        $request = $request->withAttribute(NETHVOICE_AUDIT_CONTEXT_ATTRIBUTE, $context);
        try {
            $response = $handler->handle($request);
        } catch (Throwable $exception) {
            $this->record($request, $context, $this->exceptionStatus($exception), null);
            throw $exception;
        }
        $this->record($request, $context, $response->getStatusCode(), $response);

        return $response;
    }

    private function record(ServerRequestInterface $request, AuditLogContext $context, int $status, ?ResponseInterface $response): void
    {
        try {
            $line = $this->line($request, $context->request ?? $request, $status, $response);
            if ($line !== null) {
                ($this->writer)($line);
            }
        } catch (Throwable) {
        }
    }

    private function line(ServerRequestInterface $request, ServerRequestInterface $seen, int $status, ?ResponseInterface $response): ?string
    {
        $method = strtoupper($request->getMethod());
        $path = $request->getUri()->getPath();
        $login = NETHVOICE_AUDIT_LOGINS[$path] ?? null;
        if ($login !== null && $method === 'POST') {
            $entry = ['event' => 'login', 'result' => $status === 200 ? 'success' : 'failure'];
            if ($status !== 200) {
                $entry['reason'] = $this->reason($response);
            }
            $entry['user'] = $this->attemptedUser($seen);
            $entry['auth'] = $login;
        } elseif (($path === NETHVOICE_AUDIT_LOGOUT && $method === 'GET') || ($path === NETHVOICE_AUDIT_LOGOUT_V2 && $method === 'DELETE')) {
            $entry = ['event' => 'logout'] + $this->identity($seen);
        } elseif (in_array($method, NETHVOICE_AUDIT_METHODS, true)) {
            $pattern = $seen->getAttribute(RouteContext::ROUTE)?->getPattern();
            if (in_array($pattern, NETHVOICE_AUDIT_SKIPPED_ROUTES, true)) {
                return null;
            }
            $entry = ['event' => 'request'] + $this->identity($seen);
        } else {
            return null;
        }
        $route = $seen->getAttribute(RouteContext::ROUTE);
        $entry += [
            'method' => $method,
            'route' => $route !== null ? $this->text($route->getPattern()) : null,
            'path' => $this->text($path),
            'status' => $status,
            'ip' => $this->text(apiKeysClientAddress($request)),
            'module' => $this->moduleId !== '' ? $this->moduleId : null,
        ];

        return NETHVOICE_AUDIT_PREFIX . json_encode($entry, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR);
    }

    private function identity(ServerRequestInterface $request): array
    {
        $identity = [
            'user' => $this->text($request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE)),
            'auth' => $this->text($request->getAttribute(NETHVOICE_AUTH_KIND_ATTRIBUTE)),
        ];
        $key = $request->getAttribute(NETHVOICE_API_KEY_ATTRIBUTE);
        if (is_array($key) && isset($key['id'])) {
            $identity['api_key_id'] = $this->text((string) $key['id']);
        }

        return $identity;
    }

    private function attemptedUser(ServerRequestInterface $request): ?string
    {
        try {
            $body = nethvoiceRequestBody($request);
        } catch (Throwable) {
            return null;
        }

        $username = is_array($body) ? ($body['username'] ?? null) : null;
        return is_string($username) && preg_match('/^[A-Za-z0-9._@-]{1,64}$/D', $username) === 1 ? $username : null;
    }

    private function reason(?ResponseInterface $response): ?string
    {
        if ($response === null) {
            return null;
        }
        $body = $response->getBody();
        $size = $body->getSize();
        if (!$body->isSeekable() || $size === null || $size > 1024) {
            return null;
        }
        $position = $body->tell();
        $body->rewind();
        $data = json_decode($body->getContents(), true);
        $body->seek($position);
        $code = is_array($data) ? ($data['code'] ?? null) : null;

        return is_string($code) && preg_match('/^[a-z0-9_]{1,64}$/D', $code) === 1 ? $code : null;
    }

    private function text($value): ?string
    {
        if (!is_string($value) || $value === '') {
            return null;
        }

        return substr($value, 0, NETHVOICE_AUDIT_MAX_TEXT);
    }

    private function exceptionStatus(Throwable $exception): int
    {
        if (method_exists($exception, 'getStatusCode')) {
            return (int) $exception->getStatusCode();
        }
        $code = $exception->getCode();

        return is_int($code) && $code >= 400 && $code < 600 ? $code : 500;
    }
}
