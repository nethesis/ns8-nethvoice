// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { TFunction } from 'i18next'
import { formatCallDuration } from '../../lib/dateTime'
import { callerName, callerNumber } from '../../lib/notificationCenter'
import type {
  NotificationButton,
  NotificationData,
  NotificationItem,
  NotificationType,
} from '../../lib/notificationCenter'

const TYPE_LABELS: Record<NotificationType, string> = {
  missed_call: 'Notifications.Missed call',
  voicemail: 'Notifications.New voicemail',
  summary_ready: 'Notifications.Summary ready',
  transcription_ready: 'Notifications.Transcription ready',
}

export const ACTION_LABELS: Record<NotificationButton, string> = {
  call_back: 'Notifications.Call back',
  add_contact: 'Notifications.Add to phonebook',
  listen: 'Notifications.Listen',
  show_summary: 'Notifications.Show summary',
  show_transcription: 'Notifications.Show transcription',
  copy_summary: 'Notifications.Copy',
  show_notifications: 'Notifications.Show notifications',
}

export const isKnownType = (type: string): type is NotificationType => type in TYPE_LABELS

export const getNotificationTitle = (
  { type }: Pick<NotificationItem, 'type'>,
  t: TFunction,
): string => t(isKnownType(type) ? TYPE_LABELS[type] : 'Notifications.Notification')

export const getContact = (data: NotificationData, t: TFunction): string =>
  callerName(data) || callerNumber(data) || t('Notifications.Unknown number')

export const getNotificationDescription = ({ type, data }: NotificationItem, t: TFunction) => {
  switch (type) {
    case 'missed_call':
      return [getContact(data, t), callerName(data) && callerNumber(data)]
        .filter(Boolean)
        .join(' · ')
    case 'voicemail':
      return [getContact(data, t), data.duration && formatCallDuration(data.duration)]
        .filter(Boolean)
        .join(' · ')
    case 'summary_ready':
    case 'transcription_ready':
      return t('Notifications.Call with {{contact}}', { contact: getContact(data, t) })
    default:
      return ''
  }
}
