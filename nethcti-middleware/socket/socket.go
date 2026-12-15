package socket

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/mqtt"
	"github.com/nethesis/nethcti-middleware/store"
	"github.com/nethesis/nethcti-middleware/utils"
)

var mqttChannel chan mqtt.WebSocketMessage

// SetMQTTChannel sets the MQTT channel for forwarding messages to WebSocket clients
func SetMQTTChannel(ch chan mqtt.WebSocketMessage) {
	mqttChannel = ch
	// Start global MQTT message handler
	go handleMQTTMessages()
}

// handleMQTTMessages processes MQTT messages and broadcasts them to authorized connections
func handleMQTTMessages() {
	for mqttMsg := range mqttChannel {
		connManager.BroadcastMQTTMessage(mqttMsg.Type, mqttMsg.Data)
	}
}

// backendSilenceTimeout is how long the backend may stay completely silent
// before the proxy stops answering the client pings by itself. The backend
// sends an engine.io ping every 25 seconds, so a longer silence means it is
// hung: the pings are forwarded again and the client detects it.
const backendSilenceTimeout = 90 * time.Second

func WsProxyHandler(c *gin.Context) {
	wsProxy(c, backendSilenceTimeout)
}

func wsProxy(c *gin.Context, silenceTimeout time.Duration) {
	protocol := "wss"
	if configuration.Config.V1Protocol == "http" {
		protocol = "ws"
	}

	// Upgrade client connection
	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}
	clientConn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		c.String(http.StatusInternalServerError, "WebSocket upgrade failed: %v", err)
		return
	}
	defer clientConn.Close()

	// the goroutines below may outlive this function for a moment
	cm := connManager
	cm.TrackConnection(clientConn)
	defer cm.RemoveConnection(clientConn)

	// Connect to backend
	backendURL := url.URL{
		Scheme:   protocol,
		Host:     configuration.Config.V1WsEndpoint,
		Path:     configuration.Config.V1WsPath + "/",
		RawQuery: c.Request.URL.RawQuery,
	}
	backendHeader := http.Header{}
	if clientIP := c.ClientIP(); clientIP != "" {
		backendHeader.Set("X-Forwarded-For", clientIP)
	}
	backendConn, _, err := websocket.DefaultDialer.Dial(backendURL.String(), backendHeader)
	if err != nil {
		c.String(http.StatusBadGateway, "Failed to connect to backend WebSocket: %v", err)
		return
	}
	defer backendConn.Close()

	// time of the last frame received from the backend, in unix nanoseconds
	var lastBackendFrame atomic.Int64
	lastBackendFrame.Store(time.Now().UnixNano())

	// set by a successful login: until then only the login and the protocol
	// frames reach the backend
	var loggedIn atomic.Bool
	clientIP := c.ClientIP()

	errc := make(chan error, 3)

	// Client → Backend
	go func() {
		backendSilent := false
		for {
			msgType, msg, err := clientConn.ReadMessage()
			if err != nil {
				errc <- err
				return
			}

			// Answer the application ping 42<id>["ping"] here: the backend
			// only acks it, and late acks under load make the clients reconnect
			if msgType == websocket.TextMessage {
				if ackID, isPing := parsePingWithAck(msg); isPing {
					silence := time.Since(time.Unix(0, lastBackendFrame.Load()))
					if silence < silenceTimeout {
						if backendSilent {
							backendSilent = false
							logs.Log("[INFO][WS] backend is sending again, answering pings locally")
						}
						ack := strconv.AppendUint([]byte("43"), ackID, 10)
						ack = append(ack, "[]"...)
						if err := cm.WriteMessage(clientConn, websocket.TextMessage, ack); err != nil {
							errc <- err
							return
						}
						continue // Don't forward to backend
					}
					if !backendSilent {
						backendSilent = true
						logs.Log(fmt.Sprintf("[WARNING][WS] no frames from the backend for %s, forwarding pings to it", silence.Round(time.Second)))
					}
				}
			}

			// Intercept transcription control messages
			if msgType == websocket.TextMessage && isTranscriptionControl(msg) {
				eventName, payload, isSocketIOEvent := parseSocketIOEvent(msg)
				if isSocketIOEvent && eventName == "start_transcription" {
					if user, exists := cm.GetConnection(clientConn); exists {
						callid, _ := payload["linkedid"].(string)
						if callid == "" {
							callid, _ = payload["uniqueid"].(string)
						}
						if callid == "" {
							continue
						}

						shouldPublish := !user.TranscriptionEnabled || user.TranscriptionUniqueID != callid
						if !user.TranscriptionEnabled {
							user.TranscriptionEnabled = true
							logs.Log(fmt.Sprintf("[INFO][WS] Transcription enabled for user %s", user.Username))
						}
						user.TranscriptionUniqueID = callid

						if shouldPublish {
							err := mqtt.Publish("satellite/transcription/control", map[string]interface{}{
								"action":   "start",
								"linkedid": callid,
								"username": user.Username,
							})
							if err != nil {
								logs.Log(fmt.Sprintf("[ERROR][MQTT] Failed to publish start transcription control: %v", err))
							}
						}
					}
					continue // Don't forward to backend
				}

				if isSocketIOEvent && eventName == "stop_transcription" {
					if user, exists := cm.GetConnection(clientConn); exists {
						callid, _ := payload["linkedid"].(string)
						if callid == "" {
							callid, _ = payload["uniqueid"].(string)
						}
						if callid == "" {
							callid = user.TranscriptionUniqueID
						}
						if callid == "" {
							continue
						}

						shouldPublish := user.TranscriptionEnabled && (user.TranscriptionUniqueID == "" || user.TranscriptionUniqueID == callid)
						if user.TranscriptionEnabled {
							user.TranscriptionEnabled = false
							logs.Log(fmt.Sprintf("[INFO][WS] Transcription disabled for user %s", user.Username))
						}
						if user.TranscriptionUniqueID == callid {
							user.TranscriptionUniqueID = ""
						}

						if shouldPublish {
							err := mqtt.Publish("satellite/transcription/control", map[string]interface{}{
								"action":   "stop",
								"linkedid": callid,
								"username": user.Username,
							})
							if err != nil {
								logs.Log(fmt.Sprintf("[ERROR][MQTT] Failed to publish stop transcription control: %v", err))
							}
						}
					}
					continue // Don't forward to backend
				}
			}

			// Intercept socket.io login message type: 42["login", {...}],
			// or 42<ack id>["login", {...}] with an ack
			if loginStart, isLogin := loginEventStart(msgType, msg); isLogin {
				var payload []interface{}
				if err := json.Unmarshal(msg[loginStart:], &payload); err == nil && len(payload) > 1 {
					// payload[0] should be "login", payload[1] the JSON
					if loginData, ok := payload[1].(map[string]interface{}); ok {
						// Check if accessKeyId exists and is valid
						accessKeyId, ok := loginData["accessKeyId"].(string)
						if ok {
							session, sessionExists := store.GetSession(accessKeyId)
							clientJWTToken, hasToken := loginData["token"].(string)

							if sessionExists && hasToken {
								if !utils.Contains(clientJWTToken, session.JWTTokens) {
									logs.Log(fmt.Sprintf("[ERROR][WS] Invalid JWT token for websocket login user=%s", accessKeyId))
									continue
								}

								// same checks as the HTTP API: a valid token of this
								// user, with the OTP verified when 2FA is enabled
								claims, err := utils.ParseUserJWT(clientJWTToken, configuration.Config.Secret_jwt)
								if err != nil || claims["id"] != session.Username {
									logs.Log(fmt.Sprintf("[ERROR][WS] Invalid JWT token for websocket login user=%s", accessKeyId))
									continue
								}
								if utils.OTPPending(claims) {
									logs.Log(fmt.Sprintf("[ERROR][WS] websocket login refused for user=%s (2FA required but OTP not verified in token)", accessKeyId))
									continue
								}

								tokenPartsRaw := strings.SplitN(session.NethCTIToken, ":", 2)
								if len(tokenPartsRaw) < 2 || tokenPartsRaw[1] == "" {
									logs.Log(fmt.Sprintf("[ERROR][WS] Invalid session token format for user=%s", accessKeyId))
									continue
								}

								// Extract only the token from the string "username:token"
								loginData["token"] = tokenPartsRaw[1]

								displayName := session.Username
								phoneNumbers := []string{}

								displayNameFromStore, phoneNumbersFromStore, err := store.GetUserDisplayInfo(session.Username)
								if err == nil {
									displayName = displayNameFromStore
									phoneNumbers = phoneNumbersFromStore
								} else {
									logs.Log(fmt.Sprintf("[WARNING][WS] Failed to get in-memory user info for %s: %v", session.Username, err))
								}

								// Register the connection with user data
								user := &UserConnection{
									Username:             session.Username,
									AccessKeyId:          accessKeyId,
									JWTToken:             clientJWTToken,
									DisplayName:          displayName,
									PhoneNumbers:         phoneNumbers,
									TranscriptionEnabled: false,
								}
								cm.AddConnection(clientConn, user)
								loggedIn.Store(true)

								// Re-encode the message, keeping the ack id
								newPayload, _ := json.Marshal([]interface{}{payload[0], loginData})
								msg = append(append([]byte{}, msg[:loginStart]...), newPayload...)
							}
						}
					}
				}
			}

			// A socket that has not logged in may only log in: its events
			// would otherwise reach the backend handlers as anonymous
			if !loggedIn.Load() && !allowedBeforeLogin(msgType, msg) {
				noteDroppedBeforeLogin(clientIP)
				continue
			}

			err = backendConn.WriteMessage(msgType, msg)
			if err != nil {
				errc <- err
				return
			}
		}
	}()

	// Backend → Client
	go func() {
		for {
			msgType, msg, err := backendConn.ReadMessage()
			if err != nil {
				errc <- err
				return
			}
			lastBackendFrame.Store(time.Now().UnixNano())

			// the backend accepted a login the proxy forwarded unchanged
			if !loggedIn.Load() && msgType == websocket.TextMessage && bytes.HasPrefix(msg, []byte(`42["authe_ok"`)) {
				loggedIn.Store(true)
			}

			err = cm.WriteMessage(clientConn, msgType, msg)
			if err != nil {
				errc <- err
				return
			}
		}
	}()

	<-errc
}

