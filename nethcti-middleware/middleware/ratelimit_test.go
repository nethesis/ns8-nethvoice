/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package middleware

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/time/rate"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/store"
)

// newIPRequest builds a request from remoteIP with an optional bearer token
func newIPRequest(path, remoteIP, token string) *http.Request {
	req, _ := http.NewRequest("GET", path, nil)
	req.RemoteAddr = remoteIP + ":12345"
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req
}

func serve(r *gin.Engine, req *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// rateLimitedAPI mirrors the wiring of main.go: public routes per IP, the
// authenticated ones per user with the failed authentications per IP
func rateLimitedAPI(t *testing.T, ipLimiter, userLimiter *KeyedRateLimiter) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	configuration.Config.Secret_jwt = "test-secret-ratelimit"
	jwtMiddleware = nil
	store.UserSessionInit()

	r := gin.New()
	public := r.Group("", RateLimitByIP(ipLimiter))
	public.GET("/public", func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })

	api := r.Group("")
	api.Use(ThrottleAuthFailuresByIP(ipLimiter), InstanceJWT().MiddlewareFunc(), RateLimitByUser(userLimiter))
	api.GET("/private", func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })

	// same sequence as the NoRoute proxy path of main.go
	r.NoRoute(func(c *gin.Context) {
		ThrottleAuthFailures(c, ipLimiter)
		InstanceJWT().MiddlewareFunc()(c)
		if c.IsAborted() {
			return
		}
		if !AllowByUser(c, userLimiter) {
			return
		}
		c.JSON(200, gin.H{"proxied": true})
	})
	return r
}

// loginTestUser creates a session holding a valid token for username
func loginTestUser(t *testing.T, username string) string {
	t.Helper()
	token, err := generateTestJWTWithClaims(username, nil)
	require.NoError(t, err)
	store.ModifySessions(func(s map[string]*models.UserSession) {
		s[username] = &models.UserSession{Username: username, JWTTokens: []string{token}}
	})
	return token
}

func TestRateLimitByIPPublicRoute(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(RateLimitByIP(newKeyedRateLimiter(rate.Every(time.Minute), 2)))
	r.GET("/test", func(c *gin.Context) { c.JSON(200, gin.H{"message": "ok"}) })

	// Burst of 2 is allowed for the same client IP, whatever the port
	assert.Equal(t, 200, serve(r, newIPRequest("/test", "1.2.3.4", "")).Code)
	assert.Equal(t, 200, serve(r, newIPRequest("/test", "1.2.3.4", "")).Code)

	// Third request from the same IP within the window is rejected, with Retry-After
	w := serve(r, newIPRequest("/test", "1.2.3.4", ""))
	assert.Equal(t, http.StatusTooManyRequests, w.Code)
	retryAfter, err := strconv.Atoi(w.Header().Get("Retry-After"))
	require.NoError(t, err)
	assert.True(t, retryAfter >= 1 && retryAfter <= 60, "Retry-After %d", retryAfter)

	// A different client IP has its own independent bucket
	assert.Equal(t, 200, serve(r, newIPRequest("/test", "5.6.7.8", "")).Code)
}

func TestRateLimitManyUsersBehindOneIP(t *testing.T) {
	ipLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 2)
	userLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 3)
	r := rateLimitedAPI(t, ipLimiter, userLimiter)

	// 50 users from one NAT address, 3 requests each (named and proxied
	// routes): far beyond the per-IP burst, nobody is throttled
	for i := 0; i < 50; i++ {
		token := loginTestUser(t, fmt.Sprintf("user%d", i))
		for _, path := range []string{"/private", "/user/me", "/private"} {
			w := serve(r, newIPRequest(path, "10.0.0.1", token))
			require.Equal(t, 200, w.Code, "user%d %s: %s", i, path, w.Body.String())
		}
	}
	assert.Equal(t, 50, userLimiter.size())
	// authorized requests do not consume the per-IP bucket
	assert.Equal(t, 0, ipLimiter.size())
}

