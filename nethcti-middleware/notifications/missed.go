/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"cmp"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"
)

var deviceChannelPattern = regexp.MustCompile(`^(PJSIP|SIP)/(\d+)-[0-9a-f]+$`)

var ringGroupCheck atomic.Pointer[func(number string) bool]

func SetRingGroupCheck(fn func(number string) bool) {
	if fn == nil {
		ringGroupCheck.Store(nil)
		return
	}
	ringGroupCheck.Store(&fn)
}

type CDRRow struct {
	CallDate                                                    time.Time
	Duration, BillSec                                           int
	UniqueID, LinkedID, CNum, CNam, Src, Dst, DContext, Channel string
	DstChannel, Disposition, LastApp                            string
}

type MissedCall struct {
	Username, Number, Name, Origin, OriginNumber, UniqueID string
	RangAt                                                 time.Time
}

func CallEnded(rows []CDRRow) bool {
	originEnded := false
	leftQueue := map[string]bool{}
	for _, row := range rows {
		originEnded = originEnded || row.UniqueID == row.LinkedID
		if row.LastApp == "Queue" {
			leftQueue[row.DstChannel] = true
		}
	}
	return originEnded && !slices.ContainsFunc(rows, func(row CDRRow) bool {
		return isQueueRing(row) && !leftQueue[queuePeer(row)]
	})
}

func isQueueRing(row CDRRow) bool {
	return strings.Contains(row.Channel, "@from-queue") && strings.HasSuffix(row.Channel, ";2") &&
		(strings.HasPrefix(row.DstChannel, "PJSIP/") || strings.HasPrefix(row.DstChannel, "SIP/"))
}

func queuePeer(ring CDRRow) string {
	return strings.TrimSuffix(ring.Channel, ";2") + ";1"
}

type declineKey struct {
	username, uniqueID, dst string
}

func EvaluateMissed(rows []CDRRow, owner func(ext string) (string, bool)) []MissedCall {
	var answers []CDRRow
	declines := map[declineKey][]CDRRow{}
	for _, row := range rows {
		switch row.Disposition {
		case "ANSWERED":
			if reachedPerson(row) {
				answers = append(answers, row)
			}
		case "BUSY":
			if username, ok := deviceOwner(row, owner); ok {
				key := declineKey{username, row.UniqueID, row.Dst}
				declines[key] = append(declines[key], row)
			}
		}
	}

	latest := map[string]CDRRow{}
	for _, ring := range rows {
		username, ok := ringOwner(ring, owner)
		if !ok {
			continue
		}
		previous, seen := latest[username]
		if seen && cmp.Or(ring.CallDate.Compare(previous.CallDate), cmp.Compare(ring.UniqueID, previous.UniqueID)) <= 0 {
			continue
		}
		if caller, known := owner(callerNumber(ring)); known && caller == username {
			continue
		}
		if answeredByPerson(answers, ring) || declined(declines[declineKey{username, ring.UniqueID, ring.Dst}], ring) {
			continue
		}
		latest[username] = ring
	}

	var missed []MissedCall
	for _, username := range slices.Sorted(maps.Keys(latest)) {
		ring := latest[username]
		origin, originNumber := callOrigin(rows, ring)
		missed = append(missed, MissedCall{
			Username: username, Number: callerNumber(ring), Name: ring.CNam, Origin: origin,
			OriginNumber: originNumber, UniqueID: ring.UniqueID, RangAt: ring.CallDate,
		})
	}
	return missed
}

func callerNumber(row CDRRow) string {
	return cmp.Or(row.CNum, row.Src)
}

func ringOwner(row CDRRow, owner func(ext string) (string, bool)) (string, bool) {
	if row.Disposition != "NO ANSWER" {
		return "", false
	}
	return deviceOwner(row, owner)
}

func deviceOwner(row CDRRow, owner func(ext string) (string, bool)) (string, bool) {
	number := deviceNumber(row.DstChannel)
	if number == "" {
		return "", false
	}
	return owner(number)
}

func deviceNumber(channel string) string {
	match := deviceChannelPattern.FindStringSubmatch(channel)
	if match == nil {
		return ""
	}
	return match[2]
}

func answeredByPerson(answers []CDRRow, ring CDRRow) bool {
	return slices.ContainsFunc(answers, func(row CDRRow) bool {
		if isCallerLeg(row, ring) {
			return false
		}
		answeredAt := row.CallDate.Add(time.Duration(row.Duration-row.BillSec) * time.Second)
		if !answeredAt.Before(ring.CallDate) {
			return true
		}
		return sameFork(row, ring)
	})
}

func reachedPerson(row CDRRow) bool {
	if row.LastApp == "Pickup" {
		return true
	}
	return row.DstChannel != "" && !strings.HasPrefix(row.DstChannel, "Local/")
}

func isCallerLeg(row, ring CDRRow) bool {
	name, firstHalf := strings.CutSuffix(ring.Channel, ";1")
	return firstHalf && row.Channel == name+";2"
}

func declined(declines []CDRRow, ring CDRRow) bool {
	return slices.ContainsFunc(declines, func(row CDRRow) bool {
		return sameFork(row, ring)
	})
}

func sameFork(a, b CDRRow) bool {
	return a.UniqueID == b.UniqueID && a.Dst == b.Dst && overlaps(a, b)
}

func overlaps(a, b CDRRow) bool {
	return !a.CallDate.After(endOf(b)) && !b.CallDate.After(endOf(a))
}

func endOf(row CDRRow) time.Time {
	return row.CallDate.Add(time.Duration(row.Duration) * time.Second)
}

func callOrigin(rows []CDRRow, ring CDRRow) (string, string) {
	if strings.Contains(ring.Channel, "@from-queue") {
		return "queue", queueNumber(rows, ring)
	}
	if ring.DContext == "ext-group" {
		return "group", ring.Dst
	}
	if check := ringGroupCheck.Load(); check != nil && (*check)(ring.Dst) {
		return "group", ring.Dst
	}
	return "direct", ""
}

func queueNumber(rows []CDRRow, ring CDRRow) string {
	peer := queuePeer(ring)
	var latest CDRRow

	for _, row := range rows {
		if row.LastApp != "Queue" {
			continue
		}
		if row.DstChannel == peer {
			return row.Dst
		}
		if !row.CallDate.After(ring.CallDate) && row.CallDate.After(latest.CallDate) {
			latest = row
		}
	}
	return latest.Dst
}
