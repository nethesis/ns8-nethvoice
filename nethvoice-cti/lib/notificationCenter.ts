// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

export type NotificationType = 'missed_call' | 'voicemail' | 'summary_ready' | 'transcription_ready'

export type NotificationCategory = 'all' | 'calls' | 'voicemail' | 'ai'

export interface NotificationData {
  number: string
  name: string
  linkedid?: string
  uniqueid?: string
  origin?: 'direct' | 'group' | 'queue'
  origin_number?: string
  mailbox?: string
  voicemail_id?: number
  transcript_id?: number
  duration?: number
}

export interface NotificationItem {
  id: number
  type: NotificationType
  data: NotificationData
  created_at: string
  read: boolean
}

export interface NotificationPreferences {
  types: Record<NotificationType, { enabled: boolean; alert: boolean }>
  missed_call_groups: boolean
  missed_call_queues: boolean
  hide_details: boolean
  mute_in_dnd: boolean
  quiet_hours: { enabled: boolean; start: string; end: string }
}

export type NotificationAction =
  | 'call_back'
  | 'add_contact'
  | 'listen'
  | 'show_summary'
  | 'show_transcription'
  | 'copy_summary'

export interface NotificationEventTypes {
  action: 'created' | 'updated' | 'removed' | 'read_all' | 'cleared'
  notification?: NotificationItem
  unread_count: number
  alert: boolean
}

const CATEGORY_TYPES: Record<Exclude<NotificationCategory, 'all'>, NotificationType[]> = {
  calls: ['missed_call'],
  voicemail: ['voicemail'],
  ai: ['summary_ready', 'transcription_ready'],
}

const belongsTo = (item: NotificationItem, category: NotificationCategory): boolean =>
  category === 'all' || CATEGORY_TYPES[category].includes(item.type)

export const applyNotificationEvent = (
  items: NotificationItem[],
  event: NotificationEventTypes,
  category: NotificationCategory,
): NotificationItem[] => {
  const { action, notification } = event

  if (action === 'read_all') {
    return items.map((item) => ({ ...item, read: true }))
  }
  if (action === 'cleared') {
    return []
  }
  if (!notification) {
    return items
  }

  switch (action) {
    case 'created':
      return belongsTo(notification, category)
        ? [notification, ...items.filter((item) => item.id !== notification.id)]
        : items
    case 'updated':
      return items.map((item) => (item.id === notification.id ? notification : item))
    case 'removed':
      return items.filter((item) => item.id !== notification.id)
    default:
      return items
  }
}

const dayKey = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')

export const groupByDay = (
  items: NotificationItem[],
  now: Date,
): { day: 'today' | 'yesterday' | string; items: NotificationItem[] }[] => {
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const groups = new Map<string, NotificationItem[]>()

  items.forEach((item) => {
    const key = dayKey(new Date(item.created_at))
    const day = key === today ? 'today' : key === yesterday ? 'yesterday' : key
    groups.set(day, [...(groups.get(day) ?? []), item])
  })

  return Array.from(groups, ([day, dayItems]) => ({ day, items: dayItems }))
}

const minutesOfDay = (time: string): number | null => {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time)
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

export const isQuietTime = (quiet: NotificationPreferences['quiet_hours'], now: Date): boolean => {
  const start = minutesOfDay(quiet.start)
  const end = minutesOfDay(quiet.end)

  if (!quiet.enabled || start === null || end === null) {
    return false
  }

  const current = now.getHours() * 60 + now.getMinutes()

  return start <= end ? current >= start && current < end : current >= start || current < end
}

export const alertKind = ({
  alert,
  pageFocused,
  dnd,
  preferences,
  now,
}: {
  alert: boolean
  pageFocused: boolean
  dnd: boolean
  preferences: NotificationPreferences
  now: Date
}): 'none' | 'toast' | 'system' => {
  if (!alert || (dnd && preferences.mute_in_dnd) || isQuietTime(preferences.quiet_hours, now)) {
    return 'none'
  }

  return pageFocused ? 'toast' : 'system'
}

export const availableActions = ({ type, data }: NotificationItem): NotificationAction[] => {
  const callBack: NotificationAction[] = data.number ? ['call_back'] : []

  switch (type) {
    case 'missed_call': {
      const knownName = Boolean(data.name) && data.name !== data.number
      return data.number && !knownName ? [...callBack, 'add_contact'] : callBack
    }
    case 'voicemail':
      return ['listen', ...callBack]
    case 'summary_ready':
      return ['show_summary', 'copy_summary']
    case 'transcription_ready':
      return ['show_transcription']
    default:
      return []
  }
}
