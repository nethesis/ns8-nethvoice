<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

require_once __DIR__ . '/../../lib/ApiV2Routes.php';

const NETHVOICE_V2_VALIDATION_MESSAGE = 'validation failed';
const NETHVOICE_V2_LOG_LEVELS = ['DEBUG', 'INFO', 'WARNING', 'ERROR'];
const NETHVOICE_V2_MESSAGES = [
    400 => 'bad request',
    401 => 'unauthorized',
    403 => 'forbidden',
    404 => 'not found',
    405 => 'method not allowed',
    409 => 'conflict',
    413 => 'payload too large',
    423 => 'locked',
    429 => 'too many requests',
    500 => 'internal server error',
    502 => 'bad gateway',
    503 => 'service unavailable',
];
const NETHVOICE_V2_TYPES = [
    400 => 'bad_request',
    401 => 'unauthorized',
    403 => 'forbidden',
    404 => 'not_found',
    405 => 'method_not_allowed',
    409 => 'conflict',
    413 => 'payload_too_large',
    423 => 'locked',
    429 => 'too_many_requests',
    500 => 'internal_error',
    502 => 'bad_gateway',
    503 => 'service_unavailable',
];

class NethvoiceV2Error extends RuntimeException
{
    public function __construct(private int $status, string $message, private ?array $data = null, private array $headers = [])
    {
        parent::__construct($message, $status);
    }

    public function headers(): array
    {
        return $this->headers;
    }

    public function status(): int
    {
        return $this->status;
    }

    public function data(): ?array
    {
        return $this->data;
    }
}

function nethvoiceV2Envelope(int $code, string $message, $data): array
{
    return ['code' => $code, 'message' => $message, 'data' => $data];
}

function nethvoiceV2Json(ResponseInterface $response, int $status, array $envelope): ResponseInterface
{
    $json = json_encode($envelope, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) {
        throw new RuntimeException(json_last_error_msg());
    }
    $response->getBody()->write($json);

    return $response->withHeader('Content-Type', 'application/json;charset=utf-8')->withStatus($status);
}

function nethvoiceV2Ok(ResponseInterface $response, string $message, $data = null, int $status = 200): ResponseInterface
{
    return nethvoiceV2Json($response, $status, nethvoiceV2Envelope($status, $message, $data));
}

function nethvoiceV2Created(ResponseInterface $response, string $message, $data = null): ResponseInterface
{
    return nethvoiceV2Ok($response, $message, $data, 201);
}

function nethvoiceV2Accepted(ResponseInterface $response, string $message, $data = null): ResponseInterface
{
    return nethvoiceV2Ok($response, $message, $data, 202);
}

function nethvoiceV2ErrorData(int $status, ?string $type = null, array $extra = []): array
{
    return ['type' => $type ?? (NETHVOICE_V2_TYPES[$status] ?? 'error')] + $extra;
}

function nethvoiceV2NormalizeError(int $status, ?string $message, ?array $data): array
{
    if ($status === 422) {
        $status = 400;
        $data = ['type' => 'validation_error'] + ($data ?? []);
    }
    $message = $message ?? (NETHVOICE_V2_MESSAGES[$status] ?? 'error');
    $data = $data ?? nethvoiceV2ErrorData($status);
    if (($data['type'] ?? null) !== 'validation_error') {
        return [$status, $message, $data];
    }
    if (!is_array($data['errors'] ?? null) || $data['errors'] === []) {
        unset($data['errors']);
        $data['type'] = 'bad_request';

        return [$status, $message === NETHVOICE_V2_VALIDATION_MESSAGE ? NETHVOICE_V2_MESSAGES[400] : $message, $data];
    }
    $generic = $message === NETHVOICE_V2_VALIDATION_MESSAGE || in_array($message, NETHVOICE_V2_MESSAGES, true);
    if (!$generic) {
        $details = $data['details'] ?? null;
        if ($details === null) {
            $data['details'] = ['message' => $message];
        } elseif (is_array($details) && !array_is_list($details) && !isset($details['message'])) {
            $data['details'] = ['message' => $message] + $details;
        }
    }

    return [$status, NETHVOICE_V2_VALIDATION_MESSAGE, $data];
}

function nethvoiceV2Error(ResponseInterface $response, int $status, ?string $message = null, ?array $data = null): ResponseInterface
{
    [$status, $message, $data] = nethvoiceV2NormalizeError($status, $message, $data);

    return nethvoiceV2Json($response, $status, nethvoiceV2Envelope($status, $message, $data));
}

function nethvoiceV2Fail(int $status, ?string $message = null, ?string $type = null, array $extra = []): never
{
    if ($status === 422) {
        $status = 400;
        $type = $type ?? 'validation_error';
        $message = $message ?? NETHVOICE_V2_VALIDATION_MESSAGE;
    }
    throw new NethvoiceV2Error($status, $message ?? (NETHVOICE_V2_MESSAGES[$status] ?? 'error'), nethvoiceV2ErrorData($status, $type, $extra));
}

function nethvoiceV2TooManyRequests(string $message, int $retryAfter): never
{
    throw new NethvoiceV2Error(429, $message, nethvoiceV2ErrorData(429), ['Retry-After' => (string) max(1, $retryAfter)]);
}

