/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/store"
)

const (
	transcriptCapability = "nethvoice_cti.satellite_stt"
	transcriptWindow     = 2 * time.Minute
	satelliteTimeout     = 5 * time.Second
)

type Transcript struct {
	ID                                       int64
	UniqueID, LinkedID, SrcNumber, DstNumber string
	HasSummary                               bool
	UpdatedAt                                time.Time
}

type ParticipantCheck func(uniqueID, linkedID string, numbers []string) (bool, error)

var (
	errSatelliteUnavailable = errors.New("satellite database not available")

	transcriptInterval = 10 * time.Second
	readTranscripts    = queryTranscripts
	participantCheck   atomic.Pointer[ParticipantCheck]
	missingCheckLogged atomic.Bool
)

func SetParticipantCheck(fn ParticipantCheck) {
	missingCheckLogged.Store(false)
	if fn == nil {
		participantCheck.Store(nil)
		return
	}
	participantCheck.Store(&fn)
}

func queryTranscripts(ctx context.Context, createdSince time.Time, window time.Duration) ([]Transcript, error) {
	conn := db.GetSatelliteDB()
	if conn == nil {
		return nil, errSatelliteUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, satelliteTimeout)
	defer cancel()

	rows, err := conn.QueryContext(ctx, `SELECT id, uniqueid, COALESCE(btrim(linkedid), ''), COALESCE(btrim(src_number), ''),
		COALESCE(btrim(dst_number), ''), COALESCE(btrim(summary), '') <> '', updated_at::timestamptz
		FROM transcripts
		WHERE id > COALESCE((SELECT id FROM transcripts WHERE created_at < now() - interval '24 hours' ORDER BY id DESC LIMIT 1), 0)
		AND state = 'done' AND deleted_at IS NULL
		AND (btrim(src_number) <> '' OR btrim(dst_number) <> '')
		AND created_at >= GREATEST(now() - interval '24 hours', to_timestamp($1::bigint))
		AND updated_at >= now() - make_interval(secs => $2::bigint)
		AND (btrim(summary) <> '' OR btrim(cleaned_transcription) <> '' OR btrim(raw_transcription) <> '')
		ORDER BY updated_at, id`, createdSince.Unix(), int64(window/time.Second))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var found []Transcript
	for rows.Next() {
		var tr Transcript
		if err := rows.Scan(&tr.ID, &tr.UniqueID, &tr.LinkedID, &tr.SrcNumber, &tr.DstNumber, &tr.HasSummary, &tr.UpdatedAt); err != nil {
			return nil, err
		}
		found = append(found, tr)
	}
	return found, rows.Err()
}

func HandleTranscript(ctx context.Context, tr Transcript, recovered bool) error {
	if tr.SrcNumber == "" && tr.DstNumber == "" {
		return nil
	}
	check := participantCheck.Load()
	if check == nil {
		if !missingCheckLogged.Swap(true) {
			logs.Log("[WARNING][NOTIFICATIONS] no participant check registered, transcripts are not notified")
		}
		return nil
	}
	if tr.LinkedID == "" {
		linkedIDs, err := linkedIDsOf(ctx, tr.UniqueID)
		if err != nil {
			return err
		}
		if len(linkedIDs) > 0 {
			tr.LinkedID = linkedIDs[0]
		}
	}
	candidates, err := transcriptCandidates(ctx, tr)
	if err != nil {
		return err
	}
	return forEachUser(candidates, func(username string) error {
		return notifyParticipant(ctx, tr, username, *check, recovered)
	})
}

func transcriptCandidates(ctx context.Context, tr Transcript) ([]string, error) {
	parties := store.UsersByNumbers([]string{tr.SrcNumber, tr.DstNumber})
	if len(parties) > 0 || tr.LinkedID == "" {
		return parties, nil
	}
	rows, err := callRows(ctx, tr.LinkedID)
	if err != nil {
		return nil, err
	}
	var numbers []string
	for _, row := range rows {
		if row.Disposition == "ANSWERED" {
			numbers = append(numbers, row.CNum, row.Src, row.Dst, deviceNumber(row.Channel), deviceNumber(row.DstChannel))
		}
	}
	slices.Sort(numbers)
	return store.UsersByNumbers(slices.Compact(numbers)), nil
}

