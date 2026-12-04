/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package configuration

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
)

// setRequiredEnv sets the environment variables Init() requires to avoid
// calling os.Exit(1), leaving global-rate-limit vars untouched.
func setRequiredEnv(t *testing.T) {
	t.Helper()
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT", "127.0.0.1:9999")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_WS_ENDPOINT", "127.0.0.1:9999")
	os.Setenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR", t.TempDir())
}

func TestInitGlobalRateLimitDefaults(t *testing.T) {
	setRequiredEnv(t)
	os.Unsetenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE")
	os.Unsetenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_BURST")

	Init()

	assert.Equal(t, 25, Config.GlobalRateLimitAverage)
	assert.Equal(t, 100, Config.GlobalRateLimitBurst)
}

func TestInitGlobalRateLimitFromEnv(t *testing.T) {
	setRequiredEnv(t)
	os.Setenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE", "50")
	os.Setenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_BURST", "150")
	defer os.Unsetenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE")
	defer os.Unsetenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_BURST")

	Init()

	assert.Equal(t, 50, Config.GlobalRateLimitAverage)
	assert.Equal(t, 150, Config.GlobalRateLimitBurst)
}

func TestInitUserAndWebsocketRateLimitDefaults(t *testing.T) {
	setRequiredEnv(t)
	for _, name := range []string{
		"NETHVOICE_MIDDLEWARE_USER_RATE_LIMIT_AVERAGE", "NETHVOICE_MIDDLEWARE_USER_RATE_LIMIT_BURST",
		"NETHVOICE_MIDDLEWARE_WS_RATE_LIMIT_AVERAGE", "NETHVOICE_MIDDLEWARE_WS_RATE_LIMIT_BURST",
	} {
		os.Unsetenv(name)
	}

	Init()

	assert.Equal(t, 20, Config.UserRateLimitAverage)
	assert.Equal(t, 400, Config.UserRateLimitBurst)
	assert.Equal(t, 25, Config.WsRateLimitAverage)
	assert.Equal(t, 300, Config.WsRateLimitBurst)
}

func TestInitUserAndWebsocketRateLimitFromEnv(t *testing.T) {
	setRequiredEnv(t)
	t.Setenv("NETHVOICE_MIDDLEWARE_USER_RATE_LIMIT_AVERAGE", "0")
	t.Setenv("NETHVOICE_MIDDLEWARE_USER_RATE_LIMIT_BURST", "500")
	t.Setenv("NETHVOICE_MIDDLEWARE_WS_RATE_LIMIT_AVERAGE", "40")
	t.Setenv("NETHVOICE_MIDDLEWARE_WS_RATE_LIMIT_BURST", "not-a-number")
	// the public routes limit does not change the others
	t.Setenv("NETHVOICE_MIDDLEWARE_GLOBAL_RATE_LIMIT_AVERAGE", "0")

	Init()

	assert.Equal(t, 0, Config.GlobalRateLimitAverage)
	assert.Equal(t, 0, Config.UserRateLimitAverage)
	assert.Equal(t, 500, Config.UserRateLimitBurst)
	assert.Equal(t, 40, Config.WsRateLimitAverage)
	assert.Equal(t, 300, Config.WsRateLimitBurst)
}
