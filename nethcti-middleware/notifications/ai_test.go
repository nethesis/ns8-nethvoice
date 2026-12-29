/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/notifications"
)

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	previous := logs.Logs.Writer()
	buffer := &bytes.Buffer{}
	logs.Logs.SetOutput(buffer)
	t.Cleanup(func() { logs.Logs.SetOutput(previous) })
	return buffer
}

func setupTranscripts(t *testing.T, participants ...string) (*recorder, *[]string) {
	t.Helper()
	r := setup(t)
	loadProfiles(t, `{
		"1": {"id": "1", "name": "Base", "macro_permissions": {}},
		"2": {"id": "2", "name": "AI", "macro_permissions": {"nethvoice_cti": {"value": true, "permissions": [
			{"id": "1", "name": "satellite_stt", "value": true}
		]}}}
	}`, `{
		"anna":  {"name": "Anna Bianchi", "profile_id": "2", "endpoints": {"mainextension": {"200": {}}, "extension": {"91200": {}}}},
		"luca":  {"name": "Luca Gialli", "profile_id": "2", "endpoints": {"mainextension": {"206": {}}}},
		"mario": {"name": "Mario Rossi", "profile_id": "2", "endpoints": {"mainextension": {"202": {}}}},
		"sara":  {"name": "Sara Neri", "profile_id": "1", "endpoints": {"mainextension": {"205": {}}}}
	}`)

	checked := &[]string{}
	notifications.SetParticipantCheck(func(_, _ string, numbers []string) (bool, error) {
		*checked = append(*checked, strings.Join(numbers, "+"))
		return slices.ContainsFunc(numbers, func(number string) bool { return slices.Contains(participants, number) }), nil
	})
	t.Cleanup(func() { notifications.SetParticipantCheck(nil) })
	return r, checked
}

func segment(id int64, uniqueID, src, dst string) notifications.Transcript {
	tr := transcript(src, dst, true)
	tr.ID, tr.UniqueID = id, uniqueID
	return tr
}

func summaries(t *testing.T, username string) []string {
	t.Helper()
	found := []string{}
	for _, n := range list(t, username).Notifications {
		found = append(found, fmt.Sprintf("%d %s", n.Data.TranscriptID, n.Data.Number))
	}
	return found
}

func transcript(src, dst string, summary bool) notifications.Transcript {
	return notifications.Transcript{
		ID: 7, UniqueID: "1.1", LinkedID: "1.1", SrcNumber: src, DstNumber: dst, HasSummary: summary, UpdatedAt: cdrTime("10:00:50"),
	}
}

func handle(t *testing.T, tr notifications.Transcript) {
	t.Helper()
	require.NoError(t, notifications.HandleTranscript(ctx, tr, false))
}

func allowTranscriptions(p *notifications.Preferences) {
	p.Types[notifications.TypeTranscriptionReady] = notifications.TypePreference{Enabled: true, Alert: true}
}

func disableSummaries(p *notifications.Preferences) {
	p.Types[notifications.TypeSummaryReady] = notifications.TypePreference{Alert: true}
}

func TestTranscriptNotifiesOnlyParticipantsWithCapability(t *testing.T) {
	r, checked := setupTranscripts(t, "202", "205")
	insertCDR(t,
		uid(leg("09:58:00", 60, 50, "ANSWERED", caller, "402", "PJSIP/200-00000001"), "1.1"),
		uid(leg("09:59:00", 20, 0, "NO ANSWER", caller, "402", "PJSIP/206-00000002"), "1.2"),
		uid(leg("09:59:20", 60, 50, "ANSWERED", caller, "402", "PJSIP/202-00000003"), "1.3"),
		uid(leg("09:59:20", 60, 50, "ANSWERED", caller, "402", "PJSIP/205-00000004"), "1.4"))
	handle(t, transcript(caller, "402", true))

	assert.Equal(t, []string{"200+91200", "202"}, *checked)
	assert.Equal(t, []string{"mario created summary_ready"}, r.actions())
	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, notifications.Data{Number: caller, LinkedID: "1.1", UniqueID: "1.1", TranscriptID: 7}, page.Notifications[0].Data)
	assert.Equal(t, cdrTime("10:00:50"), page.Notifications[0].CreatedAt)
	assert.True(t, r.all()[0].Alert)
}