function nethvoiceV2FieldError(string $key, string $message, $value = null): array
{
    $error = ['key' => $key, 'message' => $message];
    if ($value !== null && is_scalar($value)) {
        $error['value'] = (string) $value;
    }

    return $error;
}

function nethvoiceV2Invalid(array $errors, ?array $details = null): never
{
    $data = ['type' => 'validation_error', 'errors' => array_values($errors)];
    if ($details !== null) {
        $data['details'] = $details;
    }
    throw new NethvoiceV2Error(400, NETHVOICE_V2_VALIDATION_MESSAGE, $data);
}

function nethvoiceV2AlreadyExists(string $key, $value = null, ?string $reason = null): never
{
    nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'already_exists', $value)], $reason === null ? null : ['message' => $reason]);
}

function nethvoiceV2NotFound(string $message = 'not found'): never
{
    nethvoiceV2Fail(404, $message);
}

function nethvoiceV2Body(ServerRequestInterface $request, array $allowed = []): array
{
    $body = nethvoiceRequestBody($request);
    if ($body === null) {
        $raw = (string) $request->getBody();
        if (trim($raw) !== '') {
            nethvoiceV2Fail(400, 'invalid request body');
        }
        $body = [];
    }
    if (!is_array($body) || ($body !== [] && array_is_list($body))) {
        nethvoiceV2Fail(400, 'invalid request body');
    }
    if ($allowed) {
        $unknown = array_diff(array_map('strval', array_keys($body)), $allowed);
        if ($unknown) {
            nethvoiceV2Invalid(array_map(fn($key) => nethvoiceV2FieldError($key, 'unknown_field'), array_values($unknown)));
        }
    }

    return $body;
}

function nethvoiceV2Query(ServerRequestInterface $request, array $allowed): array
{
    $query = $request->getQueryParams();
    $unknown = array_diff(array_map('strval', array_keys($query)), $allowed);
    if ($unknown) {
        nethvoiceV2Invalid(array_map(fn($key) => nethvoiceV2FieldError($key, 'unknown_field'), array_values($unknown)));
    }
    foreach ($query as $key => $value) {
        if (!is_string($value)) {
            nethvoiceV2Invalid([nethvoiceV2FieldError((string) $key, 'invalid_format')]);
        }
    }

    return $query;
}

function nethvoiceV2Result(ResponseInterface $response, array $result, string $message, ?callable $data = null, array $fields = []): ResponseInterface
{
    [$status, $payload] = $result;
    if ($status >= 200 && $status < 300) {
        return nethvoiceV2Ok($response, $message, $data === null ? $payload : $data($payload), $status === 204 ? 200 : $status);
    }
    $code = is_array($payload) && is_string($payload['code'] ?? null) ? $payload['code'] : null;
    if ($code !== null && isset($fields[$code])) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($fields[$code], $code)]);
    }
    $text = is_array($payload) && is_string($payload['message'] ?? null) ? $payload['message'] : null;
    if ($status === 400 && $code === 'invalid_request') {
        $code = 'bad_request';
    }
    if ($status === 413) {
        $code = 'payload_too_large';
    }
    nethvoiceV2Fail($status, $text, $code);
}

function nethvoiceV2Log(string $level, string $component, string $message): void
{
    $level = strtoupper($level);
    if (!in_array($level, NETHVOICE_V2_LOG_LEVELS, true)) {
        $level = 'INFO';
    }
    $component = strtoupper(preg_replace('/[^A-Za-z0-9_-]/', '', $component) ?: 'V2');
    $message = preg_replace('/[\x00-\x1F\x7F]+/', ' ', nethvoiceV2Sanitize($message));
    error_log('[' . $level . '][' . $component . '] ' . substr((string) $message, 0, 1024));
}

function nethvoiceV2Sanitize(string $text): string
{
    $keys = '[A-Za-z0-9_-]*(?:password|passwd|pass|pwd|secret|token|apikey|api_key|key)';
    $patterns = [
        '~\b([a-z][a-z0-9+.-]*://)[^\s/?#@]*@~i' => '$1[******]@',
        '~"(' . $keys . ')"\s*:\s*"(?:\\\\.|[^"\\\\])*"~i' => '"$1":"[******]"',
        '~\b(authorization\s*:\s*)?bearer\s+[A-Za-z0-9._+/=-]+~i' => '$1Bearer [******]',
        '~\bnvk_[A-Za-z0-9._-]+~' => 'nvk_[******]',
        '~\b(' . $keys . ')(\s*[=:]\s*)(?!\[\*{6}\])[^\s&,;"\']+~i' => '$1$2[******]',
        '~(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/]*[0-9])(?=[A-Za-z0-9+/]*[A-Za-z])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/_-])~' => '[******]',
    ];

    return (string) preg_replace(array_keys($patterns), array_values($patterns), $text);
}

function nethvoiceV2IsPath(string $path): bool
{
    $path = str_starts_with($path, '/freepbx/rest/') ? substr($path, strlen('/freepbx/rest')) : $path;

    return $path === NETHVOICE_V2_PREFIX || str_starts_with($path, NETHVOICE_V2_PREFIX . '/');
}

function nethvoiceV2StripPrefix(string $pattern): string
{
    return str_starts_with($pattern, NETHVOICE_V2_PREFIX . '/') ? substr($pattern, strlen(NETHVOICE_V2_PREFIX)) : $pattern;
}
