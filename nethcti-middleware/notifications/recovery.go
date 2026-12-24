/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"database/sql"
	"fmt"
	"sync"
	"time"

	"github.com/nethesis/nethcti-middleware/logs"
)

const (
	recoveryWindow         = 24 * time.Hour
	callWindow             = 15 * time.Minute
	liveEventsDelay        = 30 * time.Second
	sweepOverlap           = time.Minute
	installTimeout         = 5 * time.Second
	maxConsecutiveFailures = 5
)

var (
	callInterval = 5 * time.Minute
	installedAt  = queryInstalledAt
)

func Start(ctx context.Context) {
	var loops sync.WaitGroup
	loops.Go(func() { repeat(ctx, transcriptInterval, new(transcriptChecker).run) })
	loops.Go(func() { repeat(ctx, callInterval, new(callChecker).run) })
	loops.Wait()
}

func repeat(ctx context.Context, interval time.Duration, run func(ctx context.Context)) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		run(ctx)
		select {
		case <-ctx.Done():
		case <-ticker.C:
		}
	}
}

func queryInstalledAt(ctx context.Context) (time.Time, error) {
	conn, err := database()
	if err != nil {
		return time.Time{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, installTimeout)
	defer cancel()

	var created int64
	err = conn.QueryRowContext(ctx, `SELECT COALESCE(UNIX_TIMESTAMP(CREATE_TIME), UNIX_TIMESTAMP())
		FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications'`).Scan(&created)
	if err != nil {
		return time.Time{}, err
	}
	var oldest sql.NullTime
	if err := conn.QueryRowContext(ctx, "SELECT MIN(created_at) FROM notifications").Scan(&oldest); err != nil {
		return time.Time{}, err
	}
	installed := time.Unix(created, 0).UTC()
	if oldest.Valid && oldest.Time.Before(installed) {
		installed = oldest.Time.UTC()
	}
	return installed, nil
}

type sweep struct {
	installed, completed time.Time
}

func (s *sweep) oldest(ctx context.Context, at time.Time) (time.Time, error) {
	if s.installed.IsZero() {
		installed, err := installedAt(ctx)
		if err != nil {
			return time.Time{}, fmt.Errorf("cannot read the installation time: %w", err)
		}
		s.installed = installed
	}
	if oldest := at.Add(-recoveryWindow); oldest.After(s.installed) {
		return oldest, nil
	}
	return s.installed, nil
}

func (s *sweep) since(at time.Time, recent time.Duration) time.Time {
	if s.completed.IsZero() {
		return at.Add(-recoveryWindow)
	}
	if missed := s.completed.Add(-sweepOverlap); missed.Before(at.Add(-recent)) {
		return missed
	}
	return at.Add(-recent)
}

type callChecker struct {
	sweep
}

func (c *callChecker) run(ctx context.Context) {
	startedAt := now()
	oldest, err := c.oldest(ctx, startedAt)
	if err != nil {
		if ctx.Err() == nil {
			logError("cannot check the calls", err)
		}
		return
	}
	linkedIDs, err := callsWithUnansweredRings(ctx, oldest, c.since(startedAt, callWindow), startedAt.Add(-liveEventsDelay))
	if err != nil {
		if ctx.Err() == nil {
			logError("cannot read the calls to check", err)
		}
		return
	}

	checked, created, consecutiveFailures := 0, 0, 0
	for _, linkedID := range linkedIDs {
		added, err := reconcileCall(ctx, linkedID, true)
		if ctx.Err() != nil {
			return
		}
		checked++
		created += added
		if err == nil {
			consecutiveFailures = 0
			continue
		}
		logError(fmt.Sprintf("cannot evaluate call %q", linkedID), err)
		if consecutiveFailures++; consecutiveFailures == maxConsecutiveFailures {
			logs.Log("[ERROR][NOTIFICATIONS] too many failures, the calls will be checked again later")
			return
		}
	}
	if c.completed.IsZero() || created > 0 {
		logs.Log(fmt.Sprintf("[INFO][NOTIFICATIONS] missed events: %d calls checked, %d notifications created", checked, created))
	}
	c.completed = startedAt
}
