/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package main

import (
	"bytes"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gin-contrib/cors"
	"github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
)

// saveRouterConfig restores, at the end of the test, the settings that the
// router tests change. Only these fields are written back: the rest of the
// configuration is read by background goroutines of the suite server (e.g.
// the phonebook sync), and rewriting the whole of it races with them.
func saveRouterConfig(t *testing.T) {
	t.Helper()
	c := &configuration.Config
	trusted, peers, origins := c.TrustedProxies, c.TrustProxyPeers, c.CorsAllowedOrigins
	ga, gb := c.GlobalRateLimitAverage, c.GlobalRateLimitBurst
	ua, ub := c.UserRateLimitAverage, c.UserRateLimitBurst
	wa, wb := c.WsRateLimitAverage, c.WsRateLimitBurst
	t.Cleanup(func() {
		c.TrustedProxies, c.TrustProxyPeers, c.CorsAllowedOrigins = trusted, peers, origins
		c.GlobalRateLimitAverage, c.GlobalRateLimitBurst = ga, gb
		c.UserRateLimitAverage, c.UserRateLimitBurst = ua, ub
		c.WsRateLimitAverage, c.WsRateLimitBurst = wa, wb
	})
}

// routerInMode builds the real router in a Gin mode, with the given proxy and
// CORS settings, plus a route that returns the client IP Gin finds
func routerInMode(t *testing.T, mode string, trusted []string, trustPeers bool, origins []string) *gin.Engine {
	t.Helper()
	saveRouterConfig(t)
	savedMode := gin.Mode()
	savedWriter := gin.DefaultWriter
	t.Cleanup(func() {
		gin.SetMode(savedMode)
		gin.DefaultWriter = savedWriter
	})

	configuration.Config.TrustedProxies = trusted
	configuration.Config.TrustProxyPeers = trustPeers
	configuration.Config.CorsAllowedOrigins = origins
	configuration.Config.GlobalRateLimitAverage = 0
	configuration.Config.UserRateLimitAverage = 0
	configuration.Config.WsRateLimitAverage = 0
	gin.SetMode(mode)
	router := createRouter()
	router.GET("/test/client-ip", func(c *gin.Context) { c.String(http.StatusOK, c.ClientIP()) })
	return router
}

// legacyDebugCorsRouter is the CORS setup the middleware had in Gin debug mode
// before the CORS setting existed: the reference for the headers
func legacyDebugCorsRouter() *gin.Engine {
	router := gin.New()
	router.Use(gzip.Gzip(gzip.DefaultCompression))
	corsConf := cors.DefaultConfig()
	corsConf.AllowHeaders = []string{"Authorization", "Content-Type", "Accept"}
	corsConf.AllowAllOrigins = true
	router.Use(cors.New(corsConf))
	router.NoRoute(func(c *gin.Context) { c.JSON(http.StatusUnauthorized, gin.H{"code": 401}) })
	return router
}

var corsHeaderNames = []string{
	"Access-Control-Allow-Origin",
	"Access-Control-Allow-Methods",
	"Access-Control-Allow-Headers",
	"Access-Control-Allow-Credentials",
	"Access-Control-Expose-Headers",
	"Access-Control-Max-Age",
	"Vary",
}

type corsResult struct {
	Status  int
	Headers map[string][]string
}

func corsRequest(router *gin.Engine, method, origin string, preflight bool) corsResult {
	req, _ := http.NewRequest(method, "/user/me", nil)
	req.RemoteAddr = "127.0.0.1:40000"
	req.Header.Set("X-Forwarded-For", "198.51.100.10")
	req.Header.Set("Accept-Encoding", "gzip")
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if preflight {
		req.Header.Set("Access-Control-Request-Method", "POST")
		req.Header.Set("Access-Control-Request-Headers", "authorization,content-type")
	}
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	headers := map[string][]string{}
	for _, name := range corsHeaderNames {
		if v := w.Header().Values(name); len(v) > 0 {
			headers[name] = v
		}
	}
	return corsResult{Status: w.Code, Headers: headers}
}

