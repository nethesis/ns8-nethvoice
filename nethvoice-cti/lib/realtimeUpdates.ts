// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { store } from '../store'
import { createRealtimeBatcher } from './realtimeBatcher'
import { createCoalescedRunner } from './coalescedRunner'
import { buildOperators, getExtensions, getUserEndpointsAll } from './operators'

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
 * Reload user endpoints and extensions without touching the loaded flags: the current
 * data stays on screen and is replaced when the new one arrives.
 */
// incremented by resetRealtimeUpdates: a refresh started before it is not applied
let refreshGeneration = 0

const refreshOperatorsInBackground = async () => {
  if (store.getState().operators.isLoading) {
    // the first load is still running and will bring fresh data
    return
  }

  const generation = refreshGeneration
  const [endpoints, extensions] = await Promise.all([getUserEndpointsAll(), getExtensions()])
  if (generation !== refreshGeneration) {
    return
  }

  // events received before the reply are older than it: apply them first
  realtimeBatcher.flush()

  const before = store.getState().operators
  store.dispatch.operators.setUserEndpoints(endpoints)
  store.dispatch.operators.setExtensions(extensions)

  if (!before.isUserEndpointsLoaded || !before.isExtensionsLoaded) {
    // as in the first load: the flags change and Layout builds the operators
    store.dispatch.operators.setUserEndpointsLoaded(true)
    store.dispatch.operators.setExtensionsLoaded(true)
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
}

const operatorsRefreshRunner = createCoalescedRunner(
  refreshOperatorsInBackground,
  OPERATORS_REFRESH_MIN_INTERVAL_MS,
)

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
  realtimeBatcher.reset()
  operatorsRefreshRunner.reset()
}
