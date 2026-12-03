package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestChatUsers(t *testing.T) {
	mw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer good" {
			w.WriteHeader(401)
			return
		}
		w.Write([]byte(`{"username":"mario","profile":{"macro_permissions":{"nethvoice_cti":{"permissions":{"chat":{"value":true}}}}}}`))
	}))
	defer mw.Close()
	get := func(cfg, token string) (int, []string) {
		h := (&Server{MW: NewMiddleware(mw.URL), CTIConfig: cfg}).Handler()
		r := httptest.NewRequest("GET", "/users/chat", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var out struct{ Users []string }
		json.NewDecoder(w.Body).Decode(&out)
		return w.Code, out.Users
	}
	cfg := ctiConfig(t, map[string]string{"mario": "3", "luigi": "1", "AnnaRossi": "3"})
	if code, users := get(cfg, "good"); code != 200 || len(users) != 2 || users[0] != "annarossi" || users[1] != "mario" {
		t.Errorf("got %d %v, want 200 [annarossi mario]: luigi has no chat, names in lower case like the CTI", code, users)
	}
	if code, _ := get(cfg, "bad"); code != 401 {
		t.Errorf("bad token: %d, want 401", code)
	}
	if code, _ := get("", "good"); code != 503 {
		t.Errorf("no CTI configuration: %d, want 503", code)
	}
	if code, _ := get(t.TempDir(), "good"); code != 503 {
		t.Errorf("CTI configuration missing: %d, want 503", code)
	}
}

func TestWithoutChat(t *testing.T) {
	cfg := ctiConfig(t, map[string]string{"mario": "3", "luigi": "1", "AnnaRossi": "3"})
	s := &Server{CTIConfig: cfg}
	if s.withoutChat("mario") {
		t.Error("mario has the chat")
	}
	if s.withoutChat("annarossi") || s.withoutChat("AnnaRossi") {
		t.Error("AnnaRossi has the chat, whatever the case")
	}
	if !s.withoutChat("luigi") {
		t.Error("luigi has no chat: his messages must be refused")
	}
	// Unknown: never refuse on a guess.
	if (&Server{}).withoutChat("luigi") || (&Server{CTIConfig: t.TempDir()}).withoutChat("luigi") {
		t.Error("refused without a readable CTI configuration")
	}
}
