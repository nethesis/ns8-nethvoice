/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/nethesis/nethcti-middleware/db"
)

const cdrQueryTimeout = 5 * time.Second

func queryCDR(ctx context.Context, scan func(*sql.Rows) error, query string, args ...any) error {
	conn := db.GetCDRDB()
	if conn == nil {
		return errors.New("CDR database not initialized")
	}
	ctx, cancel := context.WithTimeout(ctx, cdrQueryTimeout)
	defer cancel()

	rows, err := conn.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

func linkedIDsOf(ctx context.Context, uniqueID string) ([]string, error) {
	var linkedIDs []string
	err := queryCDR(ctx, func(rows *sql.Rows) error {
		var linkedID string
		if err := rows.Scan(&linkedID); err != nil {
			return err
		}
		linkedIDs = append(linkedIDs, linkedID)
		return nil
	}, "SELECT DISTINCT linkedid FROM cdr WHERE uniqueid = ? AND linkedid <> ''", uniqueID)
	return linkedIDs, err
}

func callRows(ctx context.Context, linkedID string) ([]CDRRow, error) {
	var found []CDRRow
	err := queryCDR(ctx, func(rows *sql.Rows) error {
		var row CDRRow
		var callDate int64
		if err := rows.Scan(&callDate, &row.Duration, &row.BillSec, &row.UniqueID, &row.LinkedID, &row.CNum, &row.CNam,
			&row.Src, &row.Dst, &row.DContext, &row.Channel, &row.DstChannel, &row.Disposition, &row.LastApp); err != nil {
			return err
		}
		row.CallDate = time.Unix(callDate, 0).UTC()
		found = append(found, row)
		return nil
	}, `SELECT UNIX_TIMESTAMP(calldate), duration, billsec, uniqueid, linkedid, cnum, cnam,
		src, dst, dcontext, channel, dstchannel, disposition, lastapp
		FROM cdr WHERE linkedid = ? ORDER BY calldate, uniqueid`, linkedID)
	return found, err
}

func reachedVoicemail(rows []CDRRow) bool {
	return slices.ContainsFunc(rows, func(row CDRRow) bool {
		return row.LastApp == "VoiceMail"
	})
}

func callEnd(rows []CDRRow) time.Time {
	var end time.Time
	for _, row := range rows {
		if rowEnd := endOf(row); rowEnd.After(end) {
			end = rowEnd
		}
	}
	return end
}
