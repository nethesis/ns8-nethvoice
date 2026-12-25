/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package store

import (
	"time"

	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
)

var IntegrationAudiences = map[string]struct{}{
	"phone-island": {},
	"mobile-app":   {},
	"nethlink":     {},
	"chat-island":  {},
}

const IntegrationUseInterval = 5 * time.Minute

func RecordIntegrationUse(username string, claims map[string]interface{}) {
	audience, _ := claims["aud"].(string)
	if !markIntegrationUse(username, audience, time.Now()) {
		return
	}
	go func() {
		if err := SaveSessions(); err != nil {
			logs.Log("[ERROR][PERSISTENCE] Failed to save integration usage: " + err.Error())
		}
	}()
}

func markIntegrationUse(username, audience string, now time.Time) bool {
	if _, ok := IntegrationAudiences[audience]; !ok {
		return false
	}
	usedAt := now.UTC().Unix()
	marked := false
	ModifySessions(func(userSessions map[string]*models.UserSession) {
		userSession := userSessions[username]
		if userSession == nil {
			return
		}
		if last, ok := userSession.IntegrationLastUsed[audience]; ok && usedAt >= last && usedAt-last < int64(IntegrationUseInterval/time.Second) {
			return
		}
		if userSession.IntegrationLastUsed == nil {
			userSession.IntegrationLastUsed = map[string]int64{}
		}
		userSession.IntegrationLastUsed[audience] = usedAt
		marked = true
	})
	return marked
}
