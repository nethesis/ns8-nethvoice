/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db_test

import (
	"database/sql"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
)

func closeMariaDBPort(t *testing.T) {
	t.Helper()
	port, pool, cdrPool := configuration.Config.MiddlewareMariaDBPort, db.DB, db.CDRDB
	configuration.Config.MiddlewareMariaDBPort = "1"
	db.DB, db.CDRDB = nil, nil
	t.Cleanup(func() {
		configuration.Config.MiddlewareMariaDBPort = port
		db.DB, db.CDRDB = pool, cdrPool
	})
}

func TestConcurrentRequestsWithoutDatabase(t *testing.T) {
	closeMariaDBPort(t)
	for name, get := range map[string]func() *sql.DB{"middleware": db.GetDB, "cdr": db.GetCDRDB} {
		t.Run(name, func(t *testing.T) {
			var requests sync.WaitGroup
			for range 20 {
				requests.Go(func() { assert.Nil(t, get()) })
			}
			requests.Wait()
		})
	}
}
