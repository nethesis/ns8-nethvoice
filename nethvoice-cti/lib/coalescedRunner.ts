// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Runs an async task at most once every minIntervalMs.
 *
 * schedule() runs the task now if it is idle and the last run started at least
 * minIntervalMs ago. Otherwise a single trailing run is scheduled: after the
 * running task ends, or when the interval expires. Any number of schedule()
 * calls in the meantime collapse into that one trailing run.
 */
export const createCoalescedRunner = (task: () => Promise<any> | any, minIntervalMs: number) => {
  let inFlight = false
  let trailing = false
  let lastRunAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const run = async () => {
    timer = null
    inFlight = true
    lastRunAt = Date.now()
    try {
      await task()
    } catch (e) {
      console.error(e)
    } finally {
      inFlight = false
      if (trailing) {
        trailing = false
        schedule()
      }
    }
  }

  const schedule = () => {
    if (inFlight) {
      trailing = true
      return
    }
    if (timer !== null) {
      return
    }
    const wait = lastRunAt + minIntervalMs - Date.now()
    if (wait <= 0) {
      void run()
    } else {
      timer = setTimeout(run, wait)
    }
  }

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    trailing = false
  }

  // cancel and forget the last run: the next schedule() runs the task at once
  const reset = () => {
    cancel()
    lastRunAt = 0
  }

  return { schedule, cancel, reset, isRunning: () => inFlight }
}
