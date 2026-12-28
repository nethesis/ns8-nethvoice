/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/store"
)

type Action string

const (
	ActionCreated            Action = "created"
	ActionUpdated            Action = "updated"
	ActionRemoved            Action = "removed"
	ActionReadAll            Action = "read_all"
	ActionCleared            Action = "cleared"
	ActionPreferencesUpdated Action = "preferences_updated"
)

const (
	voicemailWindow   = 5 * time.Minute
	callEndTolerance  = 10 * time.Second
	processingTimeout = 30 * time.Second
	maxPending        = 1000
	maxLookups        = 4
)

type Event struct {
	Username     string
	Action       Action
	Notification *Notification
	UnreadCount  int
	Alert        bool
}

type VoicemailMessage struct {
	Mailbox  string
	ID       int64
	CallerID string
	Duration int
	OrigTime int64
}

var (
	now             = time.Now
	publisher       atomic.Pointer[func(Event)]
	processing      = make(chan struct{}, 1)
	lookups         = make(chan struct{}, maxLookups)
	pendingEvents   = newDebouncer(3*time.Second, maxPending, resolveCall)
	pendingCalls    = newDebouncer(time.Second, maxPending, evaluateCall)
	bareNumberRegex = regexp.MustCompile(`^\+?[0-9*#]+$`)
)

func SetPublisher(fn func(Event)) {
	if fn == nil {
		publisher.Store(nil)
		return
	}
	publisher.Store(&fn)
}

func Publish(ctx context.Context, username string, action Action, n *Notification, alert bool) {
	publish := publisher.Load()
	if publish == nil {
		return
	}
	unread, err := UnreadCount(ctx, username)
	if err != nil {
		logError(fmt.Sprintf("cannot count unread notifications of %s", username), err)
		return
	}
	(*publish)(Event{Username: username, Action: action, Notification: n, UnreadCount: unread, Alert: alert})
}

func EnqueueCDR(uniqueID string) {
	if !pendingEvents.add(uniqueID) {
		logs.Log("[WARNING][NOTIFICATIONS] too many pending call events, event dropped")
	}
}

func resolveCall(uniqueID string) {
	linkedIDs, err := lookUpCall(uniqueID)
	if err != nil {
		logError(fmt.Sprintf("cannot find the call of event %q", uniqueID), err)
		return
	}
	if len(linkedIDs) == 0 {
		logs.Log(fmt.Sprintf("[WARNING][NOTIFICATIONS] no call record for event %q", uniqueID))
		return
	}
	for _, linkedID := range linkedIDs {
		if !pendingCalls.add(linkedID) {
			logs.Log("[WARNING][NOTIFICATIONS] too many pending calls, call dropped")
		}
	}
}

func lookUpCall(uniqueID string) ([]string, error) {
	lookups <- struct{}{}
	defer func() { <-lookups }()
	return linkedIDsOf(context.Background(), uniqueID)
}

func evaluateCall(linkedID string) {
	if err := ReconcileCall(context.Background(), linkedID, false); err != nil {
		logError(fmt.Sprintf("cannot evaluate call %q", linkedID), err)
	}
}

func logError(message string, err error) {
	logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] %s: %v", message, err))
}

func contained(task string, run func()) {
	defer func() {
		if failure := recover(); failure != nil {
			logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] panic while %s: %v\n%s", task, failure, debug.Stack()))
		}
	}()
	run()
}

func serialized(ctx context.Context, run func(ctx context.Context) error) error {
	select {
	case processing <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-processing }()

	ctx, cancel := context.WithTimeout(ctx, processingTimeout)
	defer cancel()
	return run(ctx)
}

func forEachUser(usernames []string, run func(username string) error) error {
	var failures []error
	for _, username := range usernames {
		if err := run(username); err != nil {
			failures = append(failures, fmt.Errorf("user %s: %w", username, err))
		}
	}
	return errors.Join(failures...)
}

func ReconcileCall(ctx context.Context, linkedID string, recovered bool) error {
	_, err := reconcileCall(ctx, linkedID, recovered)
	return err
}

func reconcileCall(ctx context.Context, linkedID string, recovered bool) (int, error) {
	created := 0
	err := serialized(ctx, func(ctx context.Context) error {
		rows, err := callRows(ctx, linkedID)
		if err != nil || !CallEnded(rows) {
			return err
		}
		holders, err := Holders(ctx, TypeMissedCall, linkedID)
		if err != nil {
			return err
		}

		owner := rememberOwners(store.UserByExtension)
		calls := EvaluateMissed(rows, owner)
		if len(calls) > 0 {
			marked, err := markDeclined(ctx, linkedID, rows)
			if err != nil {
				return err
			}
			calls = EvaluateMissed(marked, owner)
		}
		missed := map[string]MissedCall{}
		var added, outdated []string
		for _, call := range calls {
			missed[call.Username] = call
			if !slices.Contains(holders, call.Username) {
				added = append(added, call.Username)
			}
		}
		for _, username := range holders {
			if _, ok := missed[username]; !ok && ownsRungDevice(rows, username, owner) {
				outdated = append(outdated, username)
			}
		}

		return errors.Join(
			forEachUser(outdated, func(username string) error {
				n, err := FindByKey(ctx, username, TypeMissedCall, linkedID)
				if errors.Is(err, ErrNotFound) {
					return nil
				}
				if err != nil {
					return err
				}
				return withdraw(ctx, username, n)
			}),
			forEachUser(added, func(username string) error {
				isNew, err := addMissedCall(ctx, rows, missed[username], recovered)
				if isNew {
					created++
				}
				return err
			}))
	})
	return created, err
}