// CloseRevokedConnections disconnects the websockets of a user logged in with
// a token that is no longer valid, e.g. after a password change
func CloseRevokedConnections(username string) int {
	session := store.UserSessions[username]
	closed := 0
	for conn, user := range connManager.GetAllConnections() {
		if user.AccessKeyId != username || (session != nil && utils.Contains(user.JWTToken, session.JWTTokens)) {
			continue
		}
		// socket.io disconnect packet: the client logs out instead of reconnecting
		connManager.WriteMessage(conn, websocket.TextMessage, []byte("41"))
		conn.Close()
		closed++
	}
	return closed
}

// eventStart splits a socket.io event packet of the default namespace,
// 42["name",...] or 42<ack id>["name",...]: it returns the index of its JSON
// array and the ack id, with hasAck false when the packet has none.
func eventStart(msg []byte) (start int, ackID uint64, hasAck bool, ok bool) {
	if len(msg) < 3 || msg[0] != '4' || msg[1] != '2' {
		return 0, 0, false, false
	}
	i := 2
	for i < len(msg) && msg[i] >= '0' && msg[i] <= '9' {
		i++
	}
	if i > 2 {
		id, err := strconv.ParseUint(string(msg[2:i]), 10, 64)
		if err != nil {
			return 0, 0, false, false
		}
		ackID, hasAck = id, true
	}
	if i >= len(msg) || msg[i] != '[' {
		return 0, 0, false, false
	}
	return i, ackID, hasAck, true
}

