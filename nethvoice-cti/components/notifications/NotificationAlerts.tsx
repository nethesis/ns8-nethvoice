// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ReactNode, useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import { useTranslation } from 'react-i18next'
import { useIsModalOpen } from '../../hooks/useOpenModals'
import { useEventListener } from '../../lib/hooks/useEventListener'
import { isUserBusy, runNotificationAction } from '../../lib/notificationActions'
import { claimAlert, createAlertQueue } from '../../lib/notificationAlerts'
import {
  applyNotificationEvent,
  eventAlertKind,
  hidesDetails,
  notificationButton,
} from '../../lib/notificationCenter'
import type { NotificationEventTypes, NotificationItem } from '../../lib/notificationCenter'
import { isModalOpen } from '../../lib/openModals'
import { closeToast, openToast } from '../../lib/utils'
import { store } from '../../store'
import type { RootState } from '../../store'
import { Button } from '../common'
import {
  ACTION_LABELS,
  getNotificationDescription,
  getNotificationTitle,
} from './notificationTexts'

const OTHER_TABS_DELAY_MS = 500
const TOAST_TIMEOUT_MS = 5000

const NotificationToastContent: FC<{ item: NotificationItem }> = ({ item }) => {
  const { t } = useTranslation()
  const isBusy = useSelector(isUserBusy)
  const button = notificationButton(item, {
    canCallBack: !isBusy,
    isModalOpen: useIsModalOpen(),
  })

  return (
    <>
      {getNotificationDescription(item, t)}
      {button && (
        <div className='mt-4'>
          <Button
            type='button'
            variant='white'
            onClick={() => {
              closeToast()
              runNotificationAction(button, item)
            }}
          >
            {t(ACTION_LABELS[button])}
          </Button>
        </div>
      )}
    </>
  )
}

export const NotificationAlerts: FC = () => {
  const { t } = useTranslation()
  const username = useSelector((state: RootState) => state.authentication.username)
  const queue = useRef<ReturnType<typeof createAlertQueue> | null>(null)
  const systemAlerts = useRef(new Map<number, Notification>())
  const toast = useRef<{ id: number; message: ReactNode } | null>(null)

  const dismiss = (id?: number) => {
    systemAlerts.current.forEach((alert, alertId) => {
      if (id === undefined || alertId === id) {
        alert.close()
        systemAlerts.current.delete(alertId)
      }
    })
    const isToastDismissed = toast.current && (id === undefined || toast.current.id === id)
    if (isToastDismissed && store.getState().toast.message === toast.current?.message) {
      closeToast()
    }
  }

  useEffect(() => {
    if (!username) {
      return
    }
    const userQueue = createAlertQueue({
      claim: (id) => claimAlert(id, navigator.locks),
      delay: OTHER_TABS_DELAY_MS,
    })
    queue.current = userQueue

    return () => {
      userQueue.cancelAll()
      queue.current = null
      dismiss()
    }
  }, [username])

  const showToast = (item: NotificationItem) => {
    const message = <NotificationToastContent item={item} />
    toast.current = { id: item.id, message }
    openToast('info', message, getNotificationTitle(item, t), TOAST_TIMEOUT_MS, true)
  }

  const showSystemAlert = (item: NotificationItem) => {
    const alert = new Notification(getNotificationTitle(item, t), {
      body: hidesDetails(store.getState().notifications.preferences)
        ? t('Notifications.Open NethVoice for details')
        : getNotificationDescription(item, t),
      tag: `notification-${item.id}`,
    })
    systemAlerts.current.set(item.id, alert)
    alert.onclose = () => systemAlerts.current.delete(item.id)
    alert.onclick = () => {
      window.focus()
      alert.close()
      const button = notificationButton(item, { canCallBack: false, isModalOpen: isModalOpen() })
      if (button) {
        runNotificationAction(button, item)
      } else {
        showToast(item)
      }
    }
  }

  const showAlert = (item: NotificationItem) => {
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      showToast(item)
      return
    }
    try {
      showSystemAlert(item)
    } catch (error) {
      showToast(item)
    }
  }

  useEventListener('phone-island-notification', (event: NotificationEventTypes) => {
    const { notifications, sideDrawer, user } = store.getState()
    const { preferences, category } = notifications
    const isListVisible =
      sideDrawer.isShown &&
      sideDrawer.contentType === 'notifications' &&
      applyNotificationEvent([], event, category).length > 0
    const item = event.notification

    if (event.action === 'cleared') {
      queue.current?.cancelAll()
      dismiss()
      return
    }
    if (!queue.current || !item) {
      return
    }
    if (event.action === 'removed') {
      queue.current.cancel(item.id)
      dismiss(item.id)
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
        queue.current.add(item.id, () => showAlert(item), { wait: true })
    }
  })

  return null
}
