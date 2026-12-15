/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/store"
)

// TestSatelliteSchemaMissingIsLoggedOnce checks that the missing schema
// warning is logged on the first request only, while every request keeps
// getting the same response.
func TestSatelliteSchemaMissingIsLoggedOnce(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store.UserSessionInit()
	store.UserSessions["alice"] = &models.UserSession{Username: "alice", NethCTIToken: "token"}

	configuration.Config.SatellitePgSQLHost = "test"
	configuration.Config.SatellitePgSQLPort = "5432"
	configuration.Config.SatellitePgSQLDB = "test"
	configuration.Config.SatellitePgSQLUser = "test"

	originalGetUserInfo := getUserInfoFunc
	originalCheck := checkUserParticipationFunc
	originalCheckByLinkedID := checkUserParticipationByLinkedIDFunc
	originalFetch := fetchSummaryStateFunc
	defer func() {
		getUserInfoFunc = originalGetUserInfo
		checkUserParticipationFunc = originalCheck
		checkUserParticipationByLinkedIDFunc = originalCheckByLinkedID
		fetchSummaryStateFunc = originalFetch
	}()

	getUserInfoFunc = func(string) (*UserInfo, error) {
		return &UserInfo{PhoneNumbers: []string{"100"}}, nil
	}
	checkUserParticipationFunc = func(string, []string) (bool, error) {
		return true, nil
	}
	checkUserParticipationByLinkedIDFunc = func(string, []string) (bool, error) {
		return true, nil
	}
	fetchSummaryStateFunc = func(string) (string, bool, bool, bool, error) {
		return "", false, false, false, &pgconn.PgError{Code: "42P01", Message: `relation "transcripts" does not exist`}
	}

	if logs.Logs == nil {
		logs.Init("nethcti-test")
	}
	var buf strings.Builder
	previous := logs.Logs.Writer()
	logs.Logs.SetOutput(&buf)
	defer logs.Logs.SetOutput(previous)
	satelliteSchemaMissingOnce = sync.Once{}

	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("JWT_PAYLOAD", jwtv5.MapClaims{"id": "alice"})
		c.Next()
	})
	router.HEAD("/summary/:uniqueid", CheckSummaryByUniqueID)

	for i := 0; i < 3; i++ {
		w := httptest.NewRecorder()
		req, _ := http.NewRequest("HEAD", "/summary/abc123", nil)
		router.ServeHTTP(w, req)
		if w.Code != http.StatusNotFound {
			t.Fatalf("request %d: expected 404 not found, got %d", i, w.Code)
		}
	}

	if n := strings.Count(buf.String(), "Satellite schema is not initialized"); n != 1 {
		t.Fatalf("expected the warning once, got %d times:\n%s", n, buf.String())
	}
}
