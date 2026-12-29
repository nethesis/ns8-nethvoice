/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	jwtlib "github.com/golang-jwt/jwt/v5"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
)

// fakeTTSQuota keeps the limits and the usage in memory
type fakeTTSQuota struct {
	userLimit *int64
	pbxLimit  *int64
	userUsed  int64
	pbxUsed   int64
	refunds   int
	err       error
}

func limit(v int64) *int64 { return &v }

func (q *fakeTTSQuota) install(t *testing.T) {
	t.Helper()
	prevGet, prevReserve, prevRefund := ttsGetQuota, ttsReserve, ttsRefund
	ttsGetQuota = func(ctx context.Context, feature, username string) (db.AIQuota, error) {
		return db.AIQuota{Month: "2026-12", UserLimit: q.userLimit, UserUsed: q.userUsed, PBXLimit: q.pbxLimit, PBXUsed: q.pbxUsed}, q.err
	}
	ttsReserve = func(ctx context.Context, feature, username string, amount int64) (*db.AIReservation, error) {
		if q.err != nil {
			return nil, q.err
		}
		if q.userLimit != nil && q.userUsed+amount > *q.userLimit {
			return nil, db.ErrAIUserLimit
		}
		if q.pbxLimit != nil && q.pbxUsed+amount > *q.pbxLimit {
			return nil, db.ErrAIPBXLimit
		}
		q.userUsed += amount
		q.pbxUsed += amount
		return &db.AIReservation{Feature: feature, Month: "2026-12", Username: username, Amount: amount}, nil
	}
	ttsRefund = func(ctx context.Context, r *db.AIReservation) error {
		q.refunds++
		q.userUsed -= r.Amount
		q.pbxUsed -= r.Amount
		return nil
	}
	t.Cleanup(func() { ttsGetQuota, ttsReserve, ttsRefund = prevGet, prevReserve, prevRefund })
}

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
	(&fakeTTSQuota{}).install(t)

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
	r.Use(func(c *gin.Context) {
		c.Set("JWT_PAYLOAD", jwtlib.MapClaims{"id": "andrea"})
	})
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

func TestGenerateTTSLimits(t *testing.T) {
	logs.Init("nethcti-test")

	cases := []struct {
		name  string
		quota fakeTTSQuota
		scope string
	}{
		{"user limit", fakeTTSQuota{userLimit: limit(10), userUsed: 8}, "user"},
		{"pbx limit", fakeTTSQuota{userLimit: limit(100), pbxLimit: limit(5)}, "pbx"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sat := &fakeSatellite{available: true}
			sat.start(t)
			quota := tc.quota
			quota.install(t)

			w := postGenerate(t, `{"text":"ciao ciao","voice":"aura-2-cinzia-it"}`)
			if w.Code != http.StatusTooManyRequests || sat.speechCalls != 0 {
				t.Fatalf("expected 429 without synthesis, got %d (calls %d): %s", w.Code, sat.speechCalls, w.Body.String())
			}
			var body struct {
				Data map[string]string `json:"data"`
			}
			json.Unmarshal(w.Body.Bytes(), &body)
			if body.Data["limit_scope"] != tc.scope {
				t.Fatalf("expected scope %q, got %v", tc.scope, body.Data)
			}
		})
	}
}

func TestGenerateTTSCountsCharacters(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true}
	sat.start(t)
	quota := &fakeTTSQuota{userLimit: limit(100), pbxLimit: limit(1000)}
	quota.install(t)

	if w := postGenerate(t, `{"text":" caffè ","voice":"aura-2-cinzia-it"}`); w.Code != http.StatusOK {
		t.Fatalf("unexpected status %d: %s", w.Code, w.Body.String())
	}
	if quota.userUsed != 5 || quota.pbxUsed != 5 {
		t.Fatalf("expected 5 characters counted, got user %d pbx %d", quota.userUsed, quota.pbxUsed)
	}
}

func TestGenerateTTSRefundsOnFailure(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true, speechStatus: http.StatusInternalServerError}
	sat.start(t)
	quota := &fakeTTSQuota{userLimit: limit(100)}
	quota.install(t)

	if w := postGenerate(t, `{"text":"ciao","voice":"aura-2-cinzia-it"}`); w.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", w.Code)
	}
	if quota.refunds != 1 || quota.userUsed != 0 {
		t.Fatalf("expected the characters given back, got refunds %d used %d", quota.refunds, quota.userUsed)
	}
}

func TestGenerateTTSQuotaError(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true}
	sat.start(t)
	quota := &fakeTTSQuota{err: context.DeadlineExceeded}
	quota.install(t)

	if w := postGenerate(t, `{"text":"ciao","voice":"aura-2-cinzia-it"}`); w.Code != http.StatusServiceUnavailable || sat.speechCalls != 0 {
		t.Fatalf("expected 503 without synthesis, got %d (calls %d)", w.Code, sat.speechCalls)
	}
}

func TestGetTTSVoicesUsage(t *testing.T) {
	logs.Init("nethcti-test")

	cases := []struct {
		name      string
		quota     fakeTTSQuota
		remaining interface{}
		scope     string
	}{
		{"no limits", fakeTTSQuota{}, nil, ""},
		{"user nearest", fakeTTSQuota{userLimit: limit(100), userUsed: 40, pbxLimit: limit(1000), pbxUsed: 500}, float64(60), "user"},
		{"pbx nearest", fakeTTSQuota{userLimit: limit(100), pbxLimit: limit(1000), pbxUsed: 990}, float64(10), "pbx"},
		{"over limit", fakeTTSQuota{pbxLimit: limit(10), pbxUsed: 50}, float64(0), "pbx"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sat := &fakeSatellite{available: true}
			sat.start(t)
			quota := tc.quota
			quota.install(t)

			req := httptest.NewRequest(http.MethodGet, "/tts/voices", nil)
			w := httptest.NewRecorder()
			ttsRouter().ServeHTTP(w, req)

			var body struct {
				Data struct {
					Usage map[string]interface{} `json:"usage"`
				} `json:"data"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Data.Usage["remaining_characters"] != tc.remaining || body.Data.Usage["limit_scope"] != tc.scope {
				t.Fatalf("unexpected usage %v", body.Data.Usage)
			}
		})
	}
}

func TestGenerateTTSSatelliteBusy(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true, speechStatus: http.StatusServiceUnavailable}
	sat.start(t)
	quota := &fakeTTSQuota{userLimit: limit(100)}
	quota.install(t)

	w := postGenerate(t, `{"text":"ciao","voice":"aura-2-cinzia-it"}`)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d: %s", w.Code, w.Body.String())
	}
	if quota.refunds != 1 || quota.userUsed != 0 {
		t.Fatalf("expected the characters given back, got refunds %d used %d", quota.refunds, quota.userUsed)
	}
}

func TestGenerateTTSBodyTooLarge(t *testing.T) {
	logs.Init("nethcti-test")
	sat := &fakeSatellite{available: true}
	sat.start(t)

	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64)
		c.Set("JWT_PAYLOAD", jwtlib.MapClaims{"id": "andrea"})
	})
	r.POST("/tts/generate", GenerateTTS)
	w := httptest.NewRecorder()
	payload := `{"text":"` + strings.Repeat("a", 200) + `","voice":"aura-2-cinzia-it"}`
	req := httptest.NewRequest(http.MethodPost, "/tts/generate", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d: %s", w.Code, w.Body.String())
	}
	if sat.speechCalls != 0 {
		t.Fatalf("expected no generation, got %d", sat.speechCalls)
	}
}
