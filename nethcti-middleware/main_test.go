/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/middleware"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/notifications"
	"github.com/nethesis/nethcti-middleware/store"
	"github.com/nethesis/nethcti-middleware/utils"
)

// Global variables for test server URLs and mock server
var testServerURL string
var mockNetCTI *httptest.Server
var mockUserPortal *httptest.Server
var restoreBatchInsert func()

// TestMain sets up the test environment once for all tests
func TestMain(m *testing.M) {
	// Setup test environment and dependencies
	setupTestEnvironment()

	// Run all tests
	code := m.Run()

	// Cleanup after all tests
	cleanupTestEnvironment()

	// Exit with the same code as the tests
	os.Exit(code)
}

// Global test setup - starts actual main server once
func setupTestEnvironment() {
	gin.SetMode(gin.TestMode)

	// Start mock NetCTI server first
	mockNetCTI = mockNetCTIServer()
	mockURL := strings.TrimPrefix(mockNetCTI.URL, "http://")
	mockUserPortal = mockUserPortalServer()
	os.Setenv("NETHVOICE_USER_PORTAL_URL", mockUserPortal.URL+"/")

	// Set environment variables for the middleware
	os.Setenv("NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS", "127.0.0.1:8899")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_PROTOCOL", "http")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT", mockURL)
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_WS_ENDPOINT", mockURL)
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_API_PATH", "/webrest")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_WS_PATH", "/socket.io")
	os.Setenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR", "/tmp/test-secrets/nethcti")
	os.Setenv("NETHVOICE_MIDDLEWARE_ISSUER_2FA", "NetCTI-Test")
	// Disable the global rate limiter for tests: the suite reuses this
	// singleton server and fires many requests from one client IP, which
	// would otherwise trip the limiter and cause cross-test flakiness
	// (RateLimiter logic itself is covered by TestRateLimiter).
	os.Setenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE", "0")

	// Set database environment variables for testing
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_HOST", "127.0.0.1")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_PORT", "3306")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_USER", "root")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_PASSWORD", "root")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_DATABASE", "nethcti3")
	// Create test secrets directory
	os.MkdirAll(os.Getenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR"), 0700)

	restoreBatchInsert = store.SetBatchInsertPhonebookEntriesFuncForTest(func(_ context.Context, entries []*store.PhonebookEntry) (int, int, error) {
		if len(entries) == 0 {
			return 0, 0, nil
		}
		return len(entries), 0, nil
	})

	// Start the actual main server in a goroutine
	go func() {
		main()
	}()

	// Set test server URL
	testServerURL = "http://127.0.0.1:8899"

	// Wait for server to fully start
	if err := waitForServer(testServerURL, 35*time.Second); err != nil {
		_, _ = os.Stderr.WriteString("test server failed to start: " + err.Error() + "\n")
		os.Exit(1)
	}
}

func waitForServer(url string, timeout time.Duration) error {
	address := strings.TrimPrefix(url, "http://")
	address = strings.TrimPrefix(address, "https://")
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("tcp", address, 300*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	return fmt.Errorf("timeout waiting for %s", address)
}

// Mock NetCTI server for testing
func mockNetCTIServer() *httptest.Server {
	// This mock server simulates the NetCTI backend for authentication and user info
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/webrest/authentication/login":
			var loginData map[string]string
			json.NewDecoder(r.Body).Decode(&loginData)

			// Simulate Digest authentication challenge for correct credentials
			if loginData["username"] == "testuser" && loginData["password"] == "testpass" {
				w.Header().Set("Www-Authenticate", `Digest realm="test", nonce="test123", qop="auth"`)
				w.WriteHeader(http.StatusUnauthorized)
			} else {
				w.WriteHeader(http.StatusUnauthorized)
			}
		case "/webrest/user/me":
			auth := r.Header.Get("Authorization")
			if strings.Contains(auth, "testuser") {
				w.WriteHeader(http.StatusOK)
				w.Write([]byte(`{"username": "testuser"}`))
			} else {
				w.WriteHeader(http.StatusUnauthorized)
			}
		case "/webrest/authentication/phone_island_token_login":
			w.WriteHeader(http.StatusOK)
			w.Write([]byte(`{"token": "phone-island-token"}`))
		default:
			if strings.HasPrefix(r.URL.Path, "/webrest/static/") {
				w.WriteHeader(http.StatusOK)
				w.Write([]byte("static"))
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}
	}))
}

// Global cleanup test data
func cleanupTestEnvironment() {
	if mockNetCTI != nil {
		mockNetCTI.Close()
	}
	if mockUserPortal != nil {
		mockUserPortal.Close()
	}
	os.Unsetenv("NETHVOICE_USER_PORTAL_URL")
	if restoreBatchInsert != nil {
		restoreBatchInsert()
	}
	os.RemoveAll(os.Getenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR"))

	// Clear environment variables
	os.Unsetenv("NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_V1_PROTOCOL")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_V1_API_PATH")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_V1_WS_PATH")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_ISSUER_2FA")
}

// Helper function to reset test state between tests
func resetTestState() {
	// Clear user sessions and test files to ensure isolation between tests
	store.UserSessions = make(map[string]*models.UserSession)

	// Clean up any test files
	os.RemoveAll(os.Getenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR"))
	os.MkdirAll(os.Getenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR"), 0700)
}

// Test login endpoint
func TestLogin(t *testing.T) {
	resetTestState()

	loginData := map[string]string{
		"username": "testuser",
		"password": "testpass",
	}
	jsonData, _ := json.Marshal(loginData)

	resp, err := http.Post(testServerURL+"/login", "application/json", bytes.NewBuffer(jsonData))
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	err = json.NewDecoder(resp.Body).Decode(&response)
	assert.NoError(t, err)
	assert.Equal(t, float64(200), response["code"])
	assert.NotEmpty(t, response["token"])
}

// Test logout endpoint
func TestLogout(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)

	client := &http.Client{}
	req, _ := http.NewRequest("POST", testServerURL+"/logout", nil)
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := client.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)
}