func notifyParticipant(ctx context.Context, tr Transcript, username string, check ParticipantCheck, recovered bool) error {
	capabilities, err := store.GetUserCapabilities(username)
	if err != nil {
		logError(fmt.Sprintf("cannot read the permissions of %s", username), err)
		return nil
	}
	if !capabilities[transcriptCapability] {
		return nil
	}
	_, own, err := store.GetUserDisplayInfo(username)
	if err != nil {
		logError(fmt.Sprintf("cannot read the numbers of %s", username), err)
		return nil
	}
	preferences, err := GetPreferences(ctx, username)
	if err != nil {
		return err
	}
	ready := TypeTranscriptionReady
	if tr.HasSummary {
		ready = TypeSummaryReady
	}
	if !preferences.Types[ready].Enabled {
		return nil
	}
	key := cmp.Or(tr.UniqueID, strconv.FormatInt(tr.ID, 10))
	if notified, err := transcriptNotified(ctx, username, key); err != nil || notified {
		return err
	}
	if took, err := check(tr.UniqueID, tr.LinkedID, own); err != nil || !took {
		return err
	}

	number := counterpart(tr, own)
	return serialized(ctx, func(ctx context.Context) error {
		if notified, err := transcriptNotified(ctx, username, key); err != nil || notified {
			return err
		}
		_, err := createAndPublish(ctx, preferences, NewNotification{
			Username:  username,
			Type:      ready,
			DedupeKey: key,
			Data: Data{
				Number: number, Name: colleagueName(number), LinkedID: tr.LinkedID, UniqueID: tr.UniqueID, TranscriptID: tr.ID,
			},
			CreatedAt: tr.UpdatedAt,
		}, recovered)
		return err
	})
}

func transcriptNotified(ctx context.Context, username, key string) (bool, error) {
	for _, t := range []Type{TypeSummaryReady, TypeTranscriptionReady} {
		if exists, err := Exists(ctx, username, t, key); err != nil || exists {
			return exists, err
		}
	}
	return false, nil
}

func counterpart(tr Transcript, own []string) string {
	for _, number := range []string{tr.SrcNumber, tr.DstNumber} {
		if number != "" && !slices.Contains(own, number) {
			return number
		}
	}
	return ""
}

func colleagueName(number string) string {
	username, ok := store.UserByExtension(number)
	if !ok {
		return ""
	}
	name, _, err := store.GetUserDisplayInfo(username)
	if err != nil {
		logError(fmt.Sprintf("cannot read the name of %s", username), err)
		return ""
	}
	return name
}

type transcriptChecker struct {
	sweep
	handled   map[int64]time.Time
	lastError string
}

func (c *transcriptChecker) run(ctx context.Context) {
	if !store.UsersLoaded() {
		return
	}
	err := c.check(ctx)
	if ctx.Err() != nil || errors.Is(err, errSatelliteUnavailable) {
		return
	}
	if err == nil {
		c.lastError = ""
		return
	}
	if err.Error() != c.lastError {
		c.lastError = err.Error()
		logError("cannot check the transcripts", err)
	}
}

func (c *transcriptChecker) check(ctx context.Context) error {
	startedAt := now()
	oldest, err := c.oldest(ctx, startedAt)
	if err != nil {
		return err
	}
	transcripts, err := readTranscripts(ctx, oldest, startedAt.Sub(c.since(startedAt, transcriptWindow)))
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "42P01" {
		return errSatelliteUnavailable
	}
	if err != nil {
		return err
	}

	firstCheck := c.handled == nil
	handled := map[int64]time.Time{}
	var failures []error
	for _, tr := range transcripts {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !c.handled[tr.ID].Equal(tr.UpdatedAt) {
			recovered := firstCheck || startedAt.Sub(tr.UpdatedAt) > transcriptWindow
			var err error
			contained(fmt.Sprintf("evaluating transcript %d", tr.ID), func() { err = HandleTranscript(ctx, tr, recovered) })
			if err != nil {
				failures = append(failures, fmt.Errorf("transcript %d: %w", tr.ID, err))
				continue
			}
		}
		handled[tr.ID] = tr.UpdatedAt
	}
	c.handled = handled
	if len(failures) == 0 {
		c.completed = startedAt
	}
	return errors.Join(failures...)
}
