/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package socket

import (
	"context"
	"encoding/json"
	"fmt"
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
		user.enqueueNotification(pending)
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

func (u *UserConnection) enqueueNotification(pending pendingNotification) {
	u.outbox.mutex.Lock()
	defer u.outbox.mutex.Unlock()

	if u.outbox.closed {
		return
	}
	if len(u.outbox.pending) >= maxPendingNotifications {
		logs.Log(fmt.Sprintf("[WARNING][NOTIFICATIONS] too many pending notifications for %s, closing the connection", u.Username))
		u.outbox.closed = true
		u.outbox.pending = nil
		go u.Conn.Close()
		return
	}
	u.outbox.pending = append(u.outbox.pending, pending)
	if !u.outbox.draining {
		u.outbox.draining = true
		go u.drainNotifications()
	}
}

func (u *UserConnection) drainNotifications() {
	for {
		u.outbox.mutex.Lock()
		if len(u.outbox.pending) == 0 {
			u.outbox.draining = false
			u.outbox.mutex.Unlock()
			return
		}
		pending := u.outbox.pending[0]
		u.outbox.pending = u.outbox.pending[1:]
		u.outbox.mutex.Unlock()

		if err := u.writeNotification(pending); err != nil {
			logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] cannot send a notification to %s: %v", u.Username, err))
			u.outbox.mutex.Lock()
			u.outbox.closed = true
			u.outbox.pending = nil
			u.outbox.mutex.Unlock()
			u.Conn.Close()
		}
	}
}

func (u *UserConnection) writeNotification(pending pendingNotification) error {
	payload := pending.payload
	if payload.Alert {
		version := ""
		if pending.nethlinkConnected && u.Audience != audienceNethlink {
			version = pending.version()
		}
		payload.Alert = shouldAlert(u.Audience, pending.nethlinkConnected, version, payload.Notification.Type)
	}

	message, err := json.Marshal([]interface{}{"notification", payload})
	if err != nil {
		return err
	}

	u.writeMutex.Lock()
	defer u.writeMutex.Unlock()
	if err := u.Conn.SetWriteDeadline(time.Now().Add(pending.writeTimeout)); err != nil {
		return err
	}
	defer u.Conn.SetWriteDeadline(time.Time{})
	return u.Conn.WriteMessage(websocket.TextMessage, append([]byte("42"), message...))
}

func shouldAlert(audience string, nethlinkConnected bool, nethlinkVersion string, t notifications.Type) bool {
	if audience == audienceNethlink || !nethlinkConnected {
		return true
	}
	if versionAtLeast(nethlinkVersion, minNethlinkVersion) {
		return false
	}
	return t == notifications.TypeVoicemail || t == notifications.TypeTranscriptionReady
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
