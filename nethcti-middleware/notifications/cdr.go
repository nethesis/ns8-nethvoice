/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/nethesis/nethcti-middleware/db"
)

const (
	cdrQueryTimeout = 5 * time.Second
	declinedCause   = 21
	noSuchTable     = 1146
)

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

func queryLinkedIDs(ctx context.Context, query string, args ...any) ([]string, error) {
	var linkedIDs []string
	err := queryCDR(ctx, func(rows *sql.Rows) error {
		var linkedID string
		if err := rows.Scan(&linkedID); err != nil {
			return err
		}
		linkedIDs = append(linkedIDs, linkedID)
		return nil
	}, query, args...)
	return linkedIDs, err
}

func linkedIDsOf(ctx context.Context, uniqueID string) ([]string, error) {
	return queryLinkedIDs(ctx, "SELECT DISTINCT linkedid FROM cdr WHERE uniqueid = ? AND linkedid <> ''", uniqueID)
}

func callsWithUnansweredRings(ctx context.Context, startedSince, endedSince, endedBy time.Time) ([]string, error) {
	return queryLinkedIDs(ctx, `SELECT linkedid FROM cdr WHERE calldate >= FROM_UNIXTIME(?) AND linkedid <> ''
		GROUP BY linkedid
		HAVING MAX(UNIX_TIMESTAMP(calldate) + duration) BETWEEN ? AND ?
		AND MAX(disposition = 'NO ANSWER' AND (dstchannel LIKE 'PJSIP/%' OR dstchannel LIKE 'SIP/%')) = 1
		ORDER BY MIN(calldate), linkedid`, startedSince.Unix(), endedSince.Unix(), endedBy.Unix())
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

func declinedChannels(ctx context.Context, linkedID string) (map[string]bool, error) {
	declined := map[string]bool{}
	err := queryCDR(ctx, func(rows *sql.Rows) error {
		var channel, extra string
		if err := rows.Scan(&channel, &extra); err != nil {
			return err
		}
		var hangup struct {
			Cause int `json:"hangupcause"`
		}
		if json.Unmarshal([]byte(extra), &hangup) == nil && hangup.Cause == declinedCause {
			declined[channel] = true
		}
		return nil
	}, "SELECT channame, extra FROM cel WHERE linkedid = ? AND eventtype = 'HANGUP'", linkedID)
	return declined, err
}

func markDeclined(ctx context.Context, linkedID string, rows []CDRRow) ([]CDRRow, error) {
	declined, err := declinedChannels(ctx, linkedID)
	if err != nil {
		if ctx.Err() != nil || connectionLost(ctx, err) {
			return nil, err
		}
		var failure *mysql.MySQLError
		if !errors.As(err, &failure) || failure.Number != noSuchTable {
			logError(fmt.Sprintf("cannot read the events of call %q", linkedID), err)
		}
		return rows, nil
	}
	marked := slices.Clone(rows)
	for i, row := range marked {
		if row.Disposition == "NO ANSWER" && declined[row.DstChannel] {
			marked[i].Disposition = "BUSY"
		}
	}
	return marked, nil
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
