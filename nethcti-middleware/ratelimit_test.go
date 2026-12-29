/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package main

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/store"
)

// rateLimitedRouter builds the real router with small limits; the suite
// server started by TestMain runs with the limiters disabled
func rateLimitedRouter(t *testing.T, ipBurst, userBurst, wsBurst int) *gin.Engine {
	t.Helper()
	saveRouterConfig(t)

	// one token per minute: no refill while the test runs
	configuration.Config.GlobalRateLimitAverage = 1
	configuration.Config.GlobalRateLimitBurst = ipBurst
	configuration.Config.UserRateLimitAverage = 1
	configuration.Config.UserRateLimitBurst = userBurst
	configuration.Config.WsRateLimitAverage = 1
	configuration.Config.WsRateLimitBurst = wsBurst
	return createRouter()
}

func rlRequest(method, path, ip, token string) *http.Request {
	var body *bytes.Reader
	if method == "POST" {
		body = bytes.NewReader([]byte(`{"username":"nobody","password":"wrong"}`))
	} else {
		body = bytes.NewReader(nil)
	}
	req, _ := http.NewRequest(method, path, body)
	req.RemoteAddr = ip + ":40000"
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req
}

func rlServe(r *gin.Engine, req *http.Request) int {
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w.Code
}

// rlLogin stores a session with a valid token for username
func rlLogin(t *testing.T, username string) string {
	t.Helper()
	token, err := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
		"id":  username,
		"exp": time.Now().Add(time.Hour).Unix(),
		"iat": time.Now().Unix(),
	}).SignedString([]byte(configuration.Config.Secret_jwt))
	require.NoError(t, err)
	store.ModifySessions(func(s map[string]*models.UserSession) {
		s[username] = &models.UserSession{Username: username, NethCTIToken: username + ":v1token", JWTTokens: []string{token}}
	})
	return token
}

func TestRouterRateLimitsPublicRoutesPerIP(t *testing.T) {
	resetTestState()
	r := rateLimitedRouter(t, 3, 100, 100)

	// /login, /password/change and the super admin routes share the per-IP bucket
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("POST", "/login", "198.51.100.1", "")))
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("POST", "/password/change", "198.51.100.1", "")))
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/admin/2fa/someone", "198.51.100.1", "")))
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, rlRequest("POST", "/login", "198.51.100.1", "")))
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, rlRequest("POST", "/api/sso-login", "198.51.100.1", "")))
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/admin/2fa/someone", "198.51.100.1", "")))

	// FreePBX API calls with User/Secretkey headers too
	req := rlRequest("GET", "/astproxy/extensions", "198.51.100.1", "")
	req.Header.Set("User", "admin")
	req.Header.Set("Secretkey", "x")
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, req))

	// another address is not affected
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("POST", "/login", "198.51.100.2", "")))

	// the websocket upgrade has a bucket of its own
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/ws/", "198.51.100.1", "")))
}

func TestRouterRateLimitsAuthenticatedRoutesPerUser(t *testing.T) {
	resetTestState()
	r := rateLimitedRouter(t, 2, 4, 2)

	// 20 users behind one address, on named and proxied (NoRoute) routes
	tokens := map[string]string{}
	for i := 0; i < 20; i++ {
		user := fmt.Sprintf("rluser%d", i)
		tokens[user] = rlLogin(t, user)
		for _, path := range []string{"/tokens/persistent/nethlink", "/user/me"} {
			require.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", path, "203.0.113.5", tokens[user])), "%s %s", user, path)
		}
	}

	// rluser0 spends the rest of the burst and is throttled on both kinds of route
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", tokens["rluser0"])))
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", tokens["rluser0"])))
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", tokens["rluser0"])))
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/tokens/persistent/nethlink", "203.0.113.5", tokens["rluser0"])))
	// the others are not
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", tokens["rluser1"])))

	// failed authentications drain the per-IP bucket, on named and proxied
	// routes, and keep their 401 answer when it is empty
	assert.Equal(t, http.StatusUnauthorized, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", "garbage")))
	assert.Equal(t, http.StatusUnauthorized, rlServe(r, rlRequest("GET", "/tokens/persistent/nethlink", "203.0.113.5", "")))
	assert.Equal(t, http.StatusUnauthorized, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", "garbage")))
	assert.Equal(t, http.StatusUnauthorized, rlServe(r, rlRequest("GET", "/history/calls", "203.0.113.5", "")))
	// the logins from that address are throttled
	assert.Equal(t, http.StatusTooManyRequests, rlServe(r, rlRequest("POST", "/login", "203.0.113.5", "")))
	// without affecting the authenticated users of that address
	assert.NotEqual(t, http.StatusTooManyRequests, rlServe(r, rlRequest("GET", "/user/me", "203.0.113.5", tokens["rluser2"])))
}
