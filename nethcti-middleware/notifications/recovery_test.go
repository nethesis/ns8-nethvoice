/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/notifications"
)

func setupRecovery(t *testing.T) *recorder {
	t.Helper()
	r := setup(t)
	satellite(t)
	return r
}

func at(id string, start time.Time, row cdr) cdr {
	row.UniqueID, row.LinkedID, row.CallDate = id, id, start
	return row
}

func TestRecoverySkipsCallsBeforeTheFirstInstall(t *testing.T) {
	r := setup(t)
	installed, err := notifications.ReadInstalledAt(ctx)
	require.NoError(t, err)
	insertCDR(t,
		at("1.1", installed.Add(-time.Minute), ringMario("10:00:00")),
		at("2.1", installed.Add(time.Minute), ringMario("10:00:00")))

	notifications.SetClock(t, installed.Add(time.Hour))
	notifications.NewCallCheck()(ctx)
	assert.Equal(t, []string{"missed_call 2.1"}, keys(t, "mario"))
	assert.Len(t, r.all(), 1)
}

func TestInstallTimeSurvivesATableTimeChange(t *testing.T) {
	setup(t)
	created, err := notifications.ReadInstalledAt(ctx)
	require.NoError(t, err)

	older := created.Add(-72 * time.Hour)
	n, _, err := notifications.Create(ctx, newNotification("mario", notifications.TypeMissedCall, "1.1", older))
	require.NoError(t, err)
	require.NoError(t, notifications.Dismiss(ctx, "mario", n.ID))
	found, err := notifications.ReadInstalledAt(ctx)
	require.NoError(t, err)
	assert.Equal(t, older, found)

	_, err = db.GetDB().Exec("UPDATE notifications SET created_at = ?", created.Add(time.Hour))
	require.NoError(t, err)
	found, err = notifications.ReadInstalledAt(ctx)
	require.NoError(t, err)
	assert.Equal(t, created, found)
}

func TestRecoveryAfterRestartAddsOnlyMissingCalls(t *testing.T) {
	r := setupRecovery(t)
	insertCDR(t, ringMario("10:00:00"))
	insertCDR(t, onCall("2.1", ringMario("09:00:00"))...)
	reconcile(t, "1.1")
	for range 3 {
		notifications.NewCallCheck()(ctx)
	}
	assert.Equal(t, []string{"missed_call 1.1", "missed_call 2.1"}, keys(t, "mario"))
	require.Len(t, r.all(), 2)
	assert.True(t, r.all()[0].Alert)
	assert.False(t, r.all()[1].Alert)

	require.NoError(t, notifications.DismissAll(ctx, "mario"))
	notifications.NewCallCheck()(ctx)
	assert.Empty(t, keys(t, "mario"))
	assert.Len(t, r.all(), 2)
}

func TestRecoveryIgnoresCallsOlderThanADay(t *testing.T) {
	setupRecovery(t)
	notifications.SetInstalledAt(t, cdrTime("00:00:00").AddDate(0, 0, -7))
	insertCDR(t,
		at("1.1", cdrTime("10:02:00").AddDate(0, 0, -1), ringMario("10:00:00")),
		at("2.1", cdrTime("10:00:00").AddDate(0, 0, -1), ringMario("10:00:00")))
	notifications.NewCallCheck()(ctx)
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
}

func TestRecoveryIncludesLongCallsJustEnded(t *testing.T) {
	setupRecovery(t)
	check := notifications.NewCallCheck()
	check(ctx)

	insertCDR(t, onCall("1.1",
		with(leg("08:00:00", 7200, 7200, "ANSWERED", caller, "402", ""), func(r *cdr) { r.LastApp = "Queue" }),
		ringMario("08:10:00"))...)
	insertCDR(t, onCall("2.1", ringMario("09:30:00"))...)
	check(ctx)
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
}

func TestRecoveryCatchesUpAfterMissedChecks(t *testing.T) {
	setupRecovery(t)
	check := notifications.NewCallCheck()
	check(ctx)

	insertCDR(t, onCall("1.1", ringMario("10:10:00"))...)
	notifications.SetClock(t, cdrTime("11:00:00"))
	check(ctx)
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
}

func TestRecoveryLeavesCallsJustEndedToLiveEvents(t *testing.T) {
	r := setupRecovery(t)
	insertCDR(t, ringMario("10:00:30"))
	check := notifications.NewCallCheck()
	check(ctx)
	assert.Empty(t, r.all())

	notifications.SetClock(t, cdrTime("10:06:00"))
	check(ctx)
	assert.Len(t, r.all(), 1)
}

