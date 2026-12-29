/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/notifications"
)

var ctx = context.Background()

func newNotification(username string, t notifications.Type, key string, createdAt time.Time) notifications.NewNotification {
	return notifications.NewNotification{
		Username:  username,
		Type:      t,
		DedupeKey: key,
		Data:      notifications.Data{Number: "0721000000", Name: "Luca Verdi"},
		CreatedAt: createdAt,
	}
}

func create(t *testing.T, n notifications.NewNotification) notifications.Notification {
	t.Helper()
	created, ok, err := notifications.Create(ctx, n)
	require.NoError(t, err)
	require.True(t, ok)
	return created
}

func list(t *testing.T, username string) notifications.Page {
	t.Helper()
	page, err := notifications.List(ctx, username, "", "", 0)
	require.NoError(t, err)
	return page
}

func TestCreateTwiceKeepsOneNotification(t *testing.T) {
	reset(t)
	n := newNotification("mario", notifications.TypeMissedCall, "1.1", time.Now())
	first := create(t, n)

	_, created, err := notifications.Create(ctx, n)
	require.NoError(t, err)
	assert.False(t, created)

	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, first, page.Notifications[0])
	assert.Equal(t, 1, page.UnreadCount)
}

func TestCreatedAtIsStoredInUTC(t *testing.T) {
	reset(t)
	createdAt := time.Date(2026, 6, 1, 12, 30, 15, 900_000_000, time.FixedZone("test", 2*3600))
	created := create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", createdAt))

	expected := time.Date(2026, 6, 1, 10, 30, 15, 0, time.UTC)
	assert.Equal(t, expected, created.CreatedAt)
	assert.Equal(t, expected, list(t, "mario").Notifications[0].CreatedAt)
}

func TestNotificationJSONShape(t *testing.T) {
	reset(t)
	create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)))
	page := list(t, "mario")
	page.Notifications[0].ID = 7

	encoded, err := json.Marshal(page)
	require.NoError(t, err)
	assert.JSONEq(t, `{"notifications":[{"id":7,"type":"missed_call","data":{"number":"0721000000","name":"Luca Verdi"},
		"created_at":"2026-06-01T10:00:00Z","read":false}],"unread_count":1,"next_cursor":""}`, string(encoded))

	encoded, err = json.Marshal(list(t, "anna"))
	require.NoError(t, err)
	assert.JSONEq(t, `{"notifications":[],"unread_count":0,"next_cursor":""}`, string(encoded))
}

func TestDismissedNotificationIsNotCreatedAgain(t *testing.T) {
	reset(t)
	n := newNotification("mario", notifications.TypeMissedCall, "1.1", time.Now())
	first := create(t, n)

	found, err := notifications.FindByKey(ctx, "mario", notifications.TypeMissedCall, "1.1")
	require.NoError(t, err)
	assert.Equal(t, first, found)

	require.NoError(t, notifications.Dismiss(ctx, "mario", first.ID))
	assert.ErrorIs(t, notifications.Dismiss(ctx, "mario", first.ID), notifications.ErrNotFound)

	_, created, err := notifications.Create(ctx, n)
	require.NoError(t, err)
	assert.False(t, created)
	assert.Empty(t, list(t, "mario").Notifications)

	_, err = notifications.FindByKey(ctx, "mario", notifications.TypeMissedCall, "1.1")
	assert.ErrorIs(t, err, notifications.ErrNotFound)
	exists, err := notifications.Exists(ctx, "mario", notifications.TypeMissedCall, "1.1")
	require.NoError(t, err)
	assert.True(t, exists)
	exists, err = notifications.Exists(ctx, "mario", notifications.TypeVoicemail, "1.1")
	require.NoError(t, err)
	assert.False(t, exists)
}

func TestSetReadTogglesAndAcceptsSameState(t *testing.T) {
	reset(t)
	first := create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", time.Now()))

	for _, read := range []bool{true, true, false, false} {
		updated, err := notifications.SetRead(ctx, "mario", first.ID, read)
		require.NoError(t, err)
		assert.Equal(t, read, updated.Read)
		count, err := notifications.UnreadCount(ctx, "mario")
		require.NoError(t, err)
		assert.Equal(t, map[bool]int{true: 0, false: 1}[read], count)
	}
}

