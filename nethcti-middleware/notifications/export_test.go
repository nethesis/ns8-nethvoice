/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"testing"
	"time"
)

func SetClock(t *testing.T, at time.Time) {
	t.Helper()
	previous := now
	now = func() time.Time { return at }
	t.Cleanup(func() { now = previous })
}

func SetWaits(t *testing.T, event, call time.Duration) {
	t.Helper()
	previousEvent, previousCall := pendingEvents.wait, pendingCalls.wait
	pendingEvents.wait, pendingCalls.wait = event, call
	t.Cleanup(func() { pendingEvents.wait, pendingCalls.wait = previousEvent, previousCall })
}

func CountReconciles(t *testing.T) <-chan string {
	t.Helper()
	done := make(chan string, 100)
	previous := pendingCalls.run
	pendingCalls.run = func(linkedID string) {
		previous(linkedID)
		done <- linkedID
	}
	t.Cleanup(func() { pendingCalls.run = previous })
	return done
}
