/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/notifications"
	"github.com/nethesis/nethcti-middleware/store"
)

const caller = "0721000000"

type recorder struct {
	mu     sync.Mutex
	events []notifications.Event
}

func (r *recorder) all() []notifications.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]notifications.Event{}, r.events...)
}

func (r *recorder) actions() []string {
	actions := []string{}
	for _, ev := range r.all() {
		actions = append(actions, fmt.Sprintf("%s %s %s", ev.Username, ev.Action, ev.Notification.Type))
	}
	return actions
}

func loadUsers(t *testing.T, content string) {
	t.Helper()
	loadProfiles(t, `{"1": {"id": "1", "name": "Base", "macro_permissions": {}}}`, content)
}

func loadProfiles(t *testing.T, profilesContent, usersContent string) {
	t.Helper()
	dir := t.TempDir()
	profiles := filepath.Join(dir, "profiles.json")
	users := filepath.Join(dir, "users.json")
	require.NoError(t, os.WriteFile(profiles, []byte(profilesContent), 0o644))
	require.NoError(t, os.WriteFile(users, []byte(usersContent), 0o644))
	require.NoError(t, store.InitProfiles(profiles, users))
}

func setup(t *testing.T) *recorder {
	t.Helper()
	reset(t)
	loadUsers(t, `{
		"anna":  {"name": "Anna Bianchi", "profile_id": "1", "endpoints": {"mainextension": {"200": {}}}},
		"mario": {"name": "Mario Rossi", "profile_id": "1", "endpoints": {"mainextension": {"202": {}}, "voicemail": {"202": {}, "300": {}}}},
		"sara":  {"name": "Sara Neri", "profile_id": "1", "endpoints": {"mainextension": {"205": {}}, "voicemail": {"205": {}}}}
	}`)

	notifications.SetClock(t, cdrTime("10:01:00"))
	r := &recorder{}
	notifications.SetPublisher(func(ev notifications.Event) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.events = append(r.events, ev)
	})
	t.Cleanup(func() { notifications.SetPublisher(nil) })
	return r
}

