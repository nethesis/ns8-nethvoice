/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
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
	"github.com/nethesis/nethcti-middleware/notifications"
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

	notifications.SetPublisher(socket.BroadcastNotification)
	notifications.SetParticipantCheck(methods.UserTookPartInCall)
	notifications.SetRingGroupCheck(methods.IsRingGroup)
	go notifications.Start(context.Background())

	// Create router
	router := createRouter()

	// Create cron to run daily
	c := cron.New()
	c.AddFunc("@daily", methods.DeleteExpiredTokens)
	c.AddFunc("@daily", func() {
		if err := notifications.DeleteExpired(context.Background()); err != nil {
			logs.Log("[ERROR][NOTIFICATIONS] cannot delete the expired notifications: " + err.Error())
		}
	})
	c.Start()

	// Run server
	router.Run(configuration.Config.ListenAddress)
}

// staticPathRe matches the only /static/ paths proxied to V1
var staticPathRe = regexp.MustCompile(`^/static/[A-Za-z0-9_-][A-Za-z0-9._-]*$`)

func createRouter() *gin.Engine {
	// Disable log to stdout when running in release mode
	if gin.Mode() == gin.ReleaseMode {
		gin.DefaultWriter = io.Discard
	}

	// Init routers
	router := gin.New()
	router.RedirectTrailingSlash = false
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
	// The generated speech is MP3, already compressed
	router.Use(gzip.Gzip(gzip.DefaultCompression, gzip.WithExcludedPaths([]string{"/tts/generate"})))

	// Cors configuration only in debug mode GIN_MODE=debug
	if gin.Mode() == gin.DebugMode {
		// gin gonic cors conf
		corsConf := cors.DefaultConfig()
		corsConf.AllowHeaders = []string{"Authorization", "Content-Type", "Accept"}
		corsConf.AllowAllOrigins = true
		router.Use(cors.New(corsConf))
	} else {
		// This should not be strictly required:
		// when deployed inside NethServer, Traefik already take care to avoid header forgery
		router.SetTrustedProxies([]string{configuration.Config.TrustedProxy})
	}

	router.POST("/admin/notifications/events", middleware.RequireSuperAdmin(), middleware.BodyLimit(32<<10), methods.AdminNotificationEvent)

	// Generous global per-IP rate limit as a coarse safety net across all
	// routes. Set NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE=0 to disable.
	if configuration.Config.GlobalRateLimitAverage > 0 {
		router.Use(middleware.RateLimiter(
			rate.Limit(configuration.Config.GlobalRateLimitAverage),
			configuration.Config.GlobalRateLimitBurst,
		))
	}

	// Super admin endpoints (no JWT required) - must be registered on router, not api group
	router.POST("/admin/phonebook/import", middleware.RequireSuperAdmin(), methods.AdminImportPhonebookCSV)
	router.POST("/admin/reload/profiles", middleware.RequireSuperAdmin(), methods.AdminReloadProfiles)
	router.GET("/admin/tokens/persistent/:username/:audience", middleware.RequireSuperAdmin(), methods.AdminCheckPersistentToken)
	router.POST("/admin/tokens/persistent/:username/:audience", middleware.RequireSuperAdmin(), methods.AdminCreatePersistentToken)
	router.DELETE("/admin/tokens/persistent/:username/:audience", middleware.RequireSuperAdmin(), methods.AdminRemovePersistentToken)
	router.GET("/admin/2fa/:username", middleware.RequireSuperAdmin(), methods.AdminGet2FAStatus)
	router.DELETE("/admin/2fa/:username", middleware.RequireSuperAdmin(), methods.AdminDisable2FA)

	// Define api group
	api := router.Group("")

	// Define public endpoints. BodyLimit caps each request's size; the global
	// per-IP rate limiter (see above) bounds request frequency across every
	// route, including this pre-authentication one.
	api.POST("/login", middleware.BodyLimit(32<<10), middleware.InstanceJWT().LoginHandler)
	// SSO mint endpoint, on the full /api/sso-login path so a single Traefik
	// set-route can guard it with forwardAuth (injects the verified Remote-User)
	api.POST("/api/sso-login", middleware.BodyLimit(32<<10), middleware.InstanceJWT().LoginHandler)
	api.GET("/ws/", socket.WsProxyHandler)
	// Change an expired password: the current password authenticates the request
	api.POST("/password/change", middleware.BodyLimit(32<<10), methods.ChangePassword)

	// Authentication required endpoints
	api.Use(middleware.InstanceJWT().MiddlewareFunc())
	{
		// Transcription
		api.GET("/transcripts/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.GetTranscriptionByUniqueID)

		// Summary
		api.GET("/summary/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.GetSummaryByUniqueID)
		api.HEAD("/summary/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.CheckSummaryByUniqueID)
		api.PUT("/summary/:uniqueid", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.UpdateSummaryByUniqueID)
		api.POST("/summary/watch", middleware.RequireCapabilities("nethvoice_cti.satellite_stt"), methods.WatchCallSummary)

		// Text to speech: needs the CTI too, which keeps its permissions when disabled
		api.GET("/tts/voices", middleware.RequireCapabilities("nethvoice_cti"), middleware.RequireCapabilities("nethvoice_cti.text_to_speech"), methods.GetTTSVoices)
		api.POST("/tts/generate", middleware.BodyLimit(64<<10), middleware.RequireCapabilities("nethvoice_cti"), middleware.RequireCapabilities("nethvoice_cti.text_to_speech"), methods.GenerateTTS)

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

		api.GET("/notifications", methods.ListNotifications)
		api.PATCH("/notifications/:id", middleware.BodyLimit(1<<10), methods.UpdateNotification)
		api.POST("/notifications/read-all", methods.ReadAllNotifications)
		api.DELETE("/notifications", methods.ClearNotifications)
		api.DELETE("/notifications/:id", methods.DeleteNotification)
		api.GET("/notifications/preferences", methods.GetNotificationPreferences)
		api.PUT("/notifications/preferences", middleware.BodyLimit(32<<10), methods.UpdateNotificationPreferences)

		api.POST("/user/settings", methods.SaveUserSettings)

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
		} else if isFreePBXAPI && methods.IsDomainAdminFreePBXRequest(c) {
			if status := methods.AuthorizeDomainAdminFreePBXRequest(c, path); status != http.StatusOK {
				c.JSON(status, gin.H{"code": status, "message": http.StatusText(status)})
				return
			}
			methods.ProxyV1Request(c, path)
		} else {
			// Apply JWT middleware for regular APIs
			middleware.InstanceJWT().MiddlewareFunc()(c)
			if c.IsAborted() {
				return
			}
			// Fallback to proxy logic for legacy V1 API
			methods.ProxyV1Request(c, path)
		}
	})

	return router
}
