// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { applyNotificationEvent } from './notificationCenter'
import type {
  NotificationCategory,
  NotificationEventTypes,
  NotificationItem,
  NotificationPreferences,
} from './notificationCenter'

export interface NotificationsState {
  items: NotificationItem[]
  unreadCount: number
  nextCursor: string
  category: NotificationCategory
  status: 'idle' | 'loading' | 'error' | 'ready'
  isNetworkError: boolean
  preferences: NotificationPreferences | null
}

export interface NotificationsPage {
  notifications: NotificationItem[]
  unread_count: number
  next_cursor: string
}

export type NotificationErrorKind =
  | 'list'
  | 'read'
  | 'unread'
  | 'readAll'
  | 'remove'
  | 'removeAll'
  | 'preferences'

export type PreferencesResult = 'ready' | 'network_error' | 'error'

interface NotificationsApi {
  getNotifications: (params: {
    category: NotificationCategory
    cursor?: string
  }) => Promise<NotificationsPage>
  setNotificationRead: (id: number, read: boolean) => Promise<unknown>
  markAllNotificationsRead: () => Promise<unknown>
  removeNotification: (id: number) => Promise<unknown>
  removeAllNotifications: () => Promise<unknown>
  getNotificationPreferences: () => Promise<NotificationPreferences>
  saveNotificationPreferences: (
    preferences: NotificationPreferences,
  ) => Promise<NotificationPreferences>
  saveCallSummarySetting: (enabled: boolean) => Promise<unknown>
}

interface NotificationSyncOptions {
  api: NotificationsApi
  update: (state: NotificationsState) => void
  onError: (kind: NotificationErrorKind, error: unknown) => void
}

type Change =
  | { kind: 'read'; ids: number[]; read: boolean }
  | { kind: 'remove'; ids: number[]; all?: boolean }

type Step = { event: NotificationEventTypes } | { change: Change }

export const initialNotificationsState: NotificationsState = {
  items: [],
  unreadCount: 0,
  nextCursor: '',
  category: 'all',
  status: 'idle',
  isNetworkError: false,
  preferences: null,
}

const applyChange = (items: NotificationItem[], change: Change): NotificationItem[] =>
  change.kind === 'remove'
    ? items.filter(({ id }) => !change.ids.includes(id))
    : items.map((item) => (change.ids.includes(item.id) ? { ...item, read: change.read } : item))

const mergePage = (
  items: NotificationItem[],
  page: NotificationsPage,
  steps: Step[],
  category: NotificationCategory,
): Pick<NotificationsState, 'items' | 'unreadCount' | 'nextCursor'> => {
  const events = steps.flatMap((step) => ('event' in step ? [step.event] : []))
  const merged = page.notifications.reduce(
    (all, notification) =>
      applyNotificationEvent(
        all,
        { action: 'created', notification, unread_count: 0, alert: false },
        category,
      ),
    items,
  )

  return {
    items: steps.reduce(
      (all, step) =>
        'event' in step
          ? applyNotificationEvent(all, step.event, category)
          : applyChange(all, step.change),
      merged,
    ),
    unreadCount: events.length ? events[events.length - 1].unread_count : page.unread_count,
    nextCursor: events.some(({ action }) => action === 'cleared') ? '' : page.next_cursor,
  }
}

const withoutUpdatedByEvents = (change: Change, steps: Step[]): Change => {
  if (change.kind === 'remove') {
    return change
  }
  const updated = (id: number) =>
    steps.some(
      (step) =>
        'event' in step && (step.event.action === 'read_all' || step.event.notification?.id === id),
    )
  return { ...change, ids: change.ids.filter((id) => !updated(id)) }
}

const isNetworkFailure = (error: any): boolean => Boolean(error?.isAxiosError && !error.response)

const isNotFound = (error: any): boolean => error?.response?.status === 404