// The CORS headers are the ones of the old debug mode, in both Gin modes:
// preflight, actual request from a foreign origin (Phone Island in a third
// party page), file:// pages (NethLink, Origin: null) and same-origin requests
func TestCorsHeadersAreTheSameInBothModes(t *testing.T) {
	legacy := legacyDebugCorsRouter()
	cases := []struct {
		name      string
		method    string
		origin    string
		preflight bool
	}{
		{"preflight from a foreign origin", http.MethodOptions, "https://nethesis.github.io", true},
		{"preflight from a local dev server", http.MethodOptions, "http://localhost:6006", true},
		{"preflight from a file:// page", http.MethodOptions, "null", true},
		{"request from a foreign origin", http.MethodGet, "https://nethesis.github.io", false},
		{"request from a file:// page", http.MethodGet, "null", false},
		{"request without origin", http.MethodGet, "", false},
	}
	for _, mode := range []string{gin.DebugMode, gin.ReleaseMode} {
		router := routerInMode(t, mode, []string{"127.0.0.1"}, true, []string{"*"})
		for _, tc := range cases {
			expected := corsRequest(legacy, tc.method, tc.origin, tc.preflight)
			got := corsRequest(router, tc.method, tc.origin, tc.preflight)
			assert.Equal(t, expected, got, "%s mode: %s", mode, tc.name)
		}
	}

	// the reference itself, as captured on the test instance in debug mode
	// before Traefik adds its own headers
	preflight := corsRequest(legacy, http.MethodOptions, "https://nethesis.github.io", true)
	assert.Equal(t, http.StatusNoContent, preflight.Status)
	assert.Equal(t, []string{"*"}, preflight.Headers["Access-Control-Allow-Origin"])
	assert.Equal(t, []string{"GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS"}, preflight.Headers["Access-Control-Allow-Methods"])
	assert.Equal(t, []string{"Authorization,Content-Type,Accept"}, preflight.Headers["Access-Control-Allow-Headers"])
	assert.Equal(t, []string{"43200"}, preflight.Headers["Access-Control-Max-Age"])
	assert.Empty(t, preflight.Headers["Access-Control-Allow-Credentials"])
}

func TestCorsCanBeRestrictedOrDisabled(t *testing.T) {
	for _, mode := range []string{gin.DebugMode, gin.ReleaseMode} {
		router := routerInMode(t, mode, []string{"127.0.0.1"}, true, []string{"https://crm.example.com", "bad origin"})
		allowed := corsRequest(router, http.MethodOptions, "https://crm.example.com", true)
		assert.Equal(t, http.StatusNoContent, allowed.Status, mode)
		assert.Equal(t, []string{"https://crm.example.com"}, allowed.Headers["Access-Control-Allow-Origin"], mode)
		refused := corsRequest(router, http.MethodOptions, "https://evil.example.net", true)
		assert.Equal(t, http.StatusForbidden, refused.Status, mode)
		assert.Empty(t, refused.Headers["Access-Control-Allow-Origin"], mode)

		router = routerInMode(t, mode, []string{"127.0.0.1"}, true, []string{})
		disabled := corsRequest(router, http.MethodOptions, "https://nethesis.github.io", true)
		assert.Equal(t, http.StatusUnauthorized, disabled.Status, mode)
		assert.Empty(t, disabled.Headers["Access-Control-Allow-Origin"], mode)
	}
}

func clientIP(router *gin.Engine, remote string, xff string) string {
	req, _ := http.NewRequest(http.MethodGet, "/test/client-ip", nil)
	req.RemoteAddr = remote
	if xff != "" {
		req.Header.Set("X-Forwarded-For", xff)
	}
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	return w.Body.String()
}

// The X-Forwarded-For values below are the ones the NethServer Traefik sends
// (checked with Traefik v3.7.19): it drops the header of a peer it does not
// trust and appends the peer address, and keeps it for its trusted proxies
func TestClientIPInBothModes(t *testing.T) {
	const traefik = "127.0.0.1:51000"
	for _, mode := range []string{gin.DebugMode, gin.ReleaseMode} {
		router := routerInMode(t, mode, []string{"127.0.0.1"}, true, []string{"*"})

		// direct client: Traefik dropped its forged header and sent its address
		assert.Equal(t, "198.51.100.7", clientIP(router, traefik, "198.51.100.7"), mode)
		assert.Equal(t, "2001:db8::7", clientIP(router, traefik, "2001:db8::7"), mode)
		// local services calling the middleware directly
		assert.Equal(t, "127.0.0.1", clientIP(router, "127.0.0.1:52000", ""), mode)
		// a peer that is not trusted cannot choose its address
		assert.Equal(t, "203.0.113.9", clientIP(router, "203.0.113.9:40000", "127.0.0.1"), mode)
		assert.Equal(t, "203.0.113.9", clientIP(router, "203.0.113.9:40000", "198.51.100.1, 127.0.0.1"), mode)

		// two proxies: client -> reverse proxy 192.0.2.20 (trusted by Traefik)
		// -> Traefik. The client sent a forged header to the reverse proxy,
		// which appended the client address; Traefik appended the proxy one.
		assert.Equal(t, "198.51.100.51", clientIP(router, traefik, "203.0.113.7, 198.51.100.51, 192.0.2.20"), mode)
		assert.Equal(t, "198.51.100.51", clientIP(router, traefik, "198.51.100.51, 192.0.2.20"), mode)
		// the forged part cannot make the client local
		assert.Equal(t, "198.51.100.51", clientIP(router, traefik, "127.0.0.1, 198.51.100.51, 192.0.2.20"), mode)
	}
}

