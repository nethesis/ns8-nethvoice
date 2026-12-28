// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ReactNode, useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import { useTranslation } from 'react-i18next'
import { useEventListener } from '../../lib/hooks/useEventListener'
import {
  openNotification,
  openNotificationsDrawer,
  runNotificationAction,
} from '../../lib/notificationActions'
import { claimAlert, createAlertQueue } from '../../lib/notificationAlerts'
import {
  applyNotificationEvent,
  availableActions,
  DEFAULT_NOTIFICATION_PREFERENCES,
  eventAlertKind,
} from '../../lib/notificationCenter'
import type { NotificationEventTypes, NotificationItem } from '../../lib/notificationCenter'
import { closeToast, openToast } from '../../lib/utils'
import { store } from '../../store'
import type { RootState } from '../../store'
import { Button } from '../common'
import {
  ACTION_LABELS,
  getNotificationDescription,
  getNotificationTitle,
  isKnownType,
} from './notificationTexts'

const OTHER_TABS_DELAY_MS = 500
const TOAST_TIMEOUT_MS = 5000

export const NotificationAlerts: FC = () => {
  const { t } = useTranslation()
  const username = useSelector((state: RootState) => state.authentication.username)
  const queue = useRef<ReturnType<typeof createAlertQueue> | null>(null)
  const systemAlerts = useRef(new Set<Notification>())
  const toastMessage = useRef<ReactNode>(null)

  useEffect(() => {
    if (!username) {
      return
    }
    const alerts = systemAlerts.current
    const userQueue = createAlertQueue({
      claim: (id) => claimAlert(id, navigator.locks),
      delay: OTHER_TABS_DELAY_MS,
    })
    queue.current = userQueue

    return () => {
      userQueue.stop()
      queue.current = null
      alerts.forEach((alert) => alert.close())
      alerts.clear()
      if (toastMessage.current && store.getState().toast.message === toastMessage.current) {
        closeToast()
      }
    }
  }, [username])

  const showToast = (item: NotificationItem) => {
    const [mainAction] = isKnownType(item.type) ? availableActions(item) : []

    toastMessage.current = (
      <>
        {getNotificationDescription(item, t)}
        <div className='mt-4'>
          <Button
            type='button'
            variant='white'
            onClick={() => {
              closeToast()
              if (mainAction) {
                runNotificationAction(mainAction, item)
              } else {
                openNotificationsDrawer()
              }
            }}
          >
            {t(mainAction ? ACTION_LABELS[mainAction] : 'Notifications.Show notifications')}
          </Button>
        </div>
      </>
    )
    openToast('info', toastMessage.current, getNotificationTitle(item, t), TOAST_TIMEOUT_MS, true)
  }

  const showSystemAlert = (item: NotificationItem, hideDetails: boolean) => {
    const alert = new Notification(getNotificationTitle(item, t), {
      body: hideDetails
        ? t('Notifications.Open NethVoice for details')
        : getNotificationDescription(item, t),
      tag: `notification-${item.id}`,
    })
    systemAlerts.current.add(alert)
    alert.onclose = () => systemAlerts.current.delete(alert)
    alert.onclick = () => {
      window.focus()
      alert.close()
      openNotification(item)
    }
  }

  const showAlert = (item: NotificationItem, hideDetails: boolean) => {
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      showToast(item)
      return
    }
    try {
      showSystemAlert(item, hideDetails)
    } catch (error) {
      showToast(item)
    }
  }

  useEventListener('phone-island-notification', (event: NotificationEventTypes) => {
    const { notifications, sideDrawer, user } = store.getState()
    const { preferences, category } = notifications
    const { hide_details: hideDetails } = preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    const isListVisible =
      sideDrawer.isShown &&
      sideDrawer.contentType === 'notifications' &&
      applyNotificationEvent([], event, category).length > 0
    const item = event.notification

    if (!queue.current || !item) {
      return
    }

    switch (
      eventAlertKind({
        event,
        alertedIds: queue.current.ids,
        isListVisible,
        pageFocused: document.hasFocus(),
        dnd: user.mainPresence === 'dnd',
        preferences,
        now: new Date(),
      })
    ) {
      case 'listed':
        queue.current.add(item.id, () => {})
        break
      case 'toast':
        queue.current.add(item.id, () => showToast(item))
        break
      case 'system':
        queue.current.add(item.id, () => showAlert(item, hideDetails), { wait: true })
    }
  })

  return null
}
