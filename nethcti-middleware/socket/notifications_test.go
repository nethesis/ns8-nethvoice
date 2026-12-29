/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package socket

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/notifications"
	"github.com/nethesis/nethcti-middleware/store"
	"github.com/stretchr/testify/require"
)

var allTypes = []notifications.Type{
	notifications.TypeMissedCall,
	notifications.TypeVoicemail,
	notifications.TypeSummaryReady,
	notifications.TypeTranscriptionReady,
}

func TestShouldAlert(t *testing.T) {
	missedCalls := []notifications.Type{notifications.TypeMissedCall}
	others := []notifications.Type{notifications.TypeVoicemail, notifications.TypeSummaryReady, notifications.TypeTranscriptionReady}

	cases := []struct {
		name      string
		audience  string
		connected bool
		versions  []string
		types     []notifications.Type
		want      bool
	}{
		{"cti without nethlink", "", false, []string{""}, allTypes, true},
		{"cti with current nethlink", "", true, []string{"1.9.0", "1.10.2", "1.9.0-dev.1", "2.0.0"}, allTypes, false},
		{"nethlink", "nethlink", true, []string{"1.9.0"}, allTypes, true},
		{"cti with old nethlink, others", "", true, []string{"1.8.0", "", "1.8.12", "abc", "1.9", "v1.9.0"}, others, true},
		{"cti with old nethlink, missed calls", "", true, []string{"1.8.0", "", "1.8.12", "abc", "1.9", "v1.9.0"}, missedCalls, false},
	}

	for _, c := range cases {
		for _, version := range c.versions {
			for _, kind := range c.types {
				require.Equal(t, c.want, shouldAlert(c.audience, c.connected, version, kind), "%s version=%q type=%s", c.name, version, kind)
			}
		}
	}
}

func useNethlinkVersion(t *testing.T, lookup func(context.Context, string) (string, error)) {
	t.Helper()
	original := nethlinkVersion
	nethlinkVersion = lookup
	t.Cleanup(func() { nethlinkVersion = original })
}

func connectUser(t *testing.T, server *httptest.Server, serverConns <-chan *websocket.Conn, username, audience string) (*websocket.Conn, *UserConnection) {
	t.Helper()
	client, serverConn := dialWS(t, server, serverConns)
	user := &UserConnection{Username: username, Audience: audience}
	connManager.AddConnection(serverConn, user)
	return client, user
}

type receivedNotification struct {
	Action       string                      `json:"action"`
	Notification *notifications.Notification `json:"notification"`
	UnreadCount  int                         `json:"unread_count"`
	Alert        bool                        `json:"alert"`
}

func readRaw(t *testing.T, client *websocket.Conn) string {
	t.Helper()
	require.NoError(t, client.SetReadDeadline(time.Now().Add(3*time.Second)))
	_, message, err := client.ReadMessage()
	require.NoError(t, err)
	return string(message)
}

func readNotification(t *testing.T, client *websocket.Conn) receivedNotification {
	t.Helper()
	message := readRaw(t, client)
	require.True(t, strings.HasPrefix(message, "42["), message)

	var frame []json.RawMessage
	require.NoError(t, json.Unmarshal([]byte(message[2:]), &frame))
	require.Len(t, frame, 2)
	require.JSONEq(t, `"notification"`, string(frame[0]))

	var received receivedNotification
	require.NoError(t, json.Unmarshal(frame[1], &received))
	return received
}

func requireSilence(t *testing.T, client *websocket.Conn) {
	t.Helper()
	require.NoError(t, client.SetReadDeadline(time.Now().Add(200*time.Millisecond)))
	_, message, err := client.ReadMessage()
	require.Error(t, err, "unexpected message %s", message)
}

func createdEvent(username string, id int64, kind notifications.Type) notifications.Event {
	return notifications.Event{
		Username:     username,
		Action:       notifications.ActionCreated,
		Notification: &notifications.Notification{ID: id, Type: kind, Data: notifications.Data{Number: "0550000000"}},
		UnreadCount:  int(id),
		Alert:        true,
	}
}

