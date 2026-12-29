/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package socket

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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

type testProxy struct {
	url      string
	logins   map[string][]byte
	backends chan *websocket.Conn
	received chan struct{}
}

func newTestProxy(t *testing.T, serveBackend func(*websocket.Conn), usernames ...string) *testProxy {
	t.Helper()
	proxy := &testProxy{
		logins:   map[string][]byte{},
		backends: make(chan *websocket.Conn, 64),
		received: make(chan struct{}, 64),
	}

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		if serveBackend != nil {
			serveBackend(conn)
			return
		}
		proxy.backends <- conn
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
			proxy.received <- struct{}{}
		}
	}))
	t.Cleanup(backend.Close)

	originalConfig := configuration.Config
	t.Cleanup(func() { configuration.Config = originalConfig })
	configuration.Config.V1Protocol = "http"
	configuration.Config.V1WsEndpoint = strings.TrimPrefix(backend.URL, "http://")
	configuration.Config.V1WsPath = "/socket.io"
	configuration.Config.Secret_jwt = "test-secret"

	sessions := map[string]*models.UserSession{}
	for _, username := range usernames {
		token, err := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
			"id":  username,
			"exp": time.Now().Add(time.Hour).Unix(),
		}).SignedString([]byte("test-secret"))
		require.NoError(t, err)
		sessions[username] = &models.UserSession{Username: username, JWTTokens: []string{token}, NethCTIToken: username + ":legacy"}
		login, err := json.Marshal([]interface{}{"login", map[string]string{"accessKeyId": username, "token": token}})
		require.NoError(t, err)
		proxy.logins[username] = append([]byte("42"), login...)
	}
	originalSessions := store.UserSessions
	store.UserSessions = sessions
	t.Cleanup(func() {
		store.ModifySessions(func(map[string]*models.UserSession) { store.UserSessions = originalSessions })
	})

	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/ws/", WsProxyHandler)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	proxy.url = "ws" + strings.TrimPrefix(server.URL, "http") + "/ws/"
	return proxy
}

func (p *testProxy) connect(t *testing.T) (*websocket.Conn, *websocket.Conn) {
	t.Helper()
	client, _, err := websocket.DefaultDialer.Dial(p.url, nil)
	require.NoError(t, err)
	t.Cleanup(func() { client.Close() })
	select {
	case backend := <-p.backends:
		return client, backend
	case <-time.After(3 * time.Second):
		t.Fatal("backend not reached")
		return nil, nil
	}
}

func (p *testProxy) login(t *testing.T, client *websocket.Conn, username string) {
	t.Helper()
	require.NoError(t, client.WriteMessage(websocket.TextMessage, p.logins[username]))
	select {
	case <-p.received:
	case <-time.After(3 * time.Second):
		t.Fatal("login not forwarded")
	}
}

func onlyServerConn(t *testing.T, username string) *websocket.Conn {
	t.Helper()
	for conn, user := range connManager.GetAllConnections() {
		if user.Username == username && user.Audience != audienceNethlink {
			return conn
		}
	}
	t.Fatalf("%s is not connected", username)
	return nil
}

func TestProxyWriteAfterRemoveConnectionWaitsForTheNotification(t *testing.T) {
	useTestConnManager(t)
	useWriteTimeout(t, 5*time.Second)
	proxy := newTestProxy(t, nil, "alice")
	client, backend := proxy.connect(t)
	proxy.login(t, client, "alice")

	serverConn := onlyServerConn(t, "alice")
	user, exists := connManager.GetConnection(serverConn)
	require.True(t, exists)
	event := createdEvent("alice", 1, notifications.TypeVoicemail)
	event.Notification.Data.Name = strings.Repeat("a", 32<<20)
	BroadcastNotification(event)
	require.Eventually(t, func() bool {
		if user.writer.mutex.TryLock() {
			user.writer.mutex.Unlock()
			return false
		}
		return true
	}, 5*time.Second, 10*time.Millisecond)
	connManager.RemoveConnection(serverConn)
	require.NoError(t, backend.WriteMessage(websocket.TextMessage, []byte("3")))
	time.Sleep(200 * time.Millisecond)

	require.Equal(t, int64(1), readNotification(t, client).Notification.ID)
	require.Equal(t, "3", readRaw(t, client))
}

func blockedVersion(t *testing.T) chan struct{} {
	t.Helper()
	release := make(chan struct{})
	useNethlinkVersion(t, func(context.Context, string) (string, error) {
		<-release
		return "1.8.0", nil
	})
	return release
}

func TestProxySecondLoginKeepsTheOrderOfPendingNotifications(t *testing.T) {
	useTestConnManager(t)
	release := blockedVersion(t)
	proxy := newTestProxy(t, nil, "alice")
	client, _ := proxy.connect(t)
	proxy.login(t, client, "alice")
	server, serverConns := newWSTestServer(t)
	connectUser(t, server, serverConns, "alice", "nethlink")

	BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
	proxy.login(t, client, "alice")
	removed := createdEvent("alice", 1, notifications.TypeVoicemail)
	removed.Action = notifications.ActionRemoved
	BroadcastNotification(removed)
	time.Sleep(100 * time.Millisecond)
	close(release)

	require.Equal(t, "created", readNotification(t, client).Action)
	require.Equal(t, "removed", readNotification(t, client).Action)
}

