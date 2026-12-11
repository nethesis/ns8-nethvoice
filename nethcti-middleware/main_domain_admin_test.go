/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package main

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/methods"
)

func freePBXKey(user, hash, secret string) string {
	sum := sha1.Sum([]byte(user + hash + secret))
	return hex.EncodeToString(sum[:])
}

func TestFreePBXAPIsForDomainAdmins(t *testing.T) {
	resetTestState()
	const (
		secret     = "test-nethvoice-secret"
		adminHash  = "7c4a8d09ca3762af61e59520943dc26494f8941b"
		domainHash = "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3"
	)
	fresh := time.Now().UTC().Add(-time.Hour).Format("2006-01-02 15:04:05")
	stale := time.Now().UTC().Add(-13 * time.Hour).Format("2006-01-02 15:04:05")
	sections := map[string][2]string{
		"administrator": {"nethvoice:superadmin", fresh},
		"trunker":       {"nethvoice:trunks:read", fresh},
		"expired":       {"nethvoice:superadmin", stale},
	}
	restore := methods.SetDomainAdminLookupForTest(func(username string) (string, string, string, error) {
		account, ok := sections[username]
		if !ok {
			return "", "", "", errors.New("user not found")
		}
		return domainHash, account[0], account[1], nil
	}, func() (string, error) { return adminHash, nil })
	defer restore()

	var mu sync.Mutex
	var received []http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		received = append(received, r.Header.Clone())
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"path":"` + r.URL.Path + `"}`))
	}))
	defer upstream.Close()

	origSecret, origEndpoint := configuration.Config.NethVoiceSecretKey, configuration.Config.V1ApiEndpoint
	configuration.Config.NethVoiceSecretKey = secret
	configuration.Config.V1ApiEndpoint = strings.TrimPrefix(upstream.URL, "http://")
	defer func() {
		configuration.Config.NethVoiceSecretKey = origSecret
		configuration.Config.V1ApiEndpoint = origEndpoint
	}()

	adminKey := freePBXKey("admin", adminHash, secret)
	cases := []struct {
		name, method, path, user, key string
		status                        int
	}{
		{"local admin keeps working", http.MethodGet, "/astproxy/trunks", "admin", adminKey, http.StatusOK},
		{"superadmin domain admin reads the extensions", http.MethodGet, "/astproxy/extensions", "administrator", freePBXKey("administrator", domainHash, secret), http.StatusOK},
		{"superadmin domain admin reads the users", http.MethodGet, "/user/endpoints/all", "administrator", freePBXKey("administrator", domainHash, secret), http.StatusOK},
		{"superadmin domain admin tests a database", http.MethodPost, "/dbconn/test", "administrator", freePBXKey("administrator", domainHash, secret), http.StatusOK},
		{"trunks admin reads the trunks", http.MethodGet, "/astproxy/trunks", "trunker", freePBXKey("trunker", domainHash, secret), http.StatusOK},
		{"trunks admin cannot read the extensions", http.MethodGet, "/astproxy/extensions", "trunker", freePBXKey("trunker", domainHash, secret), http.StatusForbidden},
		{"wrong key", http.MethodGet, "/astproxy/trunks", "administrator", freePBXKey("administrator", adminHash, secret), http.StatusUnauthorized},
		{"expired session", http.MethodGet, "/astproxy/trunks", "expired", freePBXKey("expired", domainHash, secret), http.StatusUnauthorized},
		{"unknown account", http.MethodGet, "/astproxy/trunks", "nobody", freePBXKey("nobody", domainHash, secret), http.StatusUnauthorized},
		{"domain admin outside the FreePBX APIs", http.MethodGet, "/user/me", "administrator", freePBXKey("administrator", domainHash, secret), http.StatusUnauthorized},
		{"domain admin on a path below an allowed API", http.MethodGet, "/astproxy/extension/201/../../user/me", "administrator", freePBXKey("administrator", domainHash, secret), http.StatusUnauthorized},
	}
	for _, tc := range cases {
		mu.Lock()
		received = nil
		mu.Unlock()
		req, _ := http.NewRequest(tc.method, testServerURL+tc.path, nil)
		req.Header.Set("User", tc.user)
		req.Header.Set("Secretkey", tc.key)
		resp, err := http.DefaultClient.Do(req)
		if !assert.NoError(t, err, tc.name) {
			continue
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		assert.Equal(t, tc.status, resp.StatusCode, tc.name)

		mu.Lock()
		got := received
		mu.Unlock()
		if tc.status != http.StatusOK {
			assert.Empty(t, got, tc.name)
			continue
		}
		if assert.Len(t, got, 1, tc.name) {
			assert.Equal(t, "admin", got[0].Get("User"), tc.name)
			assert.Equal(t, adminKey, got[0].Get("Secretkey"), tc.name)
			assert.Equal(t, "admin", got[0].Get("Authorization-User"), tc.name)
		}
	}
}
