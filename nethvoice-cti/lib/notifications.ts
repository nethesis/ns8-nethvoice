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

const isNetworkError = (error: unknown) => axios.isAxiosError(error) && !error.response

export const getErrorDescription = (isNetwork: boolean) =>
  isNetwork
    ? t('Notifications.Network error description')
    : t('Notifications.Unknown error description')

export const showErrorToast = (title: string, error: unknown) =>
  openToast('error', getErrorDescription(isNetworkError(error)), title, 5000)

export const showNotificationError = (kind: NotificationErrorKind, error: unknown) =>
  showErrorToast(t(ERROR_TITLES[kind]), error)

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