func TestCreateRouter_IncludesLegacyPhonebookTrailingSlashRoutes(t *testing.T) {
	router := createRouter()
	routes := router.Routes()
	expectedRoutes := map[string]bool{
		"GET /phonebook/search/":      false,
		"GET /phonebook/search/:term/": false,
		"GET /phonebook/getall/":      false,
		"GET /phonebook/getall/:term/": false,
	}

	for _, route := range routes {
		key := route.Method + " " + route.Path
		if _, ok := expectedRoutes[key]; ok {
			expectedRoutes[key] = true
		}
	}

	for routeKey, found := range expectedRoutes {
		assert.True(t, found, "expected route %s to be registered", routeKey)
	}
}

// Test that the static files need a logged-in user
func TestStaticRequiresAuth(t *testing.T) {
	resetTestState()

	get := func(path string, auth string) int {
		req, err := http.NewRequest(http.MethodGet, testServerURL+path, nil)
		assert.NoError(t, err)
		if auth != "" {
			req.Header.Set("Authorization", "Bearer "+auth)
		}
		resp, err := http.DefaultClient.Do(req)
		assert.NoError(t, err)
		defer resp.Body.Close()
		return resp.StatusCode
	}

	// static files (temporary audio copies of the downloads) need a logged-in user
	tmpPaths := []string{
		"/static/anything.png",
		"/static/voicemail42alice0123456789abcdef0123456789abcdeftmpaudio.wav",
		"/static/voicemail42alice0123456789abcdef0123456789abcdeftmpaudio.wav?x=1",
		"/static/custom_msg_vm_201alice_busy_0123456789abcdef0123456789abcdef.wav",
		"/static/announcement7tmpaudio.wav",
	}
	for _, p := range tmpPaths {
		assert.Equal(t, http.StatusUnauthorized, get(p, ""), p)
	}

	token := utils.PerformLogin(testServerURL)
	assert.Equal(t, http.StatusOK, get(tmpPaths[0], token))

	// only flat names made of safe characters reach V1, with or without a token
	for _, p := range []string{
		"/static/%2500",
		"/static/x%2500.wav",
		"/static/voicemail42alice0123456789abcdef0123456789abcdef%2574mpaudio.wav",
		"/static/sub/dir.wav",
		"/static/..%2fsecret",
		"/static/.hidden",
		"/static/a%20b.wav",
	} {
		assert.Equal(t, http.StatusNotFound, get(p, token), p)
		assert.Equal(t, http.StatusNotFound, get(p, ""), p)
	}
}

// Test 2FA QR code generation
func TestQRCode(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)

	client := &http.Client{}
	req, _ := http.NewRequest("GET", testServerURL+"/2fa/qr-code", nil)
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := client.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	err = json.NewDecoder(resp.Body).Decode(&response)
	assert.NoError(t, err)

	data := response["data"].(map[string]interface{})
	assert.NotEmpty(t, data["url"])
	assert.NotEmpty(t, data["key"])
}

// Test 2FA status check
func Test2FAStatus(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)

	client := &http.Client{}
	req, _ := http.NewRequest("GET", testServerURL+"/2fa/status", nil)
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := client.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	err = json.NewDecoder(resp.Body).Decode(&response)
	assert.NoError(t, err)
	assert.False(t, response["status"].(bool))
}

// Test OTP verification
func TestOTPVerify(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)
	otpSecret := utils.Setup2FA(testServerURL, token, t)
	otp := utils.GenerateOTP(otpSecret)

	otpData := map[string]string{
		"username": "testuser",
		"otp":      otp,
	}
	jsonData, _ := json.Marshal(otpData)

	client := &http.Client{}
	req, _ := http.NewRequest("POST", testServerURL+"/2fa/verify-otp", bytes.NewBuffer(jsonData))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)
}

// Test recovery codes generation
func TestRecoveryCodes(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)
	otpSecret := utils.Setup2FA(testServerURL, token, t)
	otp := utils.GenerateOTP(otpSecret)
	token = utils.Verify2FA(testServerURL, otp, token, t)

	recoveryCodes := map[string]string{
		"password": "testpass",
	}
	jsonData, _ := json.Marshal(recoveryCodes)

	client := &http.Client{}
	req, _ := http.NewRequest("POST", testServerURL+"/2fa/recovery-codes", bytes.NewBuffer(jsonData))
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := client.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	err = json.NewDecoder(resp.Body).Decode(&response)
	assert.NoError(t, err)

	codes := response["codes"].([]interface{})
	assert.Greater(t, len(codes), 0)
}

// Test 2FA disable
func TestDisable2FA(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)
	otpSecret := utils.Setup2FA(testServerURL, token, t)
	otp := utils.GenerateOTP(otpSecret)
	token = utils.Verify2FA(testServerURL, otp, token, t)

	disableData := map[string]string{
		"password": "testpass",
	}
	jsonData, _ := json.Marshal(disableData)

	client := &http.Client{}
	req, _ := http.NewRequest("POST", testServerURL+"/2fa/disable", bytes.NewBuffer(jsonData))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)
}

// ** Phonebook Import Admin Endpoint Tests **

// Helper function to create a multipart request with CSV file and username
func createPhonebookImportRequest(username, csvData string) (*http.Request, error) {
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)

	// Add username field
	if username != "" {
		writer.WriteField("username", username)
	}

	// Add CSV file
	part, err := writer.CreateFormFile("file", "phonebook.csv")
	if err != nil {
		return nil, err
	}

	io.WriteString(part, csvData)
	writer.Close()

	req, err := http.NewRequest("POST", testServerURL+"/admin/phonebook/import", body)
	if err != nil {
		return nil, err
	}

	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req, nil
}