func TestBroadcastNotificationReachesOnlyTheOwner(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	useNethlinkVersion(t, func(context.Context, string) (string, error) {
		t.Error("the version must not be read without a connected NethLink")
		return "", nil
	})

	first, _ := connectUser(t, server, serverConns, "alice", "")
	second, _ := connectUser(t, server, serverConns, "Alice", "")
	other, _ := connectUser(t, server, serverConns, "bob", "")

	BroadcastNotification(createdEvent("alice", 3, notifications.TypeVoicemail))

	for _, client := range []*websocket.Conn{first, second} {
		received := readNotification(t, client)
		require.Equal(t, "created", received.Action)
		require.Equal(t, int64(3), received.Notification.ID)
		require.Equal(t, 3, received.UnreadCount)
		require.True(t, received.Alert)
	}
	requireSilence(t, other)
}

func TestBroadcastNotificationMessageFormat(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	client, _ := connectUser(t, server, serverConns, "alice", "")

	BroadcastNotification(notifications.Event{Username: "alice", Action: notifications.ActionReadAll, Alert: true})

	require.Equal(t, `42["notification",{"action":"read_all","unread_count":0,"alert":false}]`, readRaw(t, client))
}

func TestBroadcastPreferencesUpdatedReachesEveryClientOfTheUser(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	cti, _ := connectUser(t, server, serverConns, "alice", "")
	nethlink, _ := connectUser(t, server, serverConns, "alice", "nethlink")
	other, _ := connectUser(t, server, serverConns, "bob", "")

	BroadcastNotification(notifications.Event{Username: "alice", Action: notifications.ActionPreferencesUpdated, UnreadCount: 4, Alert: true})

	for _, client := range []*websocket.Conn{cti, nethlink} {
		message := readRaw(t, client)
		require.True(t, strings.HasPrefix(message, "42"), message)
		require.JSONEq(t, `["notification",{"action":"preferences_updated","alert":false,"notification":null,"unread_count":4}]`, message[2:])
	}
	requireSilence(t, other)
}

func TestBroadcastNotificationAlertsOneClient(t *testing.T) {
	cases := []struct {
		name    string
		version string
		err     error
		kind    notifications.Type
		cti     bool
	}{
		{"current nethlink", "1.9.0", nil, notifications.TypeVoicemail, false},
		{"old nethlink, voicemail", "1.8.0", nil, notifications.TypeVoicemail, true},
		{"old nethlink, missed call", "1.8.0", nil, notifications.TypeMissedCall, false},
		{"database error", "1.9.0", errors.New("database down"), notifications.TypeVoicemail, true},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			server, serverConns := newWSTestServer(t)
			useTestConnManager(t)
			var reads atomic.Int32
			useNethlinkVersion(t, func(_ context.Context, username string) (string, error) {
				reads.Add(1)
				require.Equal(t, "alice", username)
				return c.version, c.err
			})
			first, _ := connectUser(t, server, serverConns, "alice", "")
			second, _ := connectUser(t, server, serverConns, "alice", "phone-island")
			nethlink, _ := connectUser(t, server, serverConns, "alice", "nethlink")

			BroadcastNotification(createdEvent("alice", 1, c.kind))

			require.Equal(t, c.cti, readNotification(t, first).Alert)
			require.Equal(t, c.cti, readNotification(t, second).Alert)
			require.True(t, readNotification(t, nethlink).Alert)
			require.Equal(t, int32(1), reads.Load())
		})
	}
}

func TestBroadcastNotificationSkipsTheVersionWithoutAlert(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	useNethlinkVersion(t, func(context.Context, string) (string, error) {
		t.Error("the version must not be read when nothing has to alert")
		return "", nil
	})
	cti, _ := connectUser(t, server, serverConns, "alice", "")
	nethlink, _ := connectUser(t, server, serverConns, "alice", "nethlink")

	silent := createdEvent("alice", 1, notifications.TypeVoicemail)
	silent.Alert = false
	removed := createdEvent("alice", 1, notifications.TypeVoicemail)
	removed.Action = notifications.ActionRemoved

	BroadcastNotification(silent)
	BroadcastNotification(removed)

	for _, client := range []*websocket.Conn{cti, nethlink} {
		require.False(t, readNotification(t, client).Alert)
		require.False(t, readNotification(t, client).Alert)
	}
}

