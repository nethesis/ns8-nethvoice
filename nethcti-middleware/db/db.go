/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"strings"
	"time"

	_ "github.com/go-sql-driver/mysql"
	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
)

var (
	// Access the database with GetDB() to ensure proper initialization and reconnection.
	DB          *sql.DB
	sqlOpenFunc = sql.Open
)

//go:embed create.sql
var createSchema string

//go:embed upgrade.sql
var upgradeSchema string

var middlewarePool = &guardedPool{tag: "DB", current: &DB, open: openDB, prepare: loadSchema}

// Init initializes the database connection pool with the configured MariaDB settings.
// It performs health checks and creates necessary schema.
func Init() error {
	return middlewarePool.init()
}

func openDB() (*sql.DB, error) {
	// Defensive checks: ensure we have the minimal config values to build a DSN
	if strings.TrimSpace(configuration.Config.MiddlewareMariaDBHost) == "" ||
		strings.TrimSpace(configuration.Config.MiddlewareMariaDBPort) == "" ||
		strings.TrimSpace(configuration.Config.MiddlewareMariaDBDatabase) == "" {
		return nil, fmt.Errorf("missing database configuration: host/port/database must be set")
	}
	conn, err := sqlOpenFunc("mysql", fmt.Sprintf(
		"%s:%s@tcp(%s:%s)/%s?parseTime=true&multiStatements=true",
		configuration.Config.MiddlewareMariaDBUser,
		configuration.Config.MiddlewareMariaDBPassword,
		configuration.Config.MiddlewareMariaDBHost,
		configuration.Config.MiddlewareMariaDBPort,
		configuration.Config.MiddlewareMariaDBDatabase,
	))
	if err != nil {
		return nil, err
	}

	// Configure connection pool
	conn.SetMaxOpenConns(25)
	conn.SetMaxIdleConns(5)
	conn.SetConnMaxLifetime(5 * time.Minute)
	return conn, nil
}

func loadSchema(conn *sql.DB) error {
	// Detect whether the database/schema already existed before we ran createSchema.
	existed, detectErr := databaseExists(conn)
	if detectErr != nil {
		logs.Log("[WARNING][DB] Could not determine if database existed: " + detectErr.Error())
		// proceed with create schema anyway
	}

	// Create schema if it doesn't exist (idempotent)
	if err := loadCreateSchema(conn); err != nil {
		logs.Log("[CRITICAL][DB] Failed to create schema: " + err.Error())
		return err
	}

	// If the database already existed before init, apply upgrade.sql (embedded)
	if existed {
		logs.Log("[INFO][DB] Existing database detected; applying embedded upgrade.sql")
		if err := loadUpgradeSchema(conn); err != nil {
			logs.Log("[CRITICAL][DB] Failed to apply upgrade.sql: " + err.Error())
			return err
		}
	}

	logs.Log("[INFO][DB] Schema initialization complete")
	return nil
}

// Close gracefully closes the database connection pool.
func Close() error {
	return middlewarePool.close()
}

// loadCreateSchema creates the necessary database schema for the middleware.
func loadCreateSchema(conn *sql.DB) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	_, err := conn.ExecContext(ctx, createSchema)
	if err != nil {
		return err
	}

	logs.Log("[INFO][DB] Schema created/verified successfully")
	return nil
}

// databaseExists returns true if the configured database/schema already exists
// in the server. It queries information_schema.SCHEMATA for the configured
// database name. If it cannot determine existence it returns false and an error.
func databaseExists(conn *sql.DB) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	query := `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ? LIMIT 1;`
	var name string
	err := conn.QueryRowContext(ctx, query, configuration.Config.MiddlewareMariaDBDatabase).Scan(&name)
	if err != nil {
		if err == sql.ErrNoRows {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// loadUpgradeSchema applies the embedded upgrade SQL. The SQL must be
// idempotent; this function executes it with a timeout and returns any error.
func loadUpgradeSchema(conn *sql.DB) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	_, err := conn.ExecContext(ctx, upgradeSchema)
	if err != nil {
		return err
	}

	logs.Log("[INFO][DB] Embedded upgrade.sql applied successfully")
	return nil
}

func GetDB() *sql.DB {
	return middlewarePool.get()
}
