/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"database/sql"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
)

const (
	testDomainAdminHash = "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3"
	testLocalAdminHash  = "7c4a8d09ca3762af61e59520943dc26494f8941b"
)

var testDomainAdminNow = time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)

func issuedAgo(d time.Duration) sql.NullString {
	return sql.NullString{String: testDomainAdminNow.Add(-d).Format("2006-01-02 15:04:05"), Valid: true}
}

func setupDomainAdmins(t *testing.T, accounts map[string]domainAdminAccount) *int {
	t.Helper()
	gin.SetMode(gin.TestMode)
	resetSupportFailures(t)
	origSecret := configuration.Config.NethVoiceSecretKey
	origLookup, origAdmin, origNow := lookupDomainAdmin, lookupAdminSHA1, domainAdminNow
	t.Cleanup(func() {
		configuration.Config.NethVoiceSecretKey = origSecret
		lookupDomainAdmin, lookupAdminSHA1, domainAdminNow = origLookup, origAdmin, origNow
	})
	configuration.Config.NethVoiceSecretKey = "secret"
	lookups := 0
	lookupDomainAdmin = func(username string) (domainAdminAccount, error) {
		lookups++
		if username == "broken" {
			return domainAdminAccount{}, errors.New("connection refused")
		}
		account, ok := accounts[username]
		if !ok {
			return domainAdminAccount{}, errUserNotFound
		}
		return account, nil
	}
	lookupAdminSHA1 = func() (string, error) { return testLocalAdminHash, nil }
	domainAdminNow = func() time.Time { return testDomainAdminNow }
	return &lookups
}

func domainAdminContext(method, path, user, secretKey string) *gin.Context {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(method, path, nil)
	c.Request.RemoteAddr = "192.0.2.20:1234"
	c.Request.Header.Set("User", user)
	c.Request.Header.Set("Secretkey", secretKey)
	return c
}

func domainAdminKey(user string) string {
	return computeFreePBXSecretKey(user, testDomainAdminHash, "secret")
}

func TestDomainAdminSectionLevels(t *testing.T) {
	require.Equal(t, map[string]string{"superadmin": "write"}, domainAdminSectionLevels("*"))
	require.Equal(t, map[string]string{"superadmin": "write"}, domainAdminSectionLevels("nethvoice:superadmin"))
	require.Equal(t, map[string]string{"users": "write", "trunks": "read"}, domainAdminSectionLevels("nethvoice:users; nethvoice:trunks:read;nethvoice:unknown"))
	require.Empty(t, domainAdminSectionLevels(""))
	require.Empty(t, domainAdminSectionLevels("users;superadmin;nethvoice:*"))
}

func TestDomainAdminKeyExpired(t *testing.T) {
	require.False(t, domainAdminKeyExpired(issuedAgo(time.Hour), testDomainAdminNow))
	require.False(t, domainAdminKeyExpired(issuedAgo(domainAdminKeyLifetime-time.Second), testDomainAdminNow))
	require.True(t, domainAdminKeyExpired(issuedAgo(domainAdminKeyLifetime), testDomainAdminNow))
	require.True(t, domainAdminKeyExpired(sql.NullString{}, testDomainAdminNow))
	require.True(t, domainAdminKeyExpired(sql.NullString{String: "", Valid: true}, testDomainAdminNow))
	require.True(t, domainAdminKeyExpired(sql.NullString{String: "yesterday", Valid: true}, testDomainAdminNow))
}