export const createNotificationSync = ({ api, update, onError }: NotificationSyncOptions) => {
  let state = initialNotificationsState
  let session = 0
  let pending: Change[] = []
  let listRequest = 0
  let reading: 'none' | 'list' | 'more' = 'none'
  let savedPreferences: NotificationPreferences | null = null
  let preferencesVersion = 0
  let queuedPreferences: NotificationPreferences | null = null
  let preferencesRequest: Promise<boolean> | null = null
  let mustRestorePreferences = false
  let isSummarySettingUncertain = false
  const recordings = new Set<Step[]>()

  const startRecording = () => {
    const steps: Step[] = []
    recordings.add(steps)
    return { steps, stop: () => recordings.delete(steps) }
  }

  const record = (step: Step) => recordings.forEach((steps) => steps.push(step))

  const visibleState = (): NotificationsState => ({
    ...state,
    items: pending.reduce(applyChange, state.items),
    nextCursor: pending.some((change) => change.kind === 'remove' && change.all)
      ? ''
      : state.nextCursor,
  })

  const set = (next: Partial<NotificationsState>) => {
    state = { ...state, ...next }
    update(visibleState())
  }

  const readPage = async (cursor: string) => {
    const request = ++listRequest
    const { steps, stop } = startRecording()
    const { category } = state
    reading = cursor ? 'more' : 'list'

    try {
      const page = await api.getNotifications(cursor ? { category, cursor } : { category })
      if (request === listRequest) {
        reading = 'none'
        set({
          ...mergePage(cursor ? state.items : [], page, steps, category),
          status: 'ready',
          isNetworkError: false,
        })
      }
    } catch (error) {
      if (request === listRequest) {
        reading = 'none'
        if (cursor) {
          onError('list', error)
        } else {
          set({ status: 'error', isNetworkError: isNetworkFailure(error) })
        }
      }
    } finally {
      stop()
    }
  }

  const load = async () => {
    if (state.status !== 'ready' && !state.items.length) {
      set({ status: 'loading' })
    }
    await readPage('')
  }

  const loadMore = async () => {
    const { nextCursor } = visibleState()
    if (reading === 'none' && nextCursor) {
      await readPage(nextCursor)
    }
  }

  const setCategory = async (category: NotificationCategory) => {
    if (category === state.category && state.status !== 'error') {
      return
    }
    set({ category, items: [], nextCursor: '', status: 'loading' })
    await readPage('')
  }

  const change = async (
    next: Change,
    request: () => Promise<unknown>,
    errorKind: NotificationErrorKind,
    isSingle: boolean,
  ): Promise<boolean> => {
    const currentSession = session
    const { steps, stop } = startRecording()
    let confirmed: Change | null = next
    let failure: unknown

    pending = [...pending, next]
    set({})

    try {
      await request()
    } catch (error) {
      failure = error
      confirmed = isSingle && isNotFound(error) ? { kind: 'remove', ids: next.ids } : null
    } finally {
      stop()
    }

    if (currentSession !== session) {
      return false
    }

    pending = pending.filter((item) => item !== next)

    if (!confirmed) {
      set({})
      onError(errorKind, failure)
      return false
    }

    const applied = withoutUpdatedByEvents(confirmed, steps)
    record({ change: applied })
    set({
      items: applyChange(state.items, applied),
      ...(applied.kind === 'remove' && applied.all && { nextCursor: '' }),
    })
    return true
  }

  const visibleIds = () => visibleState().items.map(({ id }) => id)

  const setRead = (id: number, read: boolean) =>
    change(
      { kind: 'read', ids: [id], read },
      () => api.setNotificationRead(id, read),
      read ? 'read' : 'unread',
      true,
    )

  const markAllRead = () =>
    change(
      { kind: 'read', ids: visibleIds(), read: true },
      () => api.markAllNotificationsRead(),
      'readAll',
      false,
    )

  const remove = (id: number) =>
    change({ kind: 'remove', ids: [id] }, () => api.removeNotification(id), 'remove', true)

  const removeAll = () => {
    if (reading === 'more') {
      listRequest++
      reading = 'none'
    }
    return change(
      { kind: 'remove', ids: visibleIds(), all: true },
      () => api.removeAllNotifications(),
      'removeAll',
      false,
    )
  }

  const writePreferences = async (preferences: NotificationPreferences) => {
    const currentSession = session
    const { enabled } = preferences.types.summary_ready
    const isSummaryChanged = enabled !== savedPreferences?.types.summary_ready.enabled
    const written = await api.saveNotificationPreferences(preferences)

    if (currentSession === session && (isSummaryChanged || isSummarySettingUncertain)) {
      isSummarySettingUncertain = true
      await api.saveCallSummarySetting(enabled)
      if (currentSession === session) {
        isSummarySettingUncertain = false
      }
    }
    return written
  }

  const sendPreferences = async (): Promise<boolean> => {
    const currentSession = session
    let isSaved = true

    do {
      const next = queuedPreferences
      queuedPreferences = null

      if (next) {
        let written: NotificationPreferences | null = null
        let failure: unknown
        try {
          written = await writePreferences(next)
        } catch (error) {
          failure = error
        }
        if (currentSession !== session) {
          return false
        }
        isSaved = Boolean(written)
        savedPreferences = written ?? savedPreferences
        mustRestorePreferences = !written && Boolean(savedPreferences)
        if (!written && !queuedPreferences) {
          set({ preferences: savedPreferences })
          onError('preferences', failure)
        }
      }

      if (mustRestorePreferences && !queuedPreferences && savedPreferences) {
        const isRestored = await writePreferences(savedPreferences).then(
          () => true,
          () => false,
        )
        if (currentSession !== session) {
          return false
        }
        mustRestorePreferences = !isRestored
      }
    } while (queuedPreferences)

    preferencesVersion++
    preferencesRequest = null
    set({ preferences: savedPreferences })
    return isSaved
  }

  const startSendingPreferences = () => {
    preferencesRequest = preferencesRequest ?? sendPreferences()
    return preferencesRequest
  }

  const loadPreferences = async (): Promise<PreferencesResult> => {
    const currentSession = session
    if (mustRestorePreferences) {
      await startSendingPreferences()
      if (currentSession !== session || mustRestorePreferences) {
        return 'error'
      }
    }

    const version = preferencesVersion
    try {
      const preferences = await api.getNotificationPreferences()
      if (version === preferencesVersion && !preferencesRequest) {
        savedPreferences = preferences
        set({ preferences })
      }
      return 'ready'
    } catch (error) {
      return isNetworkFailure(error) ? 'network_error' : 'error'
    }
  }

  const savePreferences = (preferences: NotificationPreferences): Promise<boolean> => {
    queuedPreferences = preferences
    set({ preferences })
    return startSendingPreferences()
  }

  const handleEvent = (event: NotificationEventTypes) => {
    if (state.status === 'idle') {
      return
    }
    record({ event })
    set({
      items: applyNotificationEvent(state.items, event, state.category),
      unreadCount: event.unread_count,
      ...(event.action === 'cleared' && { nextCursor: '' }),
    })
  }

  const reset = () => {
    session++
    listRequest++
    preferencesVersion++
    reading = 'none'
    pending = []
    recordings.clear()
    savedPreferences = null
    queuedPreferences = null
    preferencesRequest = null
    mustRestorePreferences = false
    isSummarySettingUncertain = false
    set(initialNotificationsState)
  }

  return {
    load,
    loadMore,
    setCategory,
    setRead,
    markAllRead,
    remove,
    removeAll,
    loadPreferences,
    savePreferences,
    handleEvent,
    reset,
  }
}
