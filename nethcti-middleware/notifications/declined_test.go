/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/notifications"
)

const (
	marioChannel = "PJSIP/202-00000002"
	logOfEvents  = "cannot read the events of call"
)

func insertHangup(t *testing.T, linkedID, channel string, cause int) {
	t.Helper()
	_, err := db.GetCDRDB().Exec("INSERT INTO cel (eventtype, channame, linkedid, extra) VALUES ('HANGUP', ?, ?, ?)",
		channel, linkedID, fmt.Sprintf(`{"hangupcause":%d,"hangupsource":"%s","dialstatus":""}`, cause, channel))
	require.NoError(t, err)
}

func alterCEL(t *testing.T, statement string) {
	t.Helper()
	_, err := db.GetCDRDB().Exec(statement)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := db.GetCDRDB().Exec("DROP TABLE IF EXISTS cel")
		require.NoError(t, err)
		_, err = db.GetCDRDB().Exec(celTable)
		require.NoError(t, err)
	})
}

func lockCEL(t *testing.T) func() {
	t.Helper()
	conn, err := db.GetCDRDB().Conn(ctx)
	require.NoError(t, err)
	_, err = conn.ExecContext(ctx, "LOCK TABLES cel WRITE")
	require.NoError(t, err)
	unlock := func() {
		if conn == nil {
			return
		}
		_, err := conn.ExecContext(ctx, "UNLOCK TABLES")
		assert.NoError(t, err)
		assert.NoError(t, conn.Close())
		conn = nil
	}
	t.Cleanup(unlock)
	return unlock
}

func TestDeclinedCallIsNotNotified(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	insertHangup(t, "1.1", marioChannel, 21)
	reconcile(t, "1.1")
	assert.Empty(t, r.all())
}

func TestCallDeclinedOnOneDeviceIsNotNotifiedWhileAnotherRings(t *testing.T) {
	r := setup(t)
	loadUsers(t, `{"mario": {"name": "Mario Rossi", "profile_id": "1",
		"endpoints": {"mainextension": {"202": {}}, "extension": {"93202": {}}}}}`)
	insertCDR(t,
		leg("10:00:00", 5, 0, "NO ANSWER", caller, "202", marioChannel),
		leg("10:00:00", 20, 0, "NO ANSWER", caller, "202", "PJSIP/93202-00000003"))
	insertHangup(t, "1.1", marioChannel, 21)
	reconcile(t, "1.1")
	assert.Empty(t, r.all())
}

func TestCallDeclinedByAGroupMemberNotifiesOnlyTheOthers(t *testing.T) {
	r := setup(t)
	insertCDR(t,
		inGroup(leg("10:00:00", 20, 0, "NO ANSWER", caller, "600", marioChannel)),
		inGroup(leg("10:00:00", 20, 0, "NO ANSWER", caller, "600", "PJSIP/205-00000003")))
	insertHangup(t, "1.1", marioChannel, 21)
	reconcile(t, "1.1")
	assert.Equal(t, []string{"sara created missed_call"}, r.actions())
}

func TestQueueRingAfterADeclinedOneIsNotified(t *testing.T) {
	r := setup(t)
	first := queueRing("10:00:00", 5, 0, "NO ANSWER", "202", "00000001", "1.2")
	first.DstChannel = "PJSIP/202-00000008"
	insertCDR(t,
		first,
		queueRow("10:00:00", "401", "202", "00000001", "NO ANSWER"),
		queueRing("10:00:30", 15, 0, "NO ANSWER", "202", "00000002", "1.3"),
		queueRow("10:00:30", "401", "202", "00000002", "NO ANSWER"))
	insertHangup(t, "1.1", "PJSIP/202-00000008", 21)
	reconcile(t, "1.1")
	require.Equal(t, []string{"mario created missed_call"}, r.actions())
	assert.Equal(t, "1.3", list(t, "mario").Notifications[0].Data.UniqueID)
}

