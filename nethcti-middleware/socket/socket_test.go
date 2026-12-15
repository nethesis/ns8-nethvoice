package socket

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/store"
)

func TestCloseRevokedConnections(t *testing.T) {
	server, serverConnCh := newWSTestServer(t)
	clientRevoked, serverRevoked := dialWS(t, server, serverConnCh)
	clientValid, serverValid := dialWS(t, server, serverConnCh)

	useTestConnManager(t)
	connManager.AddConnection(serverRevoked, &UserConnection{Username: "alice", AccessKeyId: "alice", JWTToken: "revoked"})
	connManager.AddConnection(serverValid, &UserConnection{Username: "alice", AccessKeyId: "alice", JWTToken: "valid"})

	originalSessions := store.UserSessions
	store.UserSessions = map[string]*models.UserSession{
		"alice": {Username: "alice", JWTTokens: []string{"valid"}},
	}
	t.Cleanup(func() { store.UserSessions = originalSessions })

	if closed := CloseRevokedConnections("alice"); closed != 1 {
		t.Fatalf("expected 1 closed connection, got %d", closed)
	}

	// the revoked client gets the socket.io disconnect packet, then the close
	clientRevoked.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, msg, err := clientRevoked.ReadMessage()
	if err != nil || string(msg) != "41" {
		t.Fatalf("expected socket.io disconnect packet, got %q (%v)", msg, err)
	}
	if _, _, err := clientRevoked.ReadMessage(); err == nil {
		t.Fatalf("expected the revoked connection to be closed")
	}

	clientValid.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if _, _, err := clientValid.ReadMessage(); err == nil {
		t.Fatalf("did not expect messages on the valid connection")
	}
}

func TestParsePingWithAck(t *testing.T) {
	cases := []struct {
		msg    string
		ackID  uint64
		isPing bool
	}{
		{`420["ping"]`, 0, true},
		{`4215["ping"]`, 15, true},
		{`42123456789["ping"]`, 123456789, true},
		{`4207["ping"]`, 7, true},
		{`421[ "ping" ]`, 1, true},
		{"421[\n\"ping\"\n]\n", 1, true},
		{`421["ping",{"a":1}]`, 1, true},
		{`421["ping", 1, "x"]`, 1, true},
		{`421["ping",`, 0, false},
		{`421["ping",}]`, 0, false},
		{`42["ping"]`, 0, false},
		{`421["pingx"]`, 0, false},
		{`421["Ping"]`, 0, false},
		{`421["pong"]`, 0, false},
		{`421["ping"]x`, 0, false},
		{`421"ping"]`, 0, false},
		{`421["ping"`, 0, false},
		{`421[]`, 0, false},
		{`43["ping"]`, 0, false},
		{`2`, 0, false},
		{`42/admin,1["ping"]`, 0, false},
		{`4299999999999999999999["ping"]`, 0, false},
		{`421["login",{"token":"ping"}]`, 0, false},
	}

	for _, tc := range cases {
		ackID, isPing := parsePingWithAck([]byte(tc.msg))
		if isPing != tc.isPing || ackID != tc.ackID {
			t.Errorf("parsePingWithAck(%q) = %d, %v; want %d, %v", tc.msg, ackID, isPing, tc.ackID, tc.isPing)
		}
	}
}

func TestWriteMessageOnUntrackedConnection(t *testing.T) {
	server, serverConnCh := newWSTestServer(t)
	_, serverConn := dialWS(t, server, serverConnCh)

	useTestConnManager(t)
	if err := connManager.WriteMessage(serverConn, websocket.TextMessage, []byte("2")); err != errConnectionNotTracked {
		t.Fatalf("expected errConnectionNotTracked, got %v", err)
	}

	connManager.TrackConnection(serverConn)
	if err := connManager.WriteMessage(serverConn, websocket.TextMessage, []byte("2")); err != nil {
		t.Fatalf("unexpected error writing to a tracked connection: %v", err)
	}

	connManager.RemoveConnection(serverConn)
	if err := connManager.WriteMessage(serverConn, websocket.TextMessage, []byte("2")); err != errConnectionNotTracked {
		t.Fatalf("expected errConnectionNotTracked after removal, got %v", err)
	}
}

