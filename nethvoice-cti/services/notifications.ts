// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import axios from 'axios'
import { handleNetworkError } from '../lib/utils'
import type { NotificationCategory, NotificationPreferences } from '../lib/notificationCenter'
import type { NotificationsPage } from '../lib/notificationSync'

const PATH = '/notifications'
const PREFERENCES_TIMEOUT_MS = 10000

export async function getNotifications({
  category,
  cursor,
}: {
  category: NotificationCategory
  cursor?: string
}): Promise<NotificationsPage> {
  try {
    const { data } = await axios.get(PATH, {
      params: {
        ...(category !== 'all' && { category }),
        ...(cursor && { cursor }),
      },
    })
    return data.data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function setNotificationRead(id: number, read: boolean): Promise<void> {
  try {
    await axios.patch(`${PATH}/${id}`, { read })
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function markAllNotificationsRead(): Promise<void> {
  try {
    await axios.post(`${PATH}/read-all`)
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function removeNotification(id: number): Promise<void> {
  try {
    await axios.delete(`${PATH}/${id}`)
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function removeAllNotifications(): Promise<void> {
  try {
    await axios.delete(PATH)
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  try {
    const { data } = await axios.get(`${PATH}/preferences`, {
      timeout: PREFERENCES_TIMEOUT_MS,
    })
    return data.data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function saveNotificationPreferences(
  preferences: NotificationPreferences,
): Promise<NotificationPreferences> {
  try {
    const { data } = await axios.put(`${PATH}/preferences`, preferences, {
      timeout: PREFERENCES_TIMEOUT_MS,
    })
    return data.data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}
