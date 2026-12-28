// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { t } from 'i18next'
import { deleteVoicemail, getAllVoicemails } from '../services/voicemail'
import { getSummaryCall } from '../services/user'
import { store } from '../store'
import type { RootState } from '../store'
import { openAddToPhonebookDrawer } from './history'
import { availableActions, callerNumber } from './notificationCenter'
import type { NotificationAction, NotificationItem } from './notificationCenter'
import { showErrorToast } from './notifications'
import {
  callPhoneNumber,
  closeSideDrawer,
  openToast,
  playFileAudio,
  transferCallToExtension,
} from './utils'

export const openNotificationsDrawer = () => {
  store.dispatch.sideDrawer.update({
    isShown: true,
    contentType: 'notifications',
    config: null,
  })
}

const closeNotificationsDrawer = () => {
  const { isShown, contentType } = store.getState().sideDrawer
  if (isShown && contentType === 'notifications') {
    closeSideDrawer()
  }
}

const markAsRead = ({ id, read }: NotificationItem) => {
  if (!read) {
    store.dispatch.notifications.setRead({ id, read: true })
  }
}

export const isUserBusy = ({ operators, authentication }: RootState): boolean => {
  const operator: any = (operators.operators as any)?.[authentication.username]
  return operator?.mainPresence === 'busy'
}

const callBack = (item: NotificationItem) => {
  const number = callerNumber(item.data)

  closeNotificationsDrawer()
  if (isUserBusy(store.getState())) {
    transferCallToExtension(number)
  } else {
    callPhoneNumber(number)
  }
  markAsRead(item)
}

const hasVoicemailMessage = async ({ data }: NotificationItem): Promise<boolean> => {
  const id = data?.voicemail_id
  const messages: any[] = id ? await getAllVoicemails() : []
  return Boolean(messages?.some((message) => String(message.id) === String(id)))
}

const listen = async (item: NotificationItem) => {
  const title = t('Notifications.Cannot play message')

  try {
    if (!(await hasVoicemailMessage(item))) {
      openToast('error', t('Notifications.The message no longer exists'), title, 5000)
      return
    }
  } catch (error) {
    showErrorToast(title, error)
    return
  }

  closeNotificationsDrawer()
  playFileAudio(item.data.voicemail_id, 'voicemail')
  markAsRead(item)
}

const openCallSummary = (item: NotificationItem, isSummary: boolean) => {
  const { uniqueid, linkedid, transcript_id: id } = item.data
  store.dispatch.sideDrawer.update({
    isShown: true,
    contentType: 'callSummary',
    config: { uniqueid, linkedid, id, isSummary },
  })
  markAsRead(item)
}

export const copySummary = async (item: NotificationItem): Promise<boolean> => {
  const title = t('Notifications.Cannot copy summary')
  const { uniqueid = '', linkedid, transcript_id: id } = item.data

  try {
    const response = await getSummaryCall(uniqueid, linkedid, id)
    const summary = (response?.data?.data ?? response?.data)?.summary
    if (!summary) {
      openToast('error', t('Notifications.The summary is no longer available'), title, 5000)
      return false
    }
    await navigator.clipboard.writeText(summary)
  } catch (error) {
    showErrorToast(title, error)
    return false
  }

  markAsRead(item)
  return true
}

export type DeleteMessageResult = 'removed' | 'deleted' | 'missing' | 'failed'

export const deleteVoicemailMessage = async (
  item: NotificationItem,
): Promise<DeleteMessageResult> => {
  try {
    if (!(await hasVoicemailMessage(item))) {
      return 'missing'
    }
    await deleteVoicemail(item.data.voicemail_id)
  } catch (error) {
    return 'failed'
  }
  return (await store.dispatch.notifications.remove(item.id)) ? 'removed' : 'deleted'
}

export const runNotificationAction = async (action: NotificationAction, item: NotificationItem) => {
  switch (action) {
    case 'call_back':
      return callBack(item)
    case 'add_contact':
      return openAddToPhonebookDrawer(callerNumber(item.data))
    case 'listen':
      return listen(item)
    case 'show_summary':
      return openCallSummary(item, true)
    case 'show_transcription':
      return openCallSummary(item, false)
    case 'copy_summary':
      await copySummary(item)
  }
}

export const openNotification = (item: NotificationItem) => {
  const [mainAction] = availableActions(item)
  if (mainAction && mainAction !== 'call_back') {
    return runNotificationAction(mainAction, item)
  }
  openNotificationsDrawer()
}