// newProxyTestSetup starts a fake backend and the proxy in front of it, then
// returns the browser side and the backend side of one proxied connection.
func newProxyTestSetup(t *testing.T, silenceTimeout time.Duration) (client, backend *websocket.Conn) {
	t.Helper()

	backendServer, backendConnCh := newWSTestServer(t)
	useTestConnManager(t)

	originalConfig := configuration.Config
	configuration.Config.V1Protocol = "http"
	configuration.Config.V1WsEndpoint = strings.TrimPrefix(backendServer.URL, "http://")
	configuration.Config.V1WsPath = "/socket.io"
	t.Cleanup(func() { configuration.Config = originalConfig })

	gin.SetMode(gin.TestMode)
	router := gin.New()
	handlerDone := make(chan struct{})
	router.GET("/ws/", func(c *gin.Context) {
		defer close(handlerDone)
		wsProxy(c, silenceTimeout)
	})
	proxyServer := httptest.NewServer(router)
	t.Cleanup(proxyServer.Close)

	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(proxyServer.URL, "http")+"/ws/?EIO=4&transport=websocket", nil)
	if err != nil {
		t.Fatalf("failed to dial the proxy: %v", err)
	}
	t.Cleanup(func() { client.Close() })

	select {
	case backend = <-backendConnCh:
		t.Cleanup(func() { backend.Close() })
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for the backend connection")
	}

	// runs first: let the proxy finish before the manager is restored
	t.Cleanup(func() {
		client.Close()
		backend.Close()
		select {
		case <-handlerDone:
		case <-time.After(5 * time.Second):
			t.Error("timed out waiting for the proxy to finish")
		}
	})
	return client, backend
}

func readFrame(t *testing.T, conn *websocket.Conn) (int, string) {
	t.Helper()

	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	msgType, msg, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("failed to read websocket message: %v", err)
	}
	return msgType, string(msg)
}

func writeFrame(t *testing.T, conn *websocket.Conn, msgType int, msg string) {
	t.Helper()

	if err := conn.WriteMessage(msgType, []byte(msg)); err != nil {
		t.Fatalf("failed to write websocket message: %v", err)
	}
}

func TestProxyAnswersPingLocally(t *testing.T) {
	client, backend := newProxyTestSetup(t, backendSilenceTimeout)

	for _, tc := range []struct{ ping, ack string }{
		{`420["ping"]`, `430[]`},
		{`4215["ping"]`, `4315[]`},
		{`421[ "ping" ]`, `431[]`},
	} {
		writeFrame(t, client, websocket.TextMessage, tc.ping)
		if msgType, msg := readFrame(t, client); msgType != websocket.TextMessage || msg != tc.ack {
			t.Fatalf("ping %q: expected ack %q, got %q (type %d)", tc.ping, tc.ack, msg, msgType)
		}
	}

	// the frames allowed before the login reach the backend untouched and in
	// order: the pings above were not forwarded, so the first frame is the
	// first one below (the other frames are covered by the login tests)
	forwarded := []struct {
		msgType int
		msg     string
	}{
		{websocket.TextMessage, `40`},
		{websocket.TextMessage, `42["login",{"accessKeyId":"nobody","token":"x"}]`},
		{websocket.TextMessage, `42["ping"]`},
		{websocket.TextMessage, `3`},
	}
	for _, f := range forwarded {
		writeFrame(t, client, f.msgType, f.msg)
	}
	for _, f := range forwarded {
		if msgType, msg := readFrame(t, backend); msgType != f.msgType || msg != f.msg {
			t.Fatalf("expected %q (type %d) on the backend, got %q (type %d)", f.msg, f.msgType, msg, msgType)
		}
	}

	// backend frames still reach the client
	writeFrame(t, backend, websocket.TextMessage, `431[]`)
	if _, msg := readFrame(t, client); msg != `431[]` {
		t.Fatalf("expected backend frame on the client, got %q", msg)
	}
}

