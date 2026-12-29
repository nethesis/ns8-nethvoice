/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"maps"
	"slices"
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

func firePending(d *debouncer) {
	d.mu.Lock()
	due := maps.Clone(d.pending)
	d.mu.Unlock()
	for _, key := range slices.Sorted(maps.Keys(due)) {
		due[key].timer.Stop()
		d.fire(key, due[key])
	}
}

func FirePendingEvents() { firePending(pendingEvents) }

func FirePendingCalls() { firePending(pendingCalls) }

func ConnectionLost(ctx context.Context, err error) bool { return connectionLost(ctx, err) }

func PendingCalls() int {
	pendingCalls.mu.Lock()
	defer pendingCalls.mu.Unlock()
	return len(pendingCalls.pending)
}

var ErrSatelliteUnavailable = errSatelliteUnavailable

func ReadInstalledAt(ctx context.Context) (time.Time, error) { return queryInstalledAt(ctx) }

func SetInstalledAt(t *testing.T, at time.Time) {
	t.Helper()
	previous := installedAt
	installedAt = func(context.Context) (time.Time, error) { return at, nil }
	t.Cleanup(func() { installedAt = previous })
}

func SetReadTranscripts(t *testing.T, read func(ctx context.Context, createdSince time.Time, window time.Duration) ([]Transcript, error)) {
	t.Helper()
	previous := readTranscripts
	readTranscripts = read
	t.Cleanup(func() { readTranscripts = previous })
}

func SetIntervals(t *testing.T, transcripts, calls time.Duration) {
	t.Helper()
	previousTranscripts, previousCalls := transcriptInterval, callInterval
	transcriptInterval, callInterval = transcripts, calls
	t.Cleanup(func() { transcriptInterval, callInterval = previousTranscripts, previousCalls })
}

func NewCallCheck() func(context.Context) { return new(callChecker).run }

func NewTranscriptCheck() func(context.Context) { return new(transcriptChecker).run }
