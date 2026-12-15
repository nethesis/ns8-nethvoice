package socket

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/nethesis/nethcti-middleware/configuration"
)

func TestWsProxyHandlerForwardsClientAddress(t *testing.T) {
	forwardedFor := make(chan string, 1)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwardedFor <- r.Header.Get("X-Forwarded-For")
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
		}
	}))
	defer backend.Close()

	originalConfig := configuration.Config
	t.Cleanup(func() { configuration.Config = originalConfig })
	configuration.Config.V1Protocol = "http"
	configuration.Config.V1WsEndpoint = strings.TrimPrefix(backend.URL, "http://")
	configuration.Config.V1WsPath = "/socket.io"

	useTestConnManager(t)
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/ws/", WsProxyHandler)
	proxy := httptest.NewServer(router)
	defer proxy.Close()

	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(proxy.URL, "http")+"/ws/", nil)
	if err != nil {
		t.Fatalf("dial proxy: %v", err)
	}
	defer client.Close()

	select {
	case got := <-forwardedFor:
		if got != "127.0.0.1" {
			t.Fatalf("expected X-Forwarded-For 127.0.0.1, got %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("backend not reached")
	}
}