// TestAdminPhonebookImportWithValidTokenAndIP tests successful import with valid super admin credentials
func TestAdminPhonebookImportWithValidTokenAndIP(t *testing.T) {
	resetTestState()

	// Set up super admin configuration
	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail,workphone
John Doe,john@example.com,5551234
Jane Smith,jane@example.com,5555678`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should be accepted by middleware and processed
	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	// Should contain import response fields
	assert.Contains(t, response, "total_rows")
	assert.Contains(t, response, "message")
	assert.Contains(t, response, "imported_rows")
	assert.Contains(t, response, "failed_rows")
	assert.Contains(t, response, "skipped_rows")
}

// TestAdminPhonebookImportWithInvalidToken tests rejection with invalid super admin token
func TestAdminPhonebookImportWithInvalidToken(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail
John Doe,john@example.com`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer wrong-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should be rejected by middleware
	assert.Equal(t, http.StatusUnauthorized, resp.StatusCode)
	respBody, _ := io.ReadAll(resp.Body)
	assert.Contains(t, string(respBody), "authentication required")
}

// TestAdminPhonebookImportWithoutToken tests rejection when no token is provided
func TestAdminPhonebookImportWithoutToken(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail
John Doe,john@example.com`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	// No Authorization header
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should be rejected by middleware
	assert.Equal(t, http.StatusUnauthorized, resp.StatusCode)
}

// TestAdminPhonebookImportWithInvalidIPAddress tests rejection from non-allowed IP
func TestAdminPhonebookImportWithInvalidIPAddress(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"192.168.1.0/24"}

	csvData := `name,workemail
John Doe,john@example.com`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "10.0.0.1:12345" // Not in allowed IP range

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should be rejected by middleware due to IP
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	respBody, _ := io.ReadAll(resp.Body)
	assert.Contains(t, string(respBody), "IP not in allowed list")
}

// TestAdminPhonebookImportWithCIDRAllowedIP tests access from IP within CIDR range
func TestAdminPhonebookImportWithCIDRAllowedIP(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	// Use 127.0.0.0/8 CIDR since httptest uses 127.0.0.1 by default
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.0/8", "10.0.0.0/8"}

	csvData := `name,workemail,workphone
John Doe,john@example.com,5551234`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345" // Within CIDR range

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should be allowed through
	assert.Equal(t, http.StatusOK, resp.StatusCode)
}

// TestAdminPhonebookImportWithoutFile tests rejection when file is missing
func TestAdminPhonebookImportWithoutFile(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	writer.WriteField("username", "testuser")
	writer.Close()

	req, _ := http.NewRequest("POST", testServerURL+"/admin/phonebook/import", body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should return error about missing file
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	respBody, _ := io.ReadAll(resp.Body)
	assert.Contains(t, string(respBody), "file required")
}

// TestAdminPhonebookImportWithoutUsername tests rejection when username field is missing
func TestAdminPhonebookImportWithoutUsername(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail
John Doe,john@example.com`

	buf := &bytes.Buffer{}
	writer := multipart.NewWriter(buf)

	part, _ := writer.CreateFormFile("file", "phonebook.csv")
	io.WriteString(part, csvData)
	writer.Close()

	req, _ := http.NewRequest("POST", testServerURL+"/admin/phonebook/import", buf)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should return error about missing username
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	respBody, _ := io.ReadAll(resp.Body)
	assert.Contains(t, string(respBody), "username field is required")
}

// TestAdminPhonebookImportInvalidCSVFormat tests rejection with invalid CSV format
func TestAdminPhonebookImportInvalidCSVFormat(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	// CSV without required 'name' column
	csvData := `workemail,workphone
john@example.com,5551234`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should return error about missing 'name' column
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	respBody, _ := io.ReadAll(resp.Body)
	assert.Contains(t, string(respBody), "must have 'name' or 'firstname'/'lastname' column")
}

// TestAdminPhonebookImportWithMultipleRows tests successful import of multiple contacts
func TestAdminPhonebookImportWithMultipleRows(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail,workphone,title,company
John Doe,john@example.com,5551234,Manager,Acme Corp
Jane Smith,jane@example.com,5555678,Engineer,Tech Inc
Bob Johnson,bob@example.com,5559999,Developer,Dev Co`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	// Should report 3 total rows
	assert.Equal(t, float64(3), response["total_rows"].(float64))
	assert.Contains(t, response["message"], "completed")
}

// TestAdminPhonebookImportCSVWithSpecialCharacters tests handling of special characters
func TestAdminPhonebookImportCSVWithSpecialCharacters(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,company,notes
José García,Acme & Corp,"Note with, comma"
François Müller,Société Générale,Café`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	assert.Equal(t, float64(2), response["total_rows"].(float64))
}

// TestAdminPhonebookImportResponseFormat tests that response contains all required fields
func TestAdminPhonebookImportResponseFormat(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail
John Doe,john@example.com`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	err = json.NewDecoder(resp.Body).Decode(&response)
	assert.NoError(t, err)

	// Verify all required fields are present in response
	assert.Contains(t, response, "message")
	assert.Contains(t, response, "total_rows")
	assert.Contains(t, response, "imported_rows")
	assert.Contains(t, response, "failed_rows")
	assert.Contains(t, response, "skipped_rows")
}

// TestAdminPhonebookImportWithMixedCaseHeaders tests case-insensitive column headers
func TestAdminPhonebookImportWithMixedCaseHeaders(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	// Mixed case headers
	csvData := `NAME,WorkEmail,WORKPHONE,Title
John Doe,john@example.com,5551234,Manager`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	// Should parse successfully even with mixed case headers
	assert.Equal(t, float64(1), response["total_rows"].(float64))
}

// TestAdminPhonebookImportWithValidTypes tests valid type values (private/public/group)
func TestAdminPhonebookImportWithValidTypes(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,type,workemail
John Doe,private,john@example.com
Jane Smith,public,jane@example.com
Ops Team,"group:Sales,Support",ops@example.com
Bob Johnson,,bob@example.com`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	// All 4 rows should be parsed (empty type defaults to 'private')
	assert.Equal(t, float64(4), response["total_rows"].(float64))
}