func TestOtherUsersNotificationIsNotFound(t *testing.T) {
	reset(t)
	first := create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", time.Now()))

	_, err := notifications.SetRead(ctx, "anna", first.ID, true)
	assert.ErrorIs(t, err, notifications.ErrNotFound)
	assert.ErrorIs(t, notifications.Dismiss(ctx, "anna", first.ID), notifications.ErrNotFound)

	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.False(t, page.Notifications[0].Read)
}

func TestMarkAllReadAndDismissAllTouchOnlyTheUser(t *testing.T) {
	reset(t)
	create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", time.Now()))
	create(t, newNotification("mario", notifications.TypeVoicemail, "2", time.Now()))
	create(t, newNotification("anna", notifications.TypeMissedCall, "1.1", time.Now()))

	require.NoError(t, notifications.MarkAllRead(ctx, "mario"))
	page := list(t, "mario")
	require.Len(t, page.Notifications, 2)
	assert.Zero(t, page.UnreadCount)
	assert.Equal(t, 1, list(t, "anna").UnreadCount)

	require.NoError(t, notifications.DismissAll(ctx, "mario"))
	assert.Empty(t, list(t, "mario").Notifications)
	assert.Len(t, list(t, "anna").Notifications, 1)
}

func TestListPagesByCursorWithoutGaps(t *testing.T) {
	reset(t)
	base := time.Now().Add(-time.Hour)
	for i, offset := range []int{0, 1, 1, 2, 3} {
		create(t, newNotification("mario", notifications.TypeMissedCall, fmt.Sprintf("1.%d", i), base.Add(time.Duration(offset)*time.Minute)))
	}

	var seen []notifications.Notification
	cursor := ""
	for pages := 0; pages < 5; pages++ {
		page, err := notifications.List(ctx, "mario", "", cursor, 2)
		require.NoError(t, err)
		assert.LessOrEqual(t, len(page.Notifications), 2)
		seen = append(seen, page.Notifications...)
		cursor = page.NextCursor
		if cursor == "" {
			break
		}
	}

	assert.Empty(t, cursor)
	require.Len(t, seen, 5)
	ids := map[int64]bool{}
	for i, n := range seen {
		ids[n.ID] = true
		if i > 0 {
			previous := seen[i-1]
			assert.True(t, previous.CreatedAt.After(n.CreatedAt) || (previous.CreatedAt.Equal(n.CreatedAt) && previous.ID > n.ID))
		}
	}
	assert.Len(t, ids, 5)
}

func TestListLimits(t *testing.T) {
	reset(t)
	for i := 0; i < 105; i++ {
		create(t, newNotification("mario", notifications.TypeMissedCall, fmt.Sprintf("1.%d", i), time.Now()))
	}
	for limit, expected := range map[int]int{0: 30, -1: 30, 100: 100, 500: 100} {
		page, err := notifications.List(ctx, "mario", "", "", limit)
		require.NoError(t, err)
		assert.Len(t, page.Notifications, expected, "limit %d", limit)
	}
}

func TestListFiltersByCategory(t *testing.T) {
	reset(t)
	for i, kind := range []notifications.Type{
		notifications.TypeMissedCall, notifications.TypeVoicemail,
		notifications.TypeSummaryReady, notifications.TypeTranscriptionReady,
	} {
		create(t, newNotification("mario", kind, fmt.Sprint(i), time.Now()))
	}

	for category, expected := range map[string][]notifications.Type{
		"calls":     {notifications.TypeMissedCall},
		"voicemail": {notifications.TypeVoicemail},
		"ai":        {notifications.TypeSummaryReady, notifications.TypeTranscriptionReady},
	} {
		page, err := notifications.List(ctx, "mario", category, "", 0)
		require.NoError(t, err)
		var types []notifications.Type
		for _, n := range page.Notifications {
			types = append(types, n.Type)
		}
		assert.ElementsMatch(t, expected, types, category)
		assert.Equal(t, 4, page.UnreadCount, category)
	}
}