func TestBroadcastNotificationKeepsTheOrderOfEvents(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	release := make(chan struct{})
	useNethlinkVersion(t, func(context.Context, string) (string, error) {
		<-release
		return "1.9.0", nil
	})
	cti, _ := connectUser(t, server, serverConns, "alice", "")
	nethlink, _ := connectUser(t, server, serverConns, "alice", "nethlink")

	BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
	removed := createdEvent("alice", 1, notifications.TypeVoicemail)
	removed.Action = notifications.ActionRemoved
	BroadcastNotification(removed)
	for id := int64(2); id <= 40; id++ {
		event := createdEvent("alice", id, notifications.TypeVoicemail)
		event.Alert = false
		BroadcastNotification(event)
	}
	close(release)

	for _, client := range []*websocket.Conn{cti, nethlink} {
		require.Equal(t, "created", readNotification(t, client).Action)
		require.Equal(t, "removed", readNotification(t, client).Action)
		for id := int64(2); id <= 40; id++ {
			require.Equal(t, id, readNotification(t, client).Notification.ID)
		}
	}
}

func TestBroadcastNotificationDoesNotWaitForAStuckClient(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	stuckClient, stuck := connectUser(t, server, serverConns, "alice", "")
	other, _ := connectUser(t, server, serverConns, "bob", "")

	stuck.writer.mutex.Lock()
	defer stuck.writer.mutex.Unlock()

	started := time.Now()
	for id := int64(1); id <= maxPendingNotifications+2; id++ {
		BroadcastNotification(createdEvent("alice", id, notifications.TypeVoicemail))
	}
	BroadcastNotification(createdEvent("bob", 1, notifications.TypeVoicemail))
	require.Less(t, time.Since(started), time.Second)

	require.Equal(t, int64(1), readNotification(t, other).Notification.ID)

	require.NoError(t, stuckClient.SetReadDeadline(time.Now().Add(3*time.Second)))
	_, _, err := stuckClient.ReadMessage()
	require.True(t, websocket.IsCloseError(err, websocket.CloseAbnormalClosure), "the stuck connection must be closed, got %v", err)

	stuck.writer.outbox.mutex.Lock()
	defer stuck.writer.outbox.mutex.Unlock()
	require.Empty(t, stuck.writer.outbox.pending)
}

func TestBroadcastNotificationSurvivesAPanic(t *testing.T) {
	output := &safeBuffer{}
	originalLogger := logs.Logs
	logs.Logs = log.New(output, "", 0)
	t.Cleanup(func() { logs.Logs = originalLogger })

	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	var reads atomic.Int32
	useNethlinkVersion(t, func(context.Context, string) (string, error) {
		if reads.Add(1) == 1 {
			panic("broken lookup")
		}
		return "1.8.0", nil
	})
	cti, user := connectUser(t, server, serverConns, "alice", "")
	nethlink, _ := connectUser(t, server, serverConns, "alice", "nethlink")

	BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
	require.Equal(t, int64(1), readNotification(t, nethlink).Notification.ID)
	BroadcastNotification(createdEvent("alice", 2, notifications.TypeVoicemail))
	require.Equal(t, int64(2), readNotification(t, cti).Notification.ID)

	require.Eventually(t, func() bool {
		user.writer.outbox.mutex.Lock()
		defer user.writer.outbox.mutex.Unlock()
		return !user.writer.outbox.draining
	}, 3*time.Second, 10*time.Millisecond)
	BroadcastNotification(createdEvent("alice", 3, notifications.TypeVoicemail))
	require.Equal(t, int64(3), readNotification(t, cti).Notification.ID)

	require.Equal(t, 1, strings.Count(output.String(), "[ERROR][NOTIFICATIONS] panic"))
	require.Contains(t, output.String(), "goroutine ")
	require.NotContains(t, output.String(), "0550000000")
}

