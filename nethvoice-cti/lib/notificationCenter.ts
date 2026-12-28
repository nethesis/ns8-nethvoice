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
  action: 'created' | 'updated' | 'removed' | 'read_all' | 'cleared' | 'preferences_updated'
  notification?: NotificationItem | null
  unread_count: number
  alert: boolean
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  types: {
    missed_call: { enabled: true, alert: true },
    voicemail: { enabled: true, alert: true },
    summary_ready: { enabled: true, alert: true },
    transcription_ready: { enabled: false, alert: true },
  },
  missed_call_groups: true,
  missed_call_queues: true,
  hide_details: false,
  mute_in_dnd: true,
  quiet_hours: { enabled: false, start: '', end: '' },
}

const CATEGORY_TYPES: Record<Exclude<NotificationCategory, 'all'>, NotificationType[]> = {
  calls: ['missed_call'],
  voicemail: ['voicemail'],
  ai: ['summary_ready', 'transcription_ready'],
}

const belongsTo = (item: NotificationItem, category: NotificationCategory): boolean =>
  category === 'all' || CATEGORY_TYPES[category].includes(item.type)

const isNewer = (first: NotificationItem, second: NotificationItem): boolean => {
  const difference = Date.parse(first.created_at) - Date.parse(second.created_at)
  return difference ? difference > 0 : first.id > second.id
}

const insertByDate = (
  items: NotificationItem[],
  notification: NotificationItem,
): NotificationItem[] => {
  const others = items.filter((item) => item.id !== notification.id)
  const older = others.findIndex((item) => isNewer(notification, item))
  const index = older === -1 ? others.length : older
  return [...others.slice(0, index), notification, ...others.slice(index)]
}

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
      return belongsTo(notification, category) ? insertByDate(items, notification) : items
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
    const date = new Date(item.created_at)
    if (Number.isNaN(date.getTime())) {
      return
    }
    const key = dayKey(date)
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

export const eventAlertKind = ({
  event,
  alertedIds,
  isListVisible,
  preferences,
  ...context
}: {
  event: NotificationEventTypes
  alertedIds: ReadonlySet<number>
  isListVisible: boolean
  pageFocused: boolean
  dnd: boolean
  preferences: NotificationPreferences | null
  now: Date
}): 'none' | 'listed' | 'toast' | 'system' => {
  const { action, notification, alert } = event

  if (
    action !== 'created' ||
    !notification ||
    notification.read ||
    alertedIds.has(notification.id)
  ) {
    return 'none'
  }

  const kind = alertKind({
    ...context,
    alert,
    preferences: preferences ?? DEFAULT_NOTIFICATION_PREFERENCES,
  })

  return kind === 'toast' && isListVisible ? 'listed' : kind
}

export const hidesDetails = (preferences: NotificationPreferences | null): boolean =>
  preferences?.hide_details ?? true

export const counterText = (count: number): string =>
  count > 99 ? '99+' : count > 0 ? String(count) : ''

const isHiddenCaller = (value: string): boolean =>
  /^<?(anonymous|unknown|unavailable|restricted)>?$/i.test(value)

export const callerNumber = (data: NotificationData): string => {
  const number = data?.number?.trim() ?? ''
  return isHiddenCaller(number) ? '' : number
}

export const callerName = (data: NotificationData): string => {
  const name = data?.name?.trim() ?? ''
  return name === data?.number?.trim() || isHiddenCaller(name) ? '' : name
}

export const availableActions = ({ type, data }: NotificationItem): NotificationAction[] => {
  const number = callerNumber(data)
  const callBack: NotificationAction[] = number ? ['call_back'] : []

  switch (type) {
    case 'missed_call':
      return number && !callerName(data) ? [...callBack, 'add_contact'] : callBack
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

export const rowActions = (item: NotificationItem, canCopy: boolean): NotificationAction[] =>
  availableActions(item).filter((action) => canCopy || action !== 'copy_summary')

export type NotificationButton = NotificationAction | 'show_notifications'

const DRAWER_BUTTONS: NotificationButton[] = [
  'add_contact',
  'show_summary',
  'show_transcription',
  'show_notifications',
]

export const notificationButton = (
  item: NotificationItem,
  { canCallBack, isModalOpen }: { canCallBack: boolean; isModalOpen: boolean },
): NotificationButton | undefined => {
  const [mainAction] = availableActions(item)
  const button =
    !mainAction || (mainAction === 'call_back' && !canCallBack) ? 'show_notifications' : mainAction
  return isModalOpen && DRAWER_BUTTONS.includes(button) ? undefined : button
}