func TestListRejectsWrongCategoryAndCursor(t *testing.T) {
	reset(t)
	_, err := notifications.List(ctx, "mario", "other", "", 0)
	assert.ErrorIs(t, err, notifications.ErrInvalidCategory)
	for _, cursor := range []string{"abc", "1", "1-", "-1", "1-2-3"} {
		_, err = notifications.List(ctx, "mario", "", cursor, 0)
		assert.ErrorIs(t, err, notifications.ErrInvalidCursor, cursor)
	}
}

func TestMarkMailboxReadTouchesOnlyThatMailbox(t *testing.T) {
	reset(t)
	voicemail := func(username, mailbox, key string) notifications.Notification {
		n := newNotification(username, notifications.TypeVoicemail, key, time.Now())
		n.Data.Mailbox = mailbox
		return create(t, n)
	}
	own := voicemail("mario", "201", "1")
	other := voicemail("mario", "202", "2")
	voicemail("anna", "201", "1")

	changed, err := notifications.MarkMailboxRead(ctx, "mario", "201")
	require.NoError(t, err)
	require.Len(t, changed, 1)
	assert.Equal(t, own.ID, changed[0].ID)
	assert.True(t, changed[0].Read)
	assert.Equal(t, "201", changed[0].Data.Mailbox)

	for _, n := range list(t, "mario").Notifications {
		assert.Equal(t, n.ID != other.ID, n.Read)
	}
	assert.Equal(t, 1, list(t, "anna").UnreadCount)

	changed, err = notifications.MarkMailboxRead(ctx, "mario", "201")
	require.NoError(t, err)
	assert.Empty(t, changed)
}

func TestDeleteExpiredKeepsTwentyNineDays(t *testing.T) {
	reset(t)
	create(t, newNotification("mario", notifications.TypeMissedCall, "old", time.Now().AddDate(0, 0, -31)))
	recent := create(t, newNotification("mario", notifications.TypeMissedCall, "recent", time.Now().AddDate(0, 0, -29)))

	require.NoError(t, notifications.DeleteExpired(ctx))

	var total int
	require.NoError(t, db.GetDB().QueryRow("SELECT COUNT(*) FROM notifications").Scan(&total))
	assert.Equal(t, 1, total)
	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, recent.ID, page.Notifications[0].ID)
}

func TestDefaultPreferences(t *testing.T) {
	reset(t)
	expected := notifications.Preferences{
		Types: map[notifications.Type]notifications.TypePreference{
			notifications.TypeMissedCall:         {Enabled: true, Alert: true},
			notifications.TypeVoicemail:          {Enabled: true, Alert: true},
			notifications.TypeSummaryReady:       {Enabled: true, Alert: true},
			notifications.TypeTranscriptionReady: {Enabled: false, Alert: true},
		},
		MissedCallGroups: true,
		MissedCallQueues: true,
		MuteInDND:        true,
	}
	assert.Equal(t, expected, notifications.DefaultPreferences())

	stored, err := notifications.GetPreferences(ctx, "mario")
	require.NoError(t, err)
	assert.Equal(t, expected, stored)
}

func setSummarySetting(t *testing.T, username, value string) {
	t.Helper()
	_, err := db.GetDB().Exec("REPLACE INTO user_settings (username, key_name, value) VALUES (?, 'call_summary_notifications', ?)", username, value)
	require.NoError(t, err)
}

func summarySetting(t *testing.T, username string) string {
	t.Helper()
	var value string
	require.NoError(t, db.GetDB().QueryRow("SELECT value FROM user_settings WHERE username = ? AND key_name = 'call_summary_notifications'", username).Scan(&value))
	return value
}

func summaryPreferences(enabled bool) notifications.Preferences {
	p := notifications.DefaultPreferences()
	p.Types[notifications.TypeSummaryReady] = notifications.TypePreference{Enabled: enabled}
	return p
}

func assertSummary(t *testing.T, username string, enabled bool) {
	t.Helper()
	p, err := notifications.GetPreferences(ctx, username)
	require.NoError(t, err)
	assert.Equal(t, enabled, p.Types[notifications.TypeSummaryReady].Enabled)
}

