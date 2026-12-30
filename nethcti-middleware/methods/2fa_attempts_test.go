/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/utils"
)

const testOTPSecret = "JBSWY3DPEHPK3PXP"

func verifyOTPRequest(t *testing.T, username, otp string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/2fa/verify-otp",
		strings.NewReader(`{"username":"`+username+`","otp":"`+otp+`"}`))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set("JWT_PAYLOAD", jwtv5.MapClaims{"id": username, "2fa": true, "otp_verified": false})
	VerifyOTP(c)
	return w
}

func TestVerifyOTPLocksAfterRepeatedFailures(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	userDir := filepath.Join(configuration.Config.SecretsDir, "otpuser")
	require.NoError(t, os.MkdirAll(userDir, 0700))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "secret"), []byte(testOTPSecret), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "codes"), []byte("11111111\n"), 0600))
	t.Cleanup(func() { otpSucceeded("otpuser") })

	for i := 0; i < otpMaxFailures; i++ {
		require.Equal(t, http.StatusBadRequest, verifyOTPRequest(t, "otpuser", "000000").Code)
	}

	// locked: even the right code is refused
	w := verifyOTPRequest(t, "otpuser", utils.GenerateOTP(testOTPSecret))
	require.Equal(t, http.StatusTooManyRequests, w.Code)
	require.NotEmpty(t, w.Header().Get("Retry-After"))

	// the lock is per user
	require.Zero(t, otpLockedFor("otheruser"))
}

func TestVerifyOTPParallelGuessesGetNoExtraAttempts(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	userDir := filepath.Join(configuration.Config.SecretsDir, "burstuser")
	require.NoError(t, os.MkdirAll(userDir, 0700))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "secret"), []byte(testOTPSecret), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "status"), []byte("1"), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "codes"), []byte("11111111\n"), 0600))
	t.Cleanup(func() { otpSucceeded("burstuser") })

	// all the wrong codes are sent at the same time ("00000x" is never a
	// valid code)
	const guesses = 200
	responses := make([]*httptest.ResponseRecorder, guesses)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range responses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			responses[i] = verifyOTPRequest(t, "burstuser", "00000x")
		}(i)
	}
	close(start)
	wg.Wait()

	checked, locked := 0, 0
	for _, w := range responses {
		switch {
		case w.Code == http.StatusBadRequest && strings.Contains(w.Body.String(), "invalid_otp"):
			checked++
		case w.Code == http.StatusTooManyRequests && strings.Contains(w.Body.String(), "too_many_attempts") && w.Header().Get("Retry-After") != "":
			locked++
		}
	}
	require.Equal(t, otpMaxFailures, checked, "only the allowed attempts are checked")
	require.Equal(t, guesses-otpMaxFailures, locked)
}

func TestVerifyOTPWritesTheStatusOnlyToEnable(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	userDir := filepath.Join(configuration.Config.SecretsDir, "steadyuser")
	statusPath := filepath.Join(userDir, "status")
	require.NoError(t, os.MkdirAll(userDir, 0700))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "secret"), []byte(testOTPSecret), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "codes"), []byte("123456\n"), 0600))
	require.NoError(t, os.WriteFile(statusPath, []byte("1"), 0600))
	written := time.Now().Add(-time.Hour).Truncate(time.Second)
	require.NoError(t, os.Chtimes(statusPath, written, written))
	t.Cleanup(func() { otpSucceeded("steadyuser") })

	// a login must not rewrite the status: the login of another client reads
	// it without a lock, and an empty file would mean 2FA not enabled
	require.Equal(t, http.StatusUnauthorized, verifyOTPRequest(t, "steadyuser", utils.GenerateOTP(testOTPSecret)).Code)
	require.Equal(t, http.StatusUnauthorized, verifyOTPRequest(t, "steadyuser", "123456").Code)
	info, err := os.Stat(statusPath)
	require.NoError(t, err)
	require.True(t, info.ModTime().Equal(written), "status rewritten")

	// no temporary file is left in the directory of the user
	entries, err := os.ReadDir(userDir)
	require.NoError(t, err)
	for _, entry := range entries {
		require.NotContains(t, entry.Name(), ".tmp")
	}
}