// eventArgs returns what follows the event name in the JSON array of an
// event packet that starts at start, when the event is name
func eventArgs(msg []byte, start int, name string) ([]byte, bool) {
	rest := bytes.TrimLeft(msg[start+1:], " \t\r\n")
	quoted := `"` + name + `"`
	if !bytes.HasPrefix(rest, []byte(quoted)) {
		return nil, false
	}
	return bytes.TrimSpace(rest[len(quoted):]), true
}

// loginEventStart reports whether msg is the socket.io "login" event of the
// default namespace, with or without an ack id, and returns the index of its
// JSON array
func loginEventStart(msgType int, msg []byte) (int, bool) {
	if msgType != websocket.TextMessage || !bytes.HasPrefix(msg, []byte("42")) {
		return 0, false
	}
	start, _, _, ok := eventStart(msg)
	if !ok {
		return 0, false
	}
	rest, ok := eventArgs(msg, start, "login")
	if !ok || len(rest) == 0 || (rest[0] != ',' && rest[0] != ']') {
		return 0, false
	}
	return start, true
}

// parsePingWithAck reports whether msg is the socket.io application event
// "ping" of the default namespace with an ack id, e.g. 4215["ping"], and
// returns the ack id. Pings without an ack id are not matched.
func parsePingWithAck(msg []byte) (uint64, bool) {
	// cheap checks first: this runs on every client text frame
	if len(msg) < 4 || msg[0] != '4' || msg[1] != '2' || msg[2] < '0' || msg[2] > '9' {
		return 0, false
	}

	i, ackID, _, ok := eventStart(msg)
	if !ok {
		return 0, false
	}
	rest, ok := eventArgs(msg, i, "ping")
	if !ok {
		return 0, false
	}
	if len(rest) == 1 && rest[0] == ']' {
		return ackID, true
	}

	// extra arguments: accept them only in a well formed packet
	if len(rest) > 0 && rest[0] == ',' && json.Valid(msg[i:]) {
		return ackID, true
	}
	return 0, false
}

