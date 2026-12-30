/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"crypto/rand"
	"encoding/base32"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	jwt "github.com/appleboy/gin-jwt/v3"
	"github.com/dgryski/dgoogauth"
	"github.com/fatih/structs"
	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/store"
	"github.com/nethesis/nethcti-middleware/utils"
)

// OTP verification attempts per user: after otpMaxFailures wrong codes the
// verification is locked for otpLockout, whatever the client address.
const (
	otpMaxFailures = 5
	otpLockout     = 15 * time.Minute
)

type otpAttempts struct {
	failures    int
	lastFailure time.Time
	lockedUntil time.Time
}

var otpAttemptsMu sync.Mutex
var otpAttemptsByUser = map[string]*otpAttempts{}

// otpLockedFor returns how long the OTP verification of the user is still
// locked (0 when it is not).
func otpLockedFor(username string) time.Duration {
	otpAttemptsMu.Lock()
	defer otpAttemptsMu.Unlock()
	if a := otpAttemptsByUser[username]; a != nil {
		if left := time.Until(a.lockedUntil); left > 0 {
			return left
		}
	}
	return 0
}

func otpFailed(username string) {
	otpAttemptsMu.Lock()
	defer otpAttemptsMu.Unlock()
	now := time.Now()
	// drop the entries that are no longer relevant
	for user, a := range otpAttemptsByUser {
		if now.After(a.lockedUntil) && now.Sub(a.lastFailure) > otpLockout {
			delete(otpAttemptsByUser, user)
		}
	}
	a := otpAttemptsByUser[username]
	if a == nil {
		a = &otpAttempts{}
		otpAttemptsByUser[username] = a
	}
	a.failures++
	a.lastFailure = now
	if a.failures >= otpMaxFailures {
		a.failures = 0
		a.lockedUntil = now.Add(otpLockout)
	}
}

func otpSucceeded(username string) {
	otpAttemptsMu.Lock()
	defer otpAttemptsMu.Unlock()
	delete(otpAttemptsByUser, username)
}

// -------------------------------- exported methods --------------------------------

// GetUserStatus retrieves the 2FA status for the user
func GetUserStatus(username string) (string, error) {
	status, err := os.ReadFile(configuration.Config.SecretsDir + "/" + username + "/status")
	statusS := strings.TrimSpace(string(status[:]))

	return statusS, err
}

// Test2FAStatus checks if 2FA is enabled for the user
func Get2FAStatus(c *gin.Context) {
	// get claims from token
	claims := jwt.ExtractClaims(c)

	// get status
	twoFaStatus, _ := GetUserStatus(claims["id"].(string))

	// return response
	c.JSON(http.StatusOK, gin.H{"status": twoFaStatus == "1"})
}

