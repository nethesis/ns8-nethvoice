/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"fmt"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/notifications"
)

func cdrTime(clock string) time.Time {
	parsed, err := time.Parse(time.DateTime, "2026-12-24 "+clock)
	if err != nil {
		panic(err)
	}
	return parsed
}

func cdrOwner(ext string) (string, bool) {
	username, ok := map[string]string{
		"200": "anna", "201": "luca", "202": "mario", "93202": "mario", "205": "sara",
	}[ext]
	return username, ok
}

type cdr = notifications.CDRRow

func leg(clock string, duration, billSec int, disposition, src, dst, dstChannel string) cdr {
	return cdr{
		CallDate: cdrTime(clock), Duration: duration, BillSec: billSec, Disposition: disposition,
		UniqueID: "1.1", LinkedID: "1.1", CNum: src, CNam: "Caller " + src, Src: src, Dst: dst,
		DContext: "from-internal", Channel: "PJSIP/" + src + "-00000001", DstChannel: dstChannel, LastApp: "Dial",
	}
}

func with(row cdr, change func(*cdr)) cdr {
	change(&row)
	return row
}

func uid(row cdr, uniqueID string) cdr {
	return with(row, func(r *cdr) { r.UniqueID = uniqueID })
}

func onChannel(row cdr, channel string) cdr {
	return with(row, func(r *cdr) { r.Channel = channel })
}

func inGroup(row cdr) cdr {
	return with(row, func(r *cdr) { r.DContext = "ext-group" })
}

func queueRow(clock, queue, member, localID, disposition string) cdr {
	billSec := 15
	if disposition == "ANSWERED" {
		billSec = 10
	}
	row := leg(clock, 15, billSec, disposition, "200", queue, "Local/"+member+"@from-queue-"+localID+";1")
	row.LastApp = "Queue"
	row.DContext = "ext-queues"
	return row
}

func queueRing(clock string, duration, billSec int, disposition, member, localID, uniqueID string) cdr {
	row := leg(clock, duration, billSec, disposition, "200", member, "PJSIP/"+member+"-00000009")
	row.Channel = "Local/" + member + "@from-queue-" + localID + ";2"
	row.UniqueID = uniqueID
	return row
}

func missed(username, origin, originNumber, uniqueID, clock string) notifications.MissedCall {
	return notifications.MissedCall{
		Username: username, Number: "200", Name: "Caller 200", Origin: origin,
		OriginNumber: originNumber, UniqueID: uniqueID, RangAt: cdrTime(clock),
	}
}