func TestSummaryPreferenceStartsFromExistingSetting(t *testing.T) {
	reset(t)
	for username, value := range map[string]string{"mario": "false", "anna": "true", "luca": "other"} {
		setSummarySetting(t, username, value)
		expected := notifications.DefaultPreferences()
		expected.Types[notifications.TypeSummaryReady] = notifications.TypePreference{Enabled: value != "false", Alert: true}

		stored, err := notifications.GetPreferences(ctx, username)
		require.NoError(t, err)
		assert.Equal(t, expected, stored, value)
	}
}

func TestSummarySettingDecidesOverSavedPreferences(t *testing.T) {
	reset(t)
	for _, enabled := range []bool{true, false} {
		require.NoError(t, notifications.SavePreferences(ctx, "mario", summaryPreferences(enabled)))
		setSummarySetting(t, "mario", fmt.Sprint(!enabled))

		stored, err := notifications.GetPreferences(ctx, "mario")
		require.NoError(t, err)
		assert.Equal(t, summaryPreferences(!enabled), stored)
	}
}

func TestSavedSummaryPreferenceAppliesWithoutAUsableSetting(t *testing.T) {
	reset(t)
	for _, enabled := range []bool{true, false} {
		require.NoError(t, notifications.SavePreferences(ctx, "mario", summaryPreferences(enabled)))
		setSummarySetting(t, "mario", "other")
		assertSummary(t, "mario", enabled)

		_, err := db.GetDB().Exec("UPDATE user_settings SET value = NULL WHERE username = 'mario'")
		require.NoError(t, err)
		assertSummary(t, "mario", enabled)

		_, err = db.GetDB().Exec("DELETE FROM user_settings WHERE username = 'mario'")
		require.NoError(t, err)
		assertSummary(t, "mario", enabled)
	}
}

func TestSavePreferencesUpdatesTheSummarySetting(t *testing.T) {
	reset(t)
	_, err := db.GetDB().Exec("INSERT INTO user_settings (username, key_name, value) VALUES ('mario', 'avatar', 'image'), ('anna', 'call_summary_notifications', 'true')")
	require.NoError(t, err)
	for _, enabled := range []bool{false, true, false} {
		require.NoError(t, notifications.SavePreferences(ctx, "mario", summaryPreferences(enabled)))
		assert.Equal(t, fmt.Sprint(enabled), summarySetting(t, "mario"))
		assertSummary(t, "mario", enabled)
	}

	var total int
	require.NoError(t, db.GetDB().QueryRow("SELECT COUNT(*) FROM user_settings WHERE username IN ('mario', 'anna')").Scan(&total))
	assert.Equal(t, 3, total)
	assert.Equal(t, "true", summarySetting(t, "anna"))
}

func TestFailedSummarySettingKeepsThePreviousPreferences(t *testing.T) {
	reset(t)
	previous := summaryPreferences(true)
	previous.HideDetails = true
	require.NoError(t, notifications.SavePreferences(ctx, "mario", previous))

	for _, event := range []string{"INSERT", "UPDATE"} {
		_, err := db.GetDB().Exec("CREATE TRIGGER refuse_" + event + " BEFORE " + event + " ON user_settings FOR EACH ROW SIGNAL SQLSTATE '45000'")
		require.NoError(t, err)
		t.Cleanup(func() {
			_, err := db.GetDB().Exec("DROP TRIGGER IF EXISTS refuse_" + event)
			require.NoError(t, err)
		})
	}
	assert.Error(t, notifications.SavePreferences(ctx, "mario", summaryPreferences(false)))
	assert.Error(t, notifications.SavePreferences(ctx, "anna", summaryPreferences(false)))

	stored, err := notifications.GetPreferences(ctx, "mario")
	require.NoError(t, err)
	assert.Equal(t, previous, stored)
	assert.Equal(t, "true", summarySetting(t, "mario"))
	stored, err = notifications.GetPreferences(ctx, "anna")
	require.NoError(t, err)
	assert.Equal(t, notifications.DefaultPreferences(), stored)
}

func TestUnreadableSummarySettingKeepsTheSavedPreference(t *testing.T) {
	reset(t)
	require.NoError(t, notifications.SavePreferences(ctx, "mario", summaryPreferences(false)))
	_, err := db.GetDB().Exec("RENAME TABLE user_settings TO user_settings_away")
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := db.GetDB().Exec("RENAME TABLE user_settings_away TO user_settings")
		require.NoError(t, err)
	})

	logged := captureLogs(t)
	assertSummary(t, "mario", false)
	assert.Contains(t, logged.String(), "cannot read the summary setting of mario")
}