func rememberOwners(owner func(ext string) (string, bool)) func(ext string) (string, bool) {
	known := map[string]string{}
	return func(ext string) (string, bool) {
		username, ok := known[ext]
		if !ok {
			username, _ = owner(ext)
			known[ext] = username
		}
		return username, username != ""
	}
}

func ownsRungDevice(rows []CDRRow, username string, owner func(ext string) (string, bool)) bool {
	return slices.ContainsFunc(rows, func(row CDRRow) bool {
		device, ok := deviceOwner(row, owner)
		return ok && device == username
	})
}

func addMissedCall(ctx context.Context, rows []CDRRow, call MissedCall, recovered bool) (bool, error) {
	preferences, err := GetPreferences(ctx, call.Username)
	if err != nil || !preferences.wantsMissedCall(call.Origin) {
		return false, err
	}
	if reachedVoicemail(rows) {
		until := call.RangAt.Add(voicemailWindow)
		if end := callEnd(rows).Add(callEndTolerance); end.Before(until) {
			until = end
		}
		replaced, err := ReceivedFromNumber(ctx, call.Username, TypeVoicemail, call.Number, call.RangAt, until)
		if err != nil || replaced {
			return false, err
		}
	}
	return createAndPublish(ctx, preferences, NewNotification{
		Username:  call.Username,
		Type:      TypeMissedCall,
		DedupeKey: rows[0].LinkedID,
		Data: Data{
			Number: call.Number, Name: callerName(call.Name, call.Number), LinkedID: rows[0].LinkedID,
			UniqueID: call.UniqueID, Origin: call.Origin, OriginNumber: call.OriginNumber,
		},
		CreatedAt: call.RangAt,
	}, recovered)
}

func (p Preferences) wantsMissedCall(origin string) bool {
	switch origin {
	case "group":
		return p.Types[TypeMissedCall].Enabled && p.MissedCallGroups
	case "queue":
		return p.Types[TypeMissedCall].Enabled && p.MissedCallQueues
	default:
		return p.Types[TypeMissedCall].Enabled
	}
}

func createAndPublish(ctx context.Context, preferences Preferences, n NewNotification, recovered bool) (bool, error) {
	created, isNew, err := Create(ctx, n)
	if err != nil || !isNew {
		return false, err
	}
	Publish(ctx, n.Username, ActionCreated, &created, preferences.Types[n.Type].Alert && !recovered)
	return true, nil
}

func withdraw(ctx context.Context, username string, n Notification) error {
	err := Dismiss(ctx, username, n.ID)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	Publish(ctx, username, ActionRemoved, &n, false)
	return nil
}

func HandleVoicemailNew(ctx context.Context, m VoicemailMessage) error {
	leftAt := time.Unix(m.OrigTime, 0).UTC()
	endedAt := leftAt.Add(time.Duration(m.Duration) * time.Second)
	if now().Sub(endedAt) > voicemailWindow || leftAt.Sub(now()) > voicemailWindow {
		return nil
	}
	name, number := parseCallerID(m.CallerID)

	return serialized(ctx, func(ctx context.Context) error {
		return forEachUser(store.UsersByVoicemail(m.Mailbox), func(username string) error {
			preferences, err := GetPreferences(ctx, username)
			if err != nil || !preferences.Types[TypeVoicemail].Enabled {
				return err
			}
			_, err = createAndPublish(ctx, preferences, NewNotification{
				Username:  username,
				Type:      TypeVoicemail,
				DedupeKey: strconv.FormatInt(m.ID, 10),
				Data:      Data{Number: number, Name: name, Mailbox: m.Mailbox, VoicemailID: m.ID, Duration: m.Duration},
				CreatedAt: leftAt,
			}, false)
			if err != nil {
				return err
			}
			return withdrawReplacedCall(ctx, username, name, number, leftAt)
		})
	})
}

func withdrawReplacedCall(ctx context.Context, username, name, number string, leftAt time.Time) error {
	call, err := LatestFromCaller(ctx, username, TypeMissedCall, name, number, leftAt.Add(-voicemailWindow), leftAt)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	rows, err := callRows(ctx, call.Data.LinkedID)
	if err != nil {
		return err
	}
	if leftAt.After(callEnd(rows).Add(callEndTolerance)) {
		return nil
	}
	return withdraw(ctx, username, call)
}

func HandleVoicemailUpdate(ctx context.Context, mailbox string, newCount int) error {
	if newCount > 0 {
		return nil
	}
	return serialized(ctx, func(ctx context.Context) error {
		return forEachUser(store.UsersByVoicemail(mailbox), func(username string) error {
			changed, err := MarkMailboxRead(ctx, username, mailbox)
			for _, n := range changed {
				Publish(ctx, username, ActionUpdated, &n, false)
			}
			return err
		})
	})
}

func parseCallerID(callerID string) (string, string) {
	callerID = strings.TrimSpace(callerID)
	if bareNumberRegex.MatchString(callerID) {
		return "", callerID
	}
	name, number := callerID, ""
	if open := strings.LastIndex(callerID, "<"); open >= 0 && strings.HasSuffix(callerID, ">") {
		name = callerID[:open]
		number = strings.TrimSpace(callerID[open+1 : len(callerID)-1])
	}
	return callerName(strings.Trim(strings.TrimSpace(name), `"`), number), number
}

func callerName(name, number string) string {
	if name == number {
		return ""
	}
	return name
}
