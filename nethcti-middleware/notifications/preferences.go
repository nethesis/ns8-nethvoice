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
	"regexp"
)

var clockPattern = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

func GetPreferences(ctx context.Context, username string) (Preferences, error) {
	conn, err := database()
	if err != nil {
		return Preferences{}, err
	}
	preferences := DefaultPreferences()

	var saved []byte
	err = conn.QueryRowContext(ctx, "SELECT preferences FROM notification_preferences WHERE username = ?", username).Scan(&saved)
	if errors.Is(err, sql.ErrNoRows) {
		applyLegacySettings(ctx, conn, username, &preferences)
		return preferences, nil
	}
	if err != nil {
		return Preferences{}, err
	}
	if err := json.Unmarshal(saved, &preferences); err != nil {
		return Preferences{}, err
	}

	if preferences.Types == nil {
		preferences.Types = map[Type]TypePreference{}
	}
	for t, preference := range DefaultPreferences().Types {
		if _, ok := preferences.Types[t]; !ok {
			preferences.Types[t] = preference
		}
	}
	return preferences, nil
}

func applyLegacySettings(ctx context.Context, conn *sql.DB, username string, preferences *Preferences) {
	var value sql.NullString
	err := conn.QueryRowContext(ctx,
		"SELECT value FROM user_settings WHERE username = ? AND key_name = 'call_summary_notifications'",
		username).Scan(&value)
	if err != nil || value.String != "false" {
		return
	}
	summary := preferences.Types[TypeSummaryReady]
	summary.Enabled = false
	preferences.Types[TypeSummaryReady] = summary
}

func SavePreferences(ctx context.Context, username string, p Preferences) error {
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	_, err = exec(ctx,
		"INSERT INTO notification_preferences (username, preferences) VALUES (?, ?) ON DUPLICATE KEY UPDATE preferences = VALUES(preferences)",
		username, string(data))
	return err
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
