/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/notifications"
	"github.com/nethesis/nethcti-middleware/store"
)

type published struct {
	username string
	action   notifications.Action
	id       int64
	alert    bool
}

func swap[T any](t *testing.T, target *T, value T) {
	t.Helper()
	original := *target
	*target = value
	t.Cleanup(func() { *target = original })
}

func capturePublished(t *testing.T) *[]published {
	events := &[]published{}
	swap(t, &publishNotificationFunc, func(_ context.Context, username string, action notifications.Action, n *notifications.Notification, alert bool) {
		event := published{username: username, action: action, alert: alert}
		if n != nil {
			event.id = n.ID
		}
		*events = append(*events, event)
	})
	return events
}

func serveNotifications(username, method, target, body string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("JWT_PAYLOAD", jwtv5.MapClaims{"id": username})
		c.Next()
	})
	router.GET("/notifications", ListNotifications)
	router.PATCH("/notifications/:id", UpdateNotification)
	router.POST("/notifications/read-all", ReadAllNotifications)
	router.DELETE("/notifications", ClearNotifications)
	router.DELETE("/notifications/:id", DeleteNotification)
	router.GET("/notifications/preferences", GetNotificationPreferences)
	router.PUT("/notifications/preferences", UpdateNotificationPreferences)
	router.POST("/user/settings", SaveUserSettings)
	router.POST("/admin/notifications/events", AdminNotificationEvent)

	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer token")
	router.ServeHTTP(w, req)
	return w
}