func useWriteTimeout(t *testing.T, timeout time.Duration) {
	t.Helper()
	original := notificationWriteTimeout
	notificationWriteTimeout = timeout
	t.Cleanup(func() { notificationWriteTimeout = original })
}

func TestBroadcastNotificationClosesAClientThatStopsReading(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	useWriteTimeout(t, 200*time.Millisecond)
	_, stuck := connectUser(t, server, serverConns, "alice", "")

	event := createdEvent("alice", 1, notifications.TypeVoicemail)
	event.Notification.Data.Name = strings.Repeat("a", 32<<20)
	BroadcastNotification(event)

	require.Eventually(t, func() bool {
		stuck.writer.outbox.mutex.Lock()
		defer stuck.writer.outbox.mutex.Unlock()
		return stuck.writer.outbox.closed && !stuck.writer.outbox.draining
	}, 5*time.Second, 20*time.Millisecond)
}

func TestBroadcastNotificationLeavesNoWriteDeadline(t *testing.T) {
	server, serverConns := newWSTestServer(t)
	useTestConnManager(t)
	useWriteTimeout(t, 100*time.Millisecond)
	client, user := connectUser(t, server, serverConns, "alice", "")

	BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
	readNotification(t, client)
	time.Sleep(200 * time.Millisecond)

	require.NoError(t, user.writer.WriteMessage(websocket.TextMessage, []byte("3")))
	require.Equal(t, "3", readRaw(t, client))
}

func TestAudienceAcceptsStringAndList(t *testing.T) {
	cases := map[string]string{
		`{"aud":"nethlink"}`:                    "nethlink",
		`{"aud":"phone-island"}`:                "phone-island",
		`{"aud":["phone-island","nethlink"]}`:   "nethlink",
		`{"aud":["phone-island","mobile-app"]}`: "phone-island",
		`{"aud":[]}`:                            "",
		`{"aud":7}`:                             "",
		`{}`:                                    "",
	}

	for payload, want := range cases {
		claims := jwtv5.MapClaims{}
		require.NoError(t, json.Unmarshal([]byte(payload), &claims))
		require.Equal(t, want, audienceOf(claims), payload)
	}
}

func TestWsLoginStoresTheAudience(t *testing.T) {
	forwarded := make(chan struct{}, 1)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
			forwarded <- struct{}{}
		}
	}))
	defer backend.Close()

	originalConfig := configuration.Config
	t.Cleanup(func() { configuration.Config = originalConfig })
	configuration.Config.V1Protocol = "http"
	configuration.Config.V1WsEndpoint = strings.TrimPrefix(backend.URL, "http://")
	configuration.Config.V1WsPath = "/socket.io"
	configuration.Config.Secret_jwt = "test-secret"

	token, err := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
		"id":  "audience.user",
		"aud": "nethlink",
		"exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString([]byte("test-secret"))
	require.NoError(t, err)

	originalSessions := store.UserSessions
	store.UserSessions = map[string]*models.UserSession{
		"audience.user": {Username: "audience.user", JWTTokens: []string{token}, NethCTIToken: "audience.user:legacy"},
	}
	t.Cleanup(func() {
		store.ModifySessions(func(map[string]*models.UserSession) { store.UserSessions = originalSessions })
	})

	useTestConnManager(t)
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/ws/", WsProxyHandler)
	proxy := httptest.NewServer(router)
	defer proxy.Close()

	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(proxy.URL, "http")+"/ws/", nil)
	require.NoError(t, err)
	defer client.Close()

	login, err := json.Marshal([]interface{}{"login", map[string]string{"accessKeyId": "audience.user", "token": token}})
	require.NoError(t, err)
	require.NoError(t, client.WriteMessage(websocket.TextMessage, append([]byte("42"), login...)))

	select {
	case <-forwarded:
	case <-time.After(3 * time.Second):
		t.Fatal("login not forwarded")
	}

	connections := connManager.GetAllConnections()
	require.Len(t, connections, 1)
	for _, user := range connections {
		require.Equal(t, "nethlink", user.Audience)
	}
}