// Without NETHVOICE_MIDDLEWARE_TRUST_PROXY_PEERS (a proxy that does not
// filter the header), the right-most address is used, the proxy in front of
// the trusted one included
func TestClientIPWithoutTrustedPeers(t *testing.T) {
	router := routerInMode(t, gin.ReleaseMode, []string{"127.0.0.1"}, false, []string{"*"})
	assert.Equal(t, "198.51.100.7", clientIP(router, "127.0.0.1:51000", "198.51.100.7"))
	assert.Equal(t, "192.0.2.20", clientIP(router, "127.0.0.1:51000", "203.0.113.7, 198.51.100.51, 192.0.2.20"))
	assert.Equal(t, "203.0.113.9", clientIP(router, "203.0.113.9:40000", "127.0.0.1"))

	// more trusted proxies, as a comma separated list
	router = routerInMode(t, gin.ReleaseMode, []string{"127.0.0.1", "192.0.2.0/24"}, false, []string{"*"})
	assert.Equal(t, "198.51.100.51", clientIP(router, "127.0.0.1:51000", "203.0.113.7, 198.51.100.51, 192.0.2.20"))
}

// An invalid setting must not leave Gin trusting every proxy
func TestInvalidTrustedProxyFallsBackToLocalhost(t *testing.T) {
	for _, mode := range []string{gin.DebugMode, gin.ReleaseMode} {
		router := routerInMode(t, mode, []string{"not-an-ip"}, true, []string{"*"})
		assert.Equal(t, "203.0.113.9", clientIP(router, "203.0.113.9:40000", "127.0.0.1"), mode)
		assert.Equal(t, "198.51.100.7", clientIP(router, "127.0.0.1:51000", "198.51.100.7"), mode)
	}
}

// Behind the reverse proxy, the clients do not share the per-IP bucket of
// the public routes
func TestRateLimitPerClientBehindTwoProxies(t *testing.T) {
	resetTestState()
	saveRouterConfig(t)
	configuration.Config.TrustedProxies = []string{"127.0.0.1"}
	configuration.Config.TrustProxyPeers = true
	r := rateLimitedRouter(t, 1, 100, 100)

	login := func(xff string) int {
		req := rlRequest("POST", "/login", "127.0.0.1", "")
		req.Header.Set("X-Forwarded-For", xff)
		return rlServe(r, req)
	}
	assert.NotEqual(t, http.StatusTooManyRequests, login("198.51.100.1, 192.0.2.20"))
	assert.Equal(t, http.StatusTooManyRequests, login("198.51.100.1, 192.0.2.20"))
	// a forged address does not reset the bucket of the client
	assert.Equal(t, http.StatusTooManyRequests, login("203.0.113.99, 198.51.100.1, 192.0.2.20"))
	// another client behind the same proxy has its own bucket
	assert.NotEqual(t, http.StatusTooManyRequests, login("198.51.100.2, 192.0.2.20"))
}

// Release mode drops the access log only: the service log, rate limit lines
// included, still reaches stderr and the journal
func TestReleaseModeKeepsTheServiceLog(t *testing.T) {
	savedLogger := logs.Logs
	t.Cleanup(func() { logs.Logs = savedLogger })
	var stderr bytes.Buffer
	logs.Init("nethcti-middleware")
	logs.Logs.SetOutput(&stderr)

	savedConfig := configuration.Config
	t.Cleanup(func() { configuration.Config = savedConfig })
	configuration.Config.GlobalRateLimitAverage = 1
	configuration.Config.GlobalRateLimitBurst = 1
	configuration.Config.TrustedProxies = []string{"127.0.0.1"}
	savedMode := gin.Mode()
	savedWriter := gin.DefaultWriter
	t.Cleanup(func() {
		gin.SetMode(savedMode)
		gin.DefaultWriter = savedWriter
	})

	// the access log goes to gin.DefaultWriter (stdout)
	var stdout bytes.Buffer
	gin.DefaultWriter = &stdout
	gin.SetMode(gin.ReleaseMode)
	router := createRouter()
	assert.Equal(t, io.Discard, gin.DefaultWriter, "release mode drops the access log")

	for i := 0; i < 3; i++ {
		req := rlRequest("POST", "/login", "127.0.0.1", "")
		req.Header.Set("X-Forwarded-For", "198.51.100.77")
		rlServe(router, req)
	}
	assert.Contains(t, stderr.String(), "rate limit exceeded for 198.51.100.77")
	assert.NotContains(t, stdout.String(), "[GIN]")

	// the logger writes to stderr, not through Gin
	logs.Init("nethcti-middleware")
	assert.Equal(t, log.Lshortfile, logs.Logs.Flags())
	assert.Equal(t, os.Stderr, logs.Logs.Writer())

	// debug mode keeps the access log, with the client IP
	stdout.Reset()
	gin.DefaultWriter = &stdout
	gin.SetMode(gin.DebugMode)
	router = createRouter()
	req := rlRequest("GET", "/static/x.png", "127.0.0.1", "")
	req.Header.Set("X-Forwarded-For", "198.51.100.78")
	rlServe(router, req)
	require.Contains(t, stdout.String(), "[GIN]")
	assert.True(t, strings.Contains(stdout.String(), "198.51.100.78"), stdout.String())
}