func TestEvaluateMissed(t *testing.T) {
	cases := []struct {
		name string
		rows []cdr
		want []notifications.MissedCall
	}{
		{
			name: "direct",
			rows: []cdr{leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a")},
			want: []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:00")},
		},
		{
			name: "busy or declined",
			rows: []cdr{leg("10:00:00", 2, 0, "BUSY", "200", "202", "PJSIP/202-0000001a")},
		},
		{
			name: "group answered by a colleague",
			rows: []cdr{
				inGroup(leg("10:01:49", 9, 9, "NO ANSWER", "200", "600", "PJSIP/93202-0000001a")),
				inGroup(leg("10:01:50", 9, 9, "ANSWERED", "200", "600", "PJSIP/205-0000001b")),
			},
		},
		{
			name: "group answered by a leg with an earlier calldate",
			rows: []cdr{
				inGroup(leg("10:07:30", 11, 11, "ANSWERED", "200", "600", "PJSIP/205-0000001a")),
				inGroup(leg("10:07:31", 1, 1, "NO ANSWER", "200", "600", "PJSIP/202-0000001b")),
			},
		},
		{
			name: "group unanswered",
			rows: []cdr{
				inGroup(leg("10:00:00", 20, 20, "NO ANSWER", "200", "600", "PJSIP/205-0000001b")),
				inGroup(leg("10:00:00", 20, 20, "NO ANSWER", "200", "600", "PJSIP/202-0000001a")),
			},
			want: []notifications.MissedCall{
				missed("mario", "group", "600", "1.1", "10:00:00"),
				missed("sara", "group", "600", "1.1", "10:00:00"),
			},
		},
		{
			name: "queue answered by a colleague",
			rows: []cdr{
				queueRow("10:00:00", "402", "202", "0001", "ANSWERED"),
				queueRing("10:00:00", 15, 10, "ANSWERED", "202", "0001", "1.2"),
				queueRing("10:00:00", 5, 0, "NO ANSWER", "205", "0002", "1.3"),
			},
		},
		{
			name: "queue unanswered after three attempts",
			rows: []cdr{
				queueRow("10:00:00", "402", "205", "0001", "NO ANSWER"),
				queueRing("10:00:00", 15, 0, "NO ANSWER", "205", "0001", "1.2"),
				queueRing("10:00:40", 15, 0, "NO ANSWER", "205", "0003", "1.4"),
				queueRing("10:00:20", 15, 0, "NO ANSWER", "205", "0002", "1.3"),
			},
			want: []notifications.MissedCall{missed("sara", "queue", "402", "1.4", "10:00:40")},
		},
		{
			name: "queue with an unreachable phone",
			rows: []cdr{queueRow("10:00:00", "402", "205", "0001", "NO ANSWER")},
		},
		{
			name: "queue overflow keeps the queue that rang the member",
			rows: []cdr{
				queueRow("10:00:00", "402", "205", "0001", "NO ANSWER"),
				queueRow("10:00:30", "403", "202", "0002", "NO ANSWER"),
				queueRing("10:00:00", 15, 0, "NO ANSWER", "205", "0001", "1.2"),
				queueRing("10:00:30", 15, 0, "NO ANSWER", "202", "0002", "1.3"),
			},
			want: []notifications.MissedCall{
				missed("mario", "queue", "403", "1.3", "10:00:30"),
				missed("sara", "queue", "402", "1.2", "10:00:00"),
			},
		},
		{
			name: "queue without a matching local pair uses the last queue before the ring",
			rows: []cdr{
				queueRow("10:00:00", "402", "201", "0001", "NO ANSWER"),
				queueRow("10:00:30", "403", "201", "0002", "NO ANSWER"),
				queueRow("10:01:30", "404", "201", "0003", "NO ANSWER"),
				queueRing("10:00:40", 15, 0, "NO ANSWER", "205", "0009", "1.2"),
			},
			want: []notifications.MissedCall{missed("sara", "queue", "403", "1.2", "10:00:40")},
		},
		{
			name: "blind transfer",
			rows: []cdr{
				leg("10:20:34", 8, 3, "ANSWERED", "200", "202", "PJSIP/202-0000001a"),
				with(leg("10:20:42", 6, 6, "ANSWERED", "200", "71", ""), func(r *cdr) { r.LastApp = "Park" }),
				uid(with(leg("10:20:48", 20, 0, "NO ANSWER", "200", "205", "PJSIP/205-0000001c"), func(r *cdr) {
					r.Channel = "PJSIP/202-0000001a"
				}), "1.3"),
			},
			want: []notifications.MissedCall{missed("sara", "direct", "", "1.3", "10:20:48")},
		},
		{
			name: "consultation with the caller on hold",
			rows: []cdr{
				leg("10:00:00", 60, 55, "ANSWERED", "200", "202", "PJSIP/202-0000001a"),
				uid(leg("10:00:20", 15, 0, "NO ANSWER", "200", "205", "PJSIP/205-0000001b"), "1.5"),
			},
			want: []notifications.MissedCall{missed("sara", "direct", "", "1.5", "10:00:20")},
		},
		{
			name: "same uniqueid but another destination answered before",
			rows: []cdr{
				leg("10:00:00", 60, 55, "ANSWERED", "200", "202", "PJSIP/202-0000001a"),
				leg("10:00:20", 15, 0, "NO ANSWER", "200", "205", "PJSIP/205-0000001b"),
			},
			want: []notifications.MissedCall{missed("sara", "direct", "", "1.1", "10:00:20")},
		},
		{
			name: "same fork but not overlapping",
			rows: []cdr{
				inGroup(leg("10:00:00", 10, 10, "ANSWERED", "200", "600", "PJSIP/205-0000001a")),
				inGroup(leg("10:00:30", 5, 5, "NO ANSWER", "200", "600", "PJSIP/202-0000001b")),
			},
			want: []notifications.MissedCall{missed("mario", "group", "600", "1.1", "10:00:30")},
		},
		{
			name: "answered on another device",
			rows: []cdr{
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a"),
				leg("10:00:00", 20, 15, "ANSWERED", "200", "202", "PJSIP/93202-0000001b"),
			},
		},
		{
			name: "answered at the same instant the ring started",
			rows: []cdr{
				uid(leg("10:00:00", 30, 20, "ANSWERED", "200", "201", "PJSIP/201-0000001a"), "1.2"),
				leg("10:00:10", 5, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001b"),
			},
		},
		{
			name: "answered by an external number",
			rows: []cdr{
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a"),
				uid(leg("10:00:20", 30, 25, "ANSWERED", "200", "0000000000", "PJSIP/mytrunk-0000001b"), "1.2"),
			},
		},
		{
			name: "answered only by a local channel",
			rows: []cdr{
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a"),
				leg("10:00:05", 20, 15, "ANSWERED", "200", "202", "Local/202@from-internal-0001;1"),
			},
			want: []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:00")},
		},
		{
			name: "answered by voicemail",
			rows: []cdr{
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a"),
				with(leg("10:00:20", 12, 12, "ANSWERED", "200", "202", ""), func(r *cdr) { r.LastApp = "VoiceMail" }),
			},
			want: []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:00")},
		},
		{
			name: "a later unanswered ring survives an earlier answered one",
			rows: []cdr{
				leg("10:00:00", 5, 0, "NO ANSWER", "200", "205", "PJSIP/205-0000001a"),
				uid(leg("10:00:05", 30, 30, "ANSWERED", "200", "202", "PJSIP/202-0000001b"), "1.2"),
				uid(leg("10:01:00", 10, 0, "NO ANSWER", "200", "205", "PJSIP/205-0000001c"), "1.3"),
			},
			want: []notifications.MissedCall{missed("sara", "direct", "", "1.3", "10:01:00")},
		},
		{
			name: "calling oneself",
			rows: []cdr{leg("10:00:00", 20, 0, "NO ANSWER", "202", "93202", "PJSIP/93202-0000001a")},
		},
		{
			name: "calling oneself with only src",
			rows: []cdr{with(leg("10:00:00", 20, 0, "NO ANSWER", "93202", "202", "PJSIP/202-0000001a"), func(r *cdr) {
				r.CNum = ""
			})},
		},
		{
			name: "number taken from src",
			rows: []cdr{with(leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "SIP/202-0000001a"), func(r *cdr) {
				r.CNum = ""
			})},
			want: []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:00")},
		},
		{
			name: "anonymous number",
			rows: []cdr{with(leg("10:00:00", 20, 0, "NO ANSWER", "", "202", "PJSIP/202-0000001a"), func(r *cdr) {
				r.CNam = ""
			})},
			want: []notifications.MissedCall{{
				Username: "mario", Origin: "direct", UniqueID: "1.1", RangAt: cdrTime("10:00:00"),
			}},
		},
		{
			name: "trunk and unknown extensions",
			rows: []cdr{
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "0000000000", "PJSIP/mytrunk-0000001a"),
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "299", "PJSIP/299-0000001b"),
			},
		},
		{
			name: "call started from a mobile, ring at 10:00:00",
			rows: []cdr{
				uid(onChannel(leg("10:00:00", 40, 32, "ANSWERED", "3330000000", "3330000000", "PJSIP/mytrunk-00000001"),
					"Local/3330000000@from-internal-00000001;2"), "1.2"),
				onChannel(leg("10:00:00", 20, 0, "NO ANSWER", "3330000000", "202", "PJSIP/202-00000002"),
					"Local/3330000000@from-internal-00000001;1"),
			},
			want: []notifications.MissedCall{{
				Username: "mario", Number: "3330000000", Name: "Caller 3330000000", Origin: "direct",
				UniqueID: "1.1", RangAt: cdrTime("10:00:00"),
			}},
		},
		{
			name: "call started from a mobile, ring at 10:00:08",
			rows: []cdr{
				uid(onChannel(leg("10:00:00", 40, 32, "ANSWERED", "3330000000", "3330000000", "PJSIP/mytrunk-00000001"),
					"Local/3330000000@from-internal-00000001;2"), "1.2"),
				onChannel(leg("10:00:08", 20, 0, "NO ANSWER", "3330000000", "202", "PJSIP/202-00000002"),
					"Local/3330000000@from-internal-00000001;1"),
			},
			want: []notifications.MissedCall{{
				Username: "mario", Number: "3330000000", Name: "Caller 3330000000", Origin: "direct",
				UniqueID: "1.1", RangAt: cdrTime("10:00:08"),
			}},
		},
		{
			name: "declined while the other device keeps ringing",
			rows: []cdr{
				leg("10:00:00", 3, 0, "BUSY", "200", "202", "PJSIP/202-0000001a"),
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/93202-0000001b"),
			},
		},
		{
			name: "declined in a group does not cancel the other members",
			rows: []cdr{
				inGroup(leg("10:00:00", 3, 3, "BUSY", "200", "600", "PJSIP/202-0000001a")),
				inGroup(leg("10:00:00", 20, 20, "NO ANSWER", "200", "600", "PJSIP/93202-0000001b")),
				inGroup(leg("10:00:00", 20, 20, "NO ANSWER", "200", "600", "PJSIP/205-0000001c")),
			},
			want: []notifications.MissedCall{missed("sara", "group", "600", "1.1", "10:00:00")},
		},
		{
			name: "declined in one queue round and unanswered in the next",
			rows: []cdr{
				queueRow("10:00:00", "402", "202", "0001", "NO ANSWER"),
				queueRing("10:00:00", 3, 0, "BUSY", "202", "0001", "1.2"),
				queueRing("10:00:00", 15, 0, "NO ANSWER", "202", "0002", "1.3"),
			},
			want: []notifications.MissedCall{missed("mario", "queue", "402", "1.3", "10:00:00")},
		},
		{
			name: "busy to another destination does not cancel",
			rows: []cdr{
				leg("10:00:00", 3, 0, "BUSY", "200", "93202", "PJSIP/93202-0000001a"),
				leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001b"),
			},
			want: []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:00")},
		},
		{
			name: "busy that does not overlap does not cancel",
			rows: []cdr{
				leg("10:00:00", 3, 0, "BUSY", "200", "202", "PJSIP/202-0000001a"),
				leg("10:00:10", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001b"),
			},
			want: []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:10")},
		},
		{
			name: "picked up by a colleague",
			rows: []cdr{
				leg("10:00:00", 8, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a"),
				uid(with(leg("10:00:05", 30, 30, "ANSWERED", "205", "*8202", ""), func(r *cdr) { r.LastApp = "Pickup" }), "1.2"),
			},
		},
		{
			name: "outgoing call on a trunk named with digits",
			rows: []cdr{leg("10:00:00", 20, 0, "NO ANSWER", "205", "0000000000", "PJSIP/200-voip-0000001a")},
		},
		{name: "no rows"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, notifications.EvaluateMissed(tc.rows, cdrOwner))

			reversed := slices.Clone(tc.rows)
			slices.Reverse(reversed)
			assert.Equal(t, tc.want, notifications.EvaluateMissed(reversed, cdrOwner), "reversed rows")
		})
	}
}