func insertCDR(t *testing.T, rows ...cdr) {
	t.Helper()
	for _, row := range rows {
		_, err := db.GetCDRDB().Exec(`INSERT INTO cdr (calldate, duration, billsec, uniqueid, linkedid, cnum, cnam, src, dst,
			dcontext, channel, dstchannel, disposition, lastapp) VALUES (FROM_UNIXTIME(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			row.CallDate.Unix(), row.Duration, row.BillSec, row.UniqueID, row.LinkedID, row.CNum, row.CNam, row.Src, row.Dst,
			row.DContext, row.Channel, row.DstChannel, row.Disposition, row.LastApp)
		require.NoError(t, err)
	}
}

func onCall(id string, rows ...cdr) []cdr {
	changed := []cdr{}
	for _, row := range rows {
		row.UniqueID, row.LinkedID = id, id
		changed = append(changed, row)
	}
	return changed
}

func ringMario(clock string) cdr {
	return leg(clock, 20, 0, "NO ANSWER", caller, "202", "PJSIP/202-00000002")
}

func voicemailRow(clock string, seconds int) cdr {
	row := leg(clock, seconds, seconds, "ANSWERED", caller, "vmu202", "")
	row.LastApp = "VoiceMail"
	return row
}

func message(id int64, clock string) notifications.VoicemailMessage {
	return notifications.VoicemailMessage{
		Mailbox: "202", ID: id, CallerID: `"Luca Verdi" <` + caller + `>`, Duration: 12, OrigTime: cdrTime(clock).Unix(),
	}
}

func reconcile(t *testing.T, linkedID string) {
	t.Helper()
	require.NoError(t, notifications.ReconcileCall(ctx, linkedID, false))
}

func leave(t *testing.T, m notifications.VoicemailMessage) {
	t.Helper()
	require.NoError(t, notifications.HandleVoicemailNew(ctx, m))
}

func keys(t *testing.T, username string) []string {
	t.Helper()
	found := []string{}
	for _, n := range list(t, username).Notifications {
		key := n.Data.LinkedID
		if n.Type == notifications.TypeVoicemail {
			key = fmt.Sprint(n.Data.VoicemailID)
		}
		found = append(found, string(n.Type)+" "+key)
	}
	return found
}

func setPreferences(t *testing.T, username string, change func(*notifications.Preferences)) {
	t.Helper()
	preferences := notifications.DefaultPreferences()
	change(&preferences)
	require.NoError(t, notifications.SavePreferences(ctx, username, preferences))
}

func TestReconcileWaitsForTheCallToEnd(t *testing.T) {
	r := setup(t)
	insertCDR(t, queueRing("10:00:00", 15, 0, "NO ANSWER", "202", "0001", "1.2"))
	reconcile(t, "1.1")
	assert.Empty(t, r.all())
	assert.Empty(t, keys(t, "mario"))

	insertCDR(t, queueRow("10:00:00", "402", "202", "0001", "NO ANSWER"))
	reconcile(t, "1.1")
	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, notifications.Data{
		Number: "200", Name: "Caller 200", LinkedID: "1.1", UniqueID: "1.2", Origin: "queue", OriginNumber: "402",
	}, page.Notifications[0].Data)
	assert.Equal(t, cdrTime("10:00:00"), page.Notifications[0].CreatedAt)
	assert.Equal(t, []notifications.Event{{
		Username: "mario", Action: notifications.ActionCreated, Notification: &page.Notifications[0], UnreadCount: 1, Alert: true,
	}}, r.all())
}

func TestReconcileWaitsForTheQueueAfterATransfer(t *testing.T) {
	transferred := leg("09:58:00", 60, 50, "ANSWERED", "200", "201", "PJSIP/201-00000001")
	ring := queueRing("10:00:00", 15, 0, "NO ANSWER", "202", "0001", "1.3")
	twin := uid(queueRow("10:00:00", "402", "202", "0001", "NO ANSWER"), "1.2")

	for name, tc := range map[string]struct {
		rest []cdr
		want []string
	}{
		"a colleague answers": {[]cdr{
			twin,
			queueRing("10:00:20", 15, 10, "ANSWERED", "205", "0002", "1.4"),
			uid(queueRow("10:00:20", "402", "205", "0002", "ANSWERED"), "1.2"),
		}, []string{}},
		"nobody answers": {[]cdr{twin}, []string{"mario created missed_call"}},
	} {
		t.Run(name, func(t *testing.T) {
			r := setup(t)
			insertCDR(t, transferred, ring)
			reconcile(t, "1.1")
			assert.Empty(t, r.all())

			insertCDR(t, tc.rest...)
			reconcile(t, "1.1")
			assert.Equal(t, tc.want, r.actions())
		})
	}
}

func TestReconcileUnknownCallDoesNothing(t *testing.T) {
	r := setup(t)
	reconcile(t, "9.9")
	assert.Empty(t, r.all())
}

func TestReconcileWithdrawsWhenAColleagueAnswersLater(t *testing.T) {
	r := setup(t)
	insertCDR(t,
		inGroup(leg("10:00:00", 20, 0, "NO ANSWER", caller, "600", "PJSIP/202-00000002")),
		inGroup(leg("10:00:00", 20, 0, "NO ANSWER", caller, "600", "PJSIP/205-00000003")))
	reconcile(t, "1.1")
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "sara"))

	insertCDR(t, leg("10:00:20", 30, 25, "ANSWERED", caller, "200", "PJSIP/200-00000004"))
	reconcile(t, "1.1")
	reconcile(t, "1.1")
	assert.Empty(t, keys(t, "mario"))
	assert.Empty(t, keys(t, "sara"))
	assert.Equal(t, []string{
		"mario created missed_call", "sara created missed_call", "mario removed missed_call", "sara removed missed_call",
	}, r.actions())
	removed := r.all()[2]
	assert.Equal(t, 0, removed.UnreadCount)
	assert.False(t, removed.Alert)
	assert.Equal(t, "1.1", removed.Notification.Data.LinkedID)
}

func TestReconcileKeepsTheCallOfAUserWhoLostTheExtension(t *testing.T) {
	const sara = `"sara": {"name": "Sara Neri", "profile_id": "1", "endpoints": {"mainextension": {"205": {}%s}}}`
	for name, users := range map[string]string{
		"extension removed": `{"mario": {"name": "Mario Rossi", "profile_id": "1", "endpoints": {"mainextension": {"210": {}}}}}`,
		"user gone":         "{" + fmt.Sprintf(sara, "") + "}",
		"extension moved":   "{" + fmt.Sprintf(sara, `, "202": {}`) + "}",
	} {
		t.Run(name, func(t *testing.T) {
			r := setup(t)
			insertCDR(t, ringMario("10:00:00"))
			reconcile(t, "1.1")
			loadUsers(t, users)
			reconcile(t, "1.1")
			assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
			assert.NotContains(t, r.actions(), "mario removed missed_call")
		})
	}
}

func TestReconcileWithdrawsADeclinedCall(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	insertCDR(t, with(ringMario("10:00:00"), func(r *cdr) { r.Disposition = "BUSY" }))
	reconcile(t, "1.1")
	assert.Equal(t, []string{"mario created missed_call", "mario removed missed_call"}, r.actions())
}

func TestReconcileTwicePublishesOnce(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	reconcile(t, "1.1")
	assert.Equal(t, []string{"mario created missed_call"}, r.actions())

	require.NoError(t, notifications.Dismiss(ctx, "mario", list(t, "mario").Notifications[0].ID))
	reconcile(t, "1.1")
	assert.Empty(t, keys(t, "mario"))
	assert.Len(t, r.all(), 1)
}

func TestReconcileRespectsPreferences(t *testing.T) {
	disabled := func(p *notifications.Preferences) {
		p.Types[notifications.TypeMissedCall] = notifications.TypePreference{Alert: true}
	}
	noQueues := func(p *notifications.Preferences) { p.MissedCallQueues = false }
	noGroups := func(p *notifications.Preferences) { p.MissedCallGroups = false }
	direct := []cdr{ringMario("10:00:00")}
	group := []cdr{inGroup(ringMario("10:00:00"))}
	queue := []cdr{
		queueRing("10:00:00", 15, 0, "NO ANSWER", "202", "0001", "1.2"),
		queueRow("10:00:00", "402", "202", "0001", "NO ANSWER"),
	}
	for name, tc := range map[string]struct {
		change func(*notifications.Preferences)
		rows   []cdr
		want   int
	}{
		"missed calls off":        {disabled, direct, 0},
		"queues off":              {noQueues, queue, 0},
		"queues off keeps groups": {noQueues, group, 1},
		"groups off":              {noGroups, group, 0},
		"groups off keeps queues": {noGroups, queue, 1},
		"both off keeps direct": {func(p *notifications.Preferences) {
			noQueues(p)
			noGroups(p)
		}, direct, 1},
	} {
		t.Run(name, func(t *testing.T) {
			r := setup(t)
			setPreferences(t, "mario", tc.change)
			insertCDR(t, tc.rows...)
			reconcile(t, "1.1")
			assert.Len(t, keys(t, "mario"), tc.want)
			assert.Len(t, r.all(), tc.want)
		})
	}
}

func TestAlertFollowsThePreference(t *testing.T) {
	r := setup(t)
	setPreferences(t, "mario", func(p *notifications.Preferences) {
		p.Types[notifications.TypeMissedCall] = notifications.TypePreference{Enabled: true}
		p.Types[notifications.TypeVoicemail] = notifications.TypePreference{Enabled: true}
	})
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	leave(t, message(7, "10:00:50"))
	require.Len(t, r.all(), 2)
	assert.False(t, r.all()[0].Alert)
	assert.False(t, r.all()[1].Alert)
}

func TestRecoveredCallDoesNotAlert(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	require.NoError(t, notifications.ReconcileCall(ctx, "1.1", true))
	require.Len(t, r.all(), 1)
	assert.Equal(t, notifications.ActionCreated, r.all()[0].Action)
	assert.False(t, r.all()[0].Alert)
}

func TestMissedCallNameIsNotTheNumber(t *testing.T) {
	for name, cnam := range map[string]string{"empty": "", "same as the number": caller} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			insertCDR(t, with(ringMario("10:00:00"), func(r *cdr) { r.CNam = cnam }))
			reconcile(t, "1.1")
			page := list(t, "mario")
			require.Len(t, page.Notifications, 1)
			assert.Equal(t, caller, page.Notifications[0].Data.Number)
			assert.Empty(t, page.Notifications[0].Data.Name)
		})
	}
}

func TestCallDateIsReadInTheServerTimeZone(t *testing.T) {
	setup(t)
	c := configuration.Config
	conn, err := sql.Open("mysql", fmt.Sprintf("%s:%s@tcp(%s:%s)/%s?parseTime=true&time_zone=%%27%%2B05%%3A00%%27",
		c.MiddlewareMariaDBUser, c.MiddlewareMariaDBPassword, c.MiddlewareMariaDBHost, c.MiddlewareMariaDBPort, testDatabase))
	require.NoError(t, err)
	previous := db.CDRDB
	db.CDRDB = conn
	t.Cleanup(func() {
		db.CDRDB = previous
		conn.Close()
	})

	insertCDR(t, ringMario("10:00:00"))
	var stored string
	require.NoError(t, conn.QueryRow("SELECT CAST(calldate AS CHAR) FROM cdr").Scan(&stored))
	require.Equal(t, "2026-12-24 15:00:00", stored)

	reconcile(t, "1.1")
	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, cdrTime("10:00:00"), page.Notifications[0].CreatedAt)
}

func TestVoicemailReplacesMissedCallInAnyOrder(t *testing.T) {
	rows := []cdr{ringMario("10:00:00"), voicemailRow("10:00:20", 30)}

	t.Run("call first", func(t *testing.T) {
		r := setup(t)
		insertCDR(t, rows...)
		reconcile(t, "1.1")
		leave(t, message(7, "10:00:25"))
		reconcile(t, "1.1")
		assert.Equal(t, []string{"voicemail 7"}, keys(t, "mario"))
		assert.Equal(t, []string{"mario created missed_call", "mario created voicemail", "mario removed missed_call"}, r.actions())
		assert.Equal(t, 1, r.all()[2].UnreadCount)
	})

	t.Run("voicemail first", func(t *testing.T) {
		r := setup(t)
		leave(t, message(7, "10:00:25"))
		insertCDR(t, rows...)
		reconcile(t, "1.1")
		assert.Equal(t, []string{"voicemail 7"}, keys(t, "mario"))
		assert.Equal(t, []string{"mario created voicemail"}, r.actions())

		page := list(t, "mario")
		assert.Equal(t, cdrTime("10:00:25"), page.Notifications[0].CreatedAt)
		assert.Equal(t, notifications.Data{
			Number: caller, Name: "Luca Verdi", Mailbox: "202", VoicemailID: 7, Duration: 12,
		}, page.Notifications[0].Data)
		assert.True(t, r.all()[0].Alert)
	})

	t.Run("voicemail first and already handled", func(t *testing.T) {
		for name, handle := range map[string]func(int64) error{
			"read": func(id int64) error {
				_, err := notifications.SetRead(ctx, "mario", id, true)
				return err
			},
			"dismissed": func(id int64) error { return notifications.Dismiss(ctx, "mario", id) },
		} {
			t.Run(name, func(t *testing.T) {
				r := setup(t)
				leave(t, message(7, "10:00:25"))
				require.NoError(t, handle(list(t, "mario").Notifications[0].ID))
				insertCDR(t, rows...)
				reconcile(t, "1.1")
				assert.Equal(t, []string{"mario created voicemail"}, r.actions())
			})
		}
	})
}

func assertInBothOrders(t *testing.T, clock string, m notifications.VoicemailMessage, want []string, rows ...cdr) {
	t.Helper()
	for name, run := range map[string]func(t *testing.T){
		"call first":      func(t *testing.T) { reconcile(t, "1.1"); leave(t, m) },
		"voicemail first": func(t *testing.T) { leave(t, m); reconcile(t, "1.1") },
	} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			notifications.SetClock(t, cdrTime(clock))
			insertCDR(t, rows...)
			run(t)
			assert.Equal(t, want, keys(t, "mario"))
		})
	}
}

func TestLongestVoicemailReplacesTheMissedCall(t *testing.T) {
	m := message(7, "10:00:28")
	m.Duration = 300
	assertInBothOrders(t, "10:05:29", m, []string{"voicemail 7"}, ringMario("10:00:00"), voicemailRow("10:00:20", 308))
}

func TestVoicemailWithoutBracketsMatchesTheCallNumber(t *testing.T) {
	for callerID, tc := range map[string]struct {
		cnum string
		want []string
	}{
		"anonymous": {"anonymous", []string{"voicemail 7"}},
		"Unknown":   {"", []string{"voicemail 7"}},
		"private":   {caller, []string{"voicemail 7", "missed_call 1.1"}},
	} {
		t.Run(callerID, func(t *testing.T) {
			m := message(7, "10:00:25")
			m.CallerID = callerID
			rows := []cdr{ringMario("10:00:00"), voicemailRow("10:00:20", 30)}
			for i := range rows {
				rows[i].CNum, rows[i].Src, rows[i].CNam = tc.cnum, tc.cnum, ""
			}
			assertInBothOrders(t, "10:01:00", m, tc.want, rows...)
		})
	}
}

func TestVoicemailUpToTenSecondsAfterTheCallMatches(t *testing.T) {
	rows := []cdr{ringMario("10:00:00"), voicemailRow("10:00:20", 5)}
	for clock, want := range map[string][]string{
		"10:00:35": {"voicemail 7"},
		"10:00:36": {"voicemail 7", "missed_call 1.1"},
	} {
		t.Run(clock, func(t *testing.T) {
			assertInBothOrders(t, "10:01:00", message(7, clock), want, rows...)
		})
	}
}

func TestVoicemailNeedsAVoiceMailRowToHideTheCall(t *testing.T) {
	setup(t)
	leave(t, message(7, "10:00:10"))
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	assert.Equal(t, []string{"voicemail 7", "missed_call 1.1"}, keys(t, "mario"))
}

func TestSecondCallWithMessageKeepsTheFirstMissedCall(t *testing.T) {
	first := onCall("1.1", ringMario("10:00:00"), voicemailRow("10:00:20", 5))
	second := onCall("2.1", ringMario("10:02:00"), voicemailRow("10:02:20", 30))
	left := message(7, "10:02:25")
	want := []string{"voicemail 7", "missed_call 1.1"}

	t.Run("message after both calls", func(t *testing.T) {
		setup(t)
		notifications.SetClock(t, cdrTime("10:03:00"))
		insertCDR(t, append(first, second...)...)
		reconcile(t, "1.1")
		reconcile(t, "2.1")
		leave(t, left)
		assert.Equal(t, want, keys(t, "mario"))
	})

	t.Run("message before the second call is evaluated", func(t *testing.T) {
		setup(t)
		notifications.SetClock(t, cdrTime("10:03:00"))
		insertCDR(t, first...)
		reconcile(t, "1.1")
		leave(t, left)
		insertCDR(t, second...)
		reconcile(t, "2.1")
		assert.Equal(t, want, keys(t, "mario"))
	})

	t.Run("message reported twice and calls checked again", func(t *testing.T) {
		r := setup(t)
		notifications.SetClock(t, cdrTime("10:03:00"))
		insertCDR(t, append(first, second...)...)
		for range 2 {
			reconcile(t, "1.1")
			reconcile(t, "2.1")
			leave(t, left)
		}
		assert.Equal(t, want, keys(t, "mario"))
		assert.Len(t, r.all(), 4)
	})

	t.Run("first call recovered after the message", func(t *testing.T) {
		setup(t)
		notifications.SetClock(t, cdrTime("10:03:00"))
		leave(t, left)
		insertCDR(t, append(first, second...)...)
		require.NoError(t, notifications.ReconcileCall(ctx, "1.1", true))
		require.NoError(t, notifications.ReconcileCall(ctx, "2.1", true))
		assert.Equal(t, want, keys(t, "mario"))
	})
}

func TestVoicemailKeepsMissedCallForOtherGroupMembers(t *testing.T) {
	rows := []cdr{
		inGroup(leg("10:00:00", 20, 0, "NO ANSWER", caller, "600", "PJSIP/202-00000002")),
		inGroup(leg("10:00:00", 20, 0, "NO ANSWER", caller, "600", "PJSIP/205-00000003")),
		voicemailRow("10:00:20", 30),
	}
	left := message(7, "10:00:25")
	left.Mailbox = "300"

	for name, run := range map[string]func(t *testing.T){
		"call first":      func(t *testing.T) { reconcile(t, "1.1"); leave(t, left) },
		"voicemail first": func(t *testing.T) { leave(t, left); reconcile(t, "1.1") },
	} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			insertCDR(t, rows...)
			run(t)
			assert.Equal(t, []string{"voicemail 7"}, keys(t, "mario"))
			assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "sara"))
		})
	}
}

func TestVoicemailDisabledKeepsMissedCall(t *testing.T) {
	for name, run := range map[string]func(t *testing.T){
		"call first":      func(t *testing.T) { reconcile(t, "1.1"); leave(t, message(7, "10:00:25")) },
		"voicemail first": func(t *testing.T) { leave(t, message(7, "10:00:25")); reconcile(t, "1.1") },
	} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			setPreferences(t, "mario", func(p *notifications.Preferences) {
				p.Types[notifications.TypeVoicemail] = notifications.TypePreference{Alert: true}
			})
			insertCDR(t, ringMario("10:00:00"), voicemailRow("10:00:20", 30))
			run(t)
			assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
		})
	}
}

func TestVoicemailFromAnotherCallerKeepsMissedCall(t *testing.T) {
	other := message(7, "10:00:25")
	other.CallerID = `"Anna Bianchi" <0721999999>`

	for name, run := range map[string]func(t *testing.T){
		"call first":      func(t *testing.T) { reconcile(t, "1.1"); leave(t, other) },
		"voicemail first": func(t *testing.T) { leave(t, other); reconcile(t, "1.1") },
	} {
		t.Run(name, func(t *testing.T) {
			setup(t)
			insertCDR(t, ringMario("10:00:00"), voicemailRow("10:00:20", 30))
			run(t)
			assert.Equal(t, []string{"voicemail 7", "missed_call 1.1"}, keys(t, "mario"))
		})
	}
}

func TestOldVoicemailIsIgnored(t *testing.T) {
	for name, tc := range map[string]struct {
		clock string
		want  int
	}{
		"ten minutes ago":        {"09:51:00", 0},
		"just over five minutes": {"09:55:59", 0},
		"five minutes ago":       {"09:56:00", 1},
		"far in the future":      {"10:30:00", 0},
	} {
		t.Run(name, func(t *testing.T) {
			r := setup(t)
			m := message(7, tc.clock)
			m.Duration = 0
			leave(t, m)
			assert.Len(t, keys(t, "mario"), tc.want)
			assert.Len(t, r.all(), tc.want)
		})
	}
}

func TestVoicemailCallerID(t *testing.T) {
	for callerID, want := range map[string][2]string{
		`"Luca Verdi" <0721000000>`: {"Luca Verdi", "0721000000"},
		`Luca Verdi <0721000000>`:   {"Luca Verdi", "0721000000"},
		`"0721000000" <0721000000>`: {"", "0721000000"},
		`<+390721000000>`:           {"", "+390721000000"},
		`0721000000`:                {"", "0721000000"},
		`"Rossi <Srl>" <200>`:       {"Rossi <Srl>", "200"},
		`Unknown`:                   {"Unknown", ""},
		``:                          {"", ""},
	} {
		t.Run(callerID, func(t *testing.T) {
			setup(t)
			m := message(7, "10:00:25")
			m.CallerID = callerID
			leave(t, m)
			page := list(t, "mario")
			require.Len(t, page.Notifications, 1)
			assert.Equal(t, want, [2]string{page.Notifications[0].Data.Name, page.Notifications[0].Data.Number})
		})
	}
}

func TestVoicemailUpdateWithNoNewMessagesMarksRead(t *testing.T) {
	r := setup(t)
	leave(t, message(7, "10:00:25"))
	leave(t, message(8, "10:00:45"))
	other := message(9, "10:00:50")
	other.Mailbox = "300"
	leave(t, other)

	require.NoError(t, notifications.HandleVoicemailUpdate(ctx, "202", 1))
	assert.Equal(t, 3, list(t, "mario").UnreadCount)
	assert.Len(t, r.all(), 3)

	require.NoError(t, notifications.HandleVoicemailUpdate(ctx, "202", 0))
	require.NoError(t, notifications.HandleVoicemailUpdate(ctx, "202", 0))
	assert.Equal(t, 1, list(t, "mario").UnreadCount)
	events := r.all()
	require.Len(t, events, 5)
	for _, ev := range events[3:] {
		assert.Equal(t, notifications.ActionUpdated, ev.Action)
		assert.True(t, ev.Notification.Read)
		assert.Equal(t, 1, ev.UnreadCount)
		assert.False(t, ev.Alert)
	}
}

func TestPublishWithoutPublisherDoesNothing(t *testing.T) {
	setup(t)
	notifications.SetPublisher(nil)
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))
}

func TestPublishPreferencesUpdated(t *testing.T) {
	r := setup(t)
	insertCDR(t, ringMario("10:00:00"))
	reconcile(t, "1.1")
	require.Len(t, r.all(), 1)

	notifications.Publish(ctx, "mario", notifications.ActionPreferencesUpdated, nil, false)
	expected := notifications.Event{Username: "mario", Action: notifications.ActionPreferencesUpdated, UnreadCount: 1}
	require.Len(t, r.all(), 2)
	assert.Equal(t, expected, r.all()[1])

	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	notifications.Publish(cancelled, "mario", notifications.ActionPreferencesUpdated, nil, false)
	assert.Len(t, r.all(), 2)
}

func holdPublisher(t *testing.T) (<-chan struct{}, func()) {
	t.Helper()
	publishing, release := make(chan struct{}, 10), make(chan struct{})
	notifications.SetPublisher(func(notifications.Event) {
		publishing <- struct{}{}
		<-release
	})
	free := sync.OnceFunc(func() { close(release) })
	t.Cleanup(free)
	return publishing, free
}

func TestEventsAreProcessedOneAtATime(t *testing.T) {
	setup(t)
	insertCDR(t, ringMario("10:00:00"), voicemailRow("10:00:20", 30))
	publishing, release := holdPublisher(t)

	var wg sync.WaitGroup
	wg.Go(func() { assert.NoError(t, notifications.ReconcileCall(ctx, "1.1", false)) })
	<-publishing
	impatient, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	assert.ErrorIs(t, notifications.HandleVoicemailNew(impatient, message(7, "10:00:25")), context.DeadlineExceeded)
	assert.Equal(t, []string{"missed_call 1.1"}, keys(t, "mario"))

	release()
	wg.Wait()
	leave(t, message(7, "10:00:25"))
	assert.Equal(t, []string{"voicemail 7"}, keys(t, "mario"))
}

func TestCallLookupDoesNotWaitForTheEvaluation(t *testing.T) {
	setup(t)
	notifications.HoldQueues(t)
	insertCDR(t, ringMario("10:00:00"))
	publishing, release := holdPublisher(t)

	var wg sync.WaitGroup
	wg.Go(func() { assert.NoError(t, notifications.ReconcileCall(ctx, "1.1", false)) })
	<-publishing
	notifications.EnqueueCDR("1.1")
	looked := make(chan int, 1)
	go func() { looked <- notifications.RunPendingEvents() }()
	select {
	case <-looked:
		assert.Equal(t, 1, notifications.PendingCalls())
	case <-time.After(20 * time.Second):
		t.Error("lookup blocked by the evaluation in progress")
		release()
		<-looked
	}
	release()
	wg.Wait()
}

func TestDebounceRunsOncePerBurst(t *testing.T) {
	r := setup(t)
	notifications.HoldQueues(t)
	for i := range 20 {
		uniqueID, localID := fmt.Sprintf("1.%d", i+2), fmt.Sprintf("%04d", i)
		insertCDR(t, queueRing("10:00:00", 15, 0, "NO ANSWER", "202", localID, uniqueID),
			queueRow("10:00:00", "402", "202", localID, "NO ANSWER"))
		notifications.EnqueueCDR(uniqueID)
		notifications.EnqueueCDR("1.1")
	}
	assert.Empty(t, r.all())
	assert.Equal(t, 21, notifications.RunPendingEvents())
	assert.Equal(t, 1, notifications.RunPendingCalls())
	assert.Equal(t, []string{"mario created missed_call"}, r.actions())
}

func TestEnqueuedRowMayArriveAfterTheEvent(t *testing.T) {
	r := setup(t)
	notifications.HoldQueues(t)
	notifications.EnqueueCDR("1.1")
	insertCDR(t, ringMario("10:00:00"))
	assert.Equal(t, 1, notifications.RunPendingEvents())
	assert.Equal(t, 1, notifications.RunPendingCalls())
	assert.Equal(t, []string{"mario created missed_call"}, r.actions())
	assert.True(t, r.all()[0].Alert)
}

func TestEnqueuedUnknownCallIsDropped(t *testing.T) {
	r := setup(t)
	notifications.HoldQueues(t)
	notifications.EnqueueCDR("9.9")
	assert.Equal(t, 1, notifications.RunPendingEvents())
	assert.Zero(t, notifications.PendingCalls())
	assert.Empty(t, r.all())
}

func TestReconcileInternalRingGroupFollowsTheGroupPreference(t *testing.T) {
	r := setup(t)
	useRingGroups(t, "601")
	setPreferences(t, "sara", func(p *notifications.Preferences) { p.MissedCallGroups = false })
	insertCDR(t, internalGroupRing("601")...)
	reconcile(t, "1.1")

	assert.Equal(t, []string{"mario created missed_call"}, r.actions())
	page := list(t, "mario")
	require.Len(t, page.Notifications, 1)
	assert.Equal(t, "group", page.Notifications[0].Data.Origin)
	assert.Equal(t, "601", page.Notifications[0].Data.OriginNumber)
	assert.Empty(t, list(t, "sara").Notifications)
}
