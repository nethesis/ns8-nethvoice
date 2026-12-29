/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/notifications"
	"github.com/nethesis/nethcti-middleware/store"
)

const (
	maxPendingVoicemailEvents = 100
	voicemailEventTimeout     = time.Minute
)

var (
	listNotificationsFunc           = notifications.List
	getNotificationFunc             = notifications.Get
	setNotificationReadFunc         = notifications.SetRead
	markAllNotificationsReadFunc    = notifications.MarkAllRead
	dismissNotificationFunc         = notifications.Dismiss
	dismissAllNotificationsFunc     = notifications.DismissAll
	getNotificationPreferencesFunc  = notifications.GetPreferences
	saveNotificationPreferencesFunc = notifications.SavePreferences
	publishNotificationFunc         = notifications.Publish
	enqueueCDRFunc                  = notifications.EnqueueCDR
	handleVoicemailNewFunc          = notifications.HandleVoicemailNew
	handleVoicemailUpdateFunc       = notifications.HandleVoicemailUpdate

	voicemailEvents      = make(chan func(), maxPendingVoicemailEvents)
	startVoicemailWorker sync.Once
)

type notificationEvent struct {
	Event    string `json:"event"`
	UniqueID string `json:"uniqueid"`
	Mailbox  string `json:"mailbox"`
	ID       int64  `json:"id"`
	CallerID string `json:"callerid"`
	Duration int    `json:"duration"`
	OrigTime int64  `json:"origtime"`
	NewCount *int   `json:"new_count"`
}

func UserTookPartInCall(uniqueID, linkedID string, phoneNumbers []string) (bool, error) {
	resolved, _, ok, err := resolveAuthorizedUniqueIDFull(uniqueID, linkedID, phoneNumbers)
	if err != nil {
		return false, err
	}
	return ok && resolved == uniqueID, nil
}

func ListNotifications(c *gin.Context) {
	username, ok := notificationUser(c)
	if !ok {
		return
	}
	limit := 0
	if value := c.Query("limit"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil {
			respondNotification(c, http.StatusBadRequest, "invalid limit", nil)
			return
		}
		limit = parsed
	}
	page, err := listNotificationsFunc(c.Request.Context(), username, c.Query("category"), c.Query("cursor"), limit)
	if err != nil {
		respondNotificationError(c, err)
		return
	}
	respondNotification(c, http.StatusOK, "success", page)
}

func UpdateNotification(c *gin.Context) {
	username, id, ok := notificationTarget(c)
	if !ok {
		return
	}
	var request struct {
		Read *bool `json:"read"`
	}
	if err := decodeNotificationBody(c, &request); err != nil || request.Read == nil {
		respondNotification(c, http.StatusBadRequest, "read is required", nil)
		return
	}
	n, err := setNotificationReadFunc(c.Request.Context(), username, id, *request.Read)
	if err != nil {
		respondNotificationError(c, err)
		return
	}
	publishNotificationChange(c, username, notifications.ActionUpdated, &n)
	respondNotification(c, http.StatusOK, "success", n)
}

func ReadAllNotifications(c *gin.Context) {
	changeAllNotifications(c, markAllNotificationsReadFunc, notifications.ActionReadAll)
}

func ClearNotifications(c *gin.Context) {
	changeAllNotifications(c, dismissAllNotificationsFunc, notifications.ActionCleared)
}

func DeleteNotification(c *gin.Context) {
	username, id, ok := notificationTarget(c)
	if !ok {
		return
	}
	n, err := getNotificationFunc(c.Request.Context(), username, id)
	if err == nil {
		err = dismissNotificationFunc(c.Request.Context(), username, id)
	}
	if err != nil {
		respondNotificationError(c, err)
		return
	}
	publishNotificationChange(c, username, notifications.ActionRemoved, &n)
	respondNotification(c, http.StatusOK, "success", nil)
}

func GetNotificationPreferences(c *gin.Context) {
	username, ok := notificationUser(c)
	if !ok {
		return
	}
	respondNotificationPreferences(c, username)
}

func UpdateNotificationPreferences(c *gin.Context) {
	username, ok := notificationUser(c)
	if !ok {
		return
	}
	defaults := notifications.DefaultPreferences()
	request := &struct {
		*notifications.Preferences
		Types map[notifications.Type]json.RawMessage `json:"types"`
	}{Preferences: &defaults}
	if err := decodeNotificationBody(c, &request); err != nil || request == nil {
		respondNotification(c, http.StatusBadRequest, "invalid preferences", nil)
		return
	}
	preferences := request.Preferences
	for t, value := range request.Types {
		preference, known := preferences.Types[t]
		if !known {
			respondNotification(c, http.StatusBadRequest, "unknown notification type", nil)
			return
		}
		if string(value) == "null" || json.Unmarshal(value, &preference) != nil {
			respondNotification(c, http.StatusBadRequest, "invalid preferences", nil)
			return
		}
		preferences.Types[t] = preference
	}
	if err := preferences.Validate(); err != nil {
		respondNotification(c, http.StatusBadRequest, err.Error(), nil)
		return
	}
	if err := saveNotificationPreferencesFunc(c.Request.Context(), username, *preferences); err != nil {
		respondNotificationError(c, err)
		return
	}
	publishNotificationChange(c, username, notifications.ActionPreferencesUpdated, nil)
	respondNotificationPreferences(c, username)
}

