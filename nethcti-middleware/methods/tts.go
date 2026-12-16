/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	jwt "github.com/appleboy/gin-jwt/v3"
	"github.com/fatih/structs"
	"github.com/gin-gonic/gin"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
)

// TTSMaxTextLength is the longest text, in characters, accepted for speech
// generation: it bounds the cost of a single request to the paid TTS service
const TTSMaxTextLength = 1000

// Largest generated audio accepted from Satellite: 1,000 characters of MP3
// are about 2 MB
const ttsMaxAudioBytes = 10 << 20

var (
	ttsModelsTimeout = 10 * time.Second
	// Longer than the 300 s Satellite waits for Deepgram, so that the
	// characters are not given back while Deepgram may still bill them
	ttsSpeechTimeout = 6 * time.Minute
	ttsHTTPClient    = &http.Client{}
	ttsBaseURLFunc   = satelliteBaseURL
)

var errTTSUnavailable = errors.New("text to speech is not available")

// ttsQuotaFeature is the key of text to speech in the AI limits and usage
const ttsQuotaFeature = "text_to_speech"

// Monthly limits of the characters generated, set by the administrator
var (
	ttsGetQuota = db.GetAIQuota
	ttsReserve  = db.ReserveAIUsage
	ttsRefund   = db.RefundAIUsage
)

type ttsModelsResponse struct {
	Models       []string `json:"models"`
	TTSAvailable bool     `json:"tts_available"`
}

// TTSVoices is the text to speech availability with the voices grouped by
// language code
type TTSVoices struct {
	Available     bool                `json:"available" structs:"available"`
	MaxTextLength int                 `json:"max_text_length" structs:"max_text_length"`
	Voices        map[string][]string `json:"voices" structs:"voices"`
	Usage         *TTSUsage           `json:"usage" structs:"usage"`
}

// TTSUsage is what the user can still generate this month. A nil
// RemainingCharacters means no limit; LimitScope tells which limit is the
// nearest: "user" or "pbx".
type TTSUsage struct {
	Month               string `json:"month" structs:"month"`
	RemainingCharacters *int64 `json:"remaining_characters" structs:"remaining_characters"`
	LimitScope          string `json:"limit_scope" structs:"limit_scope"`
}

func ttsUsageFromQuota(quota db.AIQuota) *TTSUsage {
	usage := &TTSUsage{Month: quota.Month}
	remaining := func(limit *int64, used int64) *int64 {
		if limit == nil {
			return nil
		}
		left := *limit - used
		if left < 0 {
			left = 0
		}
		return &left
	}
	user := remaining(quota.UserLimit, quota.UserUsed)
	pbx := remaining(quota.PBXLimit, quota.PBXUsed)
	switch {
	case user != nil && (pbx == nil || *user <= *pbx):
		usage.RemainingCharacters = user
		usage.LimitScope = "user"
	case pbx != nil:
		usage.RemainingCharacters = pbx
		usage.LimitScope = "pbx"
	}
	return usage
}

func ttsUsername(c *gin.Context) string {
	if claims := jwt.ExtractClaims(c); claims != nil {
		username, _ := claims["id"].(string)
		return username
	}
	return ""
}

type ttsGenerateRequest struct {
	Text  string `json:"text"`
	Voice string `json:"voice"`
}

func satelliteBaseURL() string {
	cfg := configuration.Config
	return "http://" + net.JoinHostPort(cfg.SatelliteHTTPHost, cfg.SatelliteHTTPPort)
}

func setSatelliteAuth(req *http.Request) {
	if token := strings.TrimSpace(configuration.Config.SatelliteAPIToken); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
}

// fetchTTSModels reads the voices from Satellite and whether it can
// synthesize speech (a Deepgram API key is configured)
func fetchTTSModels(ctx context.Context) (*ttsModelsResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, ttsModelsTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ttsBaseURLFunc()+"/api/get_models", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	setSatelliteAuth(req)

	resp, err := ttsHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("satellite get_models returned status %d", resp.StatusCode)
	}

	var payload ttsModelsResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil {
		return nil, fmt.Errorf("invalid satellite get_models response: %w", err)
	}
	return &payload, nil
}

// ttsVoiceLanguage returns the language code of a voice, the suffix of its
// model name (e.g. "aura-2-cinzia-it" -> "it")
func ttsVoiceLanguage(voice string) string {
	idx := strings.LastIndex(voice, "-")
	if idx < 0 || idx == len(voice)-1 {
		return ""
	}
	return strings.ToLower(voice[idx+1:])
}

func groupTTSVoices(models []string) map[string][]string {
	voices := map[string][]string{}
	for _, model := range models {
		model = strings.TrimSpace(model)
		language := ttsVoiceLanguage(model)
		if language == "" {
			continue
		}
		voices[language] = append(voices[language], model)
	}
	for language := range voices {
		sort.Strings(voices[language])
	}
	return voices
}

// GetTTSVoices returns whether text to speech is available and its voices.
// When Satellite is not running or has no Deepgram API key, it is reported as
// not available.
func GetTTSVoices(c *gin.Context) {
	result := TTSVoices{MaxTextLength: TTSMaxTextLength, Voices: map[string][]string{}}

	payload, err := fetchTTSModels(c.Request.Context())
	if err != nil {
		logs.Log("[WARN][TTS] satellite is not reachable: " + err.Error())
	} else {
		result.Available = payload.TTSAvailable
		if result.Available {
			result.Voices = groupTTSVoices(payload.Models)
			quota, err := ttsGetQuota(c.Request.Context(), ttsQuotaFeature, ttsUsername(c))
			if err != nil {
				logs.Log("[WARN][TTS] cannot read the usage limits: " + err.Error())
			} else {
				result.Usage = ttsUsageFromQuota(quota)
			}
		}
	}

	c.JSON(http.StatusOK, structs.Map(models.StatusOK{
		Code:    http.StatusOK,
		Message: "tts voices",
		Data:    result,
	}))
}