// TestAdminPhonebookImportWithInvalidType tests rejection of invalid type values
func TestAdminPhonebookImportWithInvalidType(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,type,workemail
John Doe,invalid_type,john@example.com`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	// Should return 400 when all rows are skipped due to invalid type
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	// Should report 1 row that was skipped due to invalid type
	assert.Greater(t, response["skipped_rows"].(float64), float64(0))
}

// TestAdminPhonebookImportWithEmptyNames tests skipping rows with empty name field
func TestAdminPhonebookImportWithEmptyNames(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,workemail,workphone
John Doe,john@example.com,5551234
,jane@example.com,5555678
Jane Smith,jane2@example.com,5555679`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	// Should have 2 total rows parsed, 1 skipped (empty name)
	assert.Equal(t, float64(3), response["total_rows"].(float64))
	assert.Greater(t, response["skipped_rows"].(float64), float64(0))
}

// TestAdminPhonebookImportWithAllFields tests CSV with all possible fields
func TestAdminPhonebookImportWithAllFields(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	csvData := `name,type,workemail,homeemail,workphone,homephone,cellphone,fax,title,company,notes,homestreet,homepob,homecity,homeprovince,homepostalcode,homecountry,workstreet,workpob,workcity,workprovince,workpostalcode,workcountry,url,extension,speeddial_num
John Doe,private,john@work.com,john@home.com,555-1234,555-1111,555-9999,555-2222,Manager,Acme Corp,Senior manager,123 Home St,PO123,HomeCity,HP,12345,HomeCountry,456 Work Ave,PO456,WorkCity,WP,54321,WorkCountry,https://example.com,1001,101`

	req, _ := createPhonebookImportRequest("testuser", csvData)
	req.Header.Set("Authorization", "Bearer test-super-admin-token")
	req.RemoteAddr = "127.0.0.1:12345"

	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusOK, resp.StatusCode)

	var response map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&response)

	assert.Equal(t, float64(1), response["total_rows"].(float64))
}

// ** End of Phonebook Import Admin Endpoint Tests **

// ** User Phonebook Import Endpoint Tests **

// writeTempFileForTest helper to write test files
func writeTempFileForTest(t *testing.T, name, content string) string {
	t.Helper()
	tmp := t.TempDir()
	p := filepath.Join(tmp, name)
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("failed to write temp file: %v", err)
	}
	return p
}

// generateTestJWTWithCapabilities creates a signed JWT for the given username.
func generateTestJWTWithCapabilities(username string) (string, error) {
	// If a user session exists, use middleware PayloadFunc so claims are consistent with runtime auth.
	if sess, ok := store.UserSessions[username]; ok && sess != nil {
		mw := middleware.InstanceJWT()
		// PayloadFunc returns jwt.MapClaims
		payload := mw.PayloadFunc(sess)
		// ensure standard claims
		payload["exp"] = time.Now().Add(time.Hour).Unix()
		payload["iat"] = time.Now().Unix()

		token := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims(payload))
		return token.SignedString([]byte(configuration.Config.Secret_jwt))
	}

	// fallback minimal token
	claims := jwtv5.MapClaims{
		"id":  username,
		"exp": time.Now().Add(time.Hour).Unix(),
		"iat": time.Now().Unix(),
	}
	token := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, claims)
	return token.SignedString([]byte(configuration.Config.Secret_jwt))
}

