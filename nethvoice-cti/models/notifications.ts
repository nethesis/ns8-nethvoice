// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createModel } from '@rematch/core'
import type { RootModel } from '.'
import type {
  NotificationCategory,
  NotificationEventTypes,
  NotificationPreferences,
} from '../lib/notificationCenter'
import { createNotificationSync, initialNotificationsState } from '../lib/notificationSync'
import type { NotificationsState } from '../lib/notificationSync'
import { setNotificationSettings, showNotificationError } from '../lib/notifications'
import {
  getNotificationPreferences,
  getNotifications,
  markAllNotificationsRead,
  removeAllNotifications,
  removeNotification,
  saveNotificationPreferences,
  setNotificationRead,
} from '../services/notifications'

interface SetReadPayload {
  id: number
  read: boolean
}

export const notifications = createModel<RootModel>()({
  state: initialNotificationsState,
  reducers: {
    update: (_state, payload: NotificationsState) => {
      return payload
    },
  },
  effects: (dispatch) => {
    const sync = createNotificationSync({
      api: {
        getNotifications: (params) => getNotifications(params),
        setNotificationRead: (id, read) => setNotificationRead(id, read),
        markAllNotificationsRead: () => markAllNotificationsRead(),
        removeNotification: (id) => removeNotification(id),
        removeAllNotifications: () => removeAllNotifications(),
        getNotificationPreferences: () => getNotificationPreferences(),
        saveNotificationPreferences: (preferences) => saveNotificationPreferences(preferences),
        saveCallSummarySetting: async (enabled) => {
          const settings = { call_summary_notifications: enabled }
          await setNotificationSettings(settings)
          dispatch.user.updateSettings(settings)
        },
      },
      update: (state) => dispatch.notifications.update(state),
      onError: (kind, error) => showNotificationError(kind, error),
    })

    return {
      load: () => sync.load(),
      loadMore: () => sync.loadMore(),
      setCategory: (category: NotificationCategory) => sync.setCategory(category),
      setRead: ({ id, read }: SetReadPayload) => sync.setRead(id, read),
      markAllRead: () => sync.markAllRead(),
      remove: (id: number) => sync.remove(id),
      removeAll: () => sync.removeAll(),
      loadPreferences: () => sync.loadPreferences(),
      savePreferences: (preferences: NotificationPreferences) => sync.savePreferences(preferences),
      handleEvent: (event: NotificationEventTypes) => sync.handleEvent(event),
      reset: () => sync.reset(),
    }
  },
})
