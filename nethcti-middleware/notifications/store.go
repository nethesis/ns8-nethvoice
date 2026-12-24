/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/nethesis/nethcti-middleware/db"
)

const (
	defaultLimit  = 30
	maxLimit      = 100
	retentionDays = 30
	columns       = "id, type, data, created_at, read_at IS NOT NULL"
)

var categories = map[string][]Type{
	"calls":     {TypeMissedCall},
	"voicemail": {TypeVoicemail},
	"ai":        {TypeSummaryReady, TypeTranscriptionReady},
}

func database() (*sql.DB, error) {
	conn := db.GetDB()
	if conn == nil {
		return nil, errors.New("database not initialized")
	}
	return conn, nil
}

func scanNotification(row interface{ Scan(...any) error }) (Notification, error) {
	var n Notification
	var data []byte
	if err := row.Scan(&n.ID, &n.Type, &data, &n.CreatedAt, &n.Read); err != nil {
		return Notification{}, err
	}
	if err := json.Unmarshal(data, &n.Data); err != nil {
		return Notification{}, fmt.Errorf("notification %d: %w", n.ID, err)
	}
	n.CreatedAt = n.CreatedAt.UTC()
	return n, nil
}

func queryNotifications(ctx context.Context, conn *sql.DB, query string, args ...any) ([]Notification, error) {
	rows, err := conn.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	found := []Notification{}
	for rows.Next() {
		n, err := scanNotification(rows)
		if err != nil {
			return nil, err
		}
		found = append(found, n)
	}
	return found, rows.Err()
}

func queryOne(ctx context.Context, conn *sql.DB, condition string, args ...any) (Notification, error) {
	n, err := scanNotification(conn.QueryRowContext(ctx,
		"SELECT "+columns+" FROM notifications WHERE dismissed_at IS NULL AND "+condition, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return Notification{}, ErrNotFound
	}
	return n, err
}

func exec(ctx context.Context, query string, args ...any) (int64, error) {
	conn, err := database()
	if err != nil {
		return 0, err
	}
	result, err := conn.ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func Create(ctx context.Context, n NewNotification) (Notification, bool, error) {
	conn, err := database()
	if err != nil {
		return Notification{}, false, err
	}
	data, err := json.Marshal(n.Data)
	if err != nil {
		return Notification{}, false, err
	}
	createdAt := n.CreatedAt.UTC().Truncate(time.Second)
	result, err := conn.ExecContext(ctx,
		"INSERT IGNORE INTO notifications (username, type, dedupe_key, data, created_at) VALUES (?, ?, ?, ?, ?)",
		n.Username, n.Type, n.DedupeKey, string(data), createdAt)
	if err != nil {
		return Notification{}, false, err
	}
	affected, err := result.RowsAffected()
	if err != nil || affected == 0 {
		return Notification{}, false, err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return Notification{}, false, err
	}
	return Notification{ID: id, Type: n.Type, Data: n.Data, CreatedAt: createdAt}, true, nil
}

func parseCursor(cursor string) (time.Time, int64, error) {
	epochPart, idPart, found := strings.Cut(cursor, "-")
	epoch, epochErr := strconv.ParseInt(epochPart, 10, 64)
	id, idErr := strconv.ParseInt(idPart, 10, 64)
	if !found || epochErr != nil || idErr != nil || epoch < 0 || id < 0 {
		return time.Time{}, 0, ErrInvalidCursor
	}
	return time.Unix(epoch, 0).UTC(), id, nil
}

func List(ctx context.Context, username, category, cursor string, limit int) (Page, error) {
	if limit <= 0 {
		limit = defaultLimit
	}
	limit = min(limit, maxLimit)

	query := "SELECT " + columns + " FROM notifications WHERE username = ? AND dismissed_at IS NULL"
	args := []any{username}
	if category != "" {
		types, ok := categories[category]
		if !ok {
			return Page{}, ErrInvalidCategory
		}
		query += " AND type IN (?" + strings.Repeat(", ?", len(types)-1) + ")"
		for _, t := range types {
			args = append(args, t)
		}
	}
	if cursor != "" {
		createdAt, id, err := parseCursor(cursor)
		if err != nil {
			return Page{}, err
		}
		query += " AND (created_at < ? OR (created_at = ? AND id < ?))"
		args = append(args, createdAt, createdAt, id)
	}
	query += " ORDER BY created_at DESC, id DESC LIMIT ?"
	args = append(args, limit+1)

	conn, err := database()
	if err != nil {
		return Page{}, err
	}
	found, err := queryNotifications(ctx, conn, query, args...)
	if err != nil {
		return Page{}, err
	}
	page := Page{Notifications: found}
	if len(found) > limit {
		page.Notifications = found[:limit]
		last := page.Notifications[limit-1]
		page.NextCursor = fmt.Sprintf("%d-%d", last.CreatedAt.Unix(), last.ID)
	}
	page.UnreadCount, err = UnreadCount(ctx, username)
	if err != nil {
		return Page{}, err
	}
	return page, nil
}

func UnreadCount(ctx context.Context, username string) (int, error) {
	conn, err := database()
	if err != nil {
		return 0, err
	}
	var count int
	err = conn.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM notifications WHERE username = ? AND dismissed_at IS NULL AND read_at IS NULL",
		username).Scan(&count)
	return count, err
}

func Get(ctx context.Context, username string, id int64) (Notification, error) {
	conn, err := database()
	if err != nil {
		return Notification{}, err
	}
	return queryOne(ctx, conn, "id = ? AND username = ?", id, username)
}

func SetRead(ctx context.Context, username string, id int64, read bool) (Notification, error) {
	query := "UPDATE notifications SET read_at = NULL WHERE id = ? AND username = ? AND dismissed_at IS NULL"
	args := []any{id, username}
	if read {
		query = "UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND username = ? AND dismissed_at IS NULL"
		args = []any{time.Now().UTC(), id, username}
	}
	if _, err := exec(ctx, query, args...); err != nil {
		return Notification{}, err
	}
	return Get(ctx, username, id)
}

func MarkAllRead(ctx context.Context, username string) error {
	_, err := exec(ctx,
		"UPDATE notifications SET read_at = ? WHERE username = ? AND dismissed_at IS NULL AND read_at IS NULL",
		time.Now().UTC(), username)
	return err
}

func Dismiss(ctx context.Context, username string, id int64) error {
	affected, err := exec(ctx,
		"UPDATE notifications SET dismissed_at = ? WHERE id = ? AND username = ? AND dismissed_at IS NULL",
		time.Now().UTC(), id, username)
	if err == nil && affected == 0 {
		return ErrNotFound
	}
	return err
}

func DismissAll(ctx context.Context, username string) error {
	_, err := exec(ctx,
		"UPDATE notifications SET dismissed_at = ? WHERE username = ? AND dismissed_at IS NULL",
		time.Now().UTC(), username)
	return err
}

func MarkMailboxRead(ctx context.Context, username, mailbox string) ([]Notification, error) {
	conn, err := database()
	if err != nil {
		return nil, err
	}
	unread, err := queryNotifications(ctx, conn,
		"SELECT "+columns+" FROM notifications WHERE username = ? AND type = ? AND dismissed_at IS NULL AND read_at IS NULL"+
			" AND JSON_VALUE(data, '$.mailbox') = ? ORDER BY created_at DESC, id DESC",
		username, TypeVoicemail, mailbox)
	if err != nil {
		return nil, err
	}
	changed := []Notification{}
	for _, n := range unread {
		affected, err := exec(ctx, "UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL", time.Now().UTC(), n.ID)
		if err != nil {
			return changed, err
		}
		if affected > 0 {
			n.Read = true
			changed = append(changed, n)
		}
	}
	return changed, nil
}

func FindByKey(ctx context.Context, username string, t Type, key string) (Notification, error) {
	conn, err := database()
	if err != nil {
		return Notification{}, err
	}
	return queryOne(ctx, conn, "username = ? AND type = ? AND dedupe_key = ?", username, t, key)
}

func Exists(ctx context.Context, username string, t Type, key string) (bool, error) {
	conn, err := database()
	if err != nil {
		return false, err
	}
	var exists bool
	err = conn.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM notifications WHERE username = ? AND type = ? AND dedupe_key = ?)",
		username, t, key).Scan(&exists)
	return exists, err
}