func TestVoicemailTranscriptionIsNotASummary(t *testing.T) {
	voicemail := func(row cdr) cdr {
		return with(row, func(r *cdr) { r.LastApp = "VoiceMail" })
	}
	for name, rows := range map[string][]cdr{
		"outside caller": {
			leg("09:59:00", 20, 0, "NO ANSWER", caller, "202", "PJSIP/202-00000002"),
			voicemail(leg("09:59:20", 30, 30, "ANSWERED", caller, "202", "")),
		},
		"colleague who left the message": {
			leg("09:59:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-00000002"),
			voicemail(leg("09:59:20", 30, 30, "ANSWERED", "200", "202", "")),
		},
		"colleague who answered earlier": {
			leg("09:58:00", 40, 30, "ANSWERED", caller, "206", "PJSIP/206-00000001"),
			voicemail(leg("09:59:20", 30, 30, "ANSWERED", caller, "202", "")),
		},
	} {
		t.Run(name, func(t *testing.T) {
			r, checked := setupTranscripts(t, "200", "202", "206")
			insertCDR(t, rows...)
			left := transcript("", "", true)
			left.LinkedID = ""
			handle(t, left)
			assert.Empty(t, r.actions())
			assert.Empty(t, *checked)
		})
	}
}

func TestTranscriptCounterpart(t *testing.T) {
	for name, tc := range map[string]struct {
		src, dst, username, number, name string
	}{
		"colleague who called":        {"200", "202", "mario", "200", "Anna Bianchi"},
		"colleague who was called":    {"200", "202", "anna", "202", "Mario Rossi"},
		"colleague on another device": {"91200", "202", "mario", "91200", "Anna Bianchi"},
		"outside number called":       {"202", caller, "mario", caller, ""},
		"caller unknown":              {"", "202", "mario", "", ""},
	} {
		t.Run(name, func(t *testing.T) {
			setupTranscripts(t, "200", "202")
			handle(t, transcript(tc.src, tc.dst, true))
			page := list(t, tc.username)
			require.Len(t, page.Notifications, 1)
			assert.Equal(t, tc.number, page.Notifications[0].Data.Number)
			assert.Equal(t, tc.name, page.Notifications[0].Data.Name)
		})
	}
}

func TestTranscriptWithoutLinkedIDFindsTheCall(t *testing.T) {
	setupTranscripts(t, "202")
	insertCDR(t,
		uid(leg("09:59:00", 60, 50, "ANSWERED", caller, "402", ""), "1.5"),
		uid(leg("09:59:20", 60, 50, "ANSWERED", caller, "402", "PJSIP/202-00000003"), "1.3"))
	tr := transcript(caller, "402", true)
	tr.UniqueID, tr.LinkedID = "1.5", ""
	handle(t, tr)
	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, "1.1", page.Notifications[0].Data.LinkedID)
}

func TestTranscriptWithSummaryCreatesOnlySummaryReady(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	setPreferences(t, "mario", allowTranscriptions)
	handle(t, transcript(caller, "202", true))
	assert.Equal(t, []string{"mario created summary_ready"}, r.actions())
}

func TestSummarySettingChangedElsewhereDecides(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	setPreferences(t, "mario", func(*notifications.Preferences) {})

	setSummarySetting(t, "mario", "false")
	handle(t, transcript(caller, "202", true))
	assert.Empty(t, r.actions())

	setSummarySetting(t, "mario", "true")
	handle(t, transcript(caller, "202", true))
	assert.Equal(t, []string{"mario created summary_ready"}, r.actions())
}

func TestTranscriptionReadyIsOffByDefault(t *testing.T) {
	r, checked := setupTranscripts(t, "202")
	handle(t, transcript(caller, "202", false))
	assert.Empty(t, r.all())
	assert.Empty(t, *checked)

	setPreferences(t, "mario", allowTranscriptions)
	handle(t, transcript(caller, "202", false))
	assert.Equal(t, []string{"mario created transcription_ready"}, r.actions())
}

func TestEditedSummaryDoesNotNotifyAgain(t *testing.T) {
	edited := transcript(caller, "202", true)
	edited.UpdatedAt = cdrTime("10:00:58")

	t.Run("still listed", func(t *testing.T) {
		r, checked := setupTranscripts(t, "202")
		handle(t, transcript(caller, "202", true))
		handle(t, edited)
		assert.Len(t, r.all(), 1)
		assert.Len(t, *checked, 1)
	})
	t.Run("removed by the user", func(t *testing.T) {
		r, _ := setupTranscripts(t, "202")
		handle(t, transcript(caller, "202", true))
		require.NoError(t, notifications.Dismiss(ctx, "mario", list(t, "mario").Notifications[0].ID))
		handle(t, edited)
		assert.Len(t, r.all(), 1)
		assert.Empty(t, list(t, "mario").Notifications)
	})
	t.Run("summaries disabled", func(t *testing.T) {
		r, _ := setupTranscripts(t, "202")
		setPreferences(t, "mario", disableSummaries)
		handle(t, transcript(caller, "202", true))
		handle(t, edited)
		assert.Empty(t, r.all())
	})
}

