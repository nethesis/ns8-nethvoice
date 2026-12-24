/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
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

func setMarker(t *testing.T, preferences string) {
	t.Helper()
	var previous string
	require.NoError(t, db.GetDB().QueryRow("SELECT preferences FROM notification_preferences WHERE username = ''").Scan(&previous))
	write := func(value string) {
		_, err := db.GetDB().Exec("REPLACE INTO notification_preferences (username, preferences) VALUES ('', ?)", value)
		require.NoError(t, err)
	}
	write(preferences)
	t.Cleanup(func() { write(previous) })
}

func markInstalled(t *testing.T, at time.Time) {
	t.Helper()
	setMarker(t, fmt.Sprintf(`{"installed_at": %d}`, at.Unix()))
}

func TestRecoverySkipsCallsBeforeTheFirstInstall(t *testing.T) {
	r := setup(t)
	markInstalled(t, cdrTime("09:30:00"))
	insertCDR(t, onCall("1.1", ringMario("09:29:00"))...)
	insertCDR(t, onCall("2.1", ringMario("09:31:00"))...)
	notifications.NewCallCheck()(ctx)
	assert.Equal(t, []string{"missed_call 2.1"}, keys(t, "mario"))
	assert.Len(t, r.all(), 1)
}

func TestInstallTimeIsWrittenOnce(t *testing.T) {
	setup(t)
	recorded, err := notifications.ReadInstalledAt(ctx)
	require.NoError(t, err)
	assert.WithinDuration(t, time.Now(), recorded, time.Hour)

	markInstalled(t, cdrTime("09:30:00"))
	require.NoError(t, createNotificationTables())
	recorded, err = notifications.ReadInstalledAt(ctx)
	require.NoError(t, err)
	assert.Equal(t, cdrTime("09:30:00"), recorded)
}

func TestNothingIsRecoveredWithoutTheInstallTime(t *testing.T) {
	for name, remove := range map[string]func(t *testing.T){
		"missing": func(t *testing.T) {
			setMarker(t, "{}")
			_, err := db.GetDB().Exec("DELETE FROM notification_preferences WHERE username = ''")
			require.NoError(t, err)
		},
		"unreadable": func(t *testing.T) { setMarker(t, "broken") },
		"empty":      func(t *testing.T) { setMarker(t, "{}") },
	} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			remove(t)
			insertCDR(t, onCall("1.1", ringMario("09:30:00"))...)
			logged := captureLogs(t)
			check := notifications.NewCallCheck()
			check(ctx)
			assert.Empty(t, keys(t, "mario"))
			assert.Contains(t, logged.String(), "[ERROR][NOTIFICATIONS] cannot read the installation time")

			insertCDR(t, onCall("2.1", ringMario("10:02:00"))...)
			notifications.SetClock(t, cdrTime("10:06:00"))
			check(ctx)
			assert.Equal(t, []string{"missed_call 2.1"}, keys(t, "mario"))
			assert.Equal(t, 1, strings.Count(logged.String(), "[ERROR]"))
		})
	}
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

func TestRecoverySkipsAFailingCall(t *testing.T) {
	r := setupRecovery(t)
	_, err := db.GetDB().Exec("INSERT INTO notification_preferences (username, preferences) VALUES ('mario', 'broken')")
	require.NoError(t, err)
	for i := range 7 {
		insertCDR(t, onCall(fmt.Sprintf("%d.1", i+1), ringMario("09:00:00"))...)
	}
	insertCDR(t, onCall("8.1", leg("09:10:00", 20, 0, "NO ANSWER", caller, "205", "PJSIP/205-00000003"))...)

	logged := captureLogs(t)
	notifications.NewCallCheck()(ctx)
	assert.Equal(t, []string{"sara created missed_call"}, r.actions())
	assert.Equal(t, 7, strings.Count(logged.String(), "cannot evaluate call"))
	assert.Contains(t, logged.String(), "8 calls checked, 1 notifications created")
}

func TestRecoveryStopsWhenTheDatabaseIsLost(t *testing.T) {
	for name, pool := range map[string]**sql.DB{"middleware": &db.DB, "cdr": &db.CDRDB} {
		t.Run(name, func(t *testing.T) {
			r := setupRecovery(t)
			for i := range 7 {
				insertCDR(t, onCall(fmt.Sprintf("%d.1", i+1), ringMario("09:00:00"))...)
			}
			lost, err := sql.Open("mysql", "root:root@tcp(127.0.0.1:1)/")
			require.NoError(t, err)
			working := *pool
			restore := sync.OnceFunc(func() {
				*pool = working
				lost.Close()
			})
			t.Cleanup(restore)
			*pool = lost

			logged := captureLogs(t)
			check := notifications.NewCallCheck()
			check(ctx)
			assert.LessOrEqual(t, strings.Count(logged.String(), "[NOTIFICATIONS]"), 1)
			assert.Contains(t, logged.String(), "[ERROR][NOTIFICATIONS]")

			restore()
			check(ctx)
			assert.Len(t, r.all(), 7)
		})
	}
}

func TestRecoveryWaitsForTheUsers(t *testing.T) {
	r := setupRecovery(t)
	insertCDR(t, onCall("1.1", ringMario("09:00:00"))...)
	loadUsers(t, "[]")
	check := notifications.NewCallCheck()
	check(ctx)
	loadUsers(t, `{"mario": {"name": "Mario Rossi", "profile_id": "1", "endpoints": {"mainextension": {"202": {}}}}}`)
	check(ctx)
	assert.Len(t, r.all(), 1)
}

type logSignal struct {
	text  string
	found chan struct{}
	once  sync.Once
}

func (s *logSignal) Write(line []byte) (int, error) {
	if strings.Contains(string(line), s.text) {
		s.once.Do(func() { close(s.found) })
	}
	return len(line), nil
}

func signalLogs(t *testing.T, texts ...string) []*logSignal {
	t.Helper()
	previous := logs.Logs.Writer()
	t.Cleanup(func() { logs.Logs.SetOutput(previous) })
	var signals []*logSignal
	var writers []io.Writer
	for _, text := range texts {
		signal := &logSignal{text: text, found: make(chan struct{})}
		signals = append(signals, signal)
		writers = append(writers, signal)
	}
	logs.Logs.SetOutput(io.MultiWriter(writers...))
	return signals
}

func TestStartSurvivesAMissingDatabase(t *testing.T) {
	setup(t)
	notifications.SetIntervals(t, time.Millisecond, time.Millisecond)
	port, pool, cdrPool := configuration.Config.MiddlewareMariaDBPort, db.DB, db.CDRDB
	configuration.Config.MiddlewareMariaDBPort = "1"
	db.DB, db.CDRDB = nil, nil
	t.Cleanup(func() {
		configuration.Config.MiddlewareMariaDBPort = port
		db.DB, db.CDRDB = pool, cdrPool
	})

	signals := signalLogs(t, "cannot check the calls", "cannot check the transcripts")
	limited, cancel := context.WithCancel(ctx)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		notifications.Start(limited)
	}()
	for _, signal := range signals {
		<-signal.found
	}
	cancel()
	<-stopped
}
