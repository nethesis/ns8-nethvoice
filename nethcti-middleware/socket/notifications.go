/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package socket

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/notifications"
	"github.com/nethesis/nethcti-middleware/store"
)

const (
	audienceNethlink        = "nethlink"
	minNethlinkVersion      = "1.9.0"
	maxPendingNotifications = 64
	versionTimeout          = 5 * time.Second
)

var (
	nethlinkVersion          = store.NethlinkVersion
	notificationWriteTimeout = 10 * time.Second
)

type outbox struct {
	mutex    sync.Mutex
	pending  []pendingNotification
	draining bool
	closed   bool
}

type pendingNotification struct {
	recipient         *UserConnection
	payload           notificationPayload
	nethlinkConnected bool
	version           func() string
	writeTimeout      time.Duration
}

type notificationPayload struct {
	Action       notifications.Action        `json:"action"`
	Notification *notifications.Notification `json:"notification,omitempty"`
	UnreadCount  int                         `json:"unread_count"`
	Alert        bool                        `json:"alert"`
}

type preferencesPayload struct {
	notificationPayload
	Notification *notifications.Notification `json:"notification"`
}

func BroadcastNotification(ev notifications.Event) {
	targets, nethlinkConnected := connManager.connectionsOfUser(ev.Username)
	if len(targets) == 0 {
		return
	}

	pending := pendingNotification{
		payload: notificationPayload{
			Action:      ev.Action,
			UnreadCount: ev.UnreadCount,
			Alert:       ev.Alert && ev.Action == notifications.ActionCreated && ev.Notification != nil,
		},
		nethlinkConnected: nethlinkConnected,
		version:           versionReader(ev.Username, nethlinkVersion),
		writeTimeout:      notificationWriteTimeout,
	}
	if ev.Notification != nil {
		notification := *ev.Notification
		pending.payload.Notification = &notification
	}

	for _, user := range targets {
		pending.recipient = user
		user.writer.enqueueNotification(pending)
	}
}

func (cm *ConnectionManager) connectionsOfUser(username string) ([]*UserConnection, bool) {
	cm.mutex.RLock()
	defer cm.mutex.RUnlock()

	var targets []*UserConnection
	nethlinkConnected := false
	for _, user := range cm.connections {
		if username == "" || !strings.EqualFold(user.Username, username) {
			continue
		}
		targets = append(targets, user)
		nethlinkConnected = nethlinkConnected || user.Audience == audienceNethlink
	}
	return targets, nethlinkConnected
}

func versionReader(username string, lookup func(context.Context, string) (string, error)) func() string {
	return sync.OnceValue(func() string {
		ctx, cancel := context.WithTimeout(context.Background(), versionTimeout)
		defer cancel()
		version, err := lookup(ctx, username)
		if err != nil {
			logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] cannot read the NethLink version of %s: %v", username, err))
			return ""
		}
		return version
	})
}

func (w *connWriter) enqueueNotification(pending pendingNotification) {
	w.outbox.mutex.Lock()
	defer w.outbox.mutex.Unlock()

	if w.outbox.closed {
		return
	}
	if len(w.outbox.pending) >= maxPendingNotifications {
		logs.Log(fmt.Sprintf("[WARNING][NOTIFICATIONS] too many pending notifications for %s, closing the connection", pending.recipient.Username))
		w.outbox.closed = true
		w.outbox.pending = nil
		go w.conn.Close()
		return
	}
	w.outbox.pending = append(w.outbox.pending, pending)
	if !w.outbox.draining {
		w.outbox.draining = true
		go w.drainNotifications()
	}
}

func (w *connWriter) drainNotifications() {
	for {
		w.outbox.mutex.Lock()
		if len(w.outbox.pending) == 0 {
			w.outbox.draining = false
			w.outbox.mutex.Unlock()
			return
		}
		pending := w.outbox.pending[0]
		w.outbox.pending = w.outbox.pending[1:]
		w.outbox.mutex.Unlock()

		w.deliver(pending)
	}
}

func (w *connWriter) deliver(pending pendingNotification) {
	username := pending.recipient.Username
	defer func() {
		if failure := recover(); failure != nil {
			logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] panic while sending a notification to %s: %v\n%s", username, failure, debug.Stack()))
		}
	}()
	if err := w.writeNotification(pending); err != nil {
		if w.shutdown() && !connectionClosed(err) {
			logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] cannot send a notification to %s: %v", username, err))
		}
		w.conn.Close()
	}
}

func (w *connWriter) writeNotification(pending pendingNotification) error {
	recipient := pending.recipient
	payload := pending.payload
	if payload.Alert {
		version := ""
		if pending.nethlinkConnected && recipient.Audience != audienceNethlink {
			version = pending.version()
		}
		payload.Alert = shouldAlert(recipient.Audience, pending.nethlinkConnected, version, payload.Notification.Type)
	}

	var content interface{} = payload
	if payload.Action == notifications.ActionPreferencesUpdated {
		content = preferencesPayload{notificationPayload: payload}
	}
	message, err := json.Marshal([]interface{}{"notification", content})
	if err != nil {
		return err
	}

	w.mutex.Lock()
	defer w.mutex.Unlock()
	if !w.loggedInAs(recipient.Username) {
		return nil
	}
	if err := w.conn.SetWriteDeadline(time.Now().Add(pending.writeTimeout)); err != nil {
		return err
	}
	defer w.conn.SetWriteDeadline(time.Time{})
	return w.conn.WriteMessage(websocket.TextMessage, append([]byte("42"), message...))
}

func shouldAlert(audience string, nethlinkConnected bool, nethlinkVersion string, t notifications.Type) bool {
	if audience == audienceNethlink || !nethlinkConnected {
		return true
	}
	if versionAtLeast(nethlinkVersion, minNethlinkVersion) {
		return false
	}
	return t != notifications.TypeMissedCall
}

func versionAtLeast(version, minimum string) bool {
	current, ok := parseVersion(version)
	if !ok {
		return false
	}
	required, ok := parseVersion(minimum)
	return ok && slices.Compare(current, required) >= 0
}

func parseVersion(version string) ([]int, bool) {
	core, _, _ := strings.Cut(version, "-")
	core, _, _ = strings.Cut(core, "+")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return nil, false
	}
	numbers := make([]int, len(parts))
	for i, part := range parts {
		number, err := strconv.Atoi(part)
		if err != nil || number < 0 {
			return nil, false
		}
		numbers[i] = number
	}
	return numbers, true
}

func audienceOf(claims jwtv5.MapClaims) string {
	audiences, err := claims.GetAudience()
	if err != nil || len(audiences) == 0 {
		return ""
	}
	if slices.Contains(audiences, audienceNethlink) {
		return audienceNethlink
	}
	return audiences[0]
}