// TestImportPhonebookCSV_Capability tests the /phonebook/import/ endpoint with different user permission levels
// - user nopower: no phonebook access → denied (403)
// - user smallpower: phonebook access but no ad_phonebook permission → denied (403)
// - user superpower: phonebook access + ad_phonebook permission → allowed (200)
func TestImportPhonebookCSV_Capability(t *testing.T) {
	gin.SetMode(gin.TestMode)

	// Ensure middleware uses test secret
	previousSecret := configuration.Config.Secret_jwt
	configuration.Config.Secret_jwt = "test-phonebook-secret"
	// Reset cached middleware to use new secret
	middleware.ResetJWTMiddleware()
	t.Cleanup(func() {
		configuration.Config.Secret_jwt = previousSecret
		middleware.ResetJWTMiddleware()
	})

	// Initialize store
	store.UserSessionInit()

	// Create test profiles with different capability levels
	profilesJSON := `{
		"nopower_profile": {
			"id": "nopower_profile",
			"name": "NoPhonebookAccess",
			"macro_permissions": {}
		},
		"smallpower_profile": {
			"id": "smallpower_profile",
			"name": "PhonebookReadOnly",
			"macro_permissions": {
				"phonebook": {
					"value": true,
					"permissions": []
				}
			}
		},
		"superpower_profile": {
			"id": "superpower_profile",
			"name": "PhonebookAdmin",
			"macro_permissions": {
				"phonebook": {
					"value": true,
					"permissions": [
						{"id": "12", "name": "ad_phonebook", "value": true}
					]
				}
			}
		}
	}`

	usersJSON := `{
		"nopower": {"profile_id": "nopower_profile"},
		"smallpower": {"profile_id": "smallpower_profile"},
		"superpower": {"profile_id": "superpower_profile"}
	}`

	profFile := writeTempFileForTest(t, "profiles.json", profilesJSON)
	usersFile := writeTempFileForTest(t, "users.json", usersJSON)

	if err := store.InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	// Create user sessions for all test users
	store.UserSessions["nopower"] = &models.UserSession{Username: "nopower"}
	store.UserSessions["smallpower"] = &models.UserSession{Username: "smallpower"}
	store.UserSessions["superpower"] = &models.UserSession{Username: "superpower"}

	// Create test CSV content
	csvContent := `name,workemail,cellphone
John Doe,john@example.com,555-1234
Jane Smith,jane@example.com,555-5678`

	// Create router with the /phonebook/import/ endpoint protected by RequireCapabilities
	router := gin.New()
	router.Use(gin.LoggerWithWriter(gin.DefaultWriter), gin.Recovery())

	apiGroup := router.Group("")
	apiGroup.Use(middleware.InstanceJWT().MiddlewareFunc())
	{
		// The phonebook import endpoint requires phonebook.ad_phonebook capability
		apiGroup.POST("/phonebook/import/", middleware.RequireCapabilities("phonebook.ad_phonebook"), func(c *gin.Context) {
			// Mock response for successful import (normally methods.ImportPhonebookCSV)
			c.JSON(http.StatusOK, map[string]interface{}{
				"message":        "phonebook import completed",
				"total_rows":     2,
				"imported_rows":  2,
				"failed_rows":    0,
				"skipped_rows":   0,
				"error_messages": nil,
			})
		})
	}

	// Test Case 1: User with no phonebook access should be denied
	t.Run("nopower_denied", func(t *testing.T) {
		token1, err := generateTestJWTWithCapabilities("nopower")
		assert.NoError(t, err)
		store.UserSessions["nopower"].JWTTokens = []string{token1}

		// Create multipart form with CSV file
		body := new(bytes.Buffer)
		writer := multipart.NewWriter(body)
		part, err := writer.CreateFormFile("file", "contacts.csv")
		assert.NoError(t, err)
		_, err = io.WriteString(part, csvContent)
		assert.NoError(t, err)
		writer.Close()

		req, _ := http.NewRequest("POST", "/phonebook/import/", body)
		req.Header.Set("Authorization", "Bearer "+token1)
		req.Header.Set("Content-Type", writer.FormDataContentType())

		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		// Should be denied due to missing phonebook.ad_phonebook capability
		assert.Equal(t, http.StatusForbidden, w.Code, "nopower user should be denied with 403: got %d response %s", w.Code, w.Body.String())
		assert.Contains(t, w.Body.String(), "forbidden: missing capability")
	})

	// Test Case 2: User with phonebook access but without ad_phonebook permission should be denied
	t.Run("smallpower_denied", func(t *testing.T) {
		token2, err := generateTestJWTWithCapabilities("smallpower")
		assert.NoError(t, err)
		store.UserSessions["smallpower"].JWTTokens = []string{token2}

		// Create multipart form with CSV file
		body := new(bytes.Buffer)
		writer := multipart.NewWriter(body)
		part, err := writer.CreateFormFile("file", "contacts.csv")
		assert.NoError(t, err)
		_, err = io.WriteString(part, csvContent)
		assert.NoError(t, err)
		writer.Close()

		req, _ := http.NewRequest("POST", "/phonebook/import/", body)
		req.Header.Set("Authorization", "Bearer "+token2)
		req.Header.Set("Content-Type", writer.FormDataContentType())

		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		// Should be denied due to missing ad_phonebook permission
		assert.Equal(t, http.StatusForbidden, w.Code, "smallpower user should be denied with 403: got %d response %s", w.Code, w.Body.String())
		assert.Contains(t, w.Body.String(), "forbidden: missing capability")
	})

	// Test Case 3: User with phonebook and ad_phonebook permission should be allowed
	t.Run("superpower_allowed", func(t *testing.T) {
		token3, err := generateTestJWTWithCapabilities("superpower")
		assert.NoError(t, err)
		store.UserSessions["superpower"].JWTTokens = []string{token3}

		// Create multipart form with CSV file
		body := new(bytes.Buffer)
		writer := multipart.NewWriter(body)
		part, err := writer.CreateFormFile("file", "contacts.csv")
		assert.NoError(t, err)
		_, err = io.WriteString(part, csvContent)
		assert.NoError(t, err)
		writer.Close()

		req, _ := http.NewRequest("POST", "/phonebook/import/", body)
		req.Header.Set("Authorization", "Bearer "+token3)
		req.Header.Set("Content-Type", writer.FormDataContentType())

		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		// Should be allowed (capability check passes) and reach the handler
		assert.Equal(t, http.StatusOK, w.Code, "superpower user should be allowed with 200: got %d response %s", w.Code, w.Body.String())
		assert.Contains(t, w.Body.String(), "phonebook import completed")
	})
}

// ** End of User Phonebook Import Endpoint Tests **

// ** NethLink Heartbeat Endpoint Tests **

type nethlinkRow struct {
	Extension       string
	Timestamp       string
	NethlinkVersion string
	OsType          string
	OsRelease       string
	Arch            string
}

func readNethlinkRow(t *testing.T, username string) (nethlinkRow, bool) {
	t.Helper()
	var row nethlinkRow
	err := db.GetDB().QueryRow(
		"SELECT extension, timestamp, nethlink_version, os_type, os_release, arch FROM user_nethlink WHERE user = ?",
		username,
	).Scan(&row.Extension, &row.Timestamp, &row.NethlinkVersion, &row.OsType, &row.OsRelease, &row.Arch)
	if err == sql.ErrNoRows {
		return row, false
	}
	assert.NoError(t, err)
	return row, true
}

