<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Exception\HttpException;
use Slim\Routing\RouteContext;

require_once __DIR__ . '/Response.php';

const NETHVOICE_V2_AUTH_ERRORS = [
    'Forbidden: no credentials' => [401, 'credentials required', 'unauthorized'],
    'Forbidden: wrong secret key' => [401, 'invalid credentials', 'unauthorized'],
    'Unauthorized: session expired' => [401, 'session expired', 'session_expired'],
    'Unauthorized: invalid api key' => [401, 'invalid api key', 'unauthorized'],
    'Too many requests' => [429, 'too many requests', 'too_many_requests'],
];

class NethvoiceV2ErrorMiddleware implements MiddlewareInterface
{
    public function __construct(private ResponseFactoryInterface $responseFactory)
    {
    }

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        try {
            return $handler->handle($request);
        } catch (NethvoiceV2Error $error) {
            if ($error->status() >= 500) {
                nethvoiceV2Log('ERROR', $this->component($request), $this->where($request) . ': ' . $error->getMessage());
            }

            $response = $this->responseFactory->createResponse();
            foreach ($error->headers() as $name => $value) {
                $response = $response->withHeader($name, $value);
            }

            return nethvoiceV2Error($response, $error->status(), $error->getMessage(), $error->data());
        } catch (HttpException $exception) {
            return nethvoiceV2Error($this->responseFactory->createResponse(), $exception->getCode() >= 400 && $exception->getCode() < 600 ? $exception->getCode() : 500);
        } catch (Throwable $exception) {
            nethvoiceV2Log('ERROR', $this->component($request), $this->where($request) . ': ' . get_class($exception) . ': ' . $exception->getMessage());

            return nethvoiceV2Error($this->responseFactory->createResponse(), 500);
        }
    }

    private function where(ServerRequestInterface $request): string
    {
        $route = RouteContext::fromRequest($request)->getRoute();

        return strtoupper($request->getMethod()) . ' ' . ($route?->getPattern() ?? $request->getUri()->getPath());
    }

    private function component(ServerRequestInterface $request): string
    {
        $route = RouteContext::fromRequest($request)->getRoute();
        $entry = $route === null ? null : nethvoiceV2RouteFor($request->getMethod(), $route->getPattern());

        return $entry['section'] ?? 'V2';
    }
}

class NethvoiceV2EnvelopeMiddleware implements MiddlewareInterface
{
    public function __construct(private ResponseFactoryInterface $responseFactory)
    {
    }

    public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
    {
        $response = $handler->handle($request);
        if (!nethvoiceV2IsPath($request->getUri()->getPath()) || strtoupper($request->getMethod()) === 'OPTIONS') {
            return $response;
        }
        $status = $response->getStatusCode();
        $body = (string) $response->getBody();
        $decoded = $body === '' ? null : json_decode($body, true);
        if (is_array($decoded) && array_key_exists('code', $decoded) && array_key_exists('message', $decoded) && array_key_exists('data', $decoded)) {
            return $response;
        }
        if ($status < 400) {
            nethvoiceV2Log('ERROR', 'V2', strtoupper($request->getMethod()) . ' ' . $request->getUri()->getPath() . ': the handler answered without an envelope');
            $status = 500;
            $decoded = null;
        }
        $message = null;
        $data = nethvoiceV2ErrorData($status);
        if ($status === 422) {
            $status = 400;
            $data = nethvoiceV2ErrorData($status, 'validation_error');
        }
        if (is_array($decoded)) {
            foreach (['message', 'error'] as $key) {
                if (is_string($decoded[$key] ?? null) && $decoded[$key] !== '') {
                    $message = $decoded[$key];
                    break;
                }
            }
            if (is_string($decoded['field'] ?? null)) {
                $data['errors'] = [nethvoiceV2FieldError($decoded['field'], 'forbidden')];
            }
            if (is_string($decoded['code'] ?? null) && preg_match('/^[a-z0-9_]{1,64}$/D', $decoded['code']) === 1) {
                $data['type'] = $decoded['code'];
            }
        }
        if ($message !== null && isset(NETHVOICE_V2_MESSAGES[$status]) && strcasecmp(rtrim($message, '.'), NETHVOICE_V2_MESSAGES[$status]) === 0) {
            $message = NETHVOICE_V2_MESSAGES[$status];
        }
        if ($message !== null && isset(NETHVOICE_V2_AUTH_ERRORS[$message]) && in_array($status, [401, 403, 429], true)) {
            [$status, $message, $type] = NETHVOICE_V2_AUTH_ERRORS[$message];
            $data = nethvoiceV2ErrorData($status, $type);
        }
        $wrapped = $this->responseFactory->createResponse();
        foreach ($response->getHeaders() as $name => $values) {
            if (!in_array(strtolower($name), ['content-length', 'content-type'], true)) {
                $wrapped = $wrapped->withHeader($name, $values);
            }
        }

        return nethvoiceV2Error($wrapped, $status, $message, $data);
    }
}
