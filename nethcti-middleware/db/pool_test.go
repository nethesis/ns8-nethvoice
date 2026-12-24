/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db

import (
	"database/sql"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	liveServer   = "root:root@tcp(127.0.0.1:3306)/"
	closedServer = "root:root@tcp(127.0.0.1:1)/"
)

type testPool struct {
	guardedPool
	server atomic.Value
	opened atomic.Int32
	conn   *sql.DB
}

func newTestPool(t *testing.T, server string) *testPool {
	t.Helper()
	p := &testPool{}
	p.server.Store(server)
	p.guardedPool = guardedPool{tag: "TEST", current: &p.conn, open: func() (*sql.DB, error) {
		p.opened.Add(1)
		return sql.Open("mysql", p.server.Load().(string))
	}}
	t.Cleanup(func() { _ = p.close() })
	return p
}

func (p *testPool) getTogether(requests int) []*sql.DB {
	found := make([]*sql.DB, requests)
	var running sync.WaitGroup
	for i := range found {
		running.Go(func() { found[i] = p.get() })
	}
	running.Wait()
	return found
}

func TestPoolConnectsOnceTheDatabaseIsBack(t *testing.T) {
	p := newTestPool(t, closedServer)
	for _, conn := range p.getTogether(20) {
		assert.Nil(t, conn)
	}
	assert.EqualValues(t, 1, p.opened.Load())

	p.server.Store(liveServer)
	assert.Nil(t, p.get())

	p.retryAt = time.Now()
	found := p.getTogether(20)
	require.NotNil(t, found[0])
	for _, conn := range found {
		assert.Same(t, found[0], conn)
	}
	assert.EqualValues(t, 2, p.opened.Load())
	assert.NoError(t, found[0].Ping())
}

func TestPoolIsKeptWhenTheDatabaseGoesAway(t *testing.T) {
	p := newTestPool(t, liveServer)
	lost, err := sql.Open("mysql", closedServer)
	require.NoError(t, err)
	p.conn = lost
	assert.Same(t, lost, p.get())
	assert.Same(t, lost, p.get())
	assert.Zero(t, p.opened.Load())
}

func TestPoolIsPublishedAfterItsPreparation(t *testing.T) {
	p := newTestPool(t, liveServer)
	failure := errors.New("schema not loaded")
	p.prepare = func(conn *sql.DB) error {
		assert.Nil(t, p.conn)
		assert.NoError(t, conn.Ping())
		return failure
	}
	assert.ErrorIs(t, p.init(), failure)
	assert.NotNil(t, p.conn)
}

func TestClosedPoolConnectsAgain(t *testing.T) {
	p := newTestPool(t, liveServer)
	require.NoError(t, p.init())
	require.NoError(t, p.close())
	require.NoError(t, p.close())
	require.NotNil(t, p.get())
}
