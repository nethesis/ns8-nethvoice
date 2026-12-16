/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/models"
)

func usePersistenceDir(t *testing.T) string {
	dir := t.TempDir()
	InitPersistence(dir)
	t.Cleanup(func() {
		persistenceMutex.Lock()
		persistencePath = ""
		persistenceMutex.Unlock()
	})
	return dir
}

func TestMarkIntegrationUseThrottlesPerAudience(t *testing.T) {
	UserSessions = map[string]*models.UserSession{"mario": {Username: "mario"}}
	start := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

	require.True(t, markIntegrationUse("mario", "phone-island", start))
	require.Equal(t, start.Unix(), UserSessions["mario"].IntegrationLastUsed["phone-island"])

	require.False(t, markIntegrationUse("mario", "phone-island", start.Add(4*time.Minute)))
	require.Equal(t, start.Unix(), UserSessions["mario"].IntegrationLastUsed["phone-island"])

	require.True(t, markIntegrationUse("mario", "nethlink", start.Add(4*time.Minute)))
	require.True(t, markIntegrationUse("mario", "phone-island", start.Add(5*time.Minute)))
	require.Equal(t, start.Add(5*time.Minute).Unix(), UserSessions["mario"].IntegrationLastUsed["phone-island"])

	require.True(t, markIntegrationUse("mario", "phone-island", start.Add(-time.Hour)))
	require.Equal(t, start.Add(-time.Hour).Unix(), UserSessions["mario"].IntegrationLastUsed["phone-island"])
}

func TestMarkIntegrationUseIgnoresOtherTokensAndUsers(t *testing.T) {
	UserSessions = map[string]*models.UserSession{"mario": {Username: "mario"}}
	now := time.Now()

	require.False(t, markIntegrationUse("mario", "", now))
	require.False(t, markIntegrationUse("mario", "admin", now))
	require.False(t, markIntegrationUse("luigi", "mobile-app", now))
	require.Nil(t, UserSessions["mario"].IntegrationLastUsed)
	require.NotContains(t, UserSessions, "luigi")
}

func TestMarkIntegrationUseStoresUTCSeconds(t *testing.T) {
	UserSessions = map[string]*models.UserSession{"mario": {Username: "mario"}}
	rome := time.FixedZone("CET", 3600)
	local := time.Date(2026, 12, 1, 11, 0, 0, 0, rome)

	require.True(t, markIntegrationUse("mario", "chat-island", local))
	require.Equal(t, time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC).Unix(), UserSessions["mario"].IntegrationLastUsed["chat-island"])
}

func TestIntegrationUseSurvivesSaveAndLoad(t *testing.T) {
	usePersistenceDir(t)
	UserSessions = map[string]*models.UserSession{
		"mario": {Username: "mario", JWTTokens: []string{"a"}, NethCTIToken: "mario:x",
			IntegrationLastUsed: map[string]int64{"mobile-app": 1764583200, "nethlink": 1764586800}},
		"luigi": {Username: "luigi", JWTTokens: []string{"b"}, NethCTIToken: "luigi:y"},
	}
	require.NoError(t, SaveSessions())

	UserSessions = map[string]*models.UserSession{}
	require.NoError(t, LoadSessions())
	require.Equal(t, map[string]int64{"mobile-app": 1764583200, "nethlink": 1764586800}, UserSessions["mario"].IntegrationLastUsed)
	require.Nil(t, UserSessions["luigi"].IntegrationLastUsed)
	require.Equal(t, []string{"b"}, UserSessions["luigi"].JWTTokens)
}

func TestLoadSessionsWithoutIntegrationUse(t *testing.T) {
	dir := usePersistenceDir(t)
	old := `[{"username": "mario", "jwt_tokens": ["a"], "nethcti_token": "mario:x"}]`
	require.NoError(t, os.WriteFile(filepath.Join(dir, "sessions.json"), []byte(old), 0600))

	UserSessions = map[string]*models.UserSession{}
	require.NoError(t, LoadSessions())
	require.Equal(t, []string{"a"}, UserSessions["mario"].JWTTokens)
	require.Nil(t, UserSessions["mario"].IntegrationLastUsed)

	require.True(t, markIntegrationUse("mario", "mobile-app", time.Now()))
	require.NoError(t, SaveSessions())
	data, err := os.ReadFile(filepath.Join(dir, "sessions.json"))
	require.NoError(t, err)
	require.Contains(t, string(data), `"integration_last_used"`)
}

func TestRecordIntegrationUsePersistsInBackground(t *testing.T) {
	dir := usePersistenceDir(t)
	UserSessions = map[string]*models.UserSession{"mario": {Username: "mario", JWTTokens: []string{"a"}}}

	RecordIntegrationUse("mario", map[string]interface{}{"id": "mario", "aud": "phone-island"})

	require.Eventually(t, func() bool {
		data, err := os.ReadFile(filepath.Join(dir, "sessions.json"))
		return err == nil && strings.Contains(string(data), `"integration_last_used"`) && strings.Contains(string(data), `"phone-island"`)
	}, 5*time.Second, 20*time.Millisecond)
}

func TestRecordIntegrationUseIgnoresLoginTokens(t *testing.T) {
	dir := usePersistenceDir(t)
	UserSessions = map[string]*models.UserSession{"mario": {Username: "mario"}}

	RecordIntegrationUse("mario", map[string]interface{}{"id": "mario"})

	require.Nil(t, UserSessions["mario"].IntegrationLastUsed)
	time.Sleep(50 * time.Millisecond)
	_, err := os.Stat(filepath.Join(dir, "sessions.json"))
	require.True(t, os.IsNotExist(err))
}

func TestGetSessionCopiesIntegrationUse(t *testing.T) {
	UserSessions = map[string]*models.UserSession{
		"mario": {Username: "mario", IntegrationLastUsed: map[string]int64{"nethlink": 1}},
	}

	session, ok := GetSession("mario")
	require.True(t, ok)
	session.IntegrationLastUsed["nethlink"] = 2

	require.Equal(t, int64(1), UserSessions["mario"].IntegrationLastUsed["nethlink"])
}