func TestRateLimitOneUserOverLimit(t *testing.T) {
	ipLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 100)
	userLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 3)
	r := rateLimitedAPI(t, ipLimiter, userLimiter)

	alice := loginTestUser(t, "alice")
	bob := loginTestUser(t, "bob")

	// alice's burst is shared by the named and the proxied routes
	assert.Equal(t, 200, serve(r, newIPRequest("/private", "10.0.0.1", alice)).Code)
	assert.Equal(t, 200, serve(r, newIPRequest("/user/me", "10.0.0.1", alice)).Code)
	// and by her clients on other addresses (e.g. the mobile app)
	assert.Equal(t, 200, serve(r, newIPRequest("/private", "192.0.2.7", alice)).Code)

	w := serve(r, newIPRequest("/private", "10.0.0.1", alice))
	assert.Equal(t, http.StatusTooManyRequests, w.Code)
	assert.NotEmpty(t, w.Header().Get("Retry-After"))
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/user/me", "10.0.0.1", alice)).Code)

	// bob, on the same address, is not affected
	assert.Equal(t, 200, serve(r, newIPRequest("/private", "10.0.0.1", bob)).Code)
	assert.Equal(t, 200, serve(r, newIPRequest("/user/me", "10.0.0.1", bob)).Code)
}

func TestRateLimitFailedAuthenticationPerIP(t *testing.T) {
	ipLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 2)
	userLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 100)
	r := rateLimitedAPI(t, ipLimiter, userLimiter)
	alice := loginTestUser(t, "alice")

	// missing and malformed tokens get the usual 401 and drain the IP bucket
	w := serve(r, newIPRequest("/private", "10.0.0.9", ""))
	assert.Equal(t, http.StatusUnauthorized, w.Code)
	assert.Empty(t, w.Header().Get("Retry-After"))
	assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/user/me", "10.0.0.9", "garbage")).Code)

	// once it is empty they still get the 401, with Retry-After, so that the
	// clients with an expired session learn they must log in again
	w = serve(r, newIPRequest("/private", "10.0.0.9", "garbage"))
	assert.Equal(t, http.StatusUnauthorized, w.Code)
	assert.NotEmpty(t, w.Header().Get("Retry-After"))
	assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/user/me", "10.0.0.9", "")).Code)

	// the bucket is the one of the public routes: the logins are throttled
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/public", "10.0.0.9", "")).Code)

	// another address still gets the 401
	assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/private", "10.0.0.10", "")).Code)

	// a valid user behind the throttled address is served
	assert.Equal(t, 200, serve(r, newIPRequest("/private", "10.0.0.9", alice)).Code)
	assert.Equal(t, 200, serve(r, newIPRequest("/user/me", "10.0.0.9", alice)).Code)
}

func TestRateLimitRevokedAndExpiredTokensPerIP(t *testing.T) {
	ipLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 2)
	userLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 100)
	r := rateLimitedAPI(t, ipLimiter, userLimiter)
	loginTestUser(t, "alice")

	// a well signed token that is not in the session (revoked): 403
	revoked, err := generateTestJWTWithClaims("alice", map[string]any{"iat": time.Now().Add(-time.Minute).Unix()})
	require.NoError(t, err)
	assert.Equal(t, http.StatusForbidden, serve(r, newIPRequest("/private", "10.0.0.20", revoked)).Code)

	// an expired token: 401
	expired, err := generateTestJWTWithClaims("alice", map[string]any{"exp": time.Now().Add(-time.Minute).Unix()})
	require.NoError(t, err)
	assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/user/me", "10.0.0.20", expired)).Code)

	// the IP bucket is empty now: the answers do not change
	w := serve(r, newIPRequest("/private", "10.0.0.20", revoked))
	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.NotEmpty(t, w.Header().Get("Retry-After"))
	assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/user/me", "10.0.0.20", expired)).Code)
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/public", "10.0.0.20", "")).Code)

	// the failures did not create nor consume alice's bucket
	assert.Equal(t, 0, userLimiter.size())
}

func TestRateLimitForgedTokenGetsNoUserBucket(t *testing.T) {
	ipLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 3)
	userLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 1)
	r := rateLimitedAPI(t, ipLimiter, userLimiter)

	// alice has spent her bucket
	alice := loginTestUser(t, "alice")
	assert.Equal(t, 200, serve(r, newIPRequest("/private", "10.0.0.30", alice)).Code)
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/private", "10.0.0.30", alice)).Code)

	// tokens signed with another key, naming other users, get no bucket of
	// their own: they are failed authentications counted per IP
	for i := 0; i < 3; i++ {
		forged := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
			"id":  fmt.Sprintf("mallory%d", i),
			"exp": time.Now().Add(time.Hour).Unix(),
			"iat": time.Now().Unix(),
		})
		signed, err := forged.SignedString([]byte("not-the-secret"))
		require.NoError(t, err)
		assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/private", "10.0.0.30", signed)).Code)
	}
	forged := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
		"id": "alice", "exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(),
	})
	signed, err := forged.SignedString([]byte("not-the-secret"))
	require.NoError(t, err)
	assert.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/user/me", "10.0.0.30", signed)).Code)
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/public", "10.0.0.30", "")).Code)

	assert.Equal(t, 1, userLimiter.size(), "only alice has a bucket")
}

