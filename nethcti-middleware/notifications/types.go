/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package notifications

import (
	"errors"
	"time"
)

type Type string

const (
	TypeMissedCall         Type = "missed_call"
	TypeVoicemail          Type = "voicemail"
	TypeSummaryReady       Type = "summary_ready"
	TypeTranscriptionReady Type = "transcription_ready"
)

var (
	ErrNotFound        = errors.New("notification not found")
	ErrInvalidCategory = errors.New("invalid notification category")
	ErrInvalidCursor   = errors.New("invalid notification cursor")
)

type Data struct {
	Number       string `json:"number"`
	Name         string `json:"name"`
	LinkedID     string `json:"linkedid,omitempty"`
	UniqueID     string `json:"uniqueid,omitempty"`
	Origin       string `json:"origin,omitempty"`
	OriginNumber string `json:"origin_number,omitempty"`
	Mailbox      string `json:"mailbox,omitempty"`
	VoicemailID  int64  `json:"voicemail_id,omitempty"`
	TranscriptID int64  `json:"transcript_id,omitempty"`
	Duration     int    `json:"duration,omitempty"`
}

type Notification struct {
	ID        int64     `json:"id"`
	Type      Type      `json:"type"`
	Data      Data      `json:"data"`
	CreatedAt time.Time `json:"created_at"`
	Read      bool      `json:"read"`
}

type NewNotification struct {
	Username  string
	Type      Type
	DedupeKey string
	Data      Data
	CreatedAt time.Time
}

type Page struct {
	Notifications []Notification `json:"notifications"`
	UnreadCount   int            `json:"unread_count"`
	NextCursor    string         `json:"next_cursor"`
}

type TypePreference struct {
	Enabled bool `json:"enabled"`
	Alert   bool `json:"alert"`
}

type QuietHours struct {
	Enabled bool   `json:"enabled"`
	Start   string `json:"start"`
	End     string `json:"end"`
}

type Preferences struct {
	Types            map[Type]TypePreference `json:"types"`
	MissedCallGroups bool                    `json:"missed_call_groups"`
	MissedCallQueues bool                    `json:"missed_call_queues"`
	HideDetails      bool                    `json:"hide_details"`
	MuteInDND        bool                    `json:"mute_in_dnd"`
	QuietHours       QuietHours              `json:"quiet_hours"`
}

func DefaultPreferences() Preferences {
	return Preferences{
		Types: map[Type]TypePreference{
			TypeMissedCall:         {Enabled: true, Alert: true},
			TypeVoicemail:          {Enabled: true, Alert: true},
			TypeSummaryReady:       {Enabled: true, Alert: true},
			TypeTranscriptionReady: {Enabled: false, Alert: true},
		},
		MissedCallGroups: true,
		MissedCallQueues: true,
		MuteInDND:        true,
	}
}