func TestDisable2FAForgetsTheFailedAttempts(t *testing.T) {
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()
	t.Cleanup(func() { otpSucceeded("lostuser") })

	require.NoError(t, setPendingSecret("lostuser", testOTPSecret))
	for i := 0; i < otpMaxFailures; i++ {
		otpFailed("lostuser")
	}
	require.NotZero(t, otpLockedFor("lostuser"))

	// after the reset the new setup is not locked
	require.NoError(t, disable2FA("lostuser"))
	require.Zero(t, otpLockedFor("lostuser"))
}

func TestVerifyOTPAcceptsEveryCodeOnce(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	userDir := filepath.Join(configuration.Config.SecretsDir, "onceuser")
	require.NoError(t, os.MkdirAll(userDir, 0700))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "secret"), []byte(testOTPSecret), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "codes"), []byte("123456\n654321\n"), 0600))
	t.Cleanup(func() { otpSucceeded("onceuser") })

	// stay in one time step: the code must not change between the calls
	for 30-time.Now().Unix()%30 < 5 {
		time.Sleep(time.Second)
	}
	code := utils.GenerateOTP(testOTPSecret)

	// accepted (no session in the store, so no new token: 401)
	require.Equal(t, http.StatusUnauthorized, verifyOTPRequest(t, "onceuser", code).Code)
	steps, err := getUsedOTPSteps("onceuser")
	require.NoError(t, err)
	require.Contains(t, steps, int(time.Now().Unix()/30))
	status, _ := GetUserStatus("onceuser")
	require.Equal(t, "1", status, "the accepted code enables 2FA")

	// the same code again is refused, and it does not lock the user
	for i := 0; i < otpMaxFailures+1; i++ {
		require.Equal(t, http.StatusBadRequest, verifyOTPRequest(t, "onceuser", code).Code)
	}
	require.Zero(t, otpLockedFor("onceuser"), "a used code is not a wrong guess")

	// a recovery code works once
	require.Equal(t, http.StatusUnauthorized, verifyOTPRequest(t, "onceuser", "123456").Code)
	require.Equal(t, http.StatusBadRequest, verifyOTPRequest(t, "onceuser", "123456").Code)
	require.Equal(t, []string{"654321"}, getRecoveryCodes("onceuser"))

	// an empty code is never a recovery code
	require.Equal(t, http.StatusBadRequest, verifyOTPRequest(t, "onceuser", "").Code)
}

func TestVerifyOTPFailsClosedOnUnreadableUsedCodes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	userDir := filepath.Join(configuration.Config.SecretsDir, "brokenuser")
	require.NoError(t, os.MkdirAll(filepath.Join(userDir, otpUsedStepsFile), 0700)) // not readable as a file
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "secret"), []byte(testOTPSecret), 0600))
	t.Cleanup(func() { otpSucceeded("brokenuser") })

	require.Equal(t, http.StatusInternalServerError, verifyOTPRequest(t, "brokenuser", utils.GenerateOTP(testOTPSecret)).Code)
}

func TestVerifyOTPKeepsTheCodeWhenEnableFails(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()
	t.Cleanup(func() { otpSucceeded("failuser") })

	require.NoError(t, setPendingSecret("failuser", testOTPSecret))
	statusPath := filepath.Join(configuration.Config.SecretsDir, "failuser", "status")
	require.NoError(t, os.MkdirAll(statusPath, 0700)) // 2FA cannot be enabled

	for 30-time.Now().Unix()%30 < 5 {
		time.Sleep(time.Second)
	}
	code := utils.GenerateOTP(testOTPSecret)
	require.Equal(t, http.StatusInternalServerError, verifyOTPRequest(t, "failuser", code).Code)

	// the same code still works once 2FA can be enabled
	require.NoError(t, os.Remove(statusPath))
	require.Equal(t, http.StatusUnauthorized, verifyOTPRequest(t, "failuser", code).Code)
}

func TestSetPendingSecretRefusedWhen2FAIsActive(t *testing.T) {
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	require.NoError(t, setPendingSecret("activeuser", "FIRSTSECRET"))
	require.True(t, enable2FA("activeuser"))
	require.ErrorIs(t, setPendingSecret("activeuser", "OTHERSECRET"), err2FAEnabled)
	require.Equal(t, "FIRSTSECRET", getUserSecret("activeuser"))
}

