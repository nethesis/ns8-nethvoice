/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"strconv"
)

const SummarySetting = "call_summary_notifications"

var clockPattern = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

func GetPreferences(ctx context.Context, username string) (Preferences, error) {
	conn, err := database()
	if err != nil {
		return Preferences{}, err
	}
	preferences := DefaultPreferences()

	var saved []byte
	err = conn.QueryRowContext(ctx, "SELECT preferences FROM notification_preferences WHERE username = ?", username).Scan(&saved)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return Preferences{}, err
	}
	if err == nil {
		if err := json.Unmarshal(saved, &preferences); err != nil {
			return Preferences{}, err
		}
	}
	types := DefaultPreferences().Types
	maps.Copy(types, preferences.Types)
	applySummarySetting(ctx, conn, username, types)
	preferences.Types = types
	return preferences, nil
}

func applySummarySetting(ctx context.Context, conn *sql.DB, username string, types map[Type]TypePreference) {
	var value sql.NullString
	err := conn.QueryRowContext(ctx, "SELECT value FROM user_settings WHERE username = ? AND key_name = ?",
		username, SummarySetting).Scan(&value)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logError(fmt.Sprintf("cannot read the summary setting of %s", username), err)
		}
		return
	}
	if value.String != "true" && value.String != "false" {
		return
	}
	summary := types[TypeSummaryReady]
	summary.Enabled = value.String == "true"
	types[TypeSummaryReady] = summary
}

func SavePreferences(ctx context.Context, username string, p Preferences) error {
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	conn, err := database()
	if err != nil {
		return err
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx,
		"INSERT INTO notification_preferences (username, preferences) VALUES (?, ?) ON DUPLICATE KEY UPDATE preferences = VALUES(preferences)",
		username, string(data)); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		"INSERT INTO user_settings (username, key_name, value) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)",
		username, SummarySetting, strconv.FormatBool(p.Types[TypeSummaryReady].Enabled)); err != nil {
		return err
	}
	return tx.Commit()
}

func (p Preferences) Validate() error {
	for _, clock := range []string{p.QuietHours.Start, p.QuietHours.End} {
		if clock == "" && !p.QuietHours.Enabled {
			continue
		}
		if !clockPattern.MatchString(clock) {
			return fmt.Errorf("invalid quiet hours time: %q", clock)
		}
	}
	return nil
}