func TestRateLimitDisabled(t *testing.T) {
	assert.Nil(t, NewKeyedRateLimiter(0, 100))
	assert.Nil(t, NewKeyedRateLimiter(-1, 100))

	// disabled limiters let everything through
	r := rateLimitedAPI(t, nil, nil)
	alice := loginTestUser(t, "alice")
	for i := 0; i < 300; i++ {
		require.Equal(t, 200, serve(r, newIPRequest("/public", "10.0.0.40", "")).Code)
		require.Equal(t, 200, serve(r, newIPRequest("/private", "10.0.0.40", alice)).Code)
		require.Equal(t, 200, serve(r, newIPRequest("/user/me", "10.0.0.40", alice)).Code)
		require.Equal(t, http.StatusUnauthorized, serve(r, newIPRequest("/private", "10.0.0.40", "garbage")).Code)
	}

	// only the per-user limiter disabled
	userOnly := rateLimitedAPI(t, newKeyedRateLimiter(rate.Every(time.Minute), 1), nil)
	alice = loginTestUser(t, "alice")
	for i := 0; i < 10; i++ {
		require.Equal(t, 200, serve(userOnly, newIPRequest("/private", "10.0.0.41", alice)).Code)
	}
	assert.Equal(t, 200, serve(userOnly, newIPRequest("/public", "10.0.0.41", "")).Code)
	assert.Equal(t, http.StatusTooManyRequests, serve(userOnly, newIPRequest("/public", "10.0.0.41", "")).Code)
}

func TestRateLimitZeroBurstAllowsOne(t *testing.T) {
	l := newKeyedRateLimiter(rate.Every(time.Minute), 0)
	ok, _ := l.allow("k", time.Now())
	assert.True(t, ok)
}

func TestRateLimiterCleanup(t *testing.T) {
	now := time.Now()

	// fast refill: idle keys are dropped after rateLimiterStaleAfter
	l := newKeyedRateLimiter(25, 100)
	l.allow("1.1.1.1", now)
	l.allow("2.2.2.2", now.Add(2*time.Minute))
	assert.Equal(t, 2, l.size())
	l.cleanup(now.Add(rateLimiterStaleAfter + time.Second))
	assert.Equal(t, 1, l.size())
	l.cleanup(now.Add(2*time.Minute + rateLimiterStaleAfter + time.Second))
	assert.Equal(t, 0, l.size())

	// slow refill: a key is kept until its bucket is full again, so dropping
	// it does not hand out tokens early
	slow := newKeyedRateLimiter(rate.Every(time.Minute), 10) // 10 minutes to refill
	ok, _ := slow.allow("alice", now)
	assert.True(t, ok)
	slow.cleanup(now.Add(rateLimiterStaleAfter + time.Second))
	assert.Equal(t, 1, slow.size())
	slow.cleanup(now.Add(10*time.Minute + time.Second))
	assert.Equal(t, 0, slow.size())
}

func TestRateLimiterRetryAfter(t *testing.T) {
	now := time.Now()
	l := newKeyedRateLimiter(rate.Every(10*time.Second), 1)
	ok, _ := l.allow("k", now)
	assert.True(t, ok)
	ok, wait := l.allow("k", now.Add(4*time.Second))
	assert.False(t, ok)
	assert.InDelta(t, 6*time.Second, wait, float64(50*time.Millisecond))
}

func TestRateLimitSeparateWebsocketBucket(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ipLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 2)
	wsLimiter := newKeyedRateLimiter(rate.Every(time.Minute), 5)
	r := gin.New()
	r.GET("/ws/", RateLimitByIP(wsLimiter), func(c *gin.Context) { c.Status(http.StatusSwitchingProtocols) })
	r.GET("/login", RateLimitByIP(ipLimiter), func(c *gin.Context) { c.Status(200) })

	// the public bucket is empty
	assert.Equal(t, 200, serve(r, newIPRequest("/login", "10.0.0.50", "")).Code)
	assert.Equal(t, 200, serve(r, newIPRequest("/login", "10.0.0.50", "")).Code)
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/login", "10.0.0.50", "")).Code)

	// the websocket upgrades have their own, larger one
	for i := 0; i < 5; i++ {
		require.Equal(t, http.StatusSwitchingProtocols, serve(r, newIPRequest("/ws/", "10.0.0.50", "")).Code)
	}
	assert.Equal(t, http.StatusTooManyRequests, serve(r, newIPRequest("/ws/", "10.0.0.50", "")).Code)
}
