/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"maps"
	"testing"
	"time"
)

func SetClock(t *testing.T, at time.Time) {
	t.Helper()
	previous := now
	now = func() time.Time { return at }
	t.Cleanup(func() { now = previous })
}

func HoldQueues(t *testing.T) {
	t.Helper()
	for _, queue := range []*debouncer{pendingEvents, pendingCalls} {
		previous := queue.wait
		queue.wait = time.Hour
		t.Cleanup(func() {
			drain(queue)
			queue.wait = previous
		})
	}
}

func drain(d *debouncer) map[string]*pendingRun {
	d.mu.Lock()
	defer d.mu.Unlock()
	drained := maps.Clone(d.pending)
	for _, due := range drained {
		due.timer.Stop()
	}
	clear(d.pending)
	return drained
}

func runPending(d *debouncer) int {
	drained := drain(d)
	for key := range drained {
		d.run(key)
	}
	return len(drained)
}

func RunPendingEvents() int { return runPending(pendingEvents) }

func RunPendingCalls() int { return runPending(pendingCalls) }

func PendingCalls() int {
	pendingCalls.mu.Lock()
	defer pendingCalls.mu.Unlock()
	return len(pendingCalls.pending)
}
