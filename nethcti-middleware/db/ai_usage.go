/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package db

import (
	"context"
	"database/sql"
	"errors"

	"github.com/go-sql-driver/mysql"
)

// AIUsageTotal is the username of the usage row that counts the whole PBX
const AIUsageTotal = ""

var (
	// ErrAIUserLimit means the request would exceed the monthly limit of the user
	ErrAIUserLimit = errors.New("monthly user limit reached")
	// ErrAIPBXLimit means the request would exceed the monthly limit of the PBX
	ErrAIPBXLimit = errors.New("monthly limit of the PBX reached")
)

// AIQuota is the monthly limits and usage of a paid AI service for a user.
// A nil limit means no limit.
type AIQuota struct {
	Month     string
	UserLimit *int64
	UserUsed  int64
	PBXLimit  *int64
	PBXUsed   int64
}

// AIReservation is an amount counted in the usage of a month, to give back
// with RefundAIUsage when the service fails
type AIReservation struct {
	Feature  string
	Month    string
	Username string
	Amount   int64
}

// isMissingTable reports a table that does not exist yet (error 1146)
func isMissingTable(err error) bool {
	var mysqlErr *mysql.MySQLError
	return errors.As(err, &mysqlErr) && mysqlErr.Number == 1146
}

func readAILimits(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, feature string) (userLimit, pbxLimit *int64, err error) {
	var user, pbx sql.NullInt64
	err = q.QueryRowContext(ctx,
		"SELECT user_monthly_limit, monthly_limit FROM ai_limits WHERE feature = ?", feature,
	).Scan(&user, &pbx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if user.Valid {
		userLimit = &user.Int64
	}
	if pbx.Valid {
		pbxLimit = &pbx.Int64
	}
	return userLimit, pbxLimit, nil
}

// GetAIQuota reads the limits and the usage of the current month of a feature
// for a user. Without the tables (database not upgraded yet) there are no
// limits.
func GetAIQuota(ctx context.Context, feature, username string) (AIQuota, error) {
	quota := AIQuota{}
	database := GetDB()
	if database == nil {
		return quota, errors.New("database not available")
	}

	userLimit, pbxLimit, err := readAILimits(ctx, database, feature)
	if err != nil {
		if isMissingTable(err) {
			return quota, nil
		}
		return quota, err
	}
	quota.UserLimit = userLimit
	quota.PBXLimit = pbxLimit

	if err := database.QueryRowContext(ctx, "SELECT DATE_FORMAT(NOW(), '%Y-%m')").Scan(&quota.Month); err != nil {
		return quota, err
	}

	rows, err := database.QueryContext(ctx,
		"SELECT username, amount FROM ai_usage WHERE feature = ? AND month = ? AND username IN (?, ?)",
		feature, quota.Month, AIUsageTotal, username,
	)
	if err != nil {
		if isMissingTable(err) {
			return quota, nil
		}
		return quota, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		var amount int64
		if err := rows.Scan(&name, &amount); err != nil {
			return quota, err
		}
		if name == AIUsageTotal {
			quota.PBXUsed = amount
		} else {
			quota.UserUsed = amount
		}
	}
	return quota, rows.Err()
}

// ReserveAIUsage counts amount in the usage of the current month of the user
// and of the PBX, unless it exceeds one of their limits (ErrAIUserLimit,
// ErrAIPBXLimit). The usage row of the PBX is locked first, so parallel
// requests are serialized and cannot go over a limit. Without the tables
// there are no limits and nothing is counted: the returned reservation is
// nil.
func ReserveAIUsage(ctx context.Context, feature, username string, amount int64) (*AIReservation, error) {
	if username == AIUsageTotal {
		return nil, errors.New("missing username")
	}
	database := GetDB()
	if database == nil {
		return nil, errors.New("database not available")
	}

	var month string
	if err := database.QueryRowContext(ctx, "SELECT DATE_FORMAT(NOW(), '%Y-%m')").Scan(&month); err != nil {
		return nil, err
	}
	// Create the rows of the month outside of the locking transaction
	if _, err := database.ExecContext(ctx,
		"INSERT IGNORE INTO ai_usage (feature, month, username, amount) VALUES (?, ?, ?, 0), (?, ?, ?, 0)",
		feature, month, AIUsageTotal, feature, month, username,
	); err != nil {
		if isMissingTable(err) {
			return nil, nil
		}
		return nil, err
	}

	var err error
	for attempt := 0; attempt < 3; attempt++ {
		var reservation *AIReservation
		reservation, err = reserveAIUsage(ctx, database, feature, month, username, amount)
		var mysqlErr *mysql.MySQLError
		if errors.As(err, &mysqlErr) && mysqlErr.Number == 1213 {
			continue // deadlock: retry
		}
		return reservation, err
	}
	return nil, err
}

func reserveAIUsage(ctx context.Context, database *sql.DB, feature, month, username string, amount int64) (*AIReservation, error) {
	tx, err := database.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var pbxUsed, userUsed int64
	if err := tx.QueryRowContext(ctx,
		"SELECT amount FROM ai_usage WHERE feature = ? AND month = ? AND username = ? FOR UPDATE",
		feature, month, AIUsageTotal,
	).Scan(&pbxUsed); err != nil {
		return nil, err
	}
	if err := tx.QueryRowContext(ctx,
		"SELECT amount FROM ai_usage WHERE feature = ? AND month = ? AND username = ? FOR UPDATE",
		feature, month, username,
	).Scan(&userUsed); err != nil {
		return nil, err
	}

	userLimit, pbxLimit, err := readAILimits(ctx, tx, feature)
	if err != nil {
		return nil, err
	}
	if userLimit != nil && userUsed+amount > *userLimit {
		return nil, ErrAIUserLimit
	}
	if pbxLimit != nil && pbxUsed+amount > *pbxLimit {
		return nil, ErrAIPBXLimit
	}

	if _, err := tx.ExecContext(ctx,
		"UPDATE ai_usage SET amount = amount + ? WHERE feature = ? AND month = ? AND username IN (?, ?)",
		amount, feature, month, AIUsageTotal, username,
	); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &AIReservation{Feature: feature, Month: month, Username: username, Amount: amount}, nil
}

// RefundAIUsage gives back a reservation, when the service did not deliver
func RefundAIUsage(ctx context.Context, reservation *AIReservation) error {
	if reservation == nil {
		return nil
	}
	database := GetDB()
	if database == nil {
		return errors.New("database not available")
	}
	_, err := database.ExecContext(ctx,
		"UPDATE ai_usage SET amount = IF(amount > ?, amount - ?, 0) WHERE feature = ? AND month = ? AND username IN (?, ?)",
		reservation.Amount, reservation.Amount, reservation.Feature, reservation.Month, AIUsageTotal, reservation.Username,
	)
	return err
}