func TestCallEndedNeedsTheOriginatingChannel(t *testing.T) {
	rows := []cdr{
		queueRing("10:00:00", 15, 0, "NO ANSWER", "205", "0001", "1.2"),
		queueRing("10:00:20", 15, 0, "NO ANSWER", "202", "0002", "1.3"),
	}
	assert.False(t, notifications.CallEnded(rows))
	assert.False(t, notifications.CallEnded(nil))

	rows = append(rows,
		queueRow("10:00:00", "402", "205", "0001", "NO ANSWER"),
		queueRow("10:00:20", "402", "202", "0002", "NO ANSWER"))
	assert.True(t, notifications.CallEnded(rows))
}

func TestCallEndedNeedsTheQueueRowOfEveryQueueRing(t *testing.T) {
	origin := leg("09:58:00", 60, 50, "ANSWERED", "200", "201", "PJSIP/201-00000001")
	rows := []cdr{
		origin,
		queueRing("10:00:00", 15, 0, "NO ANSWER", "202", "0001", "1.3"),
		queueRing("10:00:00", 15, 0, "NO ANSWER", "205", "0002", "1.4"),
	}
	assert.False(t, notifications.CallEnded(rows))

	rows = append(rows, uid(queueRow("10:00:00", "402", "202", "0001", "NO ANSWER"), "1.2"))
	assert.False(t, notifications.CallEnded(rows))

	rows = append(rows, uid(queueRow("10:00:00", "402", "205", "0002", "NO ANSWER"), "1.2"))
	assert.True(t, notifications.CallEnded(rows))
	assert.False(t, notifications.CallEnded(rows[1:]))

	direct := uid(leg("10:00:00", 15, 0, "NO ANSWER", "200", "202", "PJSIP/202-00000002"), "1.3")
	assert.True(t, notifications.CallEnded([]cdr{origin, onChannel(direct, "Local/202@from-internal-0001;2")}))

	unreachable := queueRing("10:00:00", 0, 0, "FAILED", "202", "0003", "1.5")
	unreachable.DstChannel = ""
	assert.True(t, notifications.CallEnded(append(rows, unreachable)), "a phone that never rang")
}

