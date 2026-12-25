// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Loads the user info without logging the user out on a temporary failure.
 *
 * Only an answer of the server that rejects the session (401 or 403) ends
 * the session. Any other failure (no answer, timeout, 5xx, 429...) keeps the
 * current data and tries again with a capped exponential backoff and jitter,
 * until a load succeeds or the session is rejected.
 */

export type UserInfoAttempt<T> = { ok: true; data: T } | { ok: false; status?: number }

export const USER_INFO_RETRY_BASE_MS = 2 * 1000
export const USER_INFO_RETRY_MAX_MS = 30 * 1000

/** The server does not accept the session any more (expired or revoked token, disabled user) */
export const isSessionRejected = (status?: number): boolean => status === 401 || status === 403

/**
 * Delay before the next attempt after `failures` failures in a row:
 * 2 s, 4 s, 8 s, 16 s, then 30 s, each one reduced by up to a half at random
 * so that many clients do not try again in the same instant
 */
export const userInfoRetryDelay = (
  failures: number,
  random: () => number = Math.random,
  baseMs = USER_INFO_RETRY_BASE_MS,
  maxMs = USER_INFO_RETRY_MAX_MS,
): number => {
  const nominal = Math.min(maxMs, baseMs * 2 ** Math.max(0, failures - 1))
  return Math.round(nominal * (0.5 + 0.5 * random()))
}

export interface UserInfoLoaderOptions<T> {
  fetch: () => Promise<UserInfoAttempt<T>>
  // not awaited: the next load does not wait for it
  onLoaded: (data: T) => unknown
  onSessionRejected: (status: number) => void
  onRetry?: (failures: number, delayMs: number, status?: number) => void
  random?: () => number
  setTimer?: (fn: () => void, ms: number) => any
  clearTimer?: (timer: any) => void
}

/**
 * load() starts an attempt now, unless one is in progress: then one more
 * attempt follows it, since its data may predate the request (e.g. a profile
 * changed by the administrator), and load() returns that one. Any number of
 * calls in the meantime share it. A pending retry is replaced by the new
 * attempt, so retries never pile up. stop() cancels the pending retry and
 * ignores the attempt in progress; after a rejected session the loader stops
 * by itself.
 */
export const createUserInfoLoader = <T>(options: UserInfoLoaderOptions<T>) => {
  const random = options.random || Math.random
  const setTimer = options.setTimer || ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer || ((timer: any) => clearTimeout(timer))
  let inFlight: Promise<void> | null = null
  // the attempt that follows the one in progress, requested during it
  let next: Promise<void> | null = null
  let retryTimer: any = null
  let failures = 0
  let stopped = false

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimer(retryTimer)
      retryTimer = null
    }
  }

  const attempt = async () => {
    let result: UserInfoAttempt<T>
    try {
      result = await options.fetch()
    } catch (error) {
      result = { ok: false }
    }
    if (stopped) {
      return
    }
    if (result.ok) {
      failures = 0
      try {
        Promise.resolve(options.onLoaded(result.data)).catch((error) => console.error(error))
      } catch (error) {
        console.error(error)
      }
      return
    }
    if (isSessionRejected(result.status)) {
      stopped = true
      options.onSessionRejected(result.status as number)
      return
    }
    failures++
    const delay = userInfoRetryDelay(failures, random)
    options.onRetry?.(failures, delay, result.status)
    clearRetry()
    retryTimer = setTimer(() => {
      retryTimer = null
      void load()
    }, delay)
  }

  const load = (): Promise<void> => {
    if (stopped) {
      return Promise.resolve()
    }
    if (inFlight) {
      if (!next) {
        next = inFlight.then(() => {
          next = null
          return load()
        })
      }
      return next
    }
    clearRetry()
    inFlight = attempt().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  const stop = () => {
    stopped = true
    clearRetry()
  }

  return {
    load,
    stop,
    isRetryPending: () => retryTimer !== null,
    getFailures: () => failures,
  }
}