// VerifyOTP verifies the OTP provided by the user
func VerifyOTP(c *gin.Context) {
	// get payload
	var jsonOTP models.OTPJson

	if err := c.ShouldBindBodyWith(&jsonOTP, binding.JSON); err != nil {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "request fields malformed",
			Data:    err.Error(),
		}))
		return
	}

	// the OTP is verified for the user of the token, never for another one
	username, _ := jwt.ExtractClaims(c)["id"].(string)
	if username == "" || (jsonOTP.Username != "" && !strings.EqualFold(strings.TrimSpace(jsonOTP.Username), username)) {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "username does not match the token",
			Data:    "",
		}))
		return
	}

	// verify the TOTP code or a recovery code, each usable only once, and
	// enable 2FA for user. The lock of the user is checked and updated there
	result, errCheck := checkOTP(username, jsonOTP.OTP)
	if errCheck != nil {
		logs.Log("[ERROR][2FA] OTP state not saved for user " + username + ": " + errCheck.Error())
		c.JSON(http.StatusInternalServerError, structs.Map(models.StatusBadRequest{
			Code:    500,
			Message: "OTP state not saved",
			Data:    "",
		}))
		return
	}
	if result == otpLocked {
		logs.Log("[ERROR][2FA] OTP verification locked for user " + username)
		c.Header("Retry-After", strconv.Itoa(int(otpLockedFor(username).Seconds())+1))
		c.JSON(http.StatusTooManyRequests, structs.Map(models.StatusBadRequest{
			Code:    http.StatusTooManyRequests,
			Message: "too_many_attempts",
			Data:    nil,
		}))
		return
	}
	if result == otpNoSecret {
		c.JSON(http.StatusNotFound, structs.Map(models.StatusNotFound{
			Code:    404,
			Message: "user secret not found",
			Data:    "",
		}))
		return
	}
	if result == otpSetupExpired {
		// not a guess: the setup must start again
		logs.Log("[ERROR][2FA] 2FA setup expired for user " + username)
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "setup_expired",
			Data:    nil,
		}))
		return
	}
	if result != otpValid {
		if result == otpReused {
			logs.Log("[ERROR][2FA] OTP already used for user " + username)
		}
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "invalid_otp",
			Data:    nil,
		}))
		return
	}

	// Check if this is initial 2FA setup (not login OTP verification)
	// If the current token has 2fa:false, it means user is setting up 2FA for the first time
	claims := jwt.ExtractClaims(c)
	currentHas2FA := false
	if val, exists := claims["2fa"]; exists {
		currentHas2FA = val.(bool)
	}

	// Extract the JWT token being used for this request
	currentJWTToken := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")

	var newToken string
	var expire time.Time
	var errToken error
	found := false
	store.ModifySessions(func(userSessions map[string]*models.UserSession) {
		userSession := userSessions[username]
		if userSession == nil {
			return
		}
		found = true

		// If this is initial 2FA setup (2fa was false before), invalidate all other tokens
		// to force all other clients to re-login with the new 2FA requirement
		if !currentHas2FA {
			// Keep only the current token, remove all others
			userSession.JWTTokens = []string{currentJWTToken}
			logs.Log("[INFO][2FA] All other JWT tokens invalidated for user " + username + " after enabling 2FA")
		}

		// update user session to mark OTP as verified
		userSession.OTP_Verified = true

		// Regenerate JWT token with updated 2FA status, replacing the current token
		_, newToken, expire, errToken = regenerateUserToken(userSession, currentJWTToken)
	})

	if !found {
		c.JSON(http.StatusUnauthorized, structs.Map(models.StatusUnauthorized{
			Code:    401,
			Message: "user session not found",
			Data:    "",
		}))
		return
	}

	if errToken != nil {
		c.JSON(http.StatusInternalServerError, structs.Map(models.StatusBadRequest{
			Code:    500,
			Message: "failed to generate new token",
			Data:    errToken.Error(),
		}))
		return
	}

	if err := store.SaveSessions(); err != nil {
		logs.Log("[ERROR][2FA] Failed to save sessions after OTP verification for user " + username + ": " + err.Error())
	}

	// response with new token (the regenerated one that replaces currentJWTToken)
	c.JSON(http.StatusOK, structs.Map(models.StatusOK{
		Code:    200,
		Message: "OTP verified",
		Data:    gin.H{"token": newToken, "expire": expire},
	}))
}