func TestSavedPreferencesAreReadBack(t *testing.T) {
	reset(t)
	setSummarySetting(t, "mario", "false")
	p := notifications.DefaultPreferences()
	p.Types[notifications.TypeMissedCall] = notifications.TypePreference{}
	p.MissedCallQueues = false
	p.HideDetails = true
	p.QuietHours = notifications.QuietHours{Enabled: true, Start: "20:00", End: "08:00"}
	require.NoError(t, notifications.SavePreferences(ctx, "mario", notifications.DefaultPreferences()))
	require.NoError(t, notifications.SavePreferences(ctx, "mario", p))

	stored, err := notifications.GetPreferences(ctx, "mario")
	require.NoError(t, err)
	assert.Equal(t, p, stored)
}

func TestMissingSavedTypesTakeTheDefault(t *testing.T) {
	reset(t)
	for username, saved := range map[string]string{
		"mario": `{"types":{"voicemail":{"enabled":false,"alert":false}},"mute_in_dnd":false}`,
		"anna":  `{"types":null}`,
	} {
		_, err := db.GetDB().Exec("INSERT INTO notification_preferences (username, preferences) VALUES (?, ?)", username, saved)
		require.NoError(t, err)
	}

	stored, err := notifications.GetPreferences(ctx, "mario")
	require.NoError(t, err)
	expected := notifications.DefaultPreferences()
	expected.Types[notifications.TypeVoicemail] = notifications.TypePreference{}
	expected.MuteInDND = false
	assert.Equal(t, expected, stored)

	stored, err = notifications.GetPreferences(ctx, "anna")
	require.NoError(t, err)
	assert.Equal(t, notifications.DefaultPreferences(), stored)
}

func TestPreferencesJSONShape(t *testing.T) {
	encoded, err := json.Marshal(notifications.DefaultPreferences())
	require.NoError(t, err)
	assert.JSONEq(t, `{"types":{"missed_call":{"enabled":true,"alert":true},"voicemail":{"enabled":true,"alert":true},
		"summary_ready":{"enabled":true,"alert":true},"transcription_ready":{"enabled":false,"alert":true}},
		"missed_call_groups":true,"missed_call_queues":true,"hide_details":false,"mute_in_dnd":true,
		"quiet_hours":{"enabled":false,"start":"","end":""}}`, string(encoded))
}

func TestValidateRejectsWrongQuietHours(t *testing.T) {
	assert.NoError(t, notifications.DefaultPreferences().Validate())

	p := notifications.DefaultPreferences()
	for _, wrong := range []string{"25:00", "8:0", "8:00", "24:00", "12:60", ""} {
		p.QuietHours = notifications.QuietHours{Enabled: true, Start: wrong, End: "08:00"}
		assert.Error(t, p.Validate(), "start %q", wrong)
		p.QuietHours = notifications.QuietHours{Enabled: true, Start: "20:00", End: wrong}
		assert.Error(t, p.Validate(), "end %q", wrong)
	}
	p.QuietHours = notifications.QuietHours{Start: "25:00"}
	assert.Error(t, p.Validate())
	p.QuietHours = notifications.QuietHours{Enabled: true, Start: "20:00", End: "08:00"}
	assert.NoError(t, p.Validate())
}

func TestHoldersListsActiveOwnersOfTheKey(t *testing.T) {
	reset(t)
	now := time.Now()
	create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", now))
	create(t, newNotification("anna", notifications.TypeMissedCall, "1.1", now))
	create(t, newNotification("luca", notifications.TypeMissedCall, "2.1", now))
	create(t, newNotification("luca", notifications.TypeVoicemail, "1.1", now))
	dismissed := create(t, newNotification("sara", notifications.TypeMissedCall, "1.1", now))
	require.NoError(t, notifications.Dismiss(ctx, "sara", dismissed.ID))

	holders, err := notifications.Holders(ctx, notifications.TypeMissedCall, "1.1")
	require.NoError(t, err)
	assert.Equal(t, []string{"anna", "mario"}, holders)
}

