/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db_test

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/db"
)

const aiTestFeature = "test_feature"

// setupAIUsage creates the tables in the test database (create.sql creates
// them in nethcti3) and sets the limits of the test feature
func setupAIUsage(t *testing.T, userLimit, pbxLimit interface{}) {
	t.Helper()
	database := db.GetDB()
	for _, stmt := range []string{
		`CREATE TABLE IF NOT EXISTS ai_limits (
			feature varchar(32) NOT NULL PRIMARY KEY,
			monthly_limit int unsigned DEFAULT NULL,
			user_monthly_limit int unsigned DEFAULT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS ai_usage (
			feature varchar(32) NOT NULL,
			month char(7) NOT NULL,
			username varchar(255) NOT NULL,
			amount bigint unsigned NOT NULL DEFAULT 0,
			PRIMARY KEY (feature, month, username)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	} {
		_, err := database.Exec(stmt)
		require.NoError(t, err)
	}
	_, err := database.Exec("DELETE FROM ai_usage WHERE feature = ?", aiTestFeature)
	require.NoError(t, err)
	_, err = database.Exec("REPLACE INTO ai_limits (feature, user_monthly_limit, monthly_limit) VALUES (?, ?, ?)", aiTestFeature, userLimit, pbxLimit)
	require.NoError(t, err)
	t.Cleanup(func() {
		database.Exec("DELETE FROM ai_usage WHERE feature = ?", aiTestFeature)
		database.Exec("DELETE FROM ai_limits WHERE feature = ?", aiTestFeature)
	})
}

func TestAIUsageReserveAndRefund(t *testing.T) {
	setupAIUsage(t, 10, 15)
	ctx := context.Background()

	r1, err := db.ReserveAIUsage(ctx, aiTestFeature, "andrea", 6)
	require.NoError(t, err)
	_, err = db.ReserveAIUsage(ctx, aiTestFeature, "andrea", 5)
	assert.ErrorIs(t, err, db.ErrAIUserLimit)

	_, err = db.ReserveAIUsage(ctx, aiTestFeature, "cristian", 10)
	assert.ErrorIs(t, err, db.ErrAIPBXLimit)
	_, err = db.ReserveAIUsage(ctx, aiTestFeature, "cristian", 4)
	require.NoError(t, err)

	quota, err := db.GetAIQuota(ctx, aiTestFeature, "andrea")
	require.NoError(t, err)
	assert.Equal(t, int64(6), quota.UserUsed)
	assert.Equal(t, int64(10), quota.PBXUsed)
	assert.Equal(t, int64(10), *quota.UserLimit)
	assert.Equal(t, int64(15), *quota.PBXLimit)
	assert.Len(t, quota.Month, 7)

	require.NoError(t, db.RefundAIUsage(ctx, r1))
	quota, err = db.GetAIQuota(ctx, aiTestFeature, "andrea")
	require.NoError(t, err)
	assert.Equal(t, int64(0), quota.UserUsed)
	assert.Equal(t, int64(4), quota.PBXUsed)
}

func TestAIUsageWithoutLimits(t *testing.T) {
	setupAIUsage(t, nil, nil)
	ctx := context.Background()

	_, err := db.ReserveAIUsage(ctx, aiTestFeature, "andrea", 1000000)
	require.NoError(t, err)
	quota, err := db.GetAIQuota(ctx, aiTestFeature, "andrea")
	require.NoError(t, err)
	assert.Nil(t, quota.UserLimit)
	assert.Nil(t, quota.PBXLimit)
	assert.Equal(t, int64(1000000), quota.UserUsed)
}

func TestAIUsageParallelReservations(t *testing.T) {
	setupAIUsage(t, nil, 50)
	ctx := context.Background()

	var wg sync.WaitGroup
	var mu sync.Mutex
	granted := 0
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := db.ReserveAIUsage(ctx, aiTestFeature, "user"+string(rune('a'+i)), 10)
			if err == nil {
				mu.Lock()
				granted++
				mu.Unlock()
			} else if !errors.Is(err, db.ErrAIPBXLimit) {
				t.Errorf("unexpected error: %v", err)
			}
		}(i)
	}
	wg.Wait()
	assert.Equal(t, 5, granted)

	quota, err := db.GetAIQuota(ctx, aiTestFeature, "usera")
	require.NoError(t, err)
	assert.Equal(t, int64(50), quota.PBXUsed)
}
