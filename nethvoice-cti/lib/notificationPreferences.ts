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

export const isSummaryEnabled = (
  preferences: NotificationPreferences | null,
  userSetting: unknown,
): boolean => preferences?.types.summary_ready.enabled ?? userSetting !== false

export const callSummaryCapability = (
  user: { username?: string; call_summary_enabled?: boolean } | undefined,
  signedInUsername: string,
): boolean | null =>
  signedInUsername && user?.username?.toLowerCase() === signedInUsername.toLowerCase()
    ? user.call_summary_enabled === true
    : null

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

export const quietHoursNotice = (
  saved: QuietHours,
  { enabled, start, end }: QuietHours,
): 'incomplete' | 'previous' | null => {
  if (!enabled || (start && end)) {
    return null
  }
  return saved.enabled ? 'previous' : 'incomplete'
}

export const visibleQuietHoursErrors = (
  quietHours: QuietHours,
  visited: { start: boolean; end: boolean },
): ReturnType<typeof quietHoursErrors> => {
  const { start, end } = quietHoursErrors(quietHours)
  const isEndVisible = visited.end || (visited.start && end === 'same')
  return { ...(visited.start && start && { start }), ...(isEndVisible && end && { end }) }
}

export const turnOffQuietHours = (saved: QuietHours, quietHours: QuietHours): QuietHours => ({
  ...(areQuietHoursValid({ ...quietHours, enabled: false }) ? quietHours : saved),
  enabled: false,
})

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