func TestEvaluateLongQueueWait(t *testing.T) {
	const agents, rounds = 50, 180
	username := func(agent int) string { return fmt.Sprintf("agent%02d", agent) }
	owner := func(ext string) (string, bool) {
		number, err := strconv.Atoi(ext)
		if err != nil || number < 1000 || number >= 1000+agents {
			return "", false
		}
		return username(number - 1000), true
	}
	at := func(round int) time.Time { return cdrTime("10:00:00").Add(time.Duration(round) * 20 * time.Second) }

	rows := []cdr{}
	for round := range rounds {
		for agent := range agents {
			localID, disposition := fmt.Sprintf("%08x", round*agents+agent), "NO ANSWER"
			if agent == 0 && round == rounds-1 {
				disposition = "BUSY"
			}
			member := strconv.Itoa(1000 + agent)
			ring := queueRing("10:00:00", 15, 0, disposition, member, localID, fmt.Sprintf("2.%05d", round*agents+agent))
			twin := queueRow("10:00:00", "402", member, localID, "NO ANSWER")
			ring.CallDate, twin.CallDate = at(round), at(round)
			rows = append(rows, ring, twin)
		}
	}
	require.Len(t, rows, 18000)

	want := []notifications.MissedCall{}
	for agent := range agents {
		round := rounds - 1
		if agent == 0 {
			round--
		}
		call := missed(username(agent), "queue", "402", fmt.Sprintf("2.%05d", round*agents+agent), "10:00:00")
		call.RangAt = at(round)
		want = append(want, call)
	}

	started := time.Now()
	require.True(t, notifications.CallEnded(rows))
	assert.Equal(t, want, notifications.EvaluateMissed(rows, owner))
	t.Logf("%d rows evaluated in %s", len(rows), time.Since(started))

	assert.False(t, notifications.CallEnded(rows[:len(rows)-1]))
	answer := queueRing("11:00:10", 15, 10, "ANSWERED", "1007", "ffffffff", "3.1")
	assert.Empty(t, notifications.EvaluateMissed(append(rows, answer), owner))
}

