<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

/*
 * The one place that decides who the client of a request is.
 *
 * Apache listens on the host network and Traefik proxies to it on loopback, so REMOTE_ADDR is 127.0.0.1
 * for every request that came from outside. Traefik always sets X-Real-Ip (the client address, replacing
 * any value the client sent) and X-Forwarded-For. Hence:
 * - the client address is X-Real-Ip when the peer is loopback and the header is a valid address,
 *   otherwise the peer address;
 * - a request came through the proxy when it carries X-Real-Ip or X-Forwarded-For (any value, even
 *   empty or invalid): a client can add these headers but cannot remove the ones Traefik adds, so the
 *   presence check can only err towards "not local";
 * - a request is local (made by a process on the node itself) only when the peer is loopback and
 *   neither header is present.
 * A process on the node can still forge X-Real-Ip: the address is good for audit and per-address
 * throttling, never for authorization.
 *
 * No dependencies: it can be required from FreePBX code paths as well as from the REST API.
 */

const NETHVOICE_LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

function nethvoiceIsLoopback(string $address): bool
{
    return in_array(strtolower(trim($address)), NETHVOICE_LOOPBACK_ADDRESSES, true);
}

/**
 * @param string $remote the peer address (REMOTE_ADDR)
 * @param ?string $realIp the X-Real-Ip header, null when absent
 */
function nethvoiceClientAddressOf(string $remote, ?string $realIp): string
{
    $realIp = trim((string) $realIp);
    if (nethvoiceIsLoopback($remote) && filter_var($realIp, FILTER_VALIDATE_IP) !== false) {
        return $realIp;
    }

    return $remote;
}

/**
 * @param ?string $realIp the X-Real-Ip header, null when absent
 * @param ?string $forwardedFor the X-Forwarded-For header, null when absent
 */
function nethvoiceViaProxyOf(?string $realIp, ?string $forwardedFor): bool
{
    return $realIp !== null || $forwardedFor !== null;
}

function nethvoiceIsLocalOf(string $remote, ?string $realIp, ?string $forwardedFor): bool
{
    return nethvoiceIsLoopback($remote) && !nethvoiceViaProxyOf($realIp, $forwardedFor);
}

// The same three decisions from a $_SERVER-like array (PHP pages, FreePBX hooks).
function nethvoiceServerHeaders(array $server): array
{
    return [
        (string) ($server['REMOTE_ADDR'] ?? ''),
        array_key_exists('HTTP_X_REAL_IP', $server) ? (string) $server['HTTP_X_REAL_IP'] : null,
        array_key_exists('HTTP_X_FORWARDED_FOR', $server) ? (string) $server['HTTP_X_FORWARDED_FOR'] : null,
    ];
}

function nethvoiceClientAddress(array $server): string
{
    [$remote, $realIp] = nethvoiceServerHeaders($server);

    return nethvoiceClientAddressOf($remote, $realIp);
}

function nethvoiceViaProxy(array $server): bool
{
    [, $realIp, $forwardedFor] = nethvoiceServerHeaders($server);

    return nethvoiceViaProxyOf($realIp, $forwardedFor);
}

function nethvoiceIsLocalRequest(array $server): bool
{
    return nethvoiceIsLocalOf(...nethvoiceServerHeaders($server));
}

// The same decisions from a PSR-7 request (REST API): headers as the request carries them.
function nethvoiceRequestHeaders(\Psr\Http\Message\ServerRequestInterface $request): array
{
    return [
        (string) ($request->getServerParams()['REMOTE_ADDR'] ?? ''),
        $request->hasHeader('X-Real-Ip') ? $request->getHeaderLine('X-Real-Ip') : null,
        $request->hasHeader('X-Forwarded-For') ? $request->getHeaderLine('X-Forwarded-For') : null,
    ];
}

function nethvoiceRequestClientAddress(\Psr\Http\Message\ServerRequestInterface $request): string
{
    [$remote, $realIp] = nethvoiceRequestHeaders($request);

    return nethvoiceClientAddressOf($remote, $realIp);
}

function nethvoiceRequestViaProxy(\Psr\Http\Message\ServerRequestInterface $request): bool
{
    [, $realIp, $forwardedFor] = nethvoiceRequestHeaders($request);

    return nethvoiceViaProxyOf($realIp, $forwardedFor);
}

function nethvoiceRequestIsLocal(\Psr\Http\Message\ServerRequestInterface $request): bool
{
    return nethvoiceIsLocalOf(...nethvoiceRequestHeaders($request));
}