func TestDomainAdminAPIPermissions(t *testing.T) {
	cases := []struct {
		sections string
		method   string
		path     string
		allowed  bool
	}{
		{"nethvoice:superadmin", http.MethodGet, "/user/endpoints/all", true},
		{"nethvoice:superadmin", http.MethodPost, "/dbconn/test", true},
		{"nethvoice:superadmin", http.MethodPost, "/custcard/preview", true},
		{"nethvoice:superadmin", http.MethodPost, "/user/presence", true},
		{"nethvoice:dashboard;nethvoice:users;nethvoice:trunks;nethvoice:routes;nethvoice:phones;nethvoice:agents;nethvoice:integrations", http.MethodGet, "/user/endpoints/all", true},
		{"nethvoice:dashboard;nethvoice:users;nethvoice:trunks;nethvoice:routes;nethvoice:phones;nethvoice:agents;nethvoice:integrations", http.MethodPost, "/dbconn/test", false},
		{"nethvoice:dashboard;nethvoice:users;nethvoice:trunks;nethvoice:routes;nethvoice:phones;nethvoice:agents;nethvoice:integrations", http.MethodPost, "/custcard/preview", false},
		{"nethvoice:dashboard:read", http.MethodGet, "/astproxy/extensions", true},
		{"nethvoice:dashboard:read", http.MethodGet, "/astproxy/trunks", true},
		{"nethvoice:dashboard:read", http.MethodGet, "/user/endpoints/all", true},
		{"nethvoice:dashboard:read", http.MethodPost, "/user/presence", false},
		{"nethvoice:dashboard", http.MethodPost, "/user/presence", true},
		{"nethvoice:users", http.MethodGet, "/astproxy/extension/201", true},
		{"nethvoice:users", http.MethodGet, "/astproxy/trunks", false},
		{"nethvoice:phones:read", http.MethodGet, "/astproxy/extensions", true},
		{"nethvoice:phones", http.MethodGet, "/user/endpoints/all", false},
		{"nethvoice:trunks:read", http.MethodGet, "/astproxy/trunk/2001", true},
		{"nethvoice:trunks", http.MethodGet, "/astproxy/extensions", false},
		{"nethvoice:trunks", http.MethodPost, "/astproxy/trunks", false},
		{"nethvoice:integrations", http.MethodPost, "/dbconn/test", false},
		{"nethvoice:integrations", http.MethodPost, "/custcard/preview", false},
		{"nethvoice:routes;nethvoice:agents", http.MethodGet, "/astproxy/extensions", false},
		{"", http.MethodGet, "/astproxy/extensions", false},
	}
	for _, tc := range cases {
		allowed := domainAdminAllowed(domainAdminSectionLevels(tc.sections), domainAdminAPIAccess(tc.method, tc.path))
		require.Equal(t, tc.allowed, allowed, "%s %s %s", tc.sections, tc.method, tc.path)
	}
}

