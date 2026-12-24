// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import axios from 'axios'
import { t } from 'i18next'
import type { NotificationErrorKind } from './notificationSync'
import { removeItem } from './storage'
import { handleNetworkError, openToast } from './utils'

const LEGACY_STORAGE_PREFIX = 'notifications-'

const ERROR_TITLES: Record<NotificationErrorKind, string> = {
  list: 'Notifications.Cannot retrieve notifications',
  read: 'Notifications.Cannot mark notification as read',
  unread: 'Notifications.Cannot mark notification as unread',
  readAll: 'Notifications.Cannot mark all notifications as read',
  remove: 'Notifications.Cannot remove notification',
  removeAll: 'Notifications.Cannot remove all notifications',
  preferences: 'Notifications.Cannot save notification preferences',
}

export const showNotificationError = (kind: NotificationErrorKind, error: unknown) => {
  const isNetworkError = axios.isAxiosError(error) && !error.response
  openToast(
    'error',
    isNetworkError
      ? t('Notifications.Network error description')
      : t('Notifications.Unknown error description'),
    t(ERROR_TITLES[kind]),
    5000,
  )
}

export const removeLegacyNotifications = () => {
  Object.keys(localStorage)
    .filter((key) => key.startsWith(LEGACY_STORAGE_PREFIX))
    .forEach(removeItem)
}

export async function setNotificationSettings(settings: Record<string, any>) {
  try {
    const { data } = await axios.post('/user/settings', settings)
    return data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}
