/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package configuration

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/nethesis/nethcti-middleware/logs"
)

type Configuration struct {
	ListenAddress string   `json:"listen_address"`
	Secret_jwt    string   `json:"secret"`
	V1Protocol    string   `json:"v1_protocol"`
	V1ApiEndpoint string   `json:"v1_api_endpoint"`
	V1WsEndpoint  string   `json:"v1_ws_endpoint"`
	V1ApiPath     string   `json:"v1_api_path"`
	V1WsPath      string   `json:"v1_ws_path"`
	SensitiveList []string `json:"sensitive_list"`
	FreePBXAPIs   []string `json:"freepbx_apis"`

	SecretsDir string `json:"secrets_dir"`
	Issuer2FA  string `json:"issuer_2fa"`

	// MQTT Configuration for satellite transcriptions
	MQTTHost     string `json:"mqtt_host"`
	MQTTPort     string `json:"mqtt_port"`
	MQTTUsername string `json:"mqtt_username"`
	MQTTPassword string `json:"mqtt_password"`
	MQTTEnabled  bool   `json:"mqtt_enabled"`

	// Middleware MariaDB Configuration for phonebook and persistence layer
	MiddlewareMariaDBHost        string `json:"nethvoice_middleware_mariadb_host"`
	MiddlewareMariaDBPort        string `json:"nethvoice_middleware_mariadb_port"`
	MiddlewareMariaDBUser        string `json:"nethvoice_middleware_mariadb_user"`
	MiddlewareMariaDBPassword    string `json:"nethvoice_middleware_mariadb_password"`
	MiddlewareMariaDBDatabase    string `json:"nethvoice_middleware_mariadb_database"`
	MiddlewareMariaDBCDRDatabase string `json:"nethvoice_middleware_mariadb_cdr_database"`

	// Satellite PostgreSQL Configuration for transcripts
	SatellitePgSQLDB       string `json:"satellite_pgsql_db"`
	SatellitePgSQLUser     string `json:"satellite_pgsql_user"`
	SatellitePgSQLPassword string `json:"satellite_pgsql_password"`
	SatellitePgSQLHost     string `json:"satellite_pgsql_host"`
	SatellitePgSQLPort     string `json:"satellite_pgsql_port"`

	// Super Admin Configuration
	SuperAdminToken string `json:"super_admin_token"`
	// SuperAdminTokenGenerated is set when the token is not shared through the
	// environment: the V1 server does not know it, so no internal login.
	SuperAdminTokenGenerated bool     `json:"-"`
	SuperAdminAllowedIPs     []string `json:"super_admin_allowed_ips"`

	// NethVoice secret key for FreePBX SecretKey computation
	NethVoiceSecretKey string `json:"nethvoice_secret_key"`

	// Profiles and Users configuration paths
	ProfilesConfigPath string `json:"profiles_config_path"`
	UsersConfigPath    string `json:"users_config_path"`

	// Proxies (IP or CIDR) whose X-Forwarded-For is used to find the client
	// address, in every Gin mode
	TrustedProxies []string `json:"trusted_proxies"`
	// The trusted proxy drops the X-Forwarded-For of the peers it does not
	// trust, as the NethServer Traefik does: when it kept one, its peer is a
	// proxy too and the client is the address before it
	TrustProxyPeers bool `json:"trust_proxy_peers"`
	// Origins allowed by CORS, in every Gin mode: ["*"] allows any origin,
	// an empty list sends no CORS header
	CorsAllowedOrigins []string `json:"cors_allowed_origins"`

	// Trusted SSO login: when set, a login carrying the pre-authenticated
	// username in SsoUserHeader is accepted without a password (see middleware).
	SsoTrustedSecret string `json:"sso_trusted_secret"`
	// Separate key deriving the legacy token (HMAC), matching the V1 server's
	// sso_token_key; falls back to SsoTrustedSecret when empty.
	SsoTokenKey   string `json:"sso_token_key"`
	SsoUserHeader string `json:"sso_user_header"`
	// Secret injected by Traefik on the mint route AFTER forwardAuth: proves the
	// request came through the proxy (not a direct local call). When set, the SSO
	// header is honored only if SsoProxyHeader carries this value.
	SsoProxySecret string `json:"sso_proxy_secret"`
	SsoProxyHeader string `json:"sso_proxy_header"`

	// JWT lifetime in hours (default 336 = 14 days)
	JwtTimeoutHours int `json:"jwt_timeout_hours"`

	// Per-IP rate limit of the public (pre-authentication) routes and of the
	// requests that fail the authentication; 0 disables it
	GlobalRateLimitAverage int `json:"global_rate_limit_average"`
	GlobalRateLimitBurst   int `json:"global_rate_limit_burst"`

	// Per-user rate limit of the authenticated routes; 0 disables it
	UserRateLimitAverage int `json:"user_rate_limit_average"`
	UserRateLimitBurst   int `json:"user_rate_limit_burst"`

	// Per-IP rate limit of the websocket upgrade; 0 disables it
	WsRateLimitAverage int `json:"ws_rate_limit_average"`
	WsRateLimitBurst   int `json:"ws_rate_limit_burst"`

	// Base URL of the account provider users-admin API (user portal), used
	// for password expiration and change; empty disables the feature
	UserPortalURL string `json:"user_portal_url"`
}

