// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from 'react'
import { useDispatch } from 'react-redux'
import { useEventListener } from '../lib/hooks/useEventListener'
import type { NotificationEventTypes } from '../lib/notificationCenter'
import { removeLegacyNotifications } from '../lib/notifications'
import type { Dispatch } from '../store'

export const useNotificationCenter = (username: string) => {
  const dispatch = useDispatch<Dispatch>()
  const wasSocketAuthorized = useRef(false)

  useEffect(() => {
    removeLegacyNotifications()
  }, [])

  useEffect(() => {
    if (!username) {
      return
    }

    wasSocketAuthorized.current = false
    dispatch.notifications.load()
    dispatch.notifications.loadPreferences()

    return () => {
      dispatch.notifications.reset()
    }
  }, [username, dispatch])

  useEventListener('phone-island-notification', (event: NotificationEventTypes) => {
    dispatch.notifications.handleEvent(event)
  })

  useEventListener('phone-island-socket-authorized', () => {
    if (!username) {
      return
    }
    if (wasSocketAuthorized.current) {
      dispatch.notifications.load()
      dispatch.notifications.loadPreferences()
    }
    wasSocketAuthorized.current = true
  })
}
