/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package main

import (
	"fmt"
	"io"
	"regexp"
	"strings"

	"github.com/gin-contrib/cors"
	"github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
	"github.com/robfig/cron/v3"
	"golang.org/x/time/rate"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/methods"
	"github.com/nethesis/nethcti-middleware/middleware"
	"github.com/nethesis/nethcti-middleware/mqtt"
	"github.com/nethesis/nethcti-middleware/socket"
	"github.com/nethesis/nethcti-middleware/store"
	"github.com/nethesis/nethcti-middleware/summary"
	"github.com/nethesis/nethcti-middleware/utils"
)

// Context key of the route label printed by the access log
const routeLabelKey = "route_label"

func main() {
	// Init logger first
	logs.Init("nethcti-middleware")

	// Init configuration
	configuration.Init()

	// Init database
	err := db.Init()
	if err != nil {
		logs.Log("[CRITICAL][DB] Failed to initialize database: " + err.Error())
	}
	defer db.Close()

	// Init CDR database
	err = db.InitCDR()
	if err != nil {
		logs.Log("[CRITICAL][CDR-DB] Failed to initialize CDR database: " + err.Error())
	}
	defer db.CloseCDR()

	// Init satellite database: it is optional, GetSatelliteDB logs when unavailable
	db.GetSatelliteDB()
	defer db.CloseSatellite()

	// Init store
	store.UserSessionInit()

	// Init profiles and users
	if err := store.InitProfiles(configuration.Config.ProfilesConfigPath, configuration.Config.UsersConfigPath); err != nil {
		logs.Log("[ERROR][AUTH] Failed to initialize profiles/users: " + err.Error() + "; capability-gated routes will be denied until this is fixed")
	}

	store.InitPersistence(configuration.Config.SecretsDir)
	if err := store.LoadSessions(); err != nil {
		logs.Log("[WARNING][PERSISTENCE] Failed to load sessions: " + err.Error())
	}

	// Init MQTT and setup transcription subscription
	mqttCh := mqtt.Init()
	if mqttCh != nil {
		socket.SetMQTTChannel(mqttCh)
		err := mqtt.InitTranscriptionSubscription()
		if err != nil {
			logs.Log("[WARNING][MQTT] Failed to subscribe to transcription topic: " + err.Error())
		}
	}

	// Register summary notifier to broadcast over WebSocket
	summary.SetSummaryNotifier(func(msg summary.SummaryMessage) {
		socket.BroadcastSummaryMessage(msg)
	})

	// Create router
	router := createRouter()

	// Create cron to run daily
	c := cron.New()
	c.AddFunc("@daily", methods.DeleteExpiredTokens)
	c.Start()

	// Run server
	router.Run(configuration.Config.ListenAddress)
}

// staticPathRe matches the only /static/ paths proxied to V1
var staticPathRe = regexp.MustCompile(`^/static/[A-Za-z0-9_-][A-Za-z0-9._-]*$`)