var Config = Configuration{}

// loadOrGenerateJWTSecret loads JWT secret from file or generates a new one if it doesn't exist
func loadOrGenerateJWTSecret(secretsDir string) string {
	jwtSecretPath := filepath.Join(secretsDir, "jwt.secret")

	// Try to read existing secret
	if data, err := os.ReadFile(jwtSecretPath); err == nil {
		secret := strings.TrimSpace(string(data))
		if secret != "" {
			logs.Log("[INFO][CONFIG] Loaded existing JWT secret from " + jwtSecretPath)
			return secret
		}
	}

	// Generate new secret if file doesn't exist or is empty
	newSecret := uuid.New().String()

	// Ensure directory exists
	if err := os.MkdirAll(secretsDir, 0700); err != nil {
		logs.Log("[WARNING][CONFIG] Failed to create secrets directory: " + err.Error() + ", using in-memory secret")
		return newSecret
	}

	// Write secret to file
	if err := os.WriteFile(jwtSecretPath, []byte(newSecret), 0600); err != nil {
		logs.Log("[WARNING][CONFIG] Failed to save JWT secret to file: " + err.Error() + ", using in-memory secret")
		return newSecret
	}

	logs.Log("[INFO][CONFIG] Generated and saved new JWT secret to " + jwtSecretPath)
	return newSecret
}

