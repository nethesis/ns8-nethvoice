// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { NotificationPreferences, NotificationType } from './notificationCenter'

type QuietHours = NotificationPreferences['quiet_hours']

const CLOCK_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

export const visibleTypes = (isCallSummaryEnabled: boolean): NotificationType[] => [
  'missed_call',
  'voicemail',
  ...(isCallSummaryEnabled ? (['summary_ready', 'transcription_ready'] as const) : []),
]

export const updateType = (
  preferences: NotificationPreferences,
  type: NotificationType,
  changes: Partial<{ enabled: boolean; alert: boolean }>,
): NotificationPreferences => ({
  ...preferences,
  types: { ...preferences.types, [type]: { ...preferences.types[type], ...changes } },
})

export const quietHoursErrors = ({
  start,
  end,
}: QuietHours): { start?: 'missing'; end?: 'missing' | 'same' } => {
  if (!start || !end) {
    return { ...(!start && { start: 'missing' }), ...(!end && { end: 'missing' }) }
  }
  return start === end ? { end: 'same' } : {}
}

export const areQuietHoursValid = ({ enabled, start, end }: QuietHours): boolean => {
  if (!enabled && !start && !end) {
    return true
  }
  return CLOCK_PATTERN.test(start) && CLOCK_PATTERN.test(end) && start !== end
}

export const wantsSystemAlerts = (
  { types }: NotificationPreferences,
  listedTypes: NotificationType[],
): boolean => listedTypes.some((type) => types[type].enabled && types[type].alert)

export const systemAlertStatus = ({
  isSecureContext,
  Notification,
}: {
  isSecureContext: boolean
  Notification?: { permission: NotificationPermission }
}): NotificationPermission | 'unavailable' =>
  isSecureContext && Notification ? Notification.permission : 'unavailable'