// allowedBeforeLogin reports whether a client frame may reach the backend
// before the socket has logged in: the engine.io protocol frames, the
// socket.io connection to the default namespace, the login event and the
// application ping. Any other event, ack or binary frame is dropped.
func allowedBeforeLogin(msgType int, msg []byte) bool {
	if msgType != websocket.TextMessage || len(msg) == 0 {
		return false
	}
	switch msg[0] {
	case '1', '2', '3', '5', '6': // engine.io close, ping, pong, upgrade, noop
		return true
	case '4': // engine.io message: a socket.io packet follows
	default:
		return false
	}
	if len(msg) < 2 {
		return false
	}
	switch msg[1] {
	case '0': // connect, default namespace only, with an optional auth object
		return len(msg) == 2 || msg[2] == '{'
	case '1': // disconnect from the default namespace
		return len(msg) == 2
	case '2': // event
		if _, isLogin := loginEventStart(msgType, msg); isLogin || bytes.Equal(msg, []byte(`42["ping"]`)) {
			return true
		}
		_, isPing := parsePingWithAck(msg)
		return isPing
	}
	return false
}

// droppedBeforeLogin counts the client frames dropped because their socket
// had not logged in: they are summed up in at most one log line a minute
var droppedBeforeLogin struct {
	sync.Mutex
	count   int
	lastLog time.Time
}

const droppedBeforeLoginLogInterval = time.Minute

func noteDroppedBeforeLogin(clientIP string) {
	droppedBeforeLogin.Lock()
	defer droppedBeforeLogin.Unlock()

	droppedBeforeLogin.count++
	if time.Since(droppedBeforeLogin.lastLog) < droppedBeforeLoginLogInterval {
		return
	}
	logs.Log(fmt.Sprintf("[WARNING][WS] dropped %d frames from websockets that did not log in, the last one from %s",
		droppedBeforeLogin.count, clientIP))
	droppedBeforeLogin.count = 0
	droppedBeforeLogin.lastLog = time.Now()
}

// isTranscriptionControl is a cheap pre-check for the events that
// parseSocketIOEvent must decode
func isTranscriptionControl(msg []byte) bool {
	return bytes.HasPrefix(msg, []byte(`42["start_transcription"`)) ||
		bytes.HasPrefix(msg, []byte(`42["stop_transcription"`))
}

func parseSocketIOEvent(msg []byte) (string, map[string]interface{}, bool) {
	if !bytes.HasPrefix(msg, []byte("42[")) {
		return "", nil, false
	}

	var payload []json.RawMessage
	if err := json.Unmarshal(msg[2:], &payload); err != nil || len(payload) == 0 {
		return "", nil, false
	}

	var eventName string
	if err := json.Unmarshal(payload[0], &eventName); err != nil || eventName == "" {
		return "", nil, false
	}

	eventPayload := map[string]interface{}{}
	if len(payload) > 1 {
		_ = json.Unmarshal(payload[1], &eventPayload)
	}

	return eventName, eventPayload, true
}