func TestProxyForwardsPingWhenBackendIsSilent(t *testing.T) {
	silenceTimeout := 300 * time.Millisecond
	client, backend := newProxyTestSetup(t, silenceTimeout)

	// fresh connection: answered locally
	writeFrame(t, client, websocket.TextMessage, `420["ping"]`)
	if _, msg := readFrame(t, client); msg != `430[]` {
		t.Fatalf("expected local ack, got %q", msg)
	}

	// nothing from the backend past the timeout: the ping is forwarded
	time.Sleep(silenceTimeout + 100*time.Millisecond)
	writeFrame(t, client, websocket.TextMessage, `421["ping"]`)
	if _, msg := readFrame(t, backend); msg != `421["ping"]` {
		t.Fatalf("expected the ping forwarded to the backend, got %q", msg)
	}

	// the backend speaks again (engine.io ping): no local ack came before
	// it, and local answers resume
	writeFrame(t, backend, websocket.TextMessage, `2`)
	if _, msg := readFrame(t, client); msg != `2` {
		t.Fatalf("expected the engine.io ping on the client, got %q", msg)
	}
	writeFrame(t, client, websocket.TextMessage, `422["ping"]`)
	if _, msg := readFrame(t, client); msg != `432[]` {
		t.Fatalf("expected local ack, got %q", msg)
	}
	writeFrame(t, client, websocket.TextMessage, `3`)
	if _, msg := readFrame(t, backend); msg != `3` {
		t.Fatalf("expected the next frame on the backend to be the pong, got %q", msg)
	}
}

// local acks and backend frames are written to the client by two goroutines,
// also before any login: run with -race
func TestProxyConcurrentWritesBeforeLogin(t *testing.T) {
	client, backend := newProxyTestSetup(t, backendSilenceTimeout)

	const pings = 200
	const backendFrames = 200

	go func() {
		for i := 0; i < backendFrames; i++ {
			if err := backend.WriteMessage(websocket.TextMessage, []byte(`42["event",{"n":1}]`)); err != nil {
				return
			}
		}
	}()
	go func() {
		for i := 0; i < pings; i++ {
			if err := client.WriteMessage(websocket.TextMessage, []byte(fmt.Sprintf(`42%d["ping"]`, i))); err != nil {
				return
			}
		}
	}()

	acks, events := 0, 0
	for acks+events < pings+backendFrames {
		_, msg := readFrame(t, client)
		switch {
		case strings.HasPrefix(msg, "43"):
			acks++
		case msg == `42["event",{"n":1}]`:
			events++
		default:
			t.Fatalf("unexpected frame %q", msg)
		}
	}
	if acks != pings || events != backendFrames {
		t.Fatalf("expected %d acks and %d events, got %d and %d", pings, backendFrames, acks, events)
	}
}