func postNethlinkHeartbeat(t *testing.T, token string, body []byte) *http.Response {
	t.Helper()
	req, _ := http.NewRequest("POST", testServerURL+"/user/nethlink", bytes.NewBuffer(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	return resp
}

func TestNethlinkHeartbeat(t *testing.T) {
	resetTestState()
	_, err := db.GetDB().Exec("DELETE FROM user_nethlink WHERE user = ?", "testuser")
	assert.NoError(t, err)

	token := utils.PerformLogin(testServerURL)

	t.Run("stores extension, version and OS details", func(t *testing.T) {
		body, _ := json.Marshal(map[string]string{
			"extension":        " 92001 ",
			"username":         "spoofed",
			"nethlink_version": "1.4.0",
			"os_type":          "linux",
			"os_release":       "6.8.0-45-generic",
			"arch":             "x64",
		})
		resp := postNethlinkHeartbeat(t, token, body)
		defer resp.Body.Close()
		assert.Equal(t, http.StatusOK, resp.StatusCode)

		row, found := readNethlinkRow(t, "testuser")
		assert.True(t, found, "heartbeat row must be keyed by the JWT username")
		assert.Equal(t, "92001", row.Extension)
		assert.Equal(t, "1.4.0", row.NethlinkVersion)
		assert.Equal(t, "linux", row.OsType)
		assert.Equal(t, "6.8.0-45-generic", row.OsRelease)
		assert.Equal(t, "x64", row.Arch)
		_, perr := time.Parse("2006-01-02 15:04:05", row.Timestamp)
		assert.NoError(t, perr, "timestamp must use the legacy 'YYYY-MM-DD HH:MM:SS' format")

		_, spoofed := readNethlinkRow(t, "spoofed")
		assert.False(t, spoofed, "username in body must be ignored")
	})

	t.Run("upserts a single row per user", func(t *testing.T) {
		body, _ := json.Marshal(map[string]string{"extension": "92001", "nethlink_version": "1.5.0"})
		resp := postNethlinkHeartbeat(t, token, body)
		defer resp.Body.Close()
		assert.Equal(t, http.StatusOK, resp.StatusCode)

		var count int
		assert.NoError(t, db.GetDB().QueryRow("SELECT COUNT(*) FROM user_nethlink WHERE user = ?", "testuser").Scan(&count))
		assert.Equal(t, 1, count)

		row, _ := readNethlinkRow(t, "testuser")
		assert.Equal(t, "1.5.0", row.NethlinkVersion)
		assert.Equal(t, "", row.OsType)
	})

	t.Run("empty body still records a heartbeat", func(t *testing.T) {
		resp := postNethlinkHeartbeat(t, token, nil)
		defer resp.Body.Close()
		assert.Equal(t, http.StatusOK, resp.StatusCode)

		_, found := readNethlinkRow(t, "testuser")
		assert.True(t, found)
	})

	t.Run("requires authentication", func(t *testing.T) {
		resp := postNethlinkHeartbeat(t, "", []byte(`{"extension":"92001"}`))
		defer resp.Body.Close()
		assert.Equal(t, http.StatusUnauthorized, resp.StatusCode)
	})

	_, err = db.GetDB().Exec("DELETE FROM user_nethlink WHERE user = ?", "testuser")
	assert.NoError(t, err)
}

// ** End of NethLink Heartbeat Endpoint Tests **

// ** Admin users Endpoint Tests **

// TestAdminUserEndpointsRequireSuperAdmin checks that the admin token and 2FA
// endpoints are behind the super admin authentication.
func TestAdminUserEndpointsRequireSuperAdmin(t *testing.T) {
	resetTestState()

	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	endpoints := []struct {
		method, path string
		authorized   int
	}{
		{"GET", "/admin/tokens/persistent/testuser/mobile-app", http.StatusOK},
		{"DELETE", "/admin/tokens/persistent/testuser/all", http.StatusNoContent},
		{"GET", "/admin/2fa/testuser", http.StatusOK},
		{"DELETE", "/admin/2fa/testuser", http.StatusNoContent},
	}

	for _, ep := range endpoints {
		for _, token := range []string{"", "wrong-token", "test-super-admin-token"} {
			req, _ := http.NewRequest(ep.method, testServerURL+ep.path, nil)
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			resp, err := http.DefaultClient.Do(req)
			assert.NoError(t, err)
			resp.Body.Close()

			expected := http.StatusUnauthorized
			if token == "test-super-admin-token" {
				expected = ep.authorized
			}
			assert.Equal(t, expected, resp.StatusCode, ep.method+" "+ep.path+" token="+token)
		}
	}
}

// ** End of Admin users Endpoint Tests **

// ** 2FA enforcement Tests **

// TestOTPRequiredForVerifiedRoutes checks that a token without OTP
// verification is refused outside the OTP verification route, and that the
// OTP is verified only for the user of the token.
func TestOTPRequiredForVerifiedRoutes(t *testing.T) {
	resetTestState()

	token := utils.PerformLogin(testServerURL)
	otpSecret := utils.Setup2FA(testServerURL, token, t)
	utils.Verify2FA(testServerURL, utils.GenerateOTP(otpSecret), token, t)

	// New login: the token has 2fa=true and otp_verified=false
	unverified := utils.PerformLogin(testServerURL)

	for _, path := range []string{"/2fa/status", "/2fa/status?x=/verify-otp", "/2fa/status?/verify-otp"} {
		req, _ := http.NewRequest("GET", testServerURL+path, nil)
		req.Header.Set("Authorization", "Bearer "+unverified)
		resp, err := http.DefaultClient.Do(req)
		assert.NoError(t, err)
		resp.Body.Close()
		assert.NotEqual(t, http.StatusOK, resp.StatusCode, path)
	}

	// The OTP is verified only for the user of the token
	jsonData, _ := json.Marshal(map[string]string{"username": "otheruser", "otp": utils.GenerateOTP(otpSecret)})
	req, _ := http.NewRequest("POST", testServerURL+"/2fa/verify-otp", bytes.NewBuffer(jsonData))
	req.Header.Set("Authorization", "Bearer "+unverified)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	assert.NoError(t, err)
	resp.Body.Close()
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
}

// ** End of 2FA enforcement Tests **

// TestRouterLogsKeepPathParametersOut checks, through the real router, that
// neither the access log nor the application log prints path parameters.
func TestRouterLogsKeepPathParametersOut(t *testing.T) {
	resetTestState()

	profFile := writeTempFileForTest(t, "profiles.json", `{"pb": {"id": "pb", "name": "Phonebook", "macro_permissions": {"phonebook": {"value": true, "permissions": []}}}}`)
	usersFile := writeTempFileForTest(t, "users.json", `{"logtest": {"profile_id": "pb"}}`)
	if err := store.InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}
	store.UserSessions["logtest"] = &models.UserSession{Username: "logtest", NethCTIToken: "logtest:token"}
	token, err := generateTestJWTWithCapabilities("logtest")
	assert.NoError(t, err)
	store.UserSessions["logtest"].JWTTokens = []string{token}

	// the access logger takes its writer when the router is built
	var accessLog, appLog bytes.Buffer
	previousWriter := gin.DefaultWriter
	gin.DefaultWriter = &accessLog
	previousOutput := logs.Logs.Writer()
	logs.Logs.SetOutput(&appLog)
	previousAverage := configuration.Config.GlobalRateLimitAverage
	previousBurst := configuration.Config.GlobalRateLimitBurst
	configuration.Config.GlobalRateLimitAverage = 1
	configuration.Config.GlobalRateLimitBurst = 1
	previousEndpoint := configuration.Config.V1ApiEndpoint
	t.Cleanup(func() {
		gin.DefaultWriter = previousWriter
		logs.Logs.SetOutput(previousOutput)
		configuration.Config.GlobalRateLimitAverage = previousAverage
		configuration.Config.GlobalRateLimitBurst = previousBurst
		configuration.Config.V1ApiEndpoint = previousEndpoint
	})
	router := createRouter()

	// every case uses its own client IP: the rate limiter counts per IP
	send := func(path, clientIP string, authenticated bool) int {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.RemoteAddr = clientIP + ":12345"
		if authenticated {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code
	}

	// authorized search, handled by the middleware (the result depends on the
	// phonebook database, which the test database may not have)
	code := send("/phonebook/search/mario%20rossi", "192.0.2.1", true)
	assert.NotContains(t, []int{http.StatusUnauthorized, http.StatusForbidden}, code)

	// rate limited request
	limited := false
	for i := 0; i < 5 && !limited; i++ {
		limited = send("/phonebook/search/luigi%20verdi", "192.0.2.2", false) == http.StatusTooManyRequests
	}
	assert.True(t, limited, "expected a 429 response")

	// V1 proxy failure: nothing listens on port 1
	configuration.Config.V1ApiEndpoint = "127.0.0.1:1"
	assert.Equal(t, http.StatusBadGateway, send("/phonebook/searchemail/zelinda.quarto@example.com", "192.0.2.3", true))

	// history request that cannot be built: the date ends with a literal "%"
	assert.Equal(t, http.StatusBadGateway, send("/history/calls?callType=user&username=logtest&from=20260101%25&to=20261201&textSearch=giulia%20neri", "192.0.2.4", true))
	assert.Contains(t, appLog.String(), "[ERROR][HISTORY] Failed to fetch legacy history")

	access, app := accessLog.String(), appLog.String()
	assert.Contains(t, access, `"/phonebook/search/:term"`)
	assert.Contains(t, access, `"/phonebook/searchemail/..."`)
	assert.Contains(t, app, "authorization success for user logtest. GET /phonebook/search/:term")
	assert.Contains(t, app, "rate limit exceeded for 192.0.2.2 on /phonebook/search/:term")
	assert.Contains(t, app, "request failed method=GET path=/phonebook/searchemail/...")
	for _, out := range []string{access, app} {
		for _, term := range []string{"mario", "rossi", "luigi", "verdi", "zelinda", "quarto", "example.com", "giulia", "neri", "20261201"} {
			assert.NotContains(t, out, term)
		}
	}
}

// ** Text to speech Tests **

// TestTTSRoutesRequireCTI checks that text to speech needs the CTI permission
// too, and that the message text does not end up in the log.
func TestTTSRoutesRequireCTI(t *testing.T) {
	previousSecret := configuration.Config.Secret_jwt
	configuration.Config.Secret_jwt = "test-tts-secret"
	middleware.ResetJWTMiddleware()
	previousLogger := logs.Logs
	var logBuffer bytes.Buffer
	logs.Logs = log.New(&logBuffer, "", 0)
	t.Cleanup(func() {
		configuration.Config.Secret_jwt = previousSecret
		middleware.ResetJWTMiddleware()
		logs.Logs = previousLogger
	})

	store.UserSessionInit()
	profilesJSON := `{
		"cti_off": {"id": "cti_off", "name": "CTI off", "macro_permissions": {
			"nethvoice_cti": {"value": false, "permissions": [{"id": "1", "name": "text_to_speech", "value": true}]}
		}},
		"cti_on": {"id": "cti_on", "name": "CTI on", "macro_permissions": {
			"nethvoice_cti": {"value": true, "permissions": [{"id": "1", "name": "text_to_speech", "value": true}]}
		}}
	}`
	usersJSON := `{"ctioff": {"profile_id": "cti_off"}, "ction": {"profile_id": "cti_on"}}`
	if err := store.InitProfiles(writeTempFileForTest(t, "profiles.json", profilesJSON), writeTempFileForTest(t, "users.json", usersJSON)); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	router := createRouter()
	for username, expected := range map[string]int{"ctioff": http.StatusForbidden, "ction": http.StatusBadRequest} {
		store.UserSessions[username] = &models.UserSession{Username: username}
		token, err := generateTestJWTWithCapabilities(username)
		assert.NoError(t, err)
		store.UserSessions[username].JWTTokens = []string{token}

		// No voice: a user allowed to generate gets a validation error
		req, _ := http.NewRequest("POST", "/tts/generate", strings.NewReader(`{"text":"Private greeting"}`))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		assert.Equal(t, expected, w.Code, username+": "+w.Body.String())

		req, _ = http.NewRequest("GET", "/tts/voices", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w = httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if username == "ctioff" {
			assert.Equal(t, http.StatusForbidden, w.Code, username)
		} else {
			assert.NotEqual(t, http.StatusForbidden, w.Code, username)
		}
	}

	assert.Contains(t, logBuffer.String(), "POST /tts/generate")
	assert.NotContains(t, logBuffer.String(), "Private greeting")
}

// ** End of Text to speech Tests **

func notificationRequest(t *testing.T, method, path, token, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, testServerURL+path, strings.NewReader(body))
	require.NoError(t, err)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	content, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return resp.StatusCode, string(content)
}

func TestNotificationRoutesRequireAuthentication(t *testing.T) {
	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}

	for _, route := range []string{
		"GET /notifications", "PATCH /notifications/1", "POST /notifications/read-all", "DELETE /notifications",
		"DELETE /notifications/1", "GET /notifications/preferences", "PUT /notifications/preferences",
		"POST /user/settings",
	} {
		method, path, _ := strings.Cut(route, " ")
		status, _ := notificationRequest(t, method, path, "", "{}")
		assert.Equal(t, http.StatusUnauthorized, status, route)
	}

	event := `{"event":"cdr","uniqueid":"1.1"}`
	for _, token := range []string{"", "wrong"} {
		status, _ := notificationRequest(t, "POST", "/admin/notifications/events", token, event)
		assert.Equal(t, http.StatusUnauthorized, status)
	}
	status, _ := notificationRequest(t, "POST", "/admin/notifications/events", "test-super-admin-token", event)
	assert.Equal(t, http.StatusAccepted, status)
}

func TestNotificationLifecycle(t *testing.T) {
	resetTestState()
	token := utils.PerformLogin(testServerURL)
	ctx := context.Background()
	_, err := db.GetDB().Exec(`CREATE TABLE IF NOT EXISTS user_settings (
		id int(11) NOT NULL auto_increment PRIMARY KEY,
		username varchar(50) NOT NULL,
		key_name varchar(50) NOT NULL,
		value MEDIUMTEXT default NULL,
		UNIQUE KEY username_key_name (username, key_name)
	) ENGINE=MyISAM DEFAULT CHARSET=utf8`)
	require.NoError(t, err)
	for _, username := range []string{"testuser", "otheruser"} {
		_, err := db.GetDB().Exec("DELETE FROM notifications WHERE username = ?", username)
		require.NoError(t, err)
		_, err = db.GetDB().Exec("DELETE FROM notification_preferences WHERE username = ?", username)
		require.NoError(t, err)
	}
	create := func(username string) int64 {
		n, created, err := notifications.Create(ctx, notifications.NewNotification{
			Username: username, Type: notifications.TypeMissedCall, DedupeKey: "1.1",
			Data: notifications.Data{Number: "0721000000"}, CreatedAt: time.Now(),
		})
		require.NoError(t, err)
		require.True(t, created)
		return n.ID
	}
	own, other := create("testuser"), create("otheruser")

	status, body := notificationRequest(t, "GET", "/notifications?category=calls", token, "")
	require.Equal(t, http.StatusOK, status, body)
	assert.Contains(t, body, fmt.Sprintf(`"id":%d`, own))
	assert.NotContains(t, body, fmt.Sprintf(`"id":%d,`, other))
	assert.Contains(t, body, `"unread_count":1`)

	for _, method := range []string{"PATCH", "DELETE"} {
		status, _ = notificationRequest(t, method, fmt.Sprintf("/notifications/%d", other), token, `{"read":true}`)
		assert.Equal(t, http.StatusNotFound, status, method)
	}
	status, body = notificationRequest(t, "PATCH", fmt.Sprintf("/notifications/%d", own), token, `{"read":true}`)
	require.Equal(t, http.StatusOK, status, body)
	assert.Contains(t, body, `"read":true`)
	status, body = notificationRequest(t, "DELETE", fmt.Sprintf("/notifications/%d", own), token, "")
	require.Equal(t, http.StatusOK, status, body)
	status, _ = notificationRequest(t, "DELETE", fmt.Sprintf("/notifications/%d", own), token, "")
	assert.Equal(t, http.StatusNotFound, status)

	status, body = notificationRequest(t, "PUT", "/notifications/preferences", token, `{"hide_details":true}`)
	require.Equal(t, http.StatusOK, status, body)
	status, body = notificationRequest(t, "GET", "/notifications/preferences", token, "")
	require.Equal(t, http.StatusOK, status, body)
	assert.Contains(t, body, `"hide_details":true`)

	remaining, err := notifications.UnreadCount(ctx, "otheruser")
	require.NoError(t, err)
	assert.Equal(t, 1, remaining)
}

func TestNotificationEventsAreNotRateLimited(t *testing.T) {
	average, burst := configuration.Config.GlobalRateLimitAverage, configuration.Config.GlobalRateLimitBurst
	t.Cleanup(func() {
		configuration.Config.GlobalRateLimitAverage, configuration.Config.GlobalRateLimitBurst = average, burst
	})
	configuration.Config.GlobalRateLimitAverage, configuration.Config.GlobalRateLimitBurst = 1, 2
	configuration.Config.SuperAdminToken = "test-super-admin-token"
	configuration.Config.SuperAdminAllowedIPs = []string{"127.0.0.1"}
	router := createRouter()
	serve := func(path, token, body string) int {
		req := httptest.NewRequest("POST", path, strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:40000"
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code
	}

	for range 10 {
		require.Equal(t, http.StatusAccepted, serve("/admin/notifications/events", "test-super-admin-token", `{"event":"cdr","uniqueid":"1.1"}`))
	}
	assert.Equal(t, http.StatusUnauthorized, serve("/admin/notifications/events", "wrong", `{}`))
	large := `{"event":"cdr","uniqueid":"` + strings.Repeat("1", 64<<10) + `"}`
	assert.Equal(t, http.StatusBadRequest, serve("/admin/notifications/events", "test-super-admin-token", large))

	var codes []int
	for range 3 {
		codes = append(codes, serve("/admin/reload/profiles", "wrong", ""))
	}
	assert.Equal(t, []int{http.StatusUnauthorized, http.StatusUnauthorized, http.StatusTooManyRequests}, codes)
}