func TestIsDomainAdminFreePBXRequest(t *testing.T) {
	gin.SetMode(gin.TestMode)
	require.True(t, IsDomainAdminFreePBXRequest(domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", "key")))
	require.False(t, IsDomainAdminFreePBXRequest(domainAdminContext(http.MethodGet, "/astproxy/trunks", "admin", "key")))
	require.False(t, IsDomainAdminFreePBXRequest(domainAdminContext(http.MethodGet, "/astproxy/trunks", "support-neth-1", "key")))
	require.False(t, IsDomainAdminFreePBXRequest(domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", "")))
	require.False(t, IsDomainAdminFreePBXRequest(domainAdminContext(http.MethodGet, "/astproxy/trunks", "", "key")))
	withJWT := domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", "key")
	withJWT.Request.Header.Set("Authorization", "Bearer token")
	require.False(t, IsDomainAdminFreePBXRequest(withJWT))
}

func TestAuthorizeDomainAdminFreePBXRequest(t *testing.T) {
	lookups := setupDomainAdmins(t, map[string]domainAdminAccount{
		"administrator": {SHA1: testDomainAdminHash, Sections: "nethvoice:superadmin", KeyIssuedAt: issuedAgo(time.Hour)},
		"trunker":       {SHA1: testDomainAdminHash, Sections: "nethvoice:trunks:read", KeyIssuedAt: issuedAgo(time.Hour)},
		"expired":       {SHA1: testDomainAdminHash, Sections: "nethvoice:superadmin", KeyIssuedAt: issuedAgo(13 * time.Hour)},
		"revoked":       {SHA1: testDomainAdminHash, Sections: "nethvoice:superadmin"},
		"nohash":        {SHA1: "", Sections: "nethvoice:superadmin", KeyIssuedAt: issuedAgo(time.Hour)},
	})

	c := domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", domainAdminKey("administrator"))
	require.Equal(t, http.StatusOK, AuthorizeDomainAdminFreePBXRequest(c, "/astproxy/trunks"))
	require.Equal(t, "admin", c.Request.Header.Get("User"))
	require.Equal(t, "admin", c.Request.Header.Get("Authorization-User"))
	require.Equal(t, computeFreePBXSecretKey("admin", testLocalAdminHash, "secret"), c.Request.Header.Get("Secretkey"))
	_, filtered := c.Get(v1ResponseFilterKey)
	require.False(t, filtered)

	c = domainAdminContext(http.MethodGet, "/user/endpoints/all", "administrator", domainAdminKey("administrator"))
	require.Equal(t, http.StatusOK, AuthorizeDomainAdminFreePBXRequest(c, "/user/endpoints/all"))
	_, filtered = c.Get(v1ResponseFilterKey)
	require.False(t, filtered, "a superadmin reads the CTI answer as the local admin does")

	c = domainAdminContext(http.MethodGet, "/astproxy/trunks", "trunker", domainAdminKey("trunker"))
	require.Equal(t, http.StatusOK, AuthorizeDomainAdminFreePBXRequest(c, "/astproxy/trunks"))

	denied := []struct {
		name   string
		method string
		path   string
		user   string
		key    string
		status int
	}{
		{"wrong key", http.MethodGet, "/astproxy/trunks", "administrator", "bad", http.StatusUnauthorized},
		{"key of another user", http.MethodGet, "/astproxy/trunks", "trunker", domainAdminKey("administrator"), http.StatusUnauthorized},
		{"expired key", http.MethodGet, "/astproxy/trunks", "expired", domainAdminKey("expired"), http.StatusUnauthorized},
		{"revoked key", http.MethodGet, "/astproxy/trunks", "revoked", domainAdminKey("revoked"), http.StatusUnauthorized},
		{"no password hash", http.MethodGet, "/astproxy/trunks", "nohash", computeFreePBXSecretKey("nohash", "", "secret"), http.StatusUnauthorized},
		{"local account", http.MethodGet, "/astproxy/trunks", "localadmin", domainAdminKey("localadmin"), http.StatusUnauthorized},
		{"database unreachable", http.MethodGet, "/astproxy/trunks", "broken", domainAdminKey("broken"), http.StatusUnauthorized},
		{"missing section", http.MethodGet, "/astproxy/extensions", "trunker", domainAdminKey("trunker"), http.StatusForbidden},
		{"read only section", http.MethodPost, "/user/presence", "trunker", domainAdminKey("trunker"), http.StatusForbidden},
	}
	for _, tc := range denied {
		resetSupportFailures(t)
		c := domainAdminContext(tc.method, tc.path, tc.user, tc.key)
		require.Equal(t, tc.status, AuthorizeDomainAdminFreePBXRequest(c, tc.path), tc.name)
		require.Equal(t, tc.user, c.Request.Header.Get("User"), tc.name)
		require.Equal(t, tc.key, c.Request.Header.Get("Secretkey"), tc.name)
		require.Empty(t, c.Request.Header.Get("Authorization-User"), tc.name)
	}

	*lookups = 0
	require.Equal(t, http.StatusUnauthorized, AuthorizeDomainAdminFreePBXRequest(
		domainAdminContext(http.MethodGet, "/astproxy/trunks", "x' OR 1=1 --", "key"), "/astproxy/trunks"))
	require.Equal(t, http.StatusUnauthorized, AuthorizeDomainAdminFreePBXRequest(
		domainAdminContext(http.MethodGet, "/astproxy/trunks", strings.Repeat("a", 191), "key"), "/astproxy/trunks"))
	require.Zero(t, *lookups)

	configuration.Config.NethVoiceSecretKey = ""
	require.Equal(t, http.StatusUnauthorized, AuthorizeDomainAdminFreePBXRequest(
		domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", computeFreePBXSecretKey("administrator", testDomainAdminHash, "")), "/astproxy/trunks"))
	configuration.Config.NethVoiceSecretKey = "secret"

	lookupAdminSHA1 = func() (string, error) { return "", errUserNotFound }
	require.Equal(t, http.StatusUnauthorized, AuthorizeDomainAdminFreePBXRequest(
		domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", domainAdminKey("administrator")), "/astproxy/trunks"))
}

func TestDomainAdminPresenceOnlySetsOnline(t *testing.T) {
	setupDomainAdmins(t, map[string]domainAdminAccount{
		"administrator": {SHA1: testDomainAdminHash, Sections: "nethvoice:superadmin", KeyIssuedAt: issuedAgo(time.Hour)},
		"dasher":        {SHA1: testDomainAdminHash, Sections: "nethvoice:dashboard", KeyIssuedAt: issuedAgo(time.Hour)},
	})
	presence := func(user, target, body string) (int, string) {
		resetSupportFailures(t)
		c := domainAdminContext(http.MethodPost, target, user, domainAdminKey(user))
		c.Request.Body = io.NopCloser(strings.NewReader(body))
		status := AuthorizeDomainAdminFreePBXRequest(c, "/user/presence")
		forwarded, _ := io.ReadAll(c.Request.Body)
		return status, string(forwarded)
	}

	online := `{"username":"giacomo","status":"online"}`
	status, forwarded := presence("dasher", "/user/presence", online)
	require.Equal(t, http.StatusOK, status)
	require.Equal(t, online, forwarded, "the CTI server gets the body as it was sent")

	for _, body := range []string{
		`{"username":"giacomo","status":"callforward","to":"0000000000"}`,
		`{"username":"giacomo","status":"dnd"}`,
		`{"username":"giacomo","status":"online","status":"voicemail"}`,
		`{"username":"giacomo"}`,
		`username=giacomo&status=online`,
		``,
	} {
		status, _ := presence("dasher", "/user/presence", body)
		require.Equal(t, http.StatusForbidden, status, body)
	}
	status, _ = presence("dasher", "/user/presence?status=callforward&to=0000000000", online)
	require.Equal(t, http.StatusForbidden, status, "query parameters reach the CTI server too")

	status, _ = presence("administrator", "/user/presence", `{"username":"giacomo","status":"callforward","to":"0000000000"}`)
	require.Equal(t, http.StatusOK, status)
}

func TestAuthorizeDomainAdminThrottled(t *testing.T) {
	setupDomainAdmins(t, map[string]domainAdminAccount{
		"administrator": {SHA1: testDomainAdminHash, Sections: "nethvoice:superadmin", KeyIssuedAt: issuedAgo(time.Hour)},
	})
	for i := 0; i < supportMaxFailures; i++ {
		require.Equal(t, http.StatusUnauthorized, AuthorizeDomainAdminFreePBXRequest(
			domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", "bad"), "/astproxy/trunks"))
	}
	require.Equal(t, http.StatusTooManyRequests, AuthorizeDomainAdminFreePBXRequest(
		domainAdminContext(http.MethodGet, "/astproxy/trunks", "administrator", domainAdminKey("administrator")), "/astproxy/trunks"))
}

func TestDomainAdminEndpointsWithoutSecrets(t *testing.T) {
	setupDomainAdmins(t, map[string]domainAdminAccount{
		"administrator": {SHA1: testDomainAdminHash, Sections: "nethvoice:superadmin", KeyIssuedAt: issuedAgo(time.Hour)},
		"operator":      {SHA1: testDomainAdminHash, Sections: "nethvoice:dashboard:read", KeyIssuedAt: issuedAgo(time.Hour)},
	})
	upstream := `{"user1":{"name":"User One","presence":"online","username":"user1","endpoints":{"extension":[{"id":"201","type":"physical"},{"id":"91201","type":"webrtc","secret":"webrtc-secret-value","username":"91201","auth":{"Password":"nested-secret"}}],"mainextension":[{"id":"201"}]}}}`
	var gotUser, gotEncoding string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotUser = r.Header.Get("User")
		gotEncoding = r.Header.Get("Accept-Encoding")
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(upstream))
	}))
	t.Cleanup(srv.Close)
	configuration.Config.V1Protocol = "http"
	configuration.Config.V1ApiEndpoint = strings.TrimPrefix(srv.URL, "http://")
	configuration.Config.V1ApiPath = "/webrest"

	call := func(user string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/user/endpoints/all", nil)
		c.Request.RemoteAddr = "192.0.2.21:1234"
		c.Request.Header.Set("User", user)
		c.Request.Header.Set("Secretkey", domainAdminKey(user))
		c.Request.Header.Set("Accept-Encoding", "br")
		require.Equal(t, http.StatusOK, AuthorizeDomainAdminFreePBXRequest(c, "/user/endpoints/all"))
		ProxyV1Request(c, "/user/endpoints/all", false)
		return w
	}

	w := call("operator")
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "admin", gotUser)
	require.NotEqual(t, "br", gotEncoding)
	body := w.Body.String()
	require.NotContains(t, body, "webrtc-secret-value")
	require.NotContains(t, body, "nested-secret")
	require.Contains(t, body, `"type":"webrtc"`)
	require.Contains(t, body, `"name":"User One"`)

	w = call("administrator")
	require.Equal(t, http.StatusOK, w.Code)
	require.JSONEq(t, upstream, w.Body.String())

	upstream = `not json`
	w = call("operator")
	require.Equal(t, http.StatusBadGateway, w.Code)
	require.NotContains(t, w.Body.String(), "not json")
}
