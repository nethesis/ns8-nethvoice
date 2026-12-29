/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"slices"
	"sync"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/store"
)

const (
	recoveryWindow  = 24 * time.Hour
	callWindow      = 15 * time.Minute
	liveEventsDelay = 30 * time.Second
	sweepOverlap    = time.Minute
	installTimeout  = 5 * time.Second
	pingTimeout     = 2 * time.Second
)

var (
	callInterval = 5 * time.Minute
	installedAt  = queryInstalledAt

	errInstallUnknown = errors.New("installation time not recorded")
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
		contained("checking for missed events", func() { run(ctx) })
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

	var saved []byte
	err = conn.QueryRowContext(ctx, "SELECT preferences FROM notification_preferences WHERE username = ''").Scan(&saved)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, errInstallUnknown
	}
	if err != nil {
		return time.Time{}, err
	}
	var marker struct {
		InstalledAt int64 `json:"installed_at"`
	}
	if err := json.Unmarshal(saved, &marker); err != nil || marker.InstalledAt <= 0 {
		return time.Time{}, errInstallUnknown
	}
	return time.Unix(marker.InstalledAt, 0).UTC(), nil
}

type sweep struct {
	installed, completed time.Time
}

func (s *sweep) oldest(ctx context.Context, at time.Time) (time.Time, error) {
	if s.installed.IsZero() {
		installed, err := installedAt(ctx)
		if errors.Is(err, errInstallUnknown) {
			logError("cannot read the installation time, earlier events are not recovered", err)
			installed, err = at, nil
		}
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
	if !store.UsersLoaded() {
		return
	}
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

	checked, created := 0, 0
	for _, linkedID := range linkedIDs {
		var added int
		var err error
		contained(fmt.Sprintf("evaluating call %q", linkedID), func() { added, err = reconcileCall(ctx, linkedID, true) })
		if ctx.Err() != nil {
			return
		}
		if err != nil && connectionLost(ctx, err) {
			logError("database lost, the calls will be checked again later", err)
			return
		}
		if err != nil {
			logError(fmt.Sprintf("cannot evaluate call %q", linkedID), err)
		}
		checked++
		created += added
	}
	if c.completed.IsZero() || created > 0 {
		logs.Log(fmt.Sprintf("[INFO][NOTIFICATIONS] missed events: %d calls checked, %d notifications created", checked, created))
	}
	c.completed = startedAt
}

func connectionLost(ctx context.Context, err error) bool {
	var network *net.OpError
	if errors.Is(err, driver.ErrBadConn) || errors.Is(err, mysql.ErrInvalidConn) || errors.As(err, &network) {
		return true
	}
	return slices.ContainsFunc([]*sql.DB{db.GetDB(), db.GetCDRDB()}, func(conn *sql.DB) bool {
		if conn == nil {
			return true
		}
		ctx, cancel := context.WithTimeout(ctx, pingTimeout)
		defer cancel()
		return conn.PingContext(ctx) != nil
	})
}
