/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package middleware

import (
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/time/rate"

	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/utils"
)

// Rate limiting
//
// Requests are throttled with token buckets kept per key:
//   - public (pre-authentication) routes, per client IP;
//   - authenticated routes, per user, once the token has been validated and
//     authorized: the users of an office behind one NAT address do not share
//     a bucket. A request that fails the authentication is counted against the
//     per-IP bucket of the public routes instead, so that it slows down the
//     logins from that address, and keeps its 401 or 403 answer;
//   - the websocket upgrade, per client IP in a bucket of its own: the token
//     is checked later, in the socket.io login message.

const rateLimiterStaleAfter = 3 * time.Minute
const rateLimiterCleanupInterval = time.Minute

// context key of the per-IP limiter that counts the failed authentications
const authFailureLimiterKey = "ratelimit_auth_failure_limiter"

type rateLimiterVisitor struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

// KeyedRateLimiter keeps one token bucket per key (client IP or username).
// A nil *KeyedRateLimiter is a disabled limiter: it allows every request.
type KeyedRateLimiter struct {
	rps      rate.Limit
	burst    int
	staleTTL time.Duration

	mu       sync.Mutex
	visitors map[string]*rateLimiterVisitor
}

// NewKeyedRateLimiter returns a limiter allowing rps requests per second per
// key on average and burst requests at once, or nil (disabled) when rps is
// not positive. A goroutine removes the buckets of idle keys.
func NewKeyedRateLimiter(rps rate.Limit, burst int) *KeyedRateLimiter {
	l := newKeyedRateLimiter(rps, burst)
	if l != nil {
		go func() {
			for {
				time.Sleep(rateLimiterCleanupInterval)
				l.cleanup(time.Now())
			}
		}()
	}
	return l
}

func newKeyedRateLimiter(rps rate.Limit, burst int) *KeyedRateLimiter {
	if rps <= 0 {
		return nil
	}
	if burst < 1 {
		// a zero burst would refuse every request
		burst = 1
	}
	// Forget a key only once its bucket is full again: recreating it earlier
	// would hand out tokens the key has not earned yet
	staleTTL := rateLimiterStaleAfter
	if refill := time.Duration(float64(burst) / float64(rps) * float64(time.Second)); refill > staleTTL {
		staleTTL = refill
	}
	return &KeyedRateLimiter{
		rps:      rps,
		burst:    burst,
		staleTTL: staleTTL,
		visitors: make(map[string]*rateLimiterVisitor),
	}
}

// allow takes a token from the bucket of key. When the bucket is empty it
// returns false and the time until the next token.
func (l *KeyedRateLimiter) allow(key string, now time.Time) (bool, time.Duration) {
	if l == nil {
		return true, 0
	}

	l.mu.Lock()
	v, exists := l.visitors[key]
	if !exists {
		v = &rateLimiterVisitor{limiter: rate.NewLimiter(l.rps, l.burst)}
		l.visitors[key] = v
	}
	v.lastSeen = now
	limiter := v.limiter
	l.mu.Unlock()

	if limiter.AllowN(now, 1) {
		return true, 0
	}
	missing := 1 - limiter.TokensAt(now)
	return false, time.Duration(missing / float64(l.rps) * float64(time.Second))
}

// cleanup removes the buckets of the keys idle for longer than staleTTL
func (l *KeyedRateLimiter) cleanup(now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key, v := range l.visitors {
		if now.Sub(v.lastSeen) > l.staleTTL {
			delete(l.visitors, key)
		}
	}
}

// size returns the number of tracked keys
func (l *KeyedRateLimiter) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.visitors)
}

// setRetryAfter logs the exceeded rate limit and sets the Retry-After header
func setRetryAfter(c *gin.Context, who string, retryAfter time.Duration) {
	logs.Log("[INFO][AUTH] rate limit exceeded for " + who + " on " + utils.RouteLabel(c.FullPath(), c.Request.URL.Path))
	seconds := int(math.Ceil(retryAfter.Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	c.Header("Retry-After", strconv.Itoa(seconds))
}

// tooManyRequests aborts the request with HTTP 429 and a Retry-After header
func tooManyRequests(c *gin.Context, who string, retryAfter time.Duration) {
	setRetryAfter(c, who, retryAfter)
	c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{"code": http.StatusTooManyRequests, "message": "too many requests", "data": nil})
}

// AllowByIP counts the request against the bucket of the client IP. When the
// bucket is empty it answers HTTP 429 and returns false.
func AllowByIP(c *gin.Context, l *KeyedRateLimiter) bool {
	ip := c.ClientIP()
	ok, retryAfter := l.allow(ip, time.Now())
	if !ok {
		tooManyRequests(c, ip, retryAfter)
	}
	return ok
}

// AllowByUser counts the request against the bucket of the authenticated
// user, i.e. the identity set by the JWT middleware after it validated and
// authorized the token: it must run after it. A request without identity is
// refused, it cannot reach this point on an authenticated route.
func AllowByUser(c *gin.Context, l *KeyedRateLimiter) bool {
	if l == nil {
		return true
	}
	username, _ := c.Get(identityKey)
	user, ok := username.(string)
	if !ok || user == "" {
		logs.Log("[ERROR][AUTH] rate limit by user without an authenticated identity on " + utils.RouteLabel(c.FullPath(), c.Request.URL.Path))
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"code": http.StatusUnauthorized, "message": "unauthorized", "data": nil})
		return false
	}
	allowed, retryAfter := l.allow(user, time.Now())
	if !allowed {
		tooManyRequests(c, "user "+user+" ("+c.ClientIP()+")", retryAfter)
	}
	return allowed
}

// ThrottleAuthFailures makes the JWT middleware count a failed authentication
// (missing, invalid, expired or revoked token, OTP not verified) against the
// per-IP bucket l, the one of the public routes. A valid token does not
// consume it. The failure keeps its 401/403 answer also when the bucket is
// empty, with a Retry-After header: the client must learn that its session
// has ended, while the logins from the address are still slowed down by the
// bucket. Call it before the JWT middleware.
func ThrottleAuthFailures(c *gin.Context, l *KeyedRateLimiter) {
	if l != nil {
		c.Set(authFailureLimiterKey, l)
	}
}

// countAuthFailure is called by the JWT Unauthorized handler: it takes a
// token from the bucket set by ThrottleAuthFailures and, when the bucket is
// empty, sets the Retry-After header of the answer
func countAuthFailure(c *gin.Context) {
	v, exists := c.Get(authFailureLimiterKey)
	if !exists {
		return
	}
	l, _ := v.(*KeyedRateLimiter)
	if l == nil {
		return
	}
	ip := c.ClientIP()
	if ok, retryAfter := l.allow(ip, time.Now()); !ok {
		setRetryAfter(c, ip, retryAfter)
	}
}

// RateLimitByIP throttles the requests of a route per client IP
func RateLimitByIP(l *KeyedRateLimiter) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !AllowByIP(c, l) {
			return
		}
		c.Next()
	}
}

// RateLimitByUser throttles the requests of an authenticated route per user:
// it must follow the JWT middleware
func RateLimitByUser(l *KeyedRateLimiter) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !AllowByUser(c, l) {
			return
		}
		c.Next()
	}
}

// ThrottleAuthFailuresByIP is the middleware form of ThrottleAuthFailures: it
// must precede the JWT middleware
func ThrottleAuthFailuresByIP(l *KeyedRateLimiter) gin.HandlerFunc {
	return func(c *gin.Context) {
		ThrottleAuthFailures(c, l)
		c.Next()
	}
}
