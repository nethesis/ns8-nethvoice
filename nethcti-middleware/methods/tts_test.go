/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
)

type fakeSatellite struct {
	available    bool
	speechStatus int
	speechForm   map[string]string
	speechCalls  int
	authHeader   string
}

func (f *fakeSatellite) start(t *testing.T) {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/api/get_models", func(w http.ResponseWriter, r *http.Request) {
		f.authHeader = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"models":        []string{"aura-2-cinzia-it", "aura-2-andromeda-en", "aura-2-cesare-it"},
			"tts_available": f.available,
		})
	})
	mux.HandleFunc("/api/get_speech", func(w http.ResponseWriter, r *http.Request) {
		f.speechCalls++
		r.ParseForm()
		f.speechForm = map[string]string{
			"text":     r.PostForm.Get("text"),
			"model":    r.PostForm.Get("model"),
			"language": r.PostForm.Get("language"),
		}
		if f.speechStatus != 0 && f.speechStatus != http.StatusOK {
			w.WriteHeader(f.speechStatus)
			w.Write([]byte(`{"detail":"boom"}`))
			return
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Write([]byte("ID3fake-mp3"))
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)

	prevBaseURL := ttsBaseURLFunc
	prevToken := configuration.Config.SatelliteAPIToken
	ttsBaseURLFunc = func() string { return server.URL }
	configuration.Config.SatelliteAPIToken = "secret"
	t.Cleanup(func() {
		ttsBaseURLFunc = prevBaseURL
		configuration.Config.SatelliteAPIToken = prevToken
	})
}

func ttsRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/tts/voices", GetTTSVoices)
	r.POST("/tts/generate", GenerateTTS)
	return r
}

func TestGetTTSVoicesAvailable(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true}
	sat.start(t)

	w := httptest.NewRecorder()
	ttsRouter().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tts/voices", nil))

	if w.Code != http.StatusOK {
		t.Fatalf("unexpected status %d: %s", w.Code, w.Body.String())
	}
	var body struct {
		Data TTSVoices `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if !body.Data.Available {
		t.Fatalf("expected available")
	}
	if body.Data.MaxTextLength != TTSMaxTextLength {
		t.Fatalf("unexpected max text length %d", body.Data.MaxTextLength)
	}
	it := body.Data.Voices["it"]
	if len(it) != 2 || it[0] != "aura-2-cesare-it" || it[1] != "aura-2-cinzia-it" {
		t.Fatalf("unexpected it voices: %v", it)
	}
	if sat.authHeader != "Bearer secret" {
		t.Fatalf("unexpected auth header %q", sat.authHeader)
	}
}

func TestGetTTSVoicesWithoutKey(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: false}
	sat.start(t)

	w := httptest.NewRecorder()
	ttsRouter().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tts/voices", nil))

	var body struct {
		Data TTSVoices `json:"data"`
	}
	json.Unmarshal(w.Body.Bytes(), &body)
	if w.Code != http.StatusOK || body.Data.Available || len(body.Data.Voices) != 0 {
		t.Fatalf("expected not available, got %d %s", w.Code, w.Body.String())
	}
}

func TestGetTTSVoicesSatelliteDown(t *testing.T) {
	logs.Init("nethcti-test")
	prev := ttsBaseURLFunc
	ttsBaseURLFunc = func() string { return "http://127.0.0.1:1" }
	t.Cleanup(func() { ttsBaseURLFunc = prev })

	w := httptest.NewRecorder()
	ttsRouter().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tts/voices", nil))

	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"available":false`) {
		t.Fatalf("expected not available, got %d %s", w.Code, w.Body.String())
	}
}

func postGenerate(t *testing.T, payload string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/tts/generate", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	ttsRouter().ServeHTTP(w, req)
	return w
}

func TestGenerateTTS(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true}
	sat.start(t)

	w := postGenerate(t, `{"text":"  Ciao, benvenuti  ","voice":"aura-2-cinzia-it"}`)

	if w.Code != http.StatusOK {
		t.Fatalf("unexpected status %d: %s", w.Code, w.Body.String())
	}
	if ct := w.Header().Get("Content-Type"); ct != "audio/mpeg" {
		t.Fatalf("unexpected content type %q", ct)
	}
	if w.Body.String() != "ID3fake-mp3" {
		t.Fatalf("unexpected body %q", w.Body.String())
	}
	if sat.speechForm["text"] != "Ciao, benvenuti" || sat.speechForm["model"] != "aura-2-cinzia-it" || sat.speechForm["language"] != "it" {
		t.Fatalf("unexpected satellite form: %v", sat.speechForm)
	}
}

func TestGenerateTTSValidation(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true}
	sat.start(t)

	tooLong := strings.Repeat("è", TTSMaxTextLength+1)
	maxLen := strings.Repeat("è", TTSMaxTextLength)

	cases := []struct {
		name    string
		payload string
		status  int
	}{
		{"invalid json", `{`, http.StatusBadRequest},
		{"empty text", `{"text":"   ","voice":"aura-2-cinzia-it"}`, http.StatusBadRequest},
		{"missing voice", `{"text":"ciao"}`, http.StatusBadRequest},
		{"unknown voice", `{"text":"ciao","voice":"aura-2-unknown-it"}`, http.StatusBadRequest},
		{"too long", `{"text":"` + tooLong + `","voice":"aura-2-cinzia-it"}`, http.StatusBadRequest},
		{"max length", `{"text":"` + maxLen + `","voice":"aura-2-cinzia-it"}`, http.StatusOK},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sat.speechCalls = 0
			w := postGenerate(t, tc.payload)
			if w.Code != tc.status {
				t.Fatalf("expected %d, got %d: %s", tc.status, w.Code, w.Body.String())
			}
			if tc.status != http.StatusOK && sat.speechCalls != 0 {
				t.Fatalf("satellite must not be called on invalid input")
			}
		})
	}
}

func TestGenerateTTSUnavailable(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: false}
	sat.start(t)

	w := postGenerate(t, `{"text":"ciao","voice":"aura-2-cinzia-it"}`)
	if w.Code != http.StatusServiceUnavailable || sat.speechCalls != 0 {
		t.Fatalf("expected 503 without synthesis, got %d (calls %d)", w.Code, sat.speechCalls)
	}
}

func TestGenerateTTSSatelliteError(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true, speechStatus: http.StatusInternalServerError}
	sat.start(t)

	w := postGenerate(t, `{"text":"ciao","voice":"aura-2-cinzia-it"}`)
	if w.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d: %s", w.Code, w.Body.String())
	}
}