// QRCode starts the 2FA setup: after the password check it generates a new
// secret for the user and returns it with its otpauth URL. The secret of an
// active 2FA is never returned.
func QRCode(c *gin.Context) {
	// get payload
	var loginData models.LoginJson
	if err := c.ShouldBindBodyWith(&loginData, binding.JSON); err != nil {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "request fields malformed",
			Data:    err.Error(),
		}))
		return
	}

	// get claims from token
	claims := jwt.ExtractClaims(c)
	account := claims["id"].(string)
	issuer := configuration.Config.Issuer2FA

	if loginData.Password == "" {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "password is required to set up 2FA",
			Data:    "",
		}))
		return
	}

	if !VerifyUserPassword(account, loginData.Password) {
		c.JSON(http.StatusUnauthorized, structs.Map(models.StatusUnauthorized{
			Code:    401,
			Message: "invalid password",
			Data:    "",
		}))
		return
	}

	// generate random secret
	secret := make([]byte, 20)
	if _, err := rand.Read(secret); err != nil {
		logs.Log("[ERROR][2FA] Failed to generate random secret for QRCode: " + err.Error())
		c.JSON(http.StatusInternalServerError, structs.Map(models.StatusBadRequest{
			Code:    500,
			Message: "user secret set error",
			Data:    "",
		}))
		return
	}
	setSecret := base32.StdEncoding.EncodeToString(secret)

	// a new secret at every setup: one read before is never enabled. Refused
	// when 2FA is already active, or when its status is unknown.
	if err := setPendingSecret(account, setSecret); errors.Is(err, err2FAEnabled) {
		c.JSON(http.StatusConflict, structs.Map(models.StatusBadRequest{
			Code:    409,
			Message: "2FA already enabled",
			Data:    "",
		}))
		return
	} else if errors.Is(err, err2FAStatusUnreadable) {
		logs.Log("[ERROR][2FA] Failed to read 2FA status for user " + account + ": " + err.Error())
		c.JSON(http.StatusInternalServerError, structs.Map(models.StatusBadRequest{
			Code:    500,
			Message: "2FA status not readable",
			Data:    "",
		}))
		return
	} else if err != nil {
		logs.Log("[ERROR][2FA] Failed to save the 2FA secret for user " + account + ": " + err.Error())
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "user secret set error",
			Data:    "",
		}))
		return
	}

	// define URL
	URL, err := url.Parse("otpauth://totp")
	if err != nil {
		logs.Log("[ERR][2FA] Failed to parse URL for QRCode: " + err.Error())
	}

	// add params
	URL.Path += "/" + issuer + ":" + account
	params := url.Values{}
	params.Add("secret", setSecret)
	params.Add("algorithm", "SHA1")
	params.Add("digits", "6")
	params.Add("period", "30")

	// print url
	URL.RawQuery = params.Encode()

	// response
	c.JSON(http.StatusOK, structs.Map(models.StatusOK{
		Code:    200,
		Message: "QR code string",
		Data:    gin.H{"url": URL.String(), "key": setSecret},
	}))
}

// Disable2FA disables two-factor authentication for the user
func Disable2FA(c *gin.Context) {
	// get payload
	var loginData models.LoginJson

	if err := c.ShouldBindBodyWith(&loginData, binding.JSON); err != nil {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "request fields malformed",
			Data:    err.Error(),
		}))
		return
	}

	// get claims from token
	claims := jwt.ExtractClaims(c)
	username := claims["id"].(string)

	// validate password is provided
	if loginData.Password == "" {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "password is required to disable 2FA",
			Data:    "",
		}))
		return
	}

	// verify password using VerifyUserPassword from auth.go
	isValidPassword := VerifyUserPassword(username, loginData.Password)
	if !isValidPassword {
		c.JSON(http.StatusUnauthorized, structs.Map(models.StatusUnauthorized{
			Code:    401,
			Message: "invalid password",
			Data:    "",
		}))
		return
	}

	// revocate secret
	errRevocate := os.Remove(configuration.Config.SecretsDir + "/" + username + "/secret")
	if errRevocate != nil {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    403,
			Message: "error in revocate 2FA for user",
			Data:    nil,
		}))
		return
	}

	// forget the used codes of the revoked secret
	if err := os.Remove(configuration.Config.SecretsDir + "/" + username + "/" + otpUsedStepsFile); err != nil && !os.IsNotExist(err) {
		logs.Log("[ERROR][2FA] Failed to remove the used OTP codes of user " + username + ": " + err.Error())
	}

	// revocate recovery codes
	errRevocateCodes := os.Remove(configuration.Config.SecretsDir + "/" + username + "/codes")
	if errRevocateCodes != nil {
		// if the file does not exist, it is ok, skip the error
		if !os.IsNotExist(errRevocateCodes) {
			c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
				Code:    403,
				Message: "error in delete 2FA recovery codes",
				Data:    nil,
			}))
			return
		}
	}

	// set 2FA to disabled
	f, _ := os.OpenFile(configuration.Config.SecretsDir+"/"+username+"/status", os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0600)
	defer f.Close()

	// write file with tokens
	_, err := f.WriteString("0")

	// check error
	if err != nil {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "2FA not revocated",
			Data:    "",
		}))
		return
	}

	// a new setup must not find the failed attempts of the previous one
	otpSucceeded(username)

	// Invalidate ALL tokens for this user when 2FA is disabled
	// This ensures that all clients (web, desktop, mobile) must re-authenticate
	// Clear all existing tokens - force all clients to re-login.
	// It fails only when the user has no session.
	if err := store.RemoveAllJWTTokens(username); err == nil {
		logs.Log("[INFO][2FA] All JWT tokens invalidated for user " + username + " after disabling 2FA")

		// Don't generate a new token - return success without token
		// The client will need to login again
		c.JSON(http.StatusOK, structs.Map(models.StatusOK{
			Code:    200,
			Message: "2FA revocate successfully - all sessions invalidated, please login again",
			Data:    gin.H{"must_relogin": true},
		}))
		return
	}

	// response without new token if user session not found
	c.JSON(http.StatusOK, structs.Map(models.StatusOK{
		Code:    200,
		Message: "2FA revocate successfully",
		Data:    "",
	}))
}

