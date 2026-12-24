/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db

import (
	"database/sql"
	"fmt"
	"strings"
	"time"

	_ "github.com/go-sql-driver/mysql"
	"github.com/nethesis/nethcti-middleware/configuration"
)

var (
	// Access the CDR database with GetCDRDB() to ensure proper initialization and reconnection.
	CDRDB          *sql.DB
	cdrSqlOpenFunc = sql.Open
)

var cdrPool = &guardedPool{tag: "CDR-DB", current: &CDRDB, open: openCDR}

// InitCDR initializes the CDR database connection pool with the configured MariaDB settings.
func InitCDR() error {
	return cdrPool.init()
}

func openCDR() (*sql.DB, error) {
	if strings.TrimSpace(configuration.Config.MiddlewareMariaDBHost) == "" ||
		strings.TrimSpace(configuration.Config.MiddlewareMariaDBPort) == "" {
		return nil, fmt.Errorf("missing CDR database configuration: host/port must be set")
	}
	conn, err := cdrSqlOpenFunc("mysql", fmt.Sprintf(
		"%s:%s@tcp(%s:%s)/%s?parseTime=true",
		configuration.Config.MiddlewareMariaDBUser,
		configuration.Config.MiddlewareMariaDBPassword,
		configuration.Config.MiddlewareMariaDBHost,
		configuration.Config.MiddlewareMariaDBPort,
		configuration.Config.MiddlewareMariaDBCDRDatabase,
	))
	if err != nil {
		return nil, err
	}

	// Configure connection pool
	conn.SetMaxOpenConns(10)
	conn.SetMaxIdleConns(2)
	conn.SetConnMaxLifetime(5 * time.Minute)
	return conn, nil
}

// CloseCDR gracefully closes the CDR database connection pool.
func CloseCDR() error {
	return cdrPool.close()
}

// GetCDRDB returns a ready-to-use CDR DB connection, initializing it on demand.
func GetCDRDB() *sql.DB {
	return cdrPool.get()
}
