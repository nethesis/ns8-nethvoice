// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { store } from '../store'
import { createRealtimeBatcher } from './realtimeBatcher'
import { createCoalescedRunner } from './coalescedRunner'
import { buildOperators, getExtensions, getUserEndpointsAll } from './operators'
import { getUserInfo } from '../services/user'

// Minimum time between two background refreshes of the operators data
export const OPERATORS_REFRESH_MIN_INTERVAL_MS = 10 * 1000

// The batcher used by the application for the phone island realtime events
export const realtimeBatcher = createRealtimeBatcher({
  getState: () => store.getState(),
  dispatch: store.dispatch,
})

// Apply the pending events as soon as the tab is visible again
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      realtimeBatcher.flush()
    }
  })
}

/**
 * The user endpoints of the response of a request started with
 * realtimeBatcher.startPresenceRead(), with the newest main presence of each operator
 * (see realtimeBatcher.presenceToStore).
 */
export const withNewestPresence = (endpoints: any, read: number) => {
  Object.keys(endpoints || {}).forEach((operatorName) => {
    const endpoint = endpoints[operatorName]
    if (endpoint && typeof endpoint === 'object') {
      endpoint.mainPresence = realtimeBatcher.presenceToStore(
        operatorName,
        read,
        endpoint.mainPresence,
      )
    }
  })
  return endpoints
}

/**
 * The user info response of a request started with realtimeBatcher.startPresenceRead(),
 * with the newest main presence of the user (see realtimeBatcher.presenceToStore).
 */
export const userInfoWithNewestPresence = <T extends { data?: any } | undefined>(
  userInfo: T,
  read: number,
): T => {
  const data = userInfo?.data
  if (data && typeof data === 'object') {
    data.mainPresence = realtimeBatcher.presenceToStore(data.username, read, data.mainPresence)
  }
  return userInfo
}

// The user info (GET /user/me) with the newest main presence of the user
export const getUserInfoWithNewestPresence = async () => {
  const read = realtimeBatcher.startPresenceRead()
  return userInfoWithNewestPresence(await getUserInfo(), read)
}

/**
 * Reload user endpoints and extensions without touching the loaded flags: the current
 * data stays on screen and is replaced when the new one arrives.
 */
// incremented by resetRealtimeUpdates: a refresh started before it is not applied
let refreshGeneration = 0

// stops waiting for the end of the first load, see waitForFirstLoad
let stopWaitingFirstLoad: (() => void) | null = null

const refreshOperatorsInBackground = async () => {
  if (store.getState().operators.isLoading) {
    // the first load is still running: its data can be older than the reason of
    // this refresh (e.g. a socket reconnection), refresh again when it ends
    waitForFirstLoad()
    return
  }

  const generation = refreshGeneration
  // the events received from now on can be newer than the snapshot
  const tracker = realtimeBatcher.track()
  const presenceRead = realtimeBatcher.startPresenceRead()
  let endpoints: any
  let extensions: any
  try {
    ;[endpoints, extensions] = await Promise.all([
      // the presence of the response is compared with the other reads when it arrives,
      // not when the extensions arrive too: a user info read started before it and
      // answered meanwhile is older (see realtimeBatcher.presenceToStore)
      getUserEndpointsAll().then((response: any) =>
        generation === refreshGeneration ? withNewestPresence(response, presenceRead) : response,
      ),
      getExtensions(),
    ])
  } catch (e) {
    tracker.stop()
    throw e
  }
  if (generation !== refreshGeneration) {
    tracker.stop()
    return
  }

  realtimeBatcher.flush()

  const before = store.getState().operators
  store.dispatch.operators.setUserEndpoints(withNewestPresence(endpoints, presenceRead))
  store.dispatch.operators.setExtensions(extensions)

  if (!before.isUserEndpointsLoaded || !before.isExtensionsLoaded) {
    // as in the first load: the flags change and Layout builds the operators
    store.dispatch.operators.setUserEndpointsLoaded(true)
    store.dispatch.operators.setExtensionsLoaded(true)
    tracker.replay()
    return
  }

  const operatorsState = store.getState().operators
  if (
    operatorsState.isGroupsLoaded &&
    operatorsState.isAvatarsLoaded &&
    operatorsState.isFavoritesLoaded
  ) {
    buildOperators(operatorsState)
  }
  // the events received during the requests go on top of the snapshot
  tracker.replay()
}

const operatorsRefreshRunner = createCoalescedRunner(
  refreshOperatorsInBackground,
  OPERATORS_REFRESH_MIN_INTERVAL_MS,
)

// one refresh when the first load of the operators ends
const waitForFirstLoad = () => {
  if (stopWaitingFirstLoad) {
    return
  }
  const unsubscribe = store.subscribe(() => {
    if (!store.getState().operators.isLoading) {
      stopWaitingFirstLoad?.()
      // the interval starts from the refresh that found the load running: run now
      operatorsRefreshRunner.reset()
      operatorsRefreshRunner.schedule()
    }
  })
  stopWaitingFirstLoad = () => {
    unsubscribe()
    stopWaitingFirstLoad = null
  }
}

// the events received during the first load of the operators
let firstLoadTracker: ReturnType<typeof realtimeBatcher.track> | null = null

/**
 * Call when the first load of the operators starts: the events received from now on
 * can be newer than the data loaded, and the ones of operators not built yet would be
 * lost. operatorsBuilt() applies them again on top of the operators.
 */
export const trackOperatorsLoad = () => {
  firstLoadTracker?.stop()
  firstLoadTracker = realtimeBatcher.track()
}

// the first load of the operators failed
export const stopTrackingOperatorsLoad = () => {
  firstLoadTracker?.stop()
  firstLoadTracker = null
}

/**
 * Call after the operators are built: applies the events received during the first
 * load, and the connected calls of the queues follow the conversations of the operators.
 */
export const operatorsBuilt = () => {
  const tracker = firstLoadTracker
  firstLoadTracker = null
  if (tracker) {
    tracker.replay()
  } else {
    realtimeBatcher.syncConnectedCalls()
  }
}

/**
 * Ask for a background refresh of the operators data (e.g. after a socket reconnection).
 * Requests within OPERATORS_REFRESH_MIN_INTERVAL_MS collapse into one trailing refresh.
 */
export const scheduleOperatorsRefresh = () => operatorsRefreshRunner.schedule()

/**
 * Drop the pending realtime events and the operators refresh, e.g. on logout or when
 * the layout is unmounted: nothing of the old session reaches the store afterwards,
 * and the next session refreshes the operators without waiting for the interval.
 */
export const resetRealtimeUpdates = () => {
  refreshGeneration++
  stopWaitingFirstLoad?.()
  firstLoadTracker = null
  realtimeBatcher.reset()
  operatorsRefreshRunner.reset()
}
