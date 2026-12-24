/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db

import (
	"context"
	"database/sql"
	"sync"
	"time"

	"github.com/nethesis/nethcti-middleware/logs"
)

const (
	poolRetryDelay      = 5 * time.Second
	poolStartupAttempts = 5
	poolAttemptPause    = 250 * time.Millisecond
	poolConnectTimeout  = 3 * time.Second
	poolCheckTimeout    = 2 * time.Second
)

type guardedPool struct {
	tag     string
	current **sql.DB
	open    func() (*sql.DB, error)
	prepare func(*sql.DB) error

	mu      sync.Mutex
	retryAt time.Time
	down    bool
}

func (p *guardedPool) init() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.connect(poolStartupAttempts)
}

func (p *guardedPool) connect(attempts int) error {
	conn, err := p.open()
	if err == nil {
		if err = pingRepeatedly(conn, attempts); err != nil {
			_ = conn.Close()
		}
	}
	p.report(err)
	if err != nil {
		p.retryAt = time.Now().Add(poolRetryDelay)
		return err
	}
	logs.Log("[INFO][" + p.tag + "] Database connection established successfully")
	if p.prepare != nil {
		err = p.prepare(conn)
	}
	*p.current = conn
	return err
}

func pingRepeatedly(conn *sql.DB, attempts int) error {
	var err error
	for attempt := range attempts {
		if attempt > 0 {
			time.Sleep(poolAttemptPause)
		}
		if err = pingWithin(conn, poolConnectTimeout); err == nil {
			return nil
		}
	}
	return err
}

func pingWithin(conn *sql.DB, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return conn.PingContext(ctx)
}

func (p *guardedPool) report(err error) {
	if err != nil && !p.down {
		logs.Log("[CRITICAL][" + p.tag + "] Database unavailable: " + err.Error())
	}
	if err == nil && p.down {
		logs.Log("[INFO][" + p.tag + "] Database available again")
	}
	p.down = err != nil
}

func (p *guardedPool) get() *sql.DB {
	p.mu.Lock()
	conn := *p.current
	if conn == nil {
		defer p.mu.Unlock()
		if !time.Now().Before(p.retryAt) {
			_ = p.connect(1)
		}
		return *p.current
	}
	p.mu.Unlock()

	err := pingWithin(conn, poolCheckTimeout)

	p.mu.Lock()
	defer p.mu.Unlock()
	p.report(err)
	return conn
}

func (p *guardedPool) close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	conn := *p.current
	if conn == nil {
		return nil
	}
	*p.current = nil
	return conn.Close()
}