func TestAllowedBeforeLogin(t *testing.T) {
	cases := []struct {
		msgType int
		msg     string
		allowed bool
	}{
		// engine.io protocol frames
		{websocket.TextMessage, `1`, true},
		{websocket.TextMessage, `2probe`, true},
		{websocket.TextMessage, `3`, true},
		{websocket.TextMessage, `5`, true},
		{websocket.TextMessage, `6`, true},
		// socket.io connection to the default namespace
		{websocket.TextMessage, `40`, true},
		{websocket.TextMessage, `40{"token":"x"}`, true},
		{websocket.TextMessage, `41`, true},
		// login and application ping
		{websocket.TextMessage, `42["login",{"accessKeyId":"alice","token":"x"}]`, true},
		{websocket.TextMessage, `421["login",{"accessKeyId":"alice","token":"x"}]`, true},
		{websocket.TextMessage, `42[ "login",{"accessKeyId":"alice","token":"x"}]`, true},
		{websocket.TextMessage, `42["ping"]`, true},
		{websocket.TextMessage, `427["ping"]`, true},
		// everything else
		{websocket.TextMessage, ``, false},
		{websocket.TextMessage, `4`, false},
		{websocket.TextMessage, `40/admin,`, false},
		{websocket.TextMessage, `41/admin,`, false},
		{websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob","callUser":"alice"}]`, false},
		{websocket.TextMessage, `42["takeOverAck"]`, false},
		{websocket.TextMessage, `42["start_transcription",{"linkedid":"1"}]`, false},
		{websocket.TextMessage, `42["pingx"]`, false},
		{websocket.TextMessage, `42["ping",{"a":1}`, false},
		{websocket.TextMessage, `42["loginx",{"accessKeyId":"alice","token":"x"}]`, false},
		{websocket.TextMessage, `421["loginx"]`, false},
		{websocket.TextMessage, `42["login"`, false},
		{websocket.TextMessage, `42x["login",{}]`, false},
		{websocket.TextMessage, `42/admin,["login",{}]`, false},
		{websocket.TextMessage, `42/admin,1["login",{}]`, false},
		{websocket.TextMessage, `43[]`, false},
		{websocket.TextMessage, `451-["message",{"_placeholder":true,"num":0}]`, false},
		{websocket.TextMessage, `4x`, false},
		{websocket.TextMessage, `0`, false},
		{websocket.TextMessage, `x`, false},
		{websocket.BinaryMessage, "\x00\x01ping", false},
		{websocket.BinaryMessage, `3`, false},
	}
	for _, tc := range cases {
		if got := allowedBeforeLogin(tc.msgType, []byte(tc.msg)); got != tc.allowed {
			t.Errorf("allowedBeforeLogin(%d, %q) = %v, expected %v", tc.msgType, tc.msg, got, tc.allowed)
		}
	}
}

// expectNextBackendFrame sends a sentinel pong after the frames under test:
// the backend must read it as its next frame, so nothing before it got through
func expectNextBackendFrame(t *testing.T, client, backend *websocket.Conn, expected string) {
	t.Helper()
	writeFrame(t, client, websocket.TextMessage, `3`)
	if _, msg := readFrame(t, backend); msg != expected {
		t.Fatalf("expected %q as the next frame on the backend, got %q", expected, msg)
	}
}

// a socket that never logged in cannot reach the backend event handlers:
// the relayed "message" in particular (screen sharing, video call signals)
func TestProxyDropsEventsBeforeLogin(t *testing.T) {
	client, backend := newProxyTestSetup(t, backendSilenceTimeout)

	writeFrame(t, client, websocket.TextMessage, `40`)
	if _, msg := readFrame(t, backend); msg != `40` {
		t.Fatalf("expected the connect packet on the backend, got %q", msg)
	}

	for _, f := range []struct {
		msgType int
		msg     string
	}{
		{websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob","callUser":"alice"}]`},
		{websocket.TextMessage, `42["message",{"message":"screenSharingStart","roomId":"1","destUser":"bob"}]`},
		{websocket.TextMessage, `42["takeOverAck"]`},
		{websocket.TextMessage, `421["other"]`},
		{websocket.TextMessage, `42/admin,1["ping"]`},
		{websocket.TextMessage, `42["loginx",{"accessKeyId":"alice","token":"x"}]`},
		{websocket.TextMessage, `43[]`},
		{websocket.TextMessage, `451-["message",{"_placeholder":true,"num":0}]`},
		{websocket.BinaryMessage, "\x00\x01ping"},
		// the transcription controls are handled by the proxy and need a login
		{websocket.TextMessage, `42["start_transcription",{"linkedid":"1"}]`},
		{websocket.TextMessage, `42["stop_transcription",{"linkedid":"1"}]`},
	} {
		writeFrame(t, client, f.msgType, f.msg)
	}
	expectNextBackendFrame(t, client, backend, `3`)

	// a login refused by the proxy (session of the user, wrong token) does
	// not unlock the socket
	originalSessions := store.UserSessions
	store.UserSessions = map[string]*models.UserSession{
		"alice": {Username: "alice", NethCTIToken: "alice:v1token", JWTTokens: []string{"valid"}},
	}
	t.Cleanup(func() { store.UserSessions = originalSessions })
	writeFrame(t, client, websocket.TextMessage, `42["login",{"accessKeyId":"alice","token":"stolen"}]`)
	writeFrame(t, client, websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob"}]`)
	expectNextBackendFrame(t, client, backend, `3`)

	// a login the proxy does not know is forwarded for the backend to
	// refuse, and does not unlock the socket either
	writeFrame(t, client, websocket.TextMessage, `42["login",{"accessKeyId":"nobody","token":"x"}]`)
	if _, msg := readFrame(t, backend); msg != `42["login",{"accessKeyId":"nobody","token":"x"}]` {
		t.Fatalf("expected the unknown login on the backend, got %q", msg)
	}
	writeFrame(t, client, websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob"}]`)
	expectNextBackendFrame(t, client, backend, `3`)
}

func TestProxyForwardsEventsAfterLogin(t *testing.T) {
	client, backend := newProxyTestSetup(t, backendSilenceTimeout)

	originalSecret := configuration.Config.Secret_jwt
	configuration.Config.Secret_jwt = "socket-test-secret"
	t.Cleanup(func() { configuration.Config.Secret_jwt = originalSecret })
	token, err := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
		"id":  "alice",
		"exp": time.Now().Add(time.Hour).Unix(),
		"iat": time.Now().Unix(),
	}).SignedString([]byte(configuration.Config.Secret_jwt))
	if err != nil {
		t.Fatal(err)
	}
	originalSessions := store.UserSessions
	store.UserSessions = map[string]*models.UserSession{
		"alice": {Username: "alice", NethCTIToken: "alice:v1token", JWTTokens: []string{token}},
	}
	t.Cleanup(func() { store.UserSessions = originalSessions })

	// the login reaches the backend with the token of the legacy session
	writeFrame(t, client, websocket.TextMessage, `42["login",{"accessKeyId":"alice","token":"`+token+`","uaType":"desktop"}]`)
	if _, msg := readFrame(t, backend); !strings.Contains(msg, `"token":"v1token"`) {
		t.Fatalf("expected the rewritten login on the backend, got %q", msg)
	}

	// from now on every frame is forwarded
	for _, f := range []string{
		`42["message",{"message":"videoCallStart","destUser":"bob","callUser":"alice"}]`,
		`42["takeOverAck"]`,
		`43[]`,
	} {
		writeFrame(t, client, websocket.TextMessage, f)
		if _, msg := readFrame(t, backend); msg != f {
			t.Fatalf("expected %q on the backend, got %q", f, msg)
		}
	}
}

// a socket.io login with an ack id is handled as the one without: the token
// is rewritten, the ack id kept, and the socket unlocked
func TestProxyForwardsEventsAfterLoginWithAck(t *testing.T) {
	client, backend := newProxyTestSetup(t, backendSilenceTimeout)

	originalSecret := configuration.Config.Secret_jwt
	configuration.Config.Secret_jwt = "socket-test-secret"
	t.Cleanup(func() { configuration.Config.Secret_jwt = originalSecret })
	token, err := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, jwtv5.MapClaims{
		"id":  "alice",
		"exp": time.Now().Add(time.Hour).Unix(),
		"iat": time.Now().Unix(),
	}).SignedString([]byte(configuration.Config.Secret_jwt))
	if err != nil {
		t.Fatal(err)
	}
	originalSessions := store.UserSessions
	store.UserSessions = map[string]*models.UserSession{
		"alice": {Username: "alice", NethCTIToken: "alice:v1token", JWTTokens: []string{token}},
	}
	t.Cleanup(func() { store.UserSessions = originalSessions })

	writeFrame(t, client, websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob"}]`)
	expectNextBackendFrame(t, client, backend, `3`)

	writeFrame(t, client, websocket.TextMessage, `4217["login",{"accessKeyId":"alice","token":"`+token+`","uaType":"desktop"}]`)
	_, msg := readFrame(t, backend)
	if !strings.HasPrefix(msg, `4217["login",`) || !strings.Contains(msg, `"token":"v1token"`) || strings.Contains(msg, token) {
		t.Fatalf("expected the rewritten login with its ack id on the backend, got %q", msg)
	}

	writeFrame(t, client, websocket.TextMessage, `42["takeOverAck"]`)
	if _, msg := readFrame(t, backend); msg != `42["takeOverAck"]` {
		t.Fatalf("expected the event on the backend after the login, got %q", msg)
	}
}

// a login the proxy forwarded unchanged and the backend accepted (authe_ok)
// unlocks the socket as well
func TestProxyForwardsEventsAfterBackendLogin(t *testing.T) {
	client, backend := newProxyTestSetup(t, backendSilenceTimeout)

	writeFrame(t, client, websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob"}]`)
	expectNextBackendFrame(t, client, backend, `3`)

	// an event named like the confirmation, sent by the client, is not one
	writeFrame(t, client, websocket.TextMessage, `42["authe_ok",{}]`)
	expectNextBackendFrame(t, client, backend, `3`)

	writeFrame(t, backend, websocket.TextMessage, `42["authe_ok",{"message":"authorized successfully"}]`)
	if _, msg := readFrame(t, client); msg != `42["authe_ok",{"message":"authorized successfully"}]` {
		t.Fatalf("expected authe_ok on the client, got %q", msg)
	}
	writeFrame(t, client, websocket.TextMessage, `42["message",{"message":"videoCallStart","destUser":"bob"}]`)
	if _, msg := readFrame(t, backend); msg != `42["message",{"message":"videoCallStart","destUser":"bob"}]` {
		t.Fatalf("expected the event on the backend after authe_ok, got %q", msg)
	}
}