func internalGroupRing(number string) []cdr {
	rows := []cdr{
		leg("10:00:00", 20, 0, "NO ANSWER", "200", number, "PJSIP/202-0000001a"),
		leg("10:00:00", 20, 0, "NO ANSWER", "200", number, "PJSIP/205-0000001b"),
	}
	for i := range rows {
		rows[i].DContext = "cti-profile-3"
	}
	return rows
}

func useRingGroups(t *testing.T, numbers ...string) {
	t.Helper()
	notifications.SetRingGroupCheck(func(number string) bool { return slices.Contains(numbers, number) })
	t.Cleanup(func() { notifications.SetRingGroupCheck(nil) })
}

func TestEvaluateMissedRingGroupCalledInternally(t *testing.T) {
	useRingGroups(t, "601")
	assert.Equal(t, []notifications.MissedCall{
		missed("mario", "group", "601", "1.1", "10:00:00"),
		missed("sara", "group", "601", "1.1", "10:00:00"),
	}, notifications.EvaluateMissed(internalGroupRing("601"), cdrOwner))

	direct := []cdr{leg("10:00:00", 20, 0, "NO ANSWER", "200", "202", "PJSIP/202-0000001a")}
	assert.Equal(t, []notifications.MissedCall{missed("mario", "direct", "", "1.1", "10:00:00")},
		notifications.EvaluateMissed(direct, cdrOwner))
}

func TestEvaluateMissedWithoutRingGroupCheckIsDirect(t *testing.T) {
	assert.Equal(t, []notifications.MissedCall{
		missed("mario", "direct", "", "1.1", "10:00:00"),
		missed("sara", "direct", "", "1.1", "10:00:00"),
	}, notifications.EvaluateMissed(internalGroupRing("601"), cdrOwner))
}

func TestEvaluateMissedQueueRingStaysQueue(t *testing.T) {
	useRingGroups(t, "202", "401")
	rows := []cdr{
		queueRing("10:00:00", 15, 0, "NO ANSWER", "202", "00000001", "1.2"),
		queueRow("10:00:00", "401", "202", "00000001", "NO ANSWER"),
	}
	assert.Equal(t, []notifications.MissedCall{missed("mario", "queue", "401", "1.2", "10:00:00")},
		notifications.EvaluateMissed(rows, cdrOwner))
}
