// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

export interface RefreshTimers {
  setTimeout: (fn: () => void, delayMs: number) => unknown
  clearTimeout: (id: unknown) => void
}

export interface HistoryRefreshScheduler {
  // a call ended: refresh the history soon, and once more later
  reload: () => void
  // a history request started or ended
  fetchStarted: () => void
  fetchEnded: () => void
  // cancels the refreshes still waiting
  dispose: () => void
}

/**
 * Schedules the refreshes of the history page after the end of a call.
 *
 * Every reload asks for an early refresh and a trailing one. The early refresh
 * already waiting is kept: on a busy queue a call ends every second or so, and
 * a timer started again at each reload would never fire, leaving the page
 * loading for as long as the calls go on. The reloads that come meanwhile are
 * covered by it. The trailing refresh moves to the last reload, so that the
 * page is refreshed once more after the last call has been written.
 *
 * A refresh never overlaps a running request: one that comes while a request
 * runs waits for it, and runs once after it.
 */
export function createHistoryRefreshScheduler(
  refresh: () => void,
  timers: RefreshTimers,
  earlyDelayMs: number = 1500,
  trailingDelayMs: number = 5000,
): HistoryRefreshScheduler {
  let early: unknown = null
  let trailing: unknown = null
  let fetches = 0
  let pending = false

  const fire = () => {
    if (fetches > 0) {
      pending = true
      return
    }
    refresh()
  }

  const reload = () => {
    if (early === null) {
      early = timers.setTimeout(() => {
        early = null
        fire()
      }, earlyDelayMs)
    }
    if (trailing !== null) {
      timers.clearTimeout(trailing)
    }
    trailing = timers.setTimeout(() => {
      trailing = null
      fire()
    }, trailingDelayMs)
  }

  const fetchStarted = () => {
    fetches += 1
  }

  const fetchEnded = () => {
    fetches = Math.max(0, fetches - 1)
    if (fetches === 0 && pending) {
      pending = false
      refresh()
    }
  }

  const dispose = () => {
    if (early !== null) {
      timers.clearTimeout(early)
      early = null
    }
    if (trailing !== null) {
      timers.clearTimeout(trailing)
      trailing = null
    }
    pending = false
  }

  return { reload, fetchStarted, fetchEnded, dispose }
}