func TestFindByNumberWithinTheWindow(t *testing.T) {
	reset(t)
	from := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	to := from.Add(5 * time.Minute)
	at := func(username, key, number string, createdAt time.Time) notifications.Notification {
		n := newNotification(username, notifications.TypeMissedCall, key, createdAt)
		n.Data.Number = number
		return create(t, n)
	}
	at("mario", "0", "0721000000", from.Add(-time.Second))
	first := at("mario", "1", "0721000000", from)
	last := at("mario", "2", "0721000000", to)
	at("mario", "3", "0721000000", to.Add(time.Second))
	at("mario", "4", "0721999999", to)
	at("anna", "5", "0721000000", to)

	latest := func() (notifications.Notification, error) {
		return notifications.LatestFromCaller(ctx, "mario", notifications.TypeMissedCall, "Luca Verdi", "0721000000", from, to)
	}
	received := func(kind notifications.Type) bool {
		found, err := notifications.ReceivedFromNumber(ctx, "mario", kind, "0721000000", from, to)
		require.NoError(t, err)
		return found
	}
	for _, want := range []notifications.Notification{last, first} {
		found, err := latest()
		require.NoError(t, err)
		assert.Equal(t, want, found)
		require.NoError(t, notifications.Dismiss(ctx, "mario", found.ID))
	}
	_, err := latest()
	assert.ErrorIs(t, err, notifications.ErrNotFound)
	assert.True(t, received(notifications.TypeMissedCall))
	assert.False(t, received(notifications.TypeVoicemail))
}

func TestGetReturnsOnlyTheUsersListedNotification(t *testing.T) {
	reset(t)
	first := create(t, newNotification("mario", notifications.TypeMissedCall, "1.1", time.Now()))

	found, err := notifications.Get(ctx, "mario", first.ID)
	require.NoError(t, err)
	assert.Equal(t, first, found)

	_, err = notifications.Get(ctx, "anna", first.ID)
	assert.ErrorIs(t, err, notifications.ErrNotFound)

	require.NoError(t, notifications.Dismiss(ctx, "mario", first.ID))
	_, err = notifications.Get(ctx, "mario", first.ID)
	assert.ErrorIs(t, err, notifications.ErrNotFound)
}

func chosenIndex(t *testing.T, query string, args ...any) (string, string) {
	t.Helper()
	rows, err := db.GetDB().Query("EXPLAIN "+query, args...)
	require.NoError(t, err)
	defer rows.Close()
	names, err := rows.Columns()
	require.NoError(t, err)
	require.True(t, rows.Next())
	values := make([]sql.NullString, len(names))
	targets := make([]any, len(names))
	for i := range values {
		targets[i] = &values[i]
	}
	require.NoError(t, rows.Scan(targets...))
	return values[slices.Index(names, "key")].String, values[slices.Index(names, "Extra")].String
}

func TestQueriesUseTheirIndexes(t *testing.T) {
	reset(t)
	t.Cleanup(func() { reset(t) })
	_, err := db.GetDB().Exec(`INSERT INTO notifications (username, type, dedupe_key, data, created_at, read_at, dismissed_at)
		SELECT ELT(1 + seq % 4, 'anna', 'luca', 'mario', 'sara'), 'missed_call', seq, '{}', '2026-12-01' + INTERVAL seq MINUTE,
			IF(seq % 50 < 45, '2026-12-20', NULL), IF(seq % 10 = 0, '2026-12-21', NULL)
		FROM seq_1_to_8000`)
	require.NoError(t, err)
	_, err = db.GetDB().Exec("ANALYZE TABLE notifications")
	require.NoError(t, err)

	key, extra := chosenIndex(t, "SELECT COUNT(*) FROM notifications WHERE username = ? AND dismissed_at IS NULL AND read_at IS NULL", "mario")
	assert.Equal(t, "notifications_unread", key)
	assert.Contains(t, extra, "Using index")

	key, extra = chosenIndex(t, `SELECT id, type, data, created_at, read_at IS NOT NULL FROM notifications
		WHERE username = ? AND dismissed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?`, "mario", 31)
	assert.Equal(t, "notifications_list", key)
	assert.NotContains(t, extra, "filesort")
}