func Holders(ctx context.Context, t Type, key string) ([]string, error) {
	conn, err := database()
	if err != nil {
		return nil, err
	}
	rows, err := conn.QueryContext(ctx,
		"SELECT username FROM notifications WHERE type = ? AND dedupe_key = ? AND dismissed_at IS NULL ORDER BY username", t, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var usernames []string
	for rows.Next() {
		var username string
		if err := rows.Scan(&username); err != nil {
			return nil, err
		}
		usernames = append(usernames, username)
	}
	return usernames, rows.Err()
}

const callerWithin = "username = ? AND type = ? AND created_at BETWEEN ? AND ? AND "

func LatestFromCaller(ctx context.Context, username string, t Type, name, number string, from, to time.Time) (Notification, error) {
	conn, err := database()
	if err != nil {
		return Notification{}, err
	}
	return queryOne(ctx, conn, callerWithin+"JSON_VALUE(data, '$.number') IN (?, ?) ORDER BY created_at DESC, id DESC LIMIT 1",
		username, t, from.UTC(), to.UTC(), number, cmp.Or(number, name))
}

func ReceivedFromNumber(ctx context.Context, username string, t Type, number string, from, to time.Time) (bool, error) {
	conn, err := database()
	if err != nil {
		return false, err
	}
	var received bool
	err = conn.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM notifications WHERE "+callerWithin+
		"(JSON_VALUE(data, '$.number') = ? OR (JSON_VALUE(data, '$.number') = '' AND JSON_VALUE(data, '$.name') = ?)))",
		username, t, from.UTC(), to.UTC(), number, number).Scan(&received)
	return received, err
}

func DeleteExpired(ctx context.Context) error {
	_, err := exec(ctx, "DELETE FROM notifications WHERE created_at < ?", time.Now().UTC().AddDate(0, 0, -retentionDays))
	return err
}