func TestOnlyCause21OfTheRungDeviceDeclines(t *testing.T) {
	cases := []struct {
		name, channel string
		cause         int
	}{
		{"cause 19", marioChannel, 19},
		{"cause 0", marioChannel, 0},
		{"cause 26", marioChannel, 26},
		{"cause 210", marioChannel, 210},
		{"cause 121", marioChannel, 121},
		{"caller channel", "PJSIP/" + caller + "-00000001", 21},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := setup(t)
			insertCDR(t, ringMario("10:00:00"))
			insertHangup(t, "1.1", c.channel, c.cause)
			reconcile(t, "1.1")
			assert.Equal(t, []string{"mario created missed_call"}, r.actions())
		})
	}
}

func TestDeclineOfAnotherCallDoesNotCount(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	insertHangup(t, "2.1", marioChannel, 21)
	reconcile(t, "1.1")
	assert.Equal(t, []string{"mario created missed_call"}, r.actions())
}

func TestNotificationOfACallFoundDeclinedIsRemoved(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	insertHangup(t, "1.1", marioChannel, 21)
	reconcile(t, "1.1")
	assert.Equal(t, []string{"mario created missed_call", "mario removed missed_call"}, r.actions())
}

func TestRecoveryDoesNotNotifyADeclinedCall(t *testing.T) {
	r := setupRecovery(t)
	insertCDR(t, onCall("1.1", ringMario("09:00:00"))...)
	insertHangup(t, "1.1", marioChannel, 21)
	notifications.NewCallCheck()(ctx)
	assert.Empty(t, r.all())
}

func TestCallIsNotifiedWhenItsEventsCannotBeRead(t *testing.T) {
	for name, broken := range map[string]struct {
		statement string
		logged    int
	}{
		"missing table": {"DROP TABLE cel", 0},
		"query error":   {"ALTER TABLE cel CHANGE extra other varchar(512)", 1},
	} {
		t.Run(name, func(t *testing.T) {
			r := setup(t)
			insertCDR(t, ringMario("10:00:00"))
			alterCEL(t, broken.statement)
			logged := captureLogs(t)
			reconcile(t, "1.1")
			assert.Equal(t, []string{"mario created missed_call"}, r.actions())
			assert.Equal(t, broken.logged, strings.Count(logged.String(), logOfEvents))
			assert.NotContains(t, logged.String(), caller)
		})
	}
}

func TestEventsAreNotReadWhenNobodyMissedTheCall(t *testing.T) {
	r := setup(t)
	insertCDR(t, leg("10:00:00", 30, 25, "ANSWERED", caller, "202", marioChannel))
	alterCEL(t, "ALTER TABLE cel CHANGE extra other varchar(512)")
	logged := captureLogs(t)
	reconcile(t, "1.1")
	assert.Empty(t, r.all())
	assert.Empty(t, logged.String())
}

func TestCancelledReadOfTheEventsNotifiesNothing(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	lockCEL(t)
	limited, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	assert.ErrorIs(t, notifications.ReconcileCall(limited, "1.1", false), context.DeadlineExceeded)
	assert.Empty(t, r.all())
}

func TestRecoveryChecksTheCallAgainWhenTheConnectionIsLostOnTheEvents(t *testing.T) {
	r := setupRecovery(t)
	insertCDR(t, onCall("1.1", ringMario("09:00:00"))...)
	unlock := lockCEL(t)
	logged := captureLogs(t)
	check := notifications.NewCallCheck()
	done := make(chan struct{})
	go func() {
		defer close(done)
		check(ctx)
	}()

	require.Eventually(t, func() bool {
		var id int64
		if db.GetCDRDB().QueryRow(`SELECT id FROM information_schema.processlist
			WHERE state LIKE '%metadata lock%' AND info LIKE '%FROM cel %'`).Scan(&id) != nil {
			return false
		}
		_, err := db.GetCDRDB().Exec(fmt.Sprintf("KILL CONNECTION %d", id))
		return err == nil
	}, 4*time.Second, 20*time.Millisecond)
	<-done
	assert.Empty(t, r.all())
	assert.Contains(t, logged.String(), "database lost")

	unlock()
	check(ctx)
	assert.Equal(t, []string{"mario created missed_call"}, r.actions())
}
