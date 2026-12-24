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
	"time"
)

var deviceChannelPattern = regexp.MustCompile(`^(PJSIP|SIP)/(\d+)-[0-9a-f]+$`)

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
	originEnded := slices.ContainsFunc(rows, func(row CDRRow) bool {
		return row.UniqueID == row.LinkedID
	})
	return originEnded && !slices.ContainsFunc(rows, func(ring CDRRow) bool {
		if !isQueueRing(ring) {
			return false
		}
		_, left := queueRow(rows, ring)
		return !left
	})
}

func isQueueRing(row CDRRow) bool {
	return strings.Contains(row.Channel, "@from-queue") && strings.HasSuffix(row.Channel, ";2") &&
		(strings.HasPrefix(row.DstChannel, "PJSIP/") || strings.HasPrefix(row.DstChannel, "SIP/"))
}

func queueRow(rows []CDRRow, ring CDRRow) (CDRRow, bool) {
	localPeer := strings.TrimSuffix(ring.Channel, ";2") + ";1"
	index := slices.IndexFunc(rows, func(row CDRRow) bool {
		return row.LastApp == "Queue" && row.DstChannel == localPeer
	})
	if index < 0 {
		return CDRRow{}, false
	}
	return rows[index], true
}

func EvaluateMissed(rows []CDRRow, owner func(ext string) (string, bool)) []MissedCall {
	latest := map[string]MissedCall{}

	for _, ring := range rows {
		username, ok := ringOwner(ring, owner)
		if !ok || answeredByPerson(rows, ring) || declined(rows, ring, username, owner) {
			continue
		}

		number := cmp.Or(ring.CNum, ring.Src)
		if caller, known := owner(number); known && caller == username {
			continue
		}

		previous, seen := latest[username]
		if seen && cmp.Or(ring.CallDate.Compare(previous.RangAt), cmp.Compare(ring.UniqueID, previous.UniqueID)) <= 0 {
			continue
		}

		origin, originNumber := callOrigin(rows, ring)
		latest[username] = MissedCall{
			Username: username, Number: number, Name: ring.CNam, Origin: origin,
			OriginNumber: originNumber, UniqueID: ring.UniqueID, RangAt: ring.CallDate,
		}
	}

	var missed []MissedCall
	for _, username := range slices.Sorted(maps.Keys(latest)) {
		missed = append(missed, latest[username])
	}
	return missed
}

func ringOwner(row CDRRow, owner func(ext string) (string, bool)) (string, bool) {
	if row.Disposition != "NO ANSWER" {
		return "", false
	}
	return deviceOwner(row, owner)
}

func deviceOwner(row CDRRow, owner func(ext string) (string, bool)) (string, bool) {
	match := deviceChannelPattern.FindStringSubmatch(row.DstChannel)
	if match == nil {
		return "", false
	}
	return owner(match[2])
}

func answeredByPerson(rows []CDRRow, ring CDRRow) bool {
	return slices.ContainsFunc(rows, func(row CDRRow) bool {
		if row.Disposition != "ANSWERED" || !reachedPerson(row) || isCallerLeg(row, ring) {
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

func declined(rows []CDRRow, ring CDRRow, username string, owner func(ext string) (string, bool)) bool {
	return slices.ContainsFunc(rows, func(row CDRRow) bool {
		if row.Disposition != "BUSY" || !sameFork(row, ring) {
			return false
		}
		busyUser, ok := deviceOwner(row, owner)
		return ok && busyUser == username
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
	return "direct", ""
}

func queueNumber(rows []CDRRow, ring CDRRow) string {
	if row, ok := queueRow(rows, ring); ok {
		return row.Dst
	}
	var latest CDRRow
	for _, row := range rows {
		if row.LastApp == "Queue" && !row.CallDate.After(ring.CallDate) && row.CallDate.After(latest.CallDate) {
			latest = row
		}
	}
	return latest.Dst
}
