/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications_test

import (
	"database/sql"
	"fmt"
	"os"
	"testing"

	_ "github.com/go-sql-driver/mysql"
	"github.com/stretchr/testify/require"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
)

func TestMain(m *testing.M) {
	applyTestEnv()
	logs.Init("notifications-tests")
	configuration.Init()
	if err := ensureTestDatabase(); err != nil {
		logs.Log("[CRITICAL][NOTIFICATIONS-TEST] Failed to create test database, skipping: " + err.Error())
		os.Exit(0)
	}
	if err := db.Init(); err != nil {
		logs.Log("[CRITICAL][NOTIFICATIONS-TEST] Failed to init DB, skipping: " + err.Error())
		os.Exit(0)
	}
	if err := db.InitCDR(); err != nil {
		logs.Log("[CRITICAL][NOTIFICATIONS-TEST] Failed to init CDR DB, skipping: " + err.Error())
		os.Exit(0)
	}
	if err := ensureExternalTables(); err != nil {
		logs.Log("[CRITICAL][NOTIFICATIONS-TEST] Failed to create external tables: " + err.Error())
		os.Exit(1)
	}
	code := m.Run()
	db.CloseCDR()
	db.Close()
	os.Exit(code)
}

func applyTestEnv() {
	os.Setenv("NETHVOICE_MIDDLEWARE_LISTEN_ADDRESS", "127.0.0.1:8899")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_PROTOCOL", "http")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_API_ENDPOINT", "127.0.0.1")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_WS_ENDPOINT", "127.0.0.1")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_API_PATH", "/webrest")
	os.Setenv("NETHVOICE_MIDDLEWARE_V1_WS_PATH", "/socket.io")
	os.Setenv("NETHVOICE_MIDDLEWARE_SECRET_JWT", "test-secret-key-for-jwt-tokens")
	os.Setenv("NETHVOICE_MIDDLEWARE_SECRETS_DIR", "/tmp/test-secrets/nethcti-notifications")
	os.Setenv("NETHVOICE_MIDDLEWARE_ISSUER_2FA", "NetCTI-Test")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_HOST", "127.0.0.1")
	if os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PORT") == "" {
		os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_PORT", "3306")
	}
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_USER", "root")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_PASSWORD", "root")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_DATABASE", "nethcti3")
	os.Setenv("NETHVOICE_MIDDLEWARE_MARIADB_CDR_DATABASE", "nethcti3")
	os.MkdirAll("/tmp/test-secrets/nethcti-notifications", 0755)
}

func ensureTestDatabase() error {
	dsn := fmt.Sprintf("%s:%s@tcp(%s:%s)/",
		os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_USER"),
		os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PASSWORD"),
		os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_HOST"),
		os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_PORT"))

	testDB, err := sql.Open("mysql", dsn)
	if err != nil {
		return err
	}
	defer testDB.Close()

	_, err = testDB.Exec("CREATE DATABASE IF NOT EXISTS " + os.Getenv("NETHVOICE_MIDDLEWARE_MARIADB_DATABASE"))
	return err
}

func ensureExternalTables() error {
	if _, err := db.GetCDRDB().Exec(`
		CREATE TABLE IF NOT EXISTS cdr (
			calldate datetime NOT NULL DEFAULT '1000-01-01 00:00:00',
			clid varchar(80) NOT NULL DEFAULT '',
			src varchar(80) NOT NULL DEFAULT '',
			dst varchar(80) NOT NULL DEFAULT '',
			dcontext varchar(80) NOT NULL DEFAULT '',
			channel varchar(80) NOT NULL DEFAULT '',
			dstchannel varchar(80) NOT NULL DEFAULT '',
			lastapp varchar(80) NOT NULL DEFAULT '',
			lastdata varchar(80) NOT NULL DEFAULT '',
			duration int(11) NOT NULL DEFAULT 0,
			billsec int(11) NOT NULL DEFAULT 0,
			disposition varchar(45) NOT NULL DEFAULT '',
			amaflags int(11) NOT NULL DEFAULT 0,
			accountcode varchar(20) NOT NULL DEFAULT '',
			uniqueid varchar(32) NOT NULL DEFAULT '',
			userfield varchar(255) NOT NULL DEFAULT '',
			did varchar(50) NOT NULL DEFAULT '',
			recordingfile varchar(255) NOT NULL DEFAULT '',
			cnum varchar(80) NOT NULL DEFAULT '',
			cnam varchar(80) NOT NULL DEFAULT '',
			outbound_cnum varchar(80) NOT NULL DEFAULT '',
			outbound_cnam varchar(80) NOT NULL DEFAULT '',
			dst_cnam varchar(80) NOT NULL DEFAULT '',
			linkedid varchar(32) NOT NULL DEFAULT '',
			peeraccount varchar(80) NOT NULL DEFAULT '',
			sequence int(11) NOT NULL DEFAULT 0,
			ccompany varchar(80) NOT NULL DEFAULT '',
			dst_ccompany varchar(80) NOT NULL DEFAULT '',
			KEY calldate (calldate),
			KEY uniqueid (uniqueid)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`); err != nil {
		return err
	}
	_, err := db.GetDB().Exec(`
		CREATE TABLE IF NOT EXISTS user_settings (
			id int(11) NOT NULL auto_increment,
			username varchar(50) NOT NULL,
			key_name varchar(50) NOT NULL,
			value MEDIUMTEXT default NULL,
			PRIMARY KEY (id),
			UNIQUE KEY username_key_name (username, key_name),
			KEY index_username (username)
		) ENGINE=MyISAM DEFAULT CHARSET=utf8`)
	return err
}

func reset(t *testing.T) {
	t.Helper()
	for _, table := range []string{"notifications", "notification_preferences", "user_settings"} {
		_, err := db.GetDB().Exec("DELETE FROM " + table)
		require.NoError(t, err)
	}
	_, err := db.GetCDRDB().Exec("DELETE FROM cdr")
	require.NoError(t, err)
}