func TestSummaryAfterTranscriptionKeepsOneNotification(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	setPreferences(t, "mario", allowTranscriptions)
	handle(t, transcript(caller, "202", false))
	handle(t, transcript(caller, "202", true))
	assert.Equal(t, []string{"mario created transcription_ready"}, r.actions())
	assert.Len(t, list(t, "mario").Notifications, 1)
}

func TestTranscriptWithoutParticipantCheckCreatesNothing(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	notifications.SetParticipantCheck(nil)
	logged := captureLogs(t)
	handle(t, transcript(caller, "202", true))
	handle(t, transcript(caller, "202", true))
	assert.Empty(t, r.all())
	assert.Equal(t, 1, strings.Count(logged.String(), "[NOTIFICATIONS]"))
	assert.NotContains(t, logged.String(), caller)
}

func TestTranscriptAlert(t *testing.T) {
	r, _ := setupTranscripts(t, "200", "202")
	setPreferences(t, "anna", func(p *notifications.Preferences) {
		p.Types[notifications.TypeSummaryReady] = notifications.TypePreference{Enabled: true}
	})
	handle(t, transcript("200", "202", true))
	recovered := transcript("200", "202", true)
	recovered.ID, recovered.UniqueID = 8, "1.2"
	require.NoError(t, notifications.HandleTranscript(ctx, recovered, true))

	alerts := []bool{}
	for _, ev := range r.all() {
		alerts = append(alerts, ev.Alert)
	}
	assert.Equal(t, []bool{false, true, false, false}, alerts)
}

func TestParticipantCheckDoesNotHoldBackOtherEvents(t *testing.T) {
	setupTranscripts(t)
	var reconciled error
	notifications.SetParticipantCheck(func(string, string, []string) (bool, error) {
		limited, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		reconciled = notifications.ReconcileCall(limited, "9.9", false)
		return true, nil
	})
	handle(t, transcript(caller, "202", true))
	assert.NoError(t, reconciled)
	assert.Len(t, list(t, "mario").Notifications, 1)
}

func TestParticipantCheckFailureDoesNotStopTheOthers(t *testing.T) {
	r, _ := setupTranscripts(t)
	notifications.SetParticipantCheck(func(_, _ string, numbers []string) (bool, error) {
		if slices.Contains(numbers, "200") {
			return false, errors.New("lookup failed")
		}
		return true, nil
	})
	err := notifications.HandleTranscript(ctx, transcript("200", "202", true), false)
	require.ErrorContains(t, err, "user anna: lookup failed")
	assert.Equal(t, []string{"mario created summary_ready"}, r.actions())
}

type fakeSatellite struct {
	rows    []notifications.Transcript
	err     error
	since   []time.Time
	windows []time.Duration
}

func satellite(t *testing.T) *fakeSatellite {
	t.Helper()
	s := &fakeSatellite{}
	notifications.SetReadTranscripts(t, func(_ context.Context, since time.Time, window time.Duration) ([]notifications.Transcript, error) {
		s.since = append(s.since, since)
		s.windows = append(s.windows, window)
		return s.rows, s.err
	})
	notifications.SetInstalledAt(t, cdrTime("00:00:00"))
	return s
}

func TestTranscriptChecksLookOnlyAtRecentChanges(t *testing.T) {
	r, checked := setupTranscripts(t, "202")
	s := satellite(t)
	s.rows = []notifications.Transcript{transcript(caller, "202", true)}
	check := notifications.NewTranscriptCheck()

	check(ctx)
	require.Len(t, r.all(), 1)
	assert.False(t, r.all()[0].Alert)

	second := transcript(caller, "202", true)
	second.ID, second.UniqueID, second.UpdatedAt = 8, "1.2", cdrTime("10:01:05")
	s.rows = append(s.rows, second)
	notifications.SetClock(t, cdrTime("10:01:10"))
	check(ctx)
	check(ctx)
	require.Len(t, r.all(), 2)
	assert.True(t, r.all()[1].Alert)
	assert.Len(t, *checked, 2)
	assert.Equal(t, []time.Duration{24 * time.Hour, 2 * time.Minute, 2 * time.Minute}, s.windows)
	assert.Equal(t, slices.Repeat([]time.Time{cdrTime("00:00:00")}, 3), s.since)
}

func TestTranscriptChecksCatchUpAfterAnOutage(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	s := satellite(t)
	logged := captureLogs(t)
	check := notifications.NewTranscriptCheck()
	check(ctx)

	s.err = notifications.ErrSatelliteUnavailable
	notifications.SetClock(t, cdrTime("10:30:00"))
	check(ctx)
	assert.Empty(t, logged.String())

	s.err = nil
	s.rows = []notifications.Transcript{transcript(caller, "202", true)}
	notifications.SetClock(t, cdrTime("10:31:00"))
	check(ctx)
	assert.GreaterOrEqual(t, s.windows[2], 30*time.Minute)
	require.Len(t, r.all(), 1)
	assert.False(t, r.all()[0].Alert)
}

