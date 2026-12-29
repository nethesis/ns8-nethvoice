/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestTrustProxyPeers(t *testing.T) {
	gin.SetMode(gin.TestMode)
	peers, err := TrustProxyPeers([]string{"127.0.0.1", "::1", "10.0.0.0/8"})
	require.NoError(t, err)

	router := gin.New()
	require.NoError(t, router.SetTrustedProxies([]string{"127.0.0.1", "::1", "10.0.0.0/8"}))
	router.Use(peers)
	router.GET("/", func(c *gin.Context) {
		c.String(http.StatusOK, c.ClientIP()+"|"+c.GetHeader("X-Forwarded-For"))
	})

	cases := []struct {
		remote, xff, expected string
	}{
		// one address: a direct client of the trusted proxy
		{"127.0.0.1:1", "198.51.100.7", "198.51.100.7|198.51.100.7"},
		{"[::1]:1", "2001:db8::7", "2001:db8::7|2001:db8::7"},
		// the peer of the trusted proxy is a proxy: skipped
		{"127.0.0.1:1", "198.51.100.51, 192.0.2.20", "198.51.100.51|198.51.100.51"},
		{"127.0.0.1:1", "203.0.113.7, 198.51.100.51,192.0.2.20", "198.51.100.51|203.0.113.7, 198.51.100.51"},
		{"10.1.2.3:1", "198.51.100.51, 192.0.2.20", "198.51.100.51|198.51.100.51"},
		// no header: the address of the connection
		{"127.0.0.1:1", "", "127.0.0.1|"},
		// a client that is not a trusted proxy: the header is not touched
		{"203.0.113.9:1", "198.51.100.1, 127.0.0.1", "203.0.113.9|198.51.100.1, 127.0.0.1"},
	}
	for _, tc := range cases {
		req, _ := http.NewRequest(http.MethodGet, "/", nil)
		req.RemoteAddr = tc.remote
		if tc.xff != "" {
			req.Header.Set("X-Forwarded-For", tc.xff)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		assert.Equal(t, tc.expected, w.Body.String(), "remote %s, X-Forwarded-For %q", tc.remote, tc.xff)
	}
}

func TestTrustProxyPeersRefusesInvalidProxies(t *testing.T) {
	for _, value := range []string{"not-an-ip", "10.0.0.0/33", ""} {
		_, err := TrustProxyPeers([]string{value})
		assert.Error(t, err, value)
	}
}