// Get2FARecoveryCodes returns the recovery codes of the user, after the
// password check and only when 2FA is active
func Get2FARecoveryCodes(c *gin.Context) {
	var loginData models.LoginJson
	if err := c.ShouldBindBodyWith(&loginData, binding.JSON); err != nil {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "request fields malformed",
			Data:    err.Error(),
		}))
		return
	}

	username := jwt.ExtractClaims(c)["id"].(string)

	if loginData.Password == "" {
		c.JSON(http.StatusBadRequest, structs.Map(models.StatusBadRequest{
			Code:    400,
			Message: "password is required to read the recovery codes",
			Data:    "",
		}))
		return
	}

	if !VerifyUserPassword(username, loginData.Password) {
		c.JSON(http.StatusUnauthorized, structs.Map(models.StatusUnauthorized{
			Code:    401,
			Message: "invalid password",
			Data:    "",
		}))
		return
	}

	if status, _ := GetUserStatus(username); status != "1" {
		c.JSON(http.StatusConflict, structs.Map(models.StatusBadRequest{
			Code:    409,
			Message: "2FA not enabled",
			Data:    "",
		}))
		return
	}

	// the codes may be generated here: same lock as their use
	otpVerifyMu.Lock()
	codes := getRecoveryCodes(username)
	otpVerifyMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"codes": codes})
}

// -------------------------------- private methods --------------------------------

// enable2FA enables two-factor authentication for the user
func enable2FA(username string) bool {
	// check if dir exists, otherwise create it
	if _, errD := os.Stat(configuration.Config.SecretsDir + "/" + username); os.IsNotExist(errD) {
		_ = os.MkdirAll(configuration.Config.SecretsDir+"/"+username, 0700)
	}

	// set 2FA to enabled. The login reads this file without a lock: it must
	// never be seen empty
	return writeUserFileAtomic(username, "status", "1") == nil
}

// regenerateUserToken creates a new JWT token for an existing user session, replacing the old token
func regenerateUserToken(userSession *models.UserSession, oldToken string) (*models.UserSession, string, time.Time, error) {
	now := time.Now()
	expire := now.Add(time.Hour * 24 * 14) // 2 weeks

	_, tokenString, err := IssueUserJWT(UserJWTOptions{
		Username:    userSession.Username,
		OTPVerified: userSession.OTP_Verified,
		IssuedAt:    now,
		ExpiresAt:   &expire,
	})
	if err != nil {
		return nil, "", time.Time{}, err
	}

	// Find and replace the old token in the array
	for i, t := range userSession.JWTTokens {
		if t == oldToken {
			userSession.JWTTokens[i] = tokenString
			break
		}
	}

	return userSession, tokenString, expire, nil
}

// getUserSecret retrieves the secret for the user
func getUserSecret(username string) string {
	// get secret
	secret, err := os.ReadFile(configuration.Config.SecretsDir + "/" + username + "/secret")

	// handle error
	if err != nil {
		return ""
	}

	// return string
	return string(secret[:])
}

// err2FAEnabled is returned when a new secret is requested while 2FA is active
var err2FAEnabled = errors.New("2FA already enabled")

// err2FAStatusUnreadable is returned when the 2FA status cannot be read
var err2FAStatusUnreadable = errors.New("2FA status not readable")

// pendingSecretTTL is how long a new secret can enable 2FA: after it the
// setup must start again
const pendingSecretTTL = time.Hour