func TestRecoveryChecksOnlyCallsWithAnUnansweredRing(t *testing.T) {
	setupRecovery(t)
	insertCDR(t, onCall("1.1", leg("09:00:00", 60, 50, "ANSWERED", caller, "202", "PJSIP/202-00000001"))...)
	insertCDR(t, onCall("2.1", leg("09:10:00", 20, 0, "NO ANSWER", "202", caller, "Local/1@from-internal-00000001;1"))...)
	insertCDR(t, onCall("3.1", ringMario("09:20:00"))...)
	logged := captureLogs(t)
	notifications.NewCallCheck()(ctx)
	assert.Equal(t, 1, strings.Count(logged.String(), "[NOTIFICATIONS]"))
	assert.Contains(t, logged.String(), "1 calls checked, 1 notifications created")
	assert.NotContains(t, logged.String(), caller)
}

func TestRecoveryWithdrawsACallAnsweredLater(t *testing.T) {
	r := setupRecovery(t)
	insertCDR(t, ringMario("09:59:00"))
	reconcile(t, "1.1")
	insertCDR(t, leg("09:59:20", 30, 25, "ANSWERED", caller, "200", "PJSIP/200-00000004"))
	notifications.NewCallCheck()(ctx)
	assert.Equal(t, []string{"mario created missed_call", "mario removed missed_call"}, r.actions())
}

func TestRecoveryStopsWithItsContext(t *testing.T) {
	r := setupRecovery(t)
	for i := range 5 {
		insertCDR(t, onCall(fmt.Sprintf("%d.1", i+1), ringMario("09:00:00"))...)
	}
	limited, cancel := context.WithCancel(ctx)
	defer cancel()
	notifications.SetPublisher(func(ev notifications.Event) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.events = append(r.events, ev)
		cancel()
	})
	logged := captureLogs(t)
	notifications.NewCallCheck()(limited)
	assert.Len(t, r.all(), 1)
	assert.NotContains(t, logged.String(), "[ERROR]")
}

func TestStartRecoversThenKeepsChecking(t *testing.T) {
	setupTranscripts(t, "202")
	notifications.SetInstalledAt(t, cdrTime("00:00:00"))
	notifications.SetIntervals(t, time.Millisecond, time.Millisecond)

	reads := make(chan struct{})
	notifications.SetReadTranscripts(t, func(ctx context.Context, _ time.Time, _ time.Duration) ([]notifications.Transcript, error) {
		select {
		case reads <- struct{}{}:
		case <-ctx.Done():
		}
		return []notifications.Transcript{transcript(caller, "202", true)}, nil
	})
	created := make(chan notifications.Type, 10)
	notifications.SetPublisher(func(ev notifications.Event) { created <- ev.Notification.Type })
	insertCDR(t, ringMario("09:59:00"))

	limited, cancel := context.WithCancel(ctx)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		notifications.Start(limited)
	}()
	for range 3 {
		<-reads
	}
	assert.ElementsMatch(t, []notifications.Type{notifications.TypeMissedCall, notifications.TypeSummaryReady},
		[]notifications.Type{<-created, <-created})

	insertCDR(t, onCall("2.1", ringMario("09:58:00"))...)
	assert.Equal(t, notifications.TypeMissedCall, <-created)
	cancel()
	<-stopped
}

func TestRecoveryStopsAndRetriesWhenTheDatabaseFails(t *testing.T) {
	r := setupRecovery(t)
	for i := range 7 {
		insertCDR(t, onCall(fmt.Sprintf("%d.1", i+1), ringMario("09:00:00"))...)
	}
	_, err := db.GetDB().Exec("RENAME TABLE notification_preferences TO notification_preferences_away")
	require.NoError(t, err)
	restore := sync.OnceFunc(func() {
		_, err := db.GetDB().Exec("RENAME TABLE notification_preferences_away TO notification_preferences")
		require.NoError(t, err)
	})
	t.Cleanup(restore)

	logged := captureLogs(t)
	check := notifications.NewCallCheck()
	check(ctx)
	assert.Equal(t, 5, strings.Count(logged.String(), "cannot evaluate call"))
	assert.Equal(t, 1, strings.Count(logged.String(), "too many failures"))
	assert.Empty(t, r.all())

	restore()
	check(ctx)
	assert.Len(t, r.all(), 7)
}