func Init() {
	// read configuration from ENV
	if os.Getenv("NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS") != "" {
		Config.ListenAddress = os.Getenv("NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS")
	} else {
		Config.ListenAddress = "127.0.0.1:8080"
	}

	// set V1 API protocol
	if os.Getenv("NETHVOICE_MIDDLEWARE_V1_PROTOCOL") != "" {
		Config.V1Protocol = os.Getenv("NETHVOICE_MIDDLEWARE_V1_PROTOCOL")
	} else {
		Config.V1Protocol = "https"
	}

	// set V1 API endpoint
	if os.Getenv("NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT") != "" {
		Config.V1ApiEndpoint = os.Getenv("NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT")
	} else {
		logs.Log("[CRITICAL][ENV] NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT variable is empty")
		os.Exit(1)
	}

	// set V1 API endpoint
	if os.Getenv("NETHVOICE_MIDDLEWARE_V1_WS_ENDPOINT") != "" {
		Config.V1WsEndpoint = os.Getenv("NETHVOICE_MIDDLEWARE_V1_WS_ENDPOINT")
	} else {
		logs.Log("[CRITICAL][ENV] NETHVOICE_MIDDLEWARE_V1_WS_ENDPOINT variable is empty")
		os.Exit(1)
	}

	// set V1 API path
	if os.Getenv("NETHVOICE_MIDDLEWARE_V1_API_PATH") != "" {
		Config.V1ApiPath = os.Getenv("NETHVOICE_MIDDLEWARE_V1_API_PATH")
	} else {
		Config.V1ApiPath = ""
	}

	// set V1 API path
	if os.Getenv("NETHVOICE_MIDDLEWARE_V1_WS_PATH") != "" {
		Config.V1WsPath = os.Getenv("NETHVOICE_MIDDLEWARE_V1_WS_PATH")
	} else {
		Config.V1WsPath = "/socket.io"
	}

	// set sensitive list
	if os.Getenv("NETHVOICE_MIDDLEWARE_SENSITIVE_LIST") != "" {
		Config.SensitiveList = strings.Split(os.Getenv("NETHVOICE_MIDDLEWARE_SENSITIVE_LIST"), ",")
	} else {
		Config.SensitiveList = []string{"password", "secret", "token", "passphrase", "private", "key"}
	}

	// set secrets dir
	if os.Getenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR") != "" {
		Config.SecretsDir = os.Getenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR")
	} else {
		Config.SecretsDir = "/var/lib/whale/secrets"
	}

	// set issuer for 2FA
	if os.Getenv("NETHVOICE_MIDDLEWARE_ISSUER_2FA") != "" {
		Config.Issuer2FA = os.Getenv("NETHVOICE_MIDDLEWARE_ISSUER_2FA")
	} else {
		Config.Issuer2FA = "NethVoice"
	}

	// set FreePBX APIs (FreePBX admin APIs that bypass JWT)
	if os.Getenv("NETHVOICE_MIDDLEWARE_FREEPBX_APIS") != "" {
		Config.FreePBXAPIs = strings.Split(os.Getenv("NETHVOICE_MIDDLEWARE_FREEPBX_APIS"), ",")
	} else {
		Config.FreePBXAPIs = []string{
			"/dbconn/test",
			"/custcard/preview",
			"/user/endpoints/all",
			"/user/presence",
			"/astproxy/extension",
			"/astproxy/extensions",
			"/astproxy/trunk",
			"/astproxy/trunks",
		}
	}

	// set MQTT configuration for satellite transcriptions
	if os.Getenv("SATELLITE_MQTT_HOST") != "" {
		Config.MQTTHost = os.Getenv("SATELLITE_MQTT_HOST")
	} else {
		Config.MQTTHost = "127.0.0.1"
	}

	if os.Getenv("SATELLITE_MQTT_PORT") != "" {
		Config.MQTTPort = os.Getenv("SATELLITE_MQTT_PORT")
	} else {
		Config.MQTTPort = "1883"
	}

	if os.Getenv("SATELLITE_MQTT_USERNAME") != "" {
		Config.MQTTUsername = os.Getenv("SATELLITE_MQTT_USERNAME")
	} else {
		Config.MQTTUsername = "satellite"
	}

	if os.Getenv("SATELLITE_MQTT_PASSWORD") != "" {
		Config.MQTTPassword = os.Getenv("SATELLITE_MQTT_PASSWORD")
	}

	// Enable MQTT only if we have at least username and password
	Config.MQTTEnabled = Config.MQTTUsername != "" && Config.MQTTPassword != ""

	// Load or generate JWT secret
	Config.Secret_jwt = loadOrGenerateJWTSecret(Config.SecretsDir)

	// Set MariaDB host
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_HOST") != "" {
		Config.MiddlewareMariaDBHost = os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_HOST")
	} else {
		Config.MiddlewareMariaDBHost = "localhost"
	}

	// Set MariaDB user
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_USER") != "" {
		Config.MiddlewareMariaDBUser = os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_USER")
	} else {
		Config.MiddlewareMariaDBUser = "root"
	}

	// Set MariaDB port (default to 3306 when not provided)
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PORT") != "" {
		Config.MiddlewareMariaDBPort = os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PORT")
	} else {
		// Default to standard MariaDB port for local testing/environments
		Config.MiddlewareMariaDBPort = "3306"
		logs.Log("[WARN][ENV] NETHVOICE_MIDDLEWARE_MARIADB_PORT not set; defaulting to 3306")
	}

	// Set MariaDB password (default to 'root' for local test environments)
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PASSWORD") != "" {
		Config.MiddlewareMariaDBPassword = os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PASSWORD")
	} else {
		Config.MiddlewareMariaDBPassword = "root"
		logs.Log("[WARN][ENV] NETHVOICE_MIDDLEWARE_MARIADB_PASSWORD not set; defaulting to 'root' for local testing")
	}

	// Set MariaDB database name
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_DATABASE") != "" {
		Config.MiddlewareMariaDBDatabase = os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_DATABASE")
	} else {
		Config.MiddlewareMariaDBDatabase = "nethcti3"
	}

	// Set Mariadb CDR database name
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_CDR_DATABASE") != "" {
		Config.MiddlewareMariaDBCDRDatabase = os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_CDR_DATABASE")
	} else {
		Config.MiddlewareMariaDBCDRDatabase = "asteriskcdrdb"
	}

	// Satellite PostgreSQL settings (transcripts)
	if os.Getenv("SATELLITE_PGSQL_HOST") != "" {
		Config.SatellitePgSQLHost = os.Getenv("SATELLITE_PGSQL_HOST")
	} else {
		Config.SatellitePgSQLHost = "127.0.0.1"
		logs.Log("[WARN][ENV] SATELLITE_PGSQL_HOST not set; defaulting to '127.0.0.1'")
	}

	if os.Getenv("SATELLITE_PGSQL_PORT") != "" {
		Config.SatellitePgSQLPort = os.Getenv("SATELLITE_PGSQL_PORT")
	} else if Config.SatellitePgSQLHost != "" {
		Config.SatellitePgSQLPort = "5432"
		logs.Log("[WARN][ENV] SATELLITE_PGSQL_PORT not set; defaulting to 5432")
	}

	if os.Getenv("SATELLITE_PGSQL_USER") != "" {
		Config.SatellitePgSQLUser = os.Getenv("SATELLITE_PGSQL_USER")
	} else if Config.SatellitePgSQLHost != "" {
		Config.SatellitePgSQLUser = "satellite"
		logs.Log("[WARN][ENV] SATELLITE_PGSQL_USER not set; defaulting to 'satellite'")
	}

	if os.Getenv("SATELLITE_PGSQL_PASSWORD") != "" {
		Config.SatellitePgSQLPassword = os.Getenv("SATELLITE_PGSQL_PASSWORD")
	}

	if os.Getenv("SATELLITE_PGSQL_DB") != "" {
		Config.SatellitePgSQLDB = os.Getenv("SATELLITE_PGSQL_DB")
	} else if Config.SatellitePgSQLHost != "" {
		Config.SatellitePgSQLDB = "satellite"
		logs.Log("[WARN][ENV] SATELLITE_PGSQL_DB not set; defaulting to 'satellite'")
	}

	// Load or generate super admin token from environment variable or file
	if os.Getenv("NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN") != "" {
		Config.SuperAdminToken = os.Getenv("NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN")
	} else {
		Config.SuperAdminToken = uuid.New().String()
		Config.SuperAdminTokenGenerated = true
		logs.Log("[WARN][ENV] NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN variable is not set; generated random token")
	}

	// Load super admin allowed IPs with CIDR support
	if os.Getenv("NETHVOICE_MIDDLEWARE_SUPER_ADMIN_ALLOW_IPS") != "" {
		ipsString := os.Getenv("NETHVOICE_MIDDLEWARE_SUPER_ADMIN_ALLOW_IPS")
		Config.SuperAdminAllowedIPs = strings.Split(ipsString, ",")
		// Trim whitespace from each IP/CIDR
		for i, ip := range Config.SuperAdminAllowedIPs {
			Config.SuperAdminAllowedIPs[i] = strings.TrimSpace(ip)
		}
	} else {
		Config.SuperAdminAllowedIPs = []string{"127.0.0.0/8"}
		logs.Log("[INFO][ENV] NETHVOICE_MIDDLEWARE_SUPER_ADMIN_ALLOW_IPS variable is not set; using default IP range 127.0.0.0/8")
	}

	// Set NethVoice secret key (used for FreePBX SecretKey computation)
	Config.NethVoiceSecretKey = os.Getenv("NETHVOICESECRETKEY")

	// Set authorization config paths
	if os.Getenv("AUTH_PROFILES_PATH") != "" {
		Config.ProfilesConfigPath = os.Getenv("AUTH_PROFILES_PATH")
	} else {
		Config.ProfilesConfigPath = "/etc/nethcti/profiles.json"
	}

	if os.Getenv("AUTH_USERS_PATH") != "" {
		Config.UsersConfigPath = os.Getenv("AUTH_USERS_PATH")
	} else {
		Config.UsersConfigPath = "/etc/nethcti/users.json"
	}

	// Trusted proxies, comma separated (used by Gin to find the client IP)
	Config.TrustedProxies = listEnv("NETHVOICE_MIDDLEWARE_TRUSTED_PROXY")
	if len(Config.TrustedProxies) == 0 {
		Config.TrustedProxies = []string{"127.0.0.1"}
	}
	Config.TrustProxyPeers = os.Getenv("NETHVOICE_MIDDLEWARE_TRUST_PROXY_PEERS") == "true"

	// CORS: any origin unless restricted to a list, or "none"
	switch origins := listEnv("NETHVOICE_MIDDLEWARE_CORS_ALLOWED_ORIGINS"); {
	case len(origins) == 0:
		Config.CorsAllowedOrigins = []string{"*"}
	case len(origins) == 1 && origins[0] == "none":
		Config.CorsAllowedOrigins = []string{}
	default:
		Config.CorsAllowedOrigins = origins
	}

	Config.SsoTrustedSecret = os.Getenv("NETHVOICE_MIDDLEWARE_SSO_TRUSTED_SECRET")
	Config.SsoTokenKey = os.Getenv("NETHVOICE_MIDDLEWARE_SSO_TOKEN_KEY")
	if Config.SsoTokenKey == "" {
		// fall back to the mint secret when a separate key was not provisioned
		Config.SsoTokenKey = Config.SsoTrustedSecret
	}
	Config.SsoUserHeader = os.Getenv("NETHVOICE_MIDDLEWARE_SSO_USER_HEADER")
	if Config.SsoUserHeader == "" {
		Config.SsoUserHeader = "Remote-User"
	}
	Config.SsoProxySecret = os.Getenv("NETHVOICE_MIDDLEWARE_SSO_PROXY_SECRET")
	Config.SsoProxyHeader = os.Getenv("NETHVOICE_MIDDLEWARE_SSO_PROXY_HEADER")
	if Config.SsoProxyHeader == "" {
		Config.SsoProxyHeader = "X-SSO-Proxy-Secret"
	}
	if Config.SsoTrustedSecret != "" {
		logs.Log("[INFO][ENV] trusted SSO login is enabled (user header: " + Config.SsoUserHeader + ")")
	}

	// JWT lifetime (hours); default 336 = 14 days
	if v, err := strconv.Atoi(os.Getenv("NETHVOICE_MIDDLEWARE_JWT_TIMEOUT_HOURS")); err == nil && v > 0 {
		Config.JwtTimeoutHours = v
	} else {
		Config.JwtTimeoutHours = 336
	}

	// Per-IP rate limit of the public routes and failed authentications (0 disables it)
	Config.GlobalRateLimitAverage = intEnv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE", 25)
	Config.GlobalRateLimitBurst = intEnv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_BURST", 100)

	// Per-user rate limit of the authenticated routes (0 disables it)
	Config.UserRateLimitAverage = intEnv("NETHVOICE_MIDDLEWARE_USER_RATE_LIMIT_AVERAGE", 20)
	Config.UserRateLimitBurst = intEnv("NETHVOICE_MIDDLEWARE_USER_RATE_LIMIT_BURST", 400)

	// Per-IP rate limit of the websocket upgrade (0 disables it)
	Config.WsRateLimitAverage = intEnv("NETHVOICE_MIDDLEWARE_WS_RATE_LIMIT_AVERAGE", 25)
	Config.WsRateLimitBurst = intEnv("NETHVOICE_MIDDLEWARE_WS_RATE_LIMIT_BURST", 300)

	// User portal (users-admin API) of the account provider
	Config.UserPortalURL = strings.TrimRight(os.Getenv("NETHVOICE_USER_PORTAL_URL"), "/")
	if Config.UserPortalURL != "" {
		logs.Log("[INFO][ENV] user portal password management is enabled")
	}
}

// intEnv returns the integer value of the environment variable name, or def
// when it is unset or not an integer
func intEnv(name string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(name)); err == nil {
		return v
	}
	return def
}

// listEnv returns the non-empty comma separated values of the environment
// variable name, trimmed
func listEnv(name string) []string {
	values := []string{}
	for _, v := range strings.Split(os.Getenv(name), ",") {
		if v = strings.TrimSpace(v); v != "" {
			values = append(values, v)
		}
	}
	return values
}