func TestFailedTranscriptIsRetriedAndLoggedOnce(t *testing.T) {
	r, _ := setupTranscripts(t)
	s := satellite(t)
	s.rows = []notifications.Transcript{transcript(caller, "202", true)}
	failure := errors.New("lookup failed")
	notifications.SetParticipantCheck(func(string, string, []string) (bool, error) { return true, failure })
	logged := captureLogs(t)
	check := notifications.NewTranscriptCheck()

	check(ctx)
	check(ctx)
	assert.Empty(t, r.all())
	assert.Equal(t, 1, strings.Count(logged.String(), "[ERROR][NOTIFICATIONS]"))
	assert.NotContains(t, logged.String(), caller)

	failure = nil
	check(ctx)
	assert.Equal(t, slices.Repeat([]time.Duration{24 * time.Hour}, 3), s.windows)
	assert.Equal(t, []string{"mario created summary_ready"}, r.actions())
}

func TestTranscriptIsEvaluatedOncePerChange(t *testing.T) {
	_, checked := setupTranscripts(t)
	s := satellite(t)
	s.rows = []notifications.Transcript{transcript(caller, "202", true)}
	check := notifications.NewTranscriptCheck()
	check(ctx)
	check(ctx)
	assert.Len(t, *checked, 1)

	s.rows[0].UpdatedAt = cdrTime("10:00:58")
	check(ctx)
	assert.Len(t, *checked, 2)
}

func TestBlindTransferNotifiesEachPartyOfItsSegment(t *testing.T) {
	setupTranscripts(t, "200", "202")
	insertCDR(t,
		leg("09:58:00", 60, 50, "ANSWERED", caller, "200", "PJSIP/200-00000001"),
		leg("09:59:00", 60, 55, "ANSWERED", caller, "202", "PJSIP/202-00000002"))
	handle(t, segment(10, "1.1", caller, "200"))
	handle(t, segment(11, "1.1", caller, "202"))
	assert.Equal(t, []string{"10 " + caller}, summaries(t, "anna"))
	assert.Equal(t, []string{"11 " + caller}, summaries(t, "mario"))
}

func TestPartyWithoutCapabilityIsNotReplacedByOthers(t *testing.T) {
	r, _ := setupTranscripts(t, "200", "205")
	insertCDR(t, leg("09:58:00", 60, 50, "ANSWERED", caller, "200", "PJSIP/200-00000001"))
	handle(t, segment(10, "1.1", caller, "205"))
	assert.Empty(t, r.all())
}

func TestSameConversationNotifiesOnce(t *testing.T) {
	setupTranscripts(t, "202")
	handle(t, segment(10, "1.1", caller, "202"))
	handle(t, segment(11, "1.1", caller, "202"))
	handle(t, segment(12, "1.2", caller, "202"))
	assert.Equal(t, []string{"12 " + caller, "10 " + caller}, summaries(t, "mario"))
}

func TestTranscriptsWithoutUniqueIDStaySeparate(t *testing.T) {
	setupTranscripts(t, "202")
	handle(t, segment(10, "", caller, "202"))
	handle(t, segment(11, "", caller, "202"))
	assert.Len(t, summaries(t, "mario"), 2)
}

func TestTranscriptChecksWaitForTheUsers(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	s := satellite(t)
	s.rows = []notifications.Transcript{transcript(caller, "202", true)}
	loadUsers(t, "[]")
	check := notifications.NewTranscriptCheck()
	check(ctx)
	assert.Empty(t, r.all())

	setupTranscripts(t, "202")
	check(ctx)
	assert.Len(t, list(t, "mario").Notifications, 1)
}

func TestTranscriptChecksAreSilentUntilTheTableExists(t *testing.T) {
	r, _ := setupTranscripts(t, "202")
	s := satellite(t)
	s.err = &pgconn.PgError{Code: "42P01", Message: `relation "transcripts" does not exist`}
	logged := captureLogs(t)
	check := notifications.NewTranscriptCheck()
	check(ctx)
	check(ctx)
	assert.Empty(t, logged.String())

	s.err = fmt.Errorf("query: %w", s.err)
	check(ctx)
	assert.Empty(t, logged.String())

	s.err = &pgconn.PgError{Code: "42703", Message: `column "state" does not exist`}
	check(ctx)
	assert.Equal(t, 1, strings.Count(logged.String(), "[ERROR][NOTIFICATIONS]"))

	s.err = nil
	s.rows = []notifications.Transcript{transcript(caller, "202", true)}
	check(ctx)
	assert.Equal(t, []string{"mario created summary_ready"}, r.actions())
}
