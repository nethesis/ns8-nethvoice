/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package middleware

import (
	"fmt"
	"net"
	"strings"

	"github.com/gin-gonic/gin"
)

// TrustProxyPeers lets c.ClientIP() find the client behind a proxy that the
// trusted proxy in front of the middleware trusts in turn.
//
// The NethServer Traefik drops the X-Forwarded-For received from the peers
// it does not trust and appends the peer address: the header reaches the
// middleware with one address for a direct client, and with more only when
// the peer is one of the proxies configured in Traefik (set-trusted-proxies).
// That peer is then a proxy as well: its address, the last one, is removed
// so that Gin, which takes the right-most address that is not a trusted
// proxy, returns the address the peer forwarded instead of the peer itself.
//
// It must be used only behind a proxy that behaves like that: a proxy that
// keeps the header of any client would let the clients choose their address.
func TrustProxyPeers(trustedProxies []string) (gin.HandlerFunc, error) {
	nets, err := parseNets(trustedProxies)
	if err != nil {
		return nil, err
	}
	return func(c *gin.Context) {
		host, _, err := net.SplitHostPort(strings.TrimSpace(c.Request.RemoteAddr))
		if err != nil {
			return
		}
		remote := net.ParseIP(host)
		if remote == nil || !containsIP(nets, remote) {
			return
		}
		// Gin reads only the first header line, as Traefik sends it
		xff := c.Request.Header.Get("X-Forwarded-For")
		if i := strings.LastIndexByte(xff, ','); i >= 0 {
			c.Request.Header.Set("X-Forwarded-For", strings.TrimSpace(xff[:i]))
		}
	}, nil
}

// parseNets parses IP addresses and CIDRs as Gin does for the trusted proxies
func parseNets(values []string) ([]*net.IPNet, error) {
	nets := make([]*net.IPNet, 0, len(values))
	for _, v := range values {
		if !strings.Contains(v, "/") {
			ip := net.ParseIP(v)
			if ip == nil {
				return nil, fmt.Errorf("invalid IP address %q", v)
			}
			bits := 32
			if ip.To4() == nil {
				bits = 128
			} else {
				ip = ip.To4()
			}
			nets = append(nets, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
			continue
		}
		_, ipNet, err := net.ParseCIDR(v)
		if err != nil {
			return nil, fmt.Errorf("invalid CIDR %q", v)
		}
		nets = append(nets, ipNet)
	}
	return nets, nil
}

func containsIP(nets []*net.IPNet, ip net.IP) bool {
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}