func createRouter() *gin.Engine {
	// Release mode drops the per-request access log, written by Gin to
	// stdout. The service log (logs.Log) goes to stderr and is not affected.
	if gin.Mode() == gin.ReleaseMode {
		gin.DefaultWriter = io.Discard
	}

	// Init routers
	router := gin.New()
	router.RedirectTrailingSlash = false

	// The client IP, used by the rate limits and the super admin allow list,
	// is read from X-Forwarded-For only for the requests of the trusted
	// proxies, in every Gin mode
	setTrustedProxies(router)

	router.Use(
		gin.LoggerWithFormatter(func(params gin.LogFormatterParams) string {
			proxyFlag := ""
			if _, proxied := params.Keys["proxied"]; proxied {
				proxyFlag = " [proxied]"
			}
			// route label only: path parameters may hold personal data and
			// the query string may carry the token (?jwt=)
			path, _ := params.Keys[routeLabelKey].(string)
			if path == "" && params.Request != nil {
				path = utils.RouteLabel("", params.Request.URL.Path)
			}
			return fmt.Sprintf("[GIN] %v | %3d | %13v | %15s | %-7s %#v%s\n",
				params.TimeStamp.Format("2006/01/02 - 15:04:05"),
				params.StatusCode,
				params.Latency,
				params.ClientIP,
				params.Method,
				path,
				proxyFlag,
			)
		}),
		// the formatter has no FullPath: store the label for it before any
		// handler can abort the request
		func(c *gin.Context) {
			c.Set(routeLabelKey, utils.RouteLabel(c.FullPath(), c.Request.URL.Path))
			c.Next()
		},
		gin.Recovery(),
	)

	// Add default compression
	router.Use(gzip.Gzip(gzip.DefaultCompression))

	// CORS for the integrations (Phone Island in third-party pages, NethLink),
	// in every Gin mode
	if corsHandler := newCorsHandler(configuration.Config.CorsAllowedOrigins); corsHandler != nil {
		router.Use(corsHandler)
	}

	// Rate limits (an average of 0 disables one):
	// - public routes and failed authentications: per client IP
	// - authenticated routes: per user, so the users of an office behind one
	//   NAT address do not share a bucket
	// - websocket upgrade: per client IP, in a larger bucket of its own, since
	//   the token is checked later in the socket.io login message
	ipLimiter := middleware.NewKeyedRateLimiter(
		rate.Limit(configuration.Config.GlobalRateLimitAverage),
		configuration.Config.GlobalRateLimitBurst,
	)
	userLimiter := middleware.NewKeyedRateLimiter(
		rate.Limit(configuration.Config.UserRateLimitAverage),
		configuration.Config.UserRateLimitBurst,
	)
	wsLimiter := middleware.NewKeyedRateLimiter(
		rate.Limit(configuration.Config.WsRateLimitAverage),
		configuration.Config.WsRateLimitBurst,
	)

	// Public endpoints, rate limited per client IP
	public := router.Group("", middleware.RateLimitByIP(ipLimiter))

	// Super admin endpoints (no JWT required) - must not be registered on the api group
	public.POST("/admin/phonebook/import", middleware.RequireSuperAdmin(), methods.AdminImportPhonebookCSV)
	public.POST("/admin/reload/profiles", middleware.RequireSuperAdmin(), methods.AdminReloadProfiles)
	public.GET("/admin/tokens/persistent/:username/:audience", middleware.RequireSuperAdmin(), methods.AdminCheckPersistentToken)
	public.POST("/admin/tokens/persistent/:username/:audience", middleware.RequireSuperAdmin(), methods.AdminCreatePersistentToken)
	public.DELETE("/admin/tokens/persistent/:username/:audience", middleware.RequireSuperAdmin(), methods.AdminRemovePersistentToken)
	public.GET("/admin/2fa/:username", middleware.RequireSuperAdmin(), methods.AdminGet2FAStatus)
	public.DELETE("/admin/2fa/:username", middleware.RequireSuperAdmin(), methods.AdminDisable2FA)

	// Pre-authentication endpoints. BodyLimit caps each request's size, the
	// per-IP rate limiter bounds the request frequency.
	public.POST("/login", middleware.BodyLimit(32<<10), middleware.InstanceJWT().LoginHandler)
	// SSO mint endpoint, on the full /api/sso-login path so a single Traefik
	// set-route can guard it with forwardAuth (injects the verified Remote-User)
	public.POST("/api/sso-login", middleware.BodyLimit(32<<10), middleware.InstanceJWT().LoginHandler)
	// Change an expired password: the current password authenticates the request
	public.POST("/password/change", middleware.BodyLimit(32<<10), methods.ChangePassword)

	// The websocket authenticates in the socket.io login message, after the
	// upgrade: its own per-IP bucket lets a whole office reconnect at once
	router.GET("/ws/", middleware.RateLimitByIP(wsLimiter), socket.WsProxyHandler)

	// Define api group
	api := router.Group("")

	// Authentication required endpoints: a failed authentication counts
	// against the per-IP bucket, an authorized request against the user's one
	api.Use(
		middleware.ThrottleAuthFailuresByIP(ipLimiter),
		middleware.InstanceJWT().MiddlewareFunc(),
		middleware.RateLimitByUser(userLimiter),
	)
	{
		// Transcription
		api.GET("/transcripts/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.GetTranscriptionByUniqueID)

		// Summary
		api.GET("/summary/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.GetSummaryByUniqueID)
		api.HEAD("/summary/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.CheckSummaryByUniqueID)
		api.PUT("/summary/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.UpdateSummaryByUniqueID)
		api.POST("/summary/watch", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.WatchCallSummary)

		// 2FA
		api.POST("/2fa/disable", methods.Disable2FA)
		api.POST("/2fa/verify-otp", middleware.BodyLimit(32<<10), methods.VerifyOTP)
		api.GET("/2fa/status", methods.Get2FAStatus)
		api.POST("/2fa/recovery-codes", methods.Get2FARecoveryCodes)
		api.GET("/2fa/qr-code", methods.QRCode)

		// Password
		api.GET("/password/info", methods.GetPasswordInfo)
		api.POST("/user/password", middleware.BodyLimit(32<<10), methods.ChangeUserPassword)

		// Token
		// @migration-replaces: POST /authentication/phone_island_token_login
		// @migration-note: Replaced by the new persistent token API. The old path is kept as a compatibility shim.
		api.POST("/tokens/persistent/:audience", methods.CreatePersistentToken)
		// @migration-replaces: GET /authentication/phone_island_token_check/:subtype
		// @migration-note: Replaced by the new persistent token API. The old path is kept as a compatibility shim.
		api.GET("/tokens/persistent/:audience", methods.CheckPersistentToken)
		// @migration-replaces: POST /authentication/persistent_token_remove
		// @migration-note: Replaced by the new persistent token API. The old path is kept as a compatibility shim.
		api.DELETE("/tokens/persistent/:audience", methods.RemovePersistentToken)

		// LEGACY COMPATIBILITY (to be removed in a future cleanup):
		// keep old /authentication/* token endpoints for older clients.
		api.POST("/authentication/phone_island_token_login", methods.PhoneIslandTokenLogin)
		api.POST("/authentication/persistent_token_remove", methods.PhoneIslandTokenRemove)
		api.GET("/authentication/phone_island_token_check/:subtype", methods.PhoneIslandTokenCheck)

		// Phonebook
		api.GET("/phonebook/search", middleware.RequireCapabilities("phonebook"), methods.SearchLegacyPhonebook)
		api.GET("/phonebook/search/", middleware.RequireCapabilities("phonebook"), methods.SearchLegacyPhonebook)
		api.GET("/phonebook/search/:term", middleware.RequireCapabilities("phonebook"), methods.SearchLegacyPhonebook)
		api.GET("/phonebook/search/:term/", middleware.RequireCapabilities("phonebook"), methods.SearchLegacyPhonebook)
		api.GET("/phonebook/getall", middleware.RequireCapabilities("phonebook"), methods.ListLegacyPhonebook)
		api.GET("/phonebook/getall/", middleware.RequireCapabilities("phonebook"), methods.ListLegacyPhonebook)
		api.GET("/phonebook/getall/:term", middleware.RequireCapabilities("phonebook"), methods.ListLegacyPhonebook)
		api.GET("/phonebook/getall/:term/", middleware.RequireCapabilities("phonebook"), methods.ListLegacyPhonebook)
		api.GET("/phonebook/contact/:id", middleware.RequireCapabilities("phonebook"), methods.GetCentralizedPhonebookContact)
		api.GET("/phonebook/cticontact/:id", middleware.RequireCapabilities("phonebook"), methods.GetLegacyCTIPhonebookContact)
		api.POST("/phonebook/create", middleware.RequireCapabilities("phonebook"), methods.CreateLegacyCTIPhonebookContact)
		api.POST("/phonebook/delete_cticontact", middleware.RequireCapabilities("phonebook"), methods.DeleteLegacyCTIPhonebookContact)
		api.POST("/phonebook/modify_cticontact", middleware.RequireCapabilities("phonebook"), methods.UpdateLegacyCTIPhonebookContact)
		api.POST("/phonebook/import", middleware.RequireCapabilities("phonebook.ad_phonebook"), methods.ImportPhonebookCSV)

		// History
		api.GET("/history/calls", methods.GetFilteredHistory)
		api.POST("/history/statuses", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.ListSummaryStatus)

		// Voicemail
		api.GET("/voicemail/list/:id", methods.ListVoicemailByID)

		// NethLink heartbeat
		api.POST("/user/nethlink", methods.NethlinkHeartbeat)

		// Logout
		api.POST("/logout", middleware.BodyLimit(1<<10), middleware.InstanceJWT().LogoutHandler)
	}

	// Handle missing endpoint
	router.NoRoute(func(c *gin.Context) {
		path := c.Request.URL.Path

		// Static files are only the temporary audio copies of the downloads:
		// accept only a flat name made of safe characters
		if strings.HasPrefix(path, "/static/") && !staticPathRe.MatchString(path) {
			c.JSON(404, gin.H{"code": 404, "message": "not found"})
			return
		}

		// Check if this is a FreePBX admin transparent API call
		userHeader := c.GetHeader("User")
		secretKeyHeader := c.GetHeader("Secretkey")
		isFreePBXAdmin := userHeader == "admin" && secretKeyHeader != ""
		isSupportUser := methods.IsSupportUser(c)

		// Check if the API is in the FreePBX API list (prefix match with validation)
		isFreePBXAPI := false
		for _, freepbxPath := range configuration.Config.FreePBXAPIs {
			if path == freepbxPath {
				// Exact match
				isFreePBXAPI = true
				break
			} else if strings.HasPrefix(path, freepbxPath+"/") {
				// Prefix match - validate the remainder contains only numeric ID or safe paths
				remainder := path[len(freepbxPath)+1:]
				// Allow only numeric IDs (extensions/trunks) - no path traversal or additional paths
				matched, _ := regexp.MatchString(`^\d+$`, remainder)
				if matched {
					isFreePBXAPI = true
					break
				}
			}
		}

		if isFreePBXAPI && (isSupportUser || isFreePBXAdmin) {
			// FreePBX API calls authenticate with the User/Secretkey headers
			// (checked by the legacy backend): rate limited per client IP
			if !middleware.AllowByIP(c, ipLimiter) {
				return
			}
		}

		if isFreePBXAPI && isSupportUser {
			// Support user on FreePBX API: validate and rewrite to admin credentials
			if methods.SupportAuthThrottled(c.ClientIP(), c.GetHeader("User")) {
				c.JSON(429, gin.H{"code": 429, "message": "too many failed support authentications"})
				return
			}
			if !methods.RewriteSupportToAdmin(c) {
				c.JSON(401, gin.H{"code": 401, "message": "support user authentication failed"})
				return
			}
			c.Request.Header.Set("Authorization-User", "admin")
			methods.ProxyV1Request(c, path)
		} else if isFreePBXAdmin && isFreePBXAPI {
			// Handle FreePBX API call - add authorization_user header and forward directly
			c.Request.Header.Set("Authorization-User", "admin")
			methods.ProxyV1Request(c, path)
		} else {
			// Apply JWT middleware for regular APIs: a failed authentication
			// counts against the per-IP bucket, an authorized request
			// against the user's one
			middleware.ThrottleAuthFailures(c, ipLimiter)
			middleware.InstanceJWT().MiddlewareFunc()(c)
			if c.IsAborted() {
				return
			}
			if !middleware.AllowByUser(c, userLimiter) {
				return
			}
			// Fallback to proxy logic for legacy V1 API
			methods.ProxyV1Request(c, path)
		}
	})

	return router
}

// setTrustedProxies applies the trusted proxies of the configuration, and
// falls back to 127.0.0.1 if they are not valid: Gin would otherwise keep
// trusting every proxy and any client could choose its address
func setTrustedProxies(router *gin.Engine) {
	trusted := configuration.Config.TrustedProxies
	if err := router.SetTrustedProxies(trusted); err != nil {
		logs.Log("[ERROR][ENV] invalid NETHVOICE_MIDDLEWARE_TRUSTED_PROXY: " + err.Error() + "; trusting 127.0.0.1 only")
		trusted = []string{"127.0.0.1"}
		router.SetTrustedProxies(trusted)
	}
	if !configuration.Config.TrustProxyPeers {
		return
	}
	peers, err := middleware.TrustProxyPeers(trusted)
	if err != nil {
		logs.Log("[ERROR][ENV] NETHVOICE_MIDDLEWARE_TRUST_PROXY_PEERS ignored: " + err.Error())
		return
	}
	router.Use(peers)
}

// newCorsHandler returns the CORS handler for the allowed origins: "*" allows
// any origin, without credentials. It returns nil when no origin is allowed.
func newCorsHandler(origins []string) gin.HandlerFunc {
	corsConf := cors.DefaultConfig()
	corsConf.AllowHeaders = []string{"Authorization", "Content-Type", "Accept"}
	if len(origins) == 1 && origins[0] == "*" {
		corsConf.AllowAllOrigins = true
		return cors.New(corsConf)
	}

	// cors.New panics on an invalid origin: skip them one by one
	for _, origin := range origins {
		check := corsConf
		check.AllowOrigins = []string{origin}
		if err := check.Validate(); err != nil || strings.Contains(origin, "*") {
			logs.Log("[ERROR][ENV] NETHVOICE_MIDDLEWARE_CORS_ALLOWED_ORIGINS: invalid origin " + origin + " skipped")
			continue
		}
		corsConf.AllowOrigins = append(corsConf.AllowOrigins, origin)
	}
	if len(corsConf.AllowOrigins) == 0 {
		if len(origins) > 0 {
			logs.Log("[ERROR][ENV] NETHVOICE_MIDDLEWARE_CORS_ALLOWED_ORIGINS: no valid origin, CORS is disabled")
		}
		return nil
	}
	return cors.New(corsConf)
}