func TestVerifyOTPRefusesAnExpiredSetup(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()
	t.Cleanup(func() { otpSucceeded("lateuser") })

	// a setup started long ago, 2FA never enabled
	require.NoError(t, setPendingSecret("lateuser", testOTPSecret))
	old := time.Now().Add(-pendingSecretTTL - time.Minute)
	secretPath := filepath.Join(configuration.Config.SecretsDir, "lateuser", "secret")
	require.NoError(t, os.Chtimes(secretPath, old, old))

	for i := 0; i < otpMaxFailures; i++ {
		w := verifyOTPRequest(t, "lateuser", utils.GenerateOTP(testOTPSecret))
		require.Equal(t, http.StatusBadRequest, w.Code)
		require.Contains(t, w.Body.String(), "setup_expired")
	}
	require.Zero(t, otpLockedFor("lateuser"), "an expired setup is not a wrong guess")
	status, _ := GetUserStatus("lateuser")
	require.NotEqual(t, "1", status)

	// once enabled, the age of the secret does not matter
	require.True(t, enable2FA("lateuser"))
	require.Equal(t, http.StatusUnauthorized, verifyOTPRequest(t, "lateuser", utils.GenerateOTP(testOTPSecret)).Code)
}

func TestSetPendingSecretDropsThePreviousState(t *testing.T) {
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	userDir := filepath.Join(configuration.Config.SecretsDir, "pendinguser")
	require.NoError(t, setPendingSecret("pendinguser", "OLDSECRET"))
	require.NoError(t, os.WriteFile(filepath.Join(userDir, "codes"), []byte("123456\n"), 0600))
	require.NoError(t, setUsedOTPSteps("pendinguser", []int{1, 2}))

	require.NoError(t, setPendingSecret("pendinguser", "NEWSECRET"))
	require.Equal(t, "NEWSECRET", getUserSecret("pendinguser"))
	require.NoFileExists(t, filepath.Join(userDir, "codes"))
	steps, err := getUsedOTPSteps("pendinguser")
	require.NoError(t, err)
	require.Equal(t, []int{}, steps)
}

func TestOTPAttemptsReset(t *testing.T) {
	t.Cleanup(func() { otpSucceeded("resetuser") })

	for i := 0; i < otpMaxFailures-1; i++ {
		otpFailed("resetuser")
	}
	otpSucceeded("resetuser")
	otpFailed("resetuser")
	require.Zero(t, otpLockedFor("resetuser"), "a success resets the failures")

	for i := 0; i < otpMaxFailures; i++ {
		otpFailed("resetuser")
	}
	require.Greater(t, otpLockedFor("resetuser"), otpLockout-time.Minute)
}

func TestBuildUserJWTClaimsRequiresOTPWhenTheStatusIsUnreadable(t *testing.T) {
	origSecretsDir := configuration.Config.SecretsDir
	t.Cleanup(func() { configuration.Config.SecretsDir = origSecretsDir })
	configuration.Config.SecretsDir = t.TempDir()

	// no status file: 2FA disabled
	require.Equal(t, false, buildBaseUserJWTClaims("nostatus", false)["2fa"])

	// unreadable status (a directory): 2FA required
	require.NoError(t, os.MkdirAll(filepath.Join(configuration.Config.SecretsDir, "broken", "status"), 0700))
	require.Equal(t, true, buildBaseUserJWTClaims("broken", false)["2fa"])
}

func TestParseUserJWTAndOTPPending(t *testing.T) {
	origSecret := configuration.Config.Secret_jwt
	t.Cleanup(func() { configuration.Config.Secret_jwt = origSecret })
	configuration.Config.Secret_jwt = "test-jwt-secret"

	sign := func(claims jwtv5.MapClaims, key string) string {
		s, err := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, claims).SignedString([]byte(key))
		require.NoError(t, err)
		return s
	}

	claims, err := ParseUserJWT(sign(jwtv5.MapClaims{"id": "alice", "2fa": true, "otp_verified": false}, "test-jwt-secret"))
	require.NoError(t, err)
	require.Equal(t, "alice", claims["id"])
	require.True(t, OTPPending(claims))

	claims, err = ParseUserJWT(sign(jwtv5.MapClaims{"id": "alice", "2fa": true, "otp_verified": true}, "test-jwt-secret"))
	require.NoError(t, err)
	require.False(t, OTPPending(claims))
	require.False(t, OTPPending(map[string]interface{}{"id": "alice", "2fa": false}))

	_, err = ParseUserJWT(sign(jwtv5.MapClaims{"id": "alice"}, "another-secret"))
	require.Error(t, err)
	_, err = ParseUserJWT(sign(jwtv5.MapClaims{"id": "alice", "exp": time.Now().Add(-time.Hour).Unix()}, "test-jwt-secret"))
	require.Error(t, err)
}