func TestNotificationListPassesFilters(t *testing.T) {
	var got []any
	swap(t, &listNotificationsFunc, func(_ context.Context, username, category, cursor string, limit int) (notifications.Page, error) {
		got = []any{username, category, cursor, limit}
		return notifications.Page{Notifications: []notifications.Notification{{ID: 4, Type: notifications.TypeVoicemail}}, UnreadCount: 1, NextCursor: "10-4"}, nil
	})

	w := serveNotifications("alice", "GET", "/notifications?category=voicemail&cursor=20-9&limit=5&username=bob", "")

	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, []any{"alice", "voicemail", "20-9", 5}, got)
	var response struct {
		Code    int                `json:"code"`
		Message string             `json:"message"`
		Data    notifications.Page `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &response))
	assert.Equal(t, 200, response.Code)
	assert.Equal(t, "success", response.Message)
	require.Len(t, response.Data.Notifications, 1)
	assert.Equal(t, int64(4), response.Data.Notifications[0].ID)
	assert.Equal(t, "10-4", response.Data.NextCursor)
}

func TestNotificationListErrors(t *testing.T) {
	var failure error
	swap(t, &listNotificationsFunc, func(context.Context, string, string, string, int) (notifications.Page, error) {
		return notifications.Page{}, failure
	})

	assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "GET", "/notifications?limit=ten", "").Code)

	for _, failure = range []error{notifications.ErrInvalidCategory, notifications.ErrInvalidCursor} {
		assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "GET", "/notifications", "").Code, failure)
	}

	failure = errors.New("table is broken")
	w := serveNotifications("alice", "GET", "/notifications", "")
	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.NotContains(t, w.Body.String(), "broken")
}

func TestNotificationRoutesRejectAnEmptyUsername(t *testing.T) {
	touched := false
	swap(t, &getNotificationPreferencesFunc, func(context.Context, string) (notifications.Preferences, error) {
		touched = true
		return notifications.Preferences{}, nil
	})
	swap(t, &saveNotificationPreferencesFunc, func(context.Context, string, notifications.Preferences) error {
		touched = true
		return nil
	})

	for _, username := range []string{"", "  "} {
		assert.Equal(t, http.StatusUnauthorized, serveNotifications(username, "GET", "/notifications/preferences", "").Code)
		assert.Equal(t, http.StatusUnauthorized, serveNotifications(username, "PUT", "/notifications/preferences", "{}").Code)
	}
	assert.False(t, touched)
}

func TestNotificationRoutesUseTheConfiguredSpellingOfTheUser(t *testing.T) {
	dir := t.TempDir()
	profiles := filepath.Join(dir, "profiles.json")
	users := filepath.Join(dir, "users.json")
	require.NoError(t, os.WriteFile(profiles, []byte(`{"1":{"id":"1","name":"Base","macro_permissions":{}}}`), 0600))
	require.NoError(t, os.WriteFile(users, []byte(`{"Mario.Rossi":{"profile_id":"1","endpoints":{"mainextension":{"201":{}}}},"anna":{"profile_id":"1","endpoints":{"mainextension":{"201":{}}}}}`), 0600))
	require.NoError(t, store.InitProfiles(profiles, users))

	var got []string
	swap(t, &markAllNotificationsReadFunc, func(_ context.Context, username string) error {
		got = append(got, username)
		return nil
	})
	events := capturePublished(t)

	for _, typed := range []string{"mario.rossi", "MARIO.ROSSI", "unknown"} {
		require.Equal(t, http.StatusOK, serveNotifications(typed, "POST", "/notifications/read-all", "").Code)
	}

	assert.Equal(t, []string{"Mario.Rossi", "Mario.Rossi", "unknown"}, got)
	assert.Equal(t, "Mario.Rossi", (*events)[0].username)
}

func TestNotificationUpdate(t *testing.T) {
	var reads []bool
	swap(t, &setNotificationReadFunc, func(_ context.Context, username string, id int64, read bool) (notifications.Notification, error) {
		if username != "alice" || id != 7 {
			return notifications.Notification{}, notifications.ErrNotFound
		}
		reads = append(reads, read)
		return notifications.Notification{ID: id, Read: read}, nil
	})
	events := capturePublished(t)

	for _, body := range []string{`{"read":true}`, `{"read":false}`} {
		w := serveNotifications("alice", "PATCH", "/notifications/7", body)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Contains(t, w.Body.String(), `"id":7`)
	}
	assert.Equal(t, []bool{true, false}, reads)
	assert.Equal(t, []published{{"alice", notifications.ActionUpdated, 7, false}, {"alice", notifications.ActionUpdated, 7, false}}, *events)

	assert.Equal(t, http.StatusNotFound, serveNotifications("bob", "PATCH", "/notifications/7", `{"read":true}`).Code)
	assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "PATCH", "/notifications/abc", `{"read":true}`).Code)
	for _, body := range []string{``, `{}`, `null`, `{"read":"yes"}`, `{"read":true} trailing`, `{"read":true}{}`} {
		assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "PATCH", "/notifications/7", body).Code, body)
	}
	assert.Len(t, reads, 2)
	assert.Len(t, *events, 2)
}

func TestNotificationDelete(t *testing.T) {
	dismissed := []int64{}
	var failure error
	swap(t, &getNotificationFunc, func(_ context.Context, username string, id int64) (notifications.Notification, error) {
		if username != "alice" || id != 7 {
			return notifications.Notification{}, notifications.ErrNotFound
		}
		return notifications.Notification{ID: id, Type: notifications.TypeMissedCall}, nil
	})
	swap(t, &setNotificationReadFunc, func(context.Context, string, int64, bool) (notifications.Notification, error) {
		t.Error("removing a notification changed its read state")
		return notifications.Notification{}, nil
	})
	swap(t, &dismissNotificationFunc, func(_ context.Context, _ string, id int64) error {
		if failure == nil {
			dismissed = append(dismissed, id)
		}
		return failure
	})
	var removed []notifications.Notification
	swap(t, &publishNotificationFunc, func(_ context.Context, username string, action notifications.Action, n *notifications.Notification, alert bool) {
		assert.Equal(t, "alice", username)
		assert.Equal(t, notifications.ActionRemoved, action)
		assert.False(t, alert)
		removed = append(removed, *n)
	})

	w := serveNotifications("alice", "DELETE", "/notifications/7", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.JSONEq(t, `{"code":200,"message":"success","data":null}`, w.Body.String())
	assert.Equal(t, []notifications.Notification{{ID: 7, Type: notifications.TypeMissedCall}}, removed)

	other := serveNotifications("bob", "DELETE", "/notifications/7", "")
	missing := serveNotifications("alice", "DELETE", "/notifications/8", "")
	assert.Equal(t, http.StatusNotFound, other.Code)
	assert.Equal(t, other.Body.String(), missing.Body.String())
	assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "DELETE", "/notifications/abc", "").Code)

	failure = errors.New("database is read only")
	assert.Equal(t, http.StatusInternalServerError, serveNotifications("alice", "DELETE", "/notifications/7", "").Code)
	assert.Equal(t, []int64{7}, dismissed)
	assert.Len(t, removed, 1)
}

func TestNotificationBulkChanges(t *testing.T) {
	var failure error
	swap(t, &markAllNotificationsReadFunc, func(context.Context, string) error { return failure })
	swap(t, &dismissAllNotificationsFunc, func(context.Context, string) error { return failure })
	events := capturePublished(t)

	assert.Equal(t, http.StatusOK, serveNotifications("alice", "POST", "/notifications/read-all", "").Code)
	assert.Equal(t, http.StatusOK, serveNotifications("alice", "DELETE", "/notifications", "").Code)
	assert.Equal(t, []published{{"alice", notifications.ActionReadAll, 0, false}, {"alice", notifications.ActionCleared, 0, false}}, *events)

	failure = errors.New("no database")
	assert.Equal(t, http.StatusInternalServerError, serveNotifications("alice", "POST", "/notifications/read-all", "").Code)
	assert.Equal(t, http.StatusInternalServerError, serveNotifications("alice", "DELETE", "/notifications", "").Code)
	assert.Len(t, *events, 2)
}

func TestNotificationPreferences(t *testing.T) {
	saved := map[string]notifications.Preferences{}
	swap(t, &getNotificationPreferencesFunc, func(_ context.Context, username string) (notifications.Preferences, error) {
		if preferences, ok := saved[username]; ok {
			return preferences, nil
		}
		return notifications.DefaultPreferences(), nil
	})
	swap(t, &saveNotificationPreferencesFunc, func(_ context.Context, username string, p notifications.Preferences) error {
		saved[username] = p
		return nil
	})

	for _, body := range []string{
		``, `null`, `[]`, `{"types":`,
		`{"types":{"fax":{"enabled":true,"alert":true}}}`,
		`{"quiet_hours":{"enabled":true,"start":"25:00","end":"07:00"}}`,
		`{"quiet_hours":{"enabled":true}}`,
		`{"hide_details":true} trailing`,
		`{"hide_details":true}{}`,
		`{"types":{"voicemail":null}}`,
		`{"types":{"voicemail":true}}`,
		`{"types":{"fax":null}}`,
	} {
		assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "PUT", "/notifications/preferences", body).Code, body)
	}
	assert.Empty(t, saved)

	w := serveNotifications("alice", "PUT", "/notifications/preferences",
		`{"types":{"voicemail":{"enabled":false,"alert":false}},"hide_details":true,"quiet_hours":{"enabled":true,"start":"22:00","end":"07:00"}}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	expected := notifications.DefaultPreferences()
	expected.Types[notifications.TypeVoicemail] = notifications.TypePreference{}
	expected.HideDetails = true
	expected.QuietHours = notifications.QuietHours{Enabled: true, Start: "22:00", End: "07:00"}
	assert.Equal(t, expected, saved["alice"])

	w = serveNotifications("alice", "GET", "/notifications/preferences", "")
	require.Equal(t, http.StatusOK, w.Code)
	var response struct {
		Data notifications.Preferences `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &response))
	assert.Equal(t, expected, response.Data)
}

func TestNotificationPreferencesArePublishedOnlyWhenSaved(t *testing.T) {
	var saveFailure, readFailure error
	swap(t, &saveNotificationPreferencesFunc, func(context.Context, string, notifications.Preferences) error { return saveFailure })
	swap(t, &getNotificationPreferencesFunc, func(context.Context, string) (notifications.Preferences, error) {
		return notifications.DefaultPreferences(), readFailure
	})
	events := capturePublished(t)

	assert.Equal(t, http.StatusBadRequest, serveNotifications("alice", "PUT", "/notifications/preferences", "null").Code)
	assert.Equal(t, http.StatusOK, serveNotifications("alice", "GET", "/notifications/preferences", "").Code)
	saveFailure = errors.New("no database")
	assert.Equal(t, http.StatusInternalServerError, serveNotifications("alice", "PUT", "/notifications/preferences", "{}").Code)
	assert.Empty(t, *events)

	saveFailure = nil
	assert.Equal(t, http.StatusOK, serveNotifications("alice", "PUT", "/notifications/preferences", "{}").Code)
	expected := published{"alice", notifications.ActionPreferencesUpdated, 0, false}
	assert.Equal(t, []published{expected}, *events)

	readFailure = errors.New("no database")
	serveNotifications("alice", "PUT", "/notifications/preferences", "{}")
	assert.Equal(t, []published{expected, expected}, *events)
}

func TestUserSettingsPublishTheSummarySwitch(t *testing.T) {
	status := http.StatusOK
	var forwarded []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		assert.NoError(t, err)
		assert.Equal(t, "legacy-token", r.Header.Get("Authorization"))
		forwarded = append(forwarded, r.Method+" "+r.URL.Path+" "+string(body))
		w.WriteHeader(status)
	}))
	t.Cleanup(srv.Close)
	swap(t, &configuration.Config, configuration.Config)
	configuration.Config.V1Protocol = "http"
	configuration.Config.V1ApiEndpoint = strings.TrimPrefix(srv.URL, "http://")
	configuration.Config.V1ApiPath = "/webrest"
	store.UserSessionInit()
	store.UserSessions["alice"] = &models.UserSession{Username: "alice", NethCTIToken: "legacy-token"}
	events := capturePublished(t)

	var expected []string
	save := func(body string) {
		expected = append(expected, "POST /webrest/user/settings "+body)
		assert.Equal(t, status, serveNotifications("alice", "POST", "/user/settings", body).Code, body)
	}
	save(`{"theme":"dark"}`)
	assert.Empty(t, *events)
	save(`{"call_summary_notifications":false}`)
	assert.Equal(t, []published{{"alice", notifications.ActionPreferencesUpdated, 0, false}}, *events)
	status = http.StatusInternalServerError
	save(`{"call_summary_notifications":true}`)
	assert.Len(t, *events, 1)
	assert.Equal(t, expected, forwarded)
}

func TestNotificationPartialTypePreferencesKeepTheDefaults(t *testing.T) {
	var saved notifications.Preferences
	swap(t, &saveNotificationPreferencesFunc, func(_ context.Context, _ string, p notifications.Preferences) error {
		saved = p
		return nil
	})
	swap(t, &getNotificationPreferencesFunc, func(context.Context, string) (notifications.Preferences, error) {
		return saved, nil
	})

	for body, expected := range map[string]map[notifications.Type]notifications.TypePreference{
		`{"types":{"voicemail":{"alert":false}}}`: {
			notifications.TypeVoicemail: {Enabled: true}},
		`{"types":{"voicemail":{"enabled":false}}}`: {
			notifications.TypeVoicemail: {Alert: true}},
		`{"types":{"transcription_ready":{"enabled":true},"missed_call":{}}}`: {
			notifications.TypeTranscriptionReady: {Enabled: true, Alert: true}},
		`{"types":null}`: {},
	} {
		w := serveNotifications("alice", "PUT", "/notifications/preferences", body)
		require.Equal(t, http.StatusOK, w.Code, body)
		preferences := notifications.DefaultPreferences()
		for notificationType, preference := range expected {
			preferences.Types[notificationType] = preference
		}
		assert.Equal(t, preferences, saved, body)
	}
}

func TestNotificationEventsAreValidated(t *testing.T) {
	swap(t, &enqueueCDRFunc, func(string) { t.Error("cdr event accepted") })
	swap(t, &handleVoicemailNewFunc, func(context.Context, notifications.VoicemailMessage) error {
		t.Error("voicemail_new event accepted")
		return nil
	})
	swap(t, &handleVoicemailUpdateFunc, func(context.Context, string, int) error {
		t.Error("voicemail_update event accepted")
		return nil
	})

	for _, body := range []string{
		``, `null`, `{}`, `{"event":"fax"}`,
		`{"event":"cdr"}`, `{"event":"cdr","uniqueid":""}`,
		`{"event":"voicemail_new","id":1}`,
		`{"event":"voicemail_new","mailbox":"201"}`,
		`{"event":"voicemail_new","mailbox":"201","id":0}`,
		`{"event":"voicemail_new","mailbox":"201","id":"1"}`,
		`{"event":"voicemail_new","mailbox":"201","id":1,"duration":-1,"origtime":1700000000}`,
		`{"event":"voicemail_new","mailbox":"201","id":1}`,
		`{"event":"voicemail_new","mailbox":"201","id":1,"origtime":0}`,
		`{"event":"voicemail_new","mailbox":"201","id":1,"origtime":-5}`,
		`{"event":"cdr","uniqueid":"1.1"} trailing`,
		`{"event":"cdr","uniqueid":"1.1"}{}`,
		`{"event":"voicemail_update","new_count":0}`,
		`{"event":"voicemail_update","mailbox":"201"}`,
		`{"event":"voicemail_update","mailbox":"201","new_count":-1}`,
	} {
		assert.Equal(t, http.StatusBadRequest, serveNotifications("", "POST", "/admin/notifications/events", body).Code, body)
	}
}

func TestNotificationEventCDRIsQueued(t *testing.T) {
	var queued []string
	swap(t, &enqueueCDRFunc, func(uniqueID string) { queued = append(queued, uniqueID) })

	w := serveNotifications("", "POST", "/admin/notifications/events", `{"event":"cdr","uniqueid":"1.1"}`)

	assert.Equal(t, http.StatusAccepted, w.Code)
	assert.JSONEq(t, `{"code":202,"message":"accepted","data":null}`, w.Body.String())
	assert.Equal(t, []string{"1.1"}, queued)
}

func TestNotificationVoicemailEventWithoutUsersIsLogged(t *testing.T) {
	dir := t.TempDir()
	profiles := filepath.Join(dir, "profiles.json")
	users := filepath.Join(dir, "users.json")
	require.NoError(t, os.WriteFile(profiles, []byte(`{"1":{"id":"1","name":"Base","macro_permissions":{}}}`), 0600))
	require.NoError(t, os.WriteFile(users, []byte(`{}`), 0600))
	require.NoError(t, store.InitProfiles(profiles, users))
	var output bytes.Buffer
	swap(t, &logs.Logs, log.New(&output, "", 0))
	processed := make(chan string, 1)
	swap(t, &handleVoicemailUpdateFunc, func(_ context.Context, mailbox string, _ int) error {
		processed <- mailbox
		return nil
	})

	w := serveNotifications("", "POST", "/admin/notifications/events", `{"event":"voicemail_update","mailbox":"201","new_count":0}`)

	assert.Equal(t, http.StatusAccepted, w.Code)
	receive(t, processed)
	assert.Contains(t, output.String(), "[WARNING][NOTIFICATIONS] users not loaded")
	assert.NotContains(t, output.String(), "201")
}

func receive[T any](t *testing.T, values <-chan T) T {
	t.Helper()
	select {
	case value := <-values:
		return value
	case <-time.After(5 * time.Second):
		t.Fatal("event not processed")
		panic("unreachable")
	}
}

func TestNotificationVoicemailEventsAreProcessedInTheBackground(t *testing.T) {
	release := make(chan struct{})
	messages := make(chan notifications.VoicemailMessage, 1)
	updates := make(chan []any, 1)
	alive := make(chan error, 1)
	swap(t, &handleVoicemailNewFunc, func(ctx context.Context, m notifications.VoicemailMessage) error {
		<-release
		_, limited := ctx.Deadline()
		assert.True(t, limited)
		alive <- ctx.Err()
		messages <- m
		return errors.New("cannot save")
	})
	swap(t, &handleVoicemailUpdateFunc, func(_ context.Context, mailbox string, newCount int) error {
		updates <- []any{mailbox, newCount}
		return nil
	})

	w := serveNotifications("", "POST", "/admin/notifications/events",
		`{"event":"voicemail_new","mailbox":"201","id":3,"callerid":"\"Luca Verdi\" <0721000000>","duration":12,"origtime":1700000000}`)
	assert.Equal(t, http.StatusAccepted, w.Code)
	w = serveNotifications("", "POST", "/admin/notifications/events", `{"event":"voicemail_update","mailbox":"201","new_count":0}`)
	assert.Equal(t, http.StatusAccepted, w.Code)
	assert.Empty(t, updates)
	close(release)

	assert.NoError(t, receive(t, alive))
	assert.Equal(t, notifications.VoicemailMessage{
		Mailbox: "201", ID: 3, CallerID: `"Luca Verdi" <0721000000>`, Duration: 12, OrigTime: 1700000000,
	}, receive(t, messages))
	assert.Equal(t, []any{"201", 0}, receive(t, updates))
}

func TestNotificationVoicemailEventSurvivesAPanic(t *testing.T) {
	processed := make(chan string, 1)
	swap(t, &handleVoicemailUpdateFunc, func(_ context.Context, mailbox string, _ int) error {
		if mailbox == "201" {
			panic("broken handler")
		}
		processed <- mailbox
		return nil
	})

	for _, mailbox := range []string{"201", "202"} {
		w := serveNotifications("", "POST", "/admin/notifications/events", `{"event":"voicemail_update","mailbox":"`+mailbox+`","new_count":0}`)
		assert.Equal(t, http.StatusAccepted, w.Code)
	}

	assert.Equal(t, "202", receive(t, processed))
}

func TestNotificationVoicemailEventsAreBounded(t *testing.T) {
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	done := make(chan struct{})
	var processed atomic.Int32
	swap(t, &handleVoicemailUpdateFunc, func(_ context.Context, mailbox string, _ int) error {
		switch mailbox {
		case "first":
			started <- struct{}{}
			<-release
		case "last":
			close(done)
			return nil
		}
		processed.Add(1)
		return nil
	})
	send := func(mailbox string) {
		w := serveNotifications("", "POST", "/admin/notifications/events", `{"event":"voicemail_update","mailbox":"`+mailbox+`","new_count":0}`)
		require.Equal(t, http.StatusAccepted, w.Code)
	}

	send("first")
	receive(t, started)
	for range maxPendingVoicemailEvents + 5 {
		send("201")
	}
	close(release)
	require.Eventually(t, func() bool { return len(voicemailEvents) == 0 }, 5*time.Second, time.Millisecond)
	send("last")
	receive(t, done)

	assert.Equal(t, int32(maxPendingVoicemailEvents+1), processed.Load())
}

func TestUserTookPartInCall(t *testing.T) {
	swap(t, &cdrRecordExistsFunc, func(string) (bool, error) { return false, nil })
	swap(t, &discoverLinkedIDFromCDRFunc, func(string) (string, error) { return "", nil })
	swap(t, &checkSatelliteRecordExistsFunc, func(uniqueID string) (bool, bool, error) { return true, true, nil })
	swap(t, &findSatelliteUniqueIDsByLinkedIDFunc, func(string) ([]string, error) { return []string{"2.1"}, nil })
	swap(t, &checkSatelliteParticipationFunc, func(string, []string) (bool, error) { return false, nil })
	swap(t, &getExternalPartiesFromCDRFunc, func(string, []string) (map[string]struct{}, error) { return nil, nil })
	swap(t, &resolveLinkedIDToUniqueIDFunc, func(string, []string) (string, error) { return "", nil })
	var failure error
	swap(t, &checkUserParticipationFunc, func(uniqueID string, numbers []string) (bool, error) {
		return uniqueID == "2.1" && len(numbers) == 1 && numbers[0] == "201", failure
	})

	took, err := UserTookPartInCall("2.1", "2.0", []string{"201"})
	require.NoError(t, err)
	assert.True(t, took)

	resolved, _, ok, err := resolveAuthorizedUniqueIDFull("1.1", "2.0", []string{"201"})
	require.NoError(t, err)
	require.True(t, ok)
	require.Equal(t, "2.1", resolved)
	took, err = UserTookPartInCall("1.1", "2.0", []string{"201"})
	require.NoError(t, err)
	assert.False(t, took)

	took, err = UserTookPartInCall("2.1", "2.0", nil)
	require.NoError(t, err)
	assert.False(t, took)

	failure = errors.New("cdr unavailable")
	took, err = UserTookPartInCall("2.1", "2.0", []string{"201"})
	assert.ErrorIs(t, err, failure)
	assert.False(t, took)
}