func TestProxyLoginOfAnotherUserDropsPendingNotifications(t *testing.T) {
	useTestConnManager(t)
	release := blockedVersion(t)
	proxy := newTestProxy(t, nil, "alice", "bob")
	client, _ := proxy.connect(t)
	proxy.login(t, client, "alice")
	server, serverConns := newWSTestServer(t)
	connectUser(t, server, serverConns, "alice", "nethlink")

	BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
	BroadcastNotification(createdEvent("alice", 2, notifications.TypeVoicemail))
	proxy.login(t, client, "bob")
	BroadcastNotification(createdEvent("bob", 3, notifications.TypeVoicemail))
	close(release)

	require.Equal(t, int64(3), readNotification(t, client).Notification.ID)
	requireSilence(t, client)
}

func TestLoginAfterTheEndOfTheConnectionIsRefused(t *testing.T) {
	useTestConnManager(t)
	server, serverConns := newWSTestServer(t)
	_, serverConn := dialWS(t, server, serverConns)
	writer := newConnWriter(serverConn)
	nethlink := func() *UserConnection {
		return &UserConnection{Username: "alice", Audience: audienceNethlink, writer: writer}
	}
	connManager.AddConnection(serverConn, nethlink())
	require.Len(t, connManager.GetAllConnections(), 1)

	writer.shutdown()
	connManager.RemoveConnection(serverConn)
	connManager.AddConnection(serverConn, nethlink())

	require.Empty(t, connManager.GetAllConnections())
	_, nethlinkConnected := connManager.connectionsOfUser("alice")
	require.False(t, nethlinkConnected)
}

func TestProxyShutsTheWriterBeforeRemovingTheConnection(t *testing.T) {
	useTestConnManager(t)
	proxy := newTestProxy(t, nil, "alice")
	client, _ := proxy.connect(t)
	proxy.login(t, client, "alice")
	user, exists := connManager.GetConnection(onlyServerConn(t, "alice"))
	require.True(t, exists)

	connManager.mutex.RLock()
	unlock := sync.OnceFunc(connManager.mutex.RUnlock)
	defer unlock()
	require.NoError(t, client.Close())
	require.Eventually(t, user.writer.closed, 3*time.Second, 10*time.Millisecond)

	unlock()
	require.Eventually(t, func() bool { return len(connManager.GetAllConnections()) == 0 }, 3*time.Second, 10*time.Millisecond)
}

type safeBuffer struct {
	mutex sync.Mutex
	text  strings.Builder
}

func (b *safeBuffer) Write(p []byte) (int, error) {
	b.mutex.Lock()
	defer b.mutex.Unlock()
	return b.text.Write(p)
}

func (b *safeBuffer) String() string {
	b.mutex.Lock()
	defer b.mutex.Unlock()
	return b.text.String()
}

func TestProxyDisconnectWithPendingNotificationsIsNotAnError(t *testing.T) {
	output := &safeBuffer{}
	originalLogger := logs.Logs
	logs.Logs = log.New(output, "", 0)
	t.Cleanup(func() { logs.Logs = originalLogger })

	useTestConnManager(t)
	release := blockedVersion(t)
	proxy := newTestProxy(t, nil, "alice")
	client, _ := proxy.connect(t)
	proxy.login(t, client, "alice")
	server, serverConns := newWSTestServer(t)
	connectUser(t, server, serverConns, "alice", "nethlink")

	BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
	require.NoError(t, client.Close())
	require.Eventually(t, func() bool { return len(connManager.GetAllConnections()) == 1 }, 3*time.Second, 10*time.Millisecond)
	time.Sleep(100 * time.Millisecond)
	close(release)
	time.Sleep(300 * time.Millisecond)

	require.NotContains(t, output.String(), "[ERROR][NOTIFICATIONS]")
}

func TestProxyConcurrentWritesUnderStress(t *testing.T) {
	useTestConnManager(t)
	proxy := newTestProxy(t, func(conn *websocket.Conn) {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
		go func() {
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					conn.Close()
					return
				}
			}
		}()
		for conn.WriteMessage(websocket.TextMessage, []byte(`42["extenUpdate",{}]`)) == nil {
			time.Sleep(20 * time.Microsecond)
		}
	}, "alice")

	stop := make(chan struct{})
	var background, clients sync.WaitGroup
	background.Add(1)
	go func() {
		defer background.Done()
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Microsecond):
				BroadcastNotification(createdEvent("alice", 1, notifications.TypeVoicemail))
			}
		}
	}()

	end := time.Now().Add(2 * time.Second)
	for range 8 {
		clients.Add(1)
		go func() {
			defer clients.Done()
			for time.Now().Before(end) {
				client, _, err := websocket.DefaultDialer.Dial(proxy.url, nil)
				if err != nil {
					continue
				}
				for range 2 {
					if client.WriteMessage(websocket.TextMessage, proxy.logins["alice"]) != nil {
						break
					}
					for range 30 {
						if _, _, err := client.ReadMessage(); err != nil {
							break
						}
					}
				}
				client.Close()
			}
		}()
	}
	clients.Wait()
	close(stop)
	background.Wait()
	time.Sleep(200 * time.Millisecond)
}