// setPendingSecret saves a new secret for a user whose 2FA is not active yet,
// dropping the recovery codes and the used codes of the previous one
func setPendingSecret(username string, secret string) error {
	userDir := configuration.Config.SecretsDir + "/" + username

	otpVerifyMu.Lock()
	defer otpVerifyMu.Unlock()

	status, err := GetUserStatus(username)
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("%w: %v", err2FAStatusUnreadable, err)
	}
	if status == "1" {
		return err2FAEnabled
	}

	if err := os.MkdirAll(userDir, 0700); err != nil {
		return err
	}

	for _, name := range []string{"codes", otpUsedStepsFile} {
		if err := os.Remove(userDir + "/" + name); err != nil && !os.IsNotExist(err) {
			return err
		}
	}

	return os.WriteFile(userDir+"/secret", []byte(secret), 0600)
}

// otpUsedStepsFile keeps the time steps of the TOTP codes already used, so
// that a code is accepted only once
const otpUsedStepsFile = "otp_used"

// otpVerifyMu serializes the checks of the OTP codes, that read and update
// the used steps and the recovery codes
var otpVerifyMu sync.Mutex

type otpCheckResult int

const (
	otpInvalid otpCheckResult = iota
	otpValid
	otpReused
	otpSetupExpired
	otpLocked
	otpNoSecret
)

// checkOTP verifies a TOTP code or a recovery code of the user, marks it as
// used and enables 2FA. A TOTP code already used in its time window is
// otpReused. The lock of the user is checked and the wrong code is counted in
// the same critical section as the check: requests sent in parallel never get
// more than otpMaxFailures attempts.
func checkOTP(username string, otp string) (otpCheckResult, error) {
	otpVerifyMu.Lock()
	defer otpVerifyMu.Unlock()

	if otpLockedFor(username) > 0 {
		return otpLocked, nil
	}

	result, err := checkOTPCode(username, otp)
	if err == nil {
		switch result {
		case otpInvalid:
			// a code already used or an expired setup is not a guess: only
			// a wrong code counts for the lock
			otpFailed(username)
		case otpValid:
			otpSucceeded(username)
		}
	}
	return result, err
}

// checkOTPCode is the check of checkOTP, that holds otpVerifyMu
func checkOTPCode(username string, otp string) (otpCheckResult, error) {
	// read under the lock: the secret may have just been replaced
	secret := getUserSecret(username)
	if secret == "" {
		return otpNoSecret, nil
	}

	// while 2FA is not active, only a recent setup can enable it
	status, _ := GetUserStatus(username)
	enabled := status == "1"
	if !enabled {
		info, err := os.Stat(configuration.Config.SecretsDir + "/" + username + "/secret")
		if err != nil || time.Since(info.ModTime()) > pendingSecretTTL {
			return otpSetupExpired, nil
		}
	}

	// the status is written only by the code that enables 2FA, not at every
	// login. Enable first: a failure must not burn the code
	enable := func() error {
		if enabled {
			return nil
		}
		return enable2FAOrError(username)
	}

	usedSteps, err := getUsedOTPSteps(username)
	if err != nil {
		return otpInvalid, err
	}

	// a non-nil DisallowReuse enables the check of the used steps
	otpc := &dgoogauth.OTPConfig{
		Secret:        secret,
		WindowSize:    3,
		DisallowReuse: usedSteps,
	}
	if ok, err := otpc.Authenticate(otp); err == nil && ok {
		if err := enable(); err != nil {
			return otpInvalid, err
		}
		if err := setUsedOTPSteps(username, otpc.DisallowReuse); err != nil {
			return otpInvalid, err
		}
		return otpValid, nil
	}

	// check if OTP is a recovery code, then remove it
	recoveryCodes := getRecoveryCodes(username)
	if otp != "" && utils.Contains(otp, recoveryCodes) {
		if err := enable(); err != nil {
			return otpInvalid, err
		}
		if !updateRecoveryCodes(username, utils.Remove(otp, recoveryCodes)) {
			return otpInvalid, errors.New("recovery codes not updated")
		}
		return otpValid, nil
	}

	// tell a code already used from a wrong one
	reuse := &dgoogauth.OTPConfig{Secret: secret, WindowSize: 3}
	if ok, err := reuse.Authenticate(otp); err == nil && ok {
		return otpReused, nil
	}

	return otpInvalid, nil
}

// enable2FAOrError enables 2FA for the user
func enable2FAOrError(username string) error {
	if !enable2FA(username) {
		return errors.New("failed to enable 2FA")
	}
	return nil
}