// GenerateTTS synthesizes the given text with the given voice and returns the
// MP3 audio
func GenerateTTS(c *gin.Context) {
	var req ttsGenerateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			ttsError(c, http.StatusRequestEntityTooLarge, "request too large")
			return
		}
		ttsError(c, http.StatusBadRequest, "invalid request")
		return
	}

	text := strings.TrimSpace(req.Text)
	voice := strings.TrimSpace(req.Voice)
	if text == "" {
		ttsError(c, http.StatusBadRequest, "text is required")
		return
	}
	if utf8.RuneCountInString(text) > TTSMaxTextLength {
		ttsError(c, http.StatusBadRequest, "text is too long")
		return
	}
	if voice == "" {
		ttsError(c, http.StatusBadRequest, "voice is required")
		return
	}

	payload, err := fetchTTSModels(c.Request.Context())
	if err != nil {
		logs.Log("[ERR][TTS] satellite is not reachable: " + err.Error())
		ttsError(c, http.StatusServiceUnavailable, errTTSUnavailable.Error())
		return
	}
	if !payload.TTSAvailable {
		ttsError(c, http.StatusServiceUnavailable, errTTSUnavailable.Error())
		return
	}

	validVoice := false
	for _, model := range payload.Models {
		if model == voice {
			validVoice = true
			break
		}
	}
	if !validVoice {
		ttsError(c, http.StatusBadRequest, "invalid voice")
		return
	}

	username := ttsUsername(c)
	if username == "" {
		ttsError(c, http.StatusUnauthorized, "invalid user")
		return
	}
	characters := int64(utf8.RuneCountInString(text))

	// Count the characters before generating, so that parallel requests
	// cannot go over the monthly limits
	reservation, err := ttsReserve(c.Request.Context(), ttsQuotaFeature, username, characters)
	switch {
	case errors.Is(err, db.ErrAIUserLimit):
		logs.Log(fmt.Sprintf("[INFO][TTS] user %s reached the monthly limit: chars=%d", username, characters))
		ttsLimitError(c, err.Error(), "user")
		return
	case errors.Is(err, db.ErrAIPBXLimit):
		logs.Log(fmt.Sprintf("[INFO][TTS] the PBX reached the monthly limit: user=%s chars=%d", username, characters))
		ttsLimitError(c, err.Error(), "pbx")
		return
	case err != nil:
		logs.Log("[ERR][TTS] cannot check the usage limits: " + err.Error())
		ttsError(c, http.StatusServiceUnavailable, "cannot check the usage limits")
		return
	}

	logs.Log(fmt.Sprintf("[INFO][TTS] user %s generates speech: voice=%s chars=%d", username, voice, characters))

	audio, err := synthesizeSpeech(c.Request.Context(), text, voice)
	if err != nil {
		logs.Log("[ERR][TTS] speech generation failed for user " + username + ": " + err.Error())
		// Give the characters back, unless the client went away: the
		// service may have generated (and billed) the speech anyway
		if c.Request.Context().Err() == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			if rerr := ttsRefund(ctx, reservation); rerr != nil {
				logs.Log("[ERR][TTS] cannot give back the usage of user " + username + ": " + rerr.Error())
			}
			cancel()
		}
		if errors.Is(err, errTTSUnavailable) {
			ttsError(c, http.StatusServiceUnavailable, errTTSUnavailable.Error())
			return
		}
		ttsError(c, http.StatusBadGateway, "speech generation failed")
		return
	}

	c.Header("Cache-Control", "no-store")
	c.Data(http.StatusOK, "audio/mpeg", audio)
}

func synthesizeSpeech(ctx context.Context, text, voice string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, ttsSpeechTimeout)
	defer cancel()

	form := url.Values{}
	form.Set("text", text)
	form.Set("model", voice)
	form.Set("language", ttsVoiceLanguage(voice))

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ttsBaseURLFunc()+"/api/get_speech", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	setSatelliteAuth(req)

	resp, err := ttsHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusServiceUnavailable {
		// Satellite is applying a new configuration
		return nil, fmt.Errorf("%w: satellite get_speech returned status 503", errTTSUnavailable)
	}
	if resp.StatusCode != http.StatusOK {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("satellite get_speech returned status %d: %s", resp.StatusCode, strings.TrimSpace(string(detail)))
	}

	audio, err := io.ReadAll(io.LimitReader(resp.Body, ttsMaxAudioBytes+1))
	if err != nil {
		return nil, err
	}
	if len(audio) == 0 {
		return nil, errors.New("satellite returned empty audio")
	}
	if len(audio) > ttsMaxAudioBytes {
		return nil, errors.New("satellite returned audio larger than allowed")
	}
	return audio, nil
}

// ttsLimitError answers 429 with the limit reached: "user" or "pbx"
func ttsLimitError(c *gin.Context, message, scope string) {
	c.JSON(http.StatusTooManyRequests, gin.H{
		"code":    http.StatusTooManyRequests,
		"message": message,
		"data":    gin.H{"limit_scope": scope},
	})
}

func ttsError(c *gin.Context, status int, message string) {
	c.JSON(status, gin.H{
		"code":    status,
		"message": message,
		"data":    nil,
	})
}