func SaveUserSettings(c *gin.Context) {
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		respondNotification(c, http.StatusBadRequest, "invalid settings", nil)
		return
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	proxyV1RequestFunc(c, c.Request.URL.Path)
	if c.Writer.Status() != http.StatusOK || !bytes.Contains(body, []byte(notifications.SummarySetting)) {
		return
	}
	username, err := getUsernameFromContext(c)
	if err != nil {
		return
	}
	publishNotificationChange(c, store.CanonicalUsername(username), notifications.ActionPreferencesUpdated, nil)
}

func AdminNotificationEvent(c *gin.Context) {
	var event notificationEvent
	if err := decodeNotificationBody(c, &event); err != nil {
		respondNotification(c, http.StatusBadRequest, "invalid event", nil)
		return
	}
	switch {
	case event.Event == "cdr" && event.UniqueID != "":
		enqueueCDRFunc(event.UniqueID)
	case event.Event == "voicemail_new" && event.Mailbox != "" && event.ID > 0 && event.Duration >= 0 && event.OrigTime > 0:
		handle := handleVoicemailNewFunc
		message := notifications.VoicemailMessage{
			Mailbox: event.Mailbox, ID: event.ID, CallerID: event.CallerID, Duration: event.Duration, OrigTime: event.OrigTime,
		}
		queueVoicemailEvent(event.Event, func(ctx context.Context) error { return handle(ctx, message) })
	case event.Event == "voicemail_update" && event.Mailbox != "" && event.NewCount != nil && *event.NewCount >= 0:
		handle := handleVoicemailUpdateFunc
		queueVoicemailEvent(event.Event, func(ctx context.Context) error { return handle(ctx, event.Mailbox, *event.NewCount) })
	default:
		respondNotification(c, http.StatusBadRequest, "invalid event", nil)
		return
	}
	respondNotification(c, http.StatusAccepted, "accepted", nil)
}

func queueVoicemailEvent(name string, handle func(ctx context.Context) error) {
	if !store.UsersLoaded() {
		logs.Log(fmt.Sprintf("[WARNING][NOTIFICATIONS] users not loaded, a %s event cannot be notified", name))
	}
	startVoicemailWorker.Do(func() {
		go func() {
			for run := range voicemailEvents {
				run()
			}
		}()
	})
	run := func() {
		defer func() {
			if failure := recover(); failure != nil {
				logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] panic while processing a %s event: %v", name, failure))
			}
		}()
		ctx, cancel := context.WithTimeout(context.Background(), voicemailEventTimeout)
		defer cancel()
		if err := handle(ctx); err != nil {
			logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] cannot process a %s event: %v", name, err))
		}
	}
	select {
	case voicemailEvents <- run:
	default:
		logs.Log(fmt.Sprintf("[WARNING][NOTIFICATIONS] too many pending voicemail events, %s event dropped", name))
	}
}

func notificationUser(c *gin.Context) (string, bool) {
	username, err := getUsernameFromContext(c)
	if err != nil || strings.TrimSpace(username) == "" {
		respondNotification(c, http.StatusUnauthorized, "unauthorized", nil)
		return "", false
	}
	return store.CanonicalUsername(username), true
}

func decodeNotificationBody(c *gin.Context, target any) error {
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return err
	}
	return json.Unmarshal(body, target)
}

func notificationTarget(c *gin.Context) (string, int64, bool) {
	username, ok := notificationUser(c)
	if !ok {
		return "", 0, false
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		respondNotification(c, http.StatusBadRequest, "invalid notification id", nil)
		return "", 0, false
	}
	return username, id, true
}

func changeAllNotifications(c *gin.Context, change func(ctx context.Context, username string) error, action notifications.Action) {
	username, ok := notificationUser(c)
	if !ok {
		return
	}
	if err := change(c.Request.Context(), username); err != nil {
		respondNotificationError(c, err)
		return
	}
	publishNotificationChange(c, username, action, nil)
	respondNotification(c, http.StatusOK, "success", nil)
}

func publishNotificationChange(c *gin.Context, username string, action notifications.Action, n *notifications.Notification) {
	publishNotificationFunc(context.WithoutCancel(c.Request.Context()), username, action, n, false)
}

func respondNotificationPreferences(c *gin.Context, username string) {
	preferences, err := getNotificationPreferencesFunc(c.Request.Context(), username)
	if err != nil {
		respondNotificationError(c, err)
		return
	}
	respondNotification(c, http.StatusOK, "success", preferences)
}

func respondNotification(c *gin.Context, status int, message string, data any) {
	c.JSON(status, models.StatusOK{Code: status, Message: message, Data: data})
}

func respondNotificationError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, notifications.ErrInvalidCategory), errors.Is(err, notifications.ErrInvalidCursor):
		respondNotification(c, http.StatusBadRequest, err.Error(), nil)
	case errors.Is(err, notifications.ErrNotFound):
		respondNotification(c, http.StatusNotFound, notifications.ErrNotFound.Error(), nil)
	default:
		logs.Log(fmt.Sprintf("[ERROR][NOTIFICATIONS] request failed: %v", err))
		respondNotification(c, http.StatusInternalServerError, "notification request failed", nil)
	}
}