// getUsedOTPSteps returns the time steps of the TOTP codes already used,
// never nil. An unreadable file is an error: the check would be skipped.
func getUsedOTPSteps(username string) ([]int, error) {
	steps := []int{}
	data, err := os.ReadFile(configuration.Config.SecretsDir + "/" + username + "/" + otpUsedStepsFile)
	if os.IsNotExist(err) {
		return steps, nil
	}
	if err != nil {
		return nil, err
	}
	for _, field := range strings.Fields(string(data)) {
		if step, err := strconv.Atoi(field); err == nil {
			steps = append(steps, step)
		}
	}
	return steps, nil
}

// setUsedOTPSteps saves the time steps of the TOTP codes already used
func setUsedOTPSteps(username string, steps []int) error {
	fields := make([]string, 0, len(steps))
	for _, step := range steps {
		fields = append(fields, strconv.Itoa(step))
	}
	return writeUserFileAtomic(username, otpUsedStepsFile, strings.Join(fields, "\n")+"\n")
}

// writeUserFileAtomic writes a file of the user and renames it in place, so
// that a reader never finds it empty or half written and a failed write
// keeps the previous content
func writeUserFileAtomic(username string, name string, content string) error {
	userDir := configuration.Config.SecretsDir + "/" + username
	f, err := os.CreateTemp(userDir, name+".tmp*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.WriteString(content); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), userDir+"/"+name)
}

// getRecoveryCodes retrieves the recovery codes for the user
func getRecoveryCodes(username string) []string {
	// create empty array
	var recoveryCodes []string

	// check if recovery codes exists
	savedCodes, _ := os.ReadFile(configuration.Config.SecretsDir + "/" + username + "/codes")

	// check length
	if len(string(savedCodes[:])) == 0 {

		// get secret
		secret := getUserSecret(username)

		// get recovery codes
		if len(string(secret)) > 0 {
			// generate new random recovery codes
			newCodes := generateRandomRecoveryCodes()

			// create codes string
			codesString := strings.Join(newCodes, "\n") + "\n"

			// open file
			f, _ := os.OpenFile(configuration.Config.SecretsDir+"/"+username+"/codes", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
			defer f.Close()

			// write file with codes
			_, _ = f.WriteString(codesString)

			// assign codes
			return newCodes
		}
	}

	// parse output
	recoveryCodes = strings.Split(string(savedCodes[:]), "\n")

	// remove empty element, the last one
	if len(recoveryCodes) > 0 && recoveryCodes[len(recoveryCodes)-1] == "" {
		recoveryCodes = recoveryCodes[:len(recoveryCodes)-1]
	}

	// return codes
	return recoveryCodes
}

// updateRecoveryCodes updates the recovery codes for the user
func updateRecoveryCodes(username string, codes []string) bool {
	// open file
	f, _ := os.OpenFile(configuration.Config.SecretsDir+"/"+username+"/codes", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	defer f.Close()

	// write file with secret
	codes = append(codes, "")
	_, err := f.WriteString(strings.Join(codes[:], "\n"))

	// check error
	return err == nil
}

// generateRandomRecoveryCodes generates random recovery codes
func generateRandomRecoveryCodes() []string {
	var codes []string

	// Generate 5 random recovery codes
	for i := 0; i < 5; i++ {
		// Generate 6-digit numeric recovery code
		code := ""
		for j := 0; j < 6; j++ {
			digit := make([]byte, 1)
			rand.Read(digit)
			code += string('0' + (digit[0] % 10))
		}
		codes = append(codes, code)
	}

	return codes
}

// disable2FA removes the user 2FA secret and recovery codes and marks 2FA as
// disabled. Missing files are not an error: there is nothing to disable.
func disable2FA(username string) error {
	// same lock as the OTP checks, that read and write these files
	otpVerifyMu.Lock()
	defer otpVerifyMu.Unlock()

	// a new setup must not find the lock of the previous one
	otpSucceeded(username)

	userDir := configuration.Config.SecretsDir + "/" + username
	if _, err := os.Stat(userDir); os.IsNotExist(err) {
		return nil
	}

	for _, name := range []string{"secret", "codes", otpUsedStepsFile} {
		if err := os.Remove(userDir + "/" + name); err != nil && !os.IsNotExist(err) {
			return err
		}
	}

	return os.WriteFile(userDir+"/status", []byte("0"), 0600)
}
