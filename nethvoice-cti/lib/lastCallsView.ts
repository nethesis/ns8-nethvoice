// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SerialLoader } from './serialLoader'

export interface LastCallsViewHandlers<T> {
  // the answer to show: it is for the current request key
  show: (data: T) => void
  // whether the panel shows its skeleton instead of rows
  loading: (loading: boolean) => void
}

export interface LastCallsView<A> {
  request: (key: string, args: A, seq?: number) => Promise<void>
}

/**
 * The requests of one mount of the "Last calls" panel, made through the shared
 * serial loader.
 *
 * The key of a request (user, date range, sort) says which rows it is for. An
 * answer is shown when its key is the key of the latest request, also when
 * newer requests for the same key are still running: on a busy line calls end
 * faster than the server answers, and waiting for the answer to the latest
 * request would never show anything. Only answers for another key are dropped.
 *
 * The skeleton is shown while a request runs and the rows on screen are not
 * for its key: before the first answer, and after a change of the key (the
 * sort, the date range), when the rows on screen are in another order or for
 * other days. A reload for the key already shown keeps its rows on screen. The
 * skeleton goes once every request has settled, also when they failed.
 */
export function createLastCallsView<A, T>(
  loader: SerialLoader<A, T>,
  handlers: LastCallsViewHandlers<T>,
): LastCallsView<A> {
  let currentKey: string | null = null
  let shownKey: string | null = null
  let running = 0

  const isLoading = () => running > 0 && shownKey !== currentKey

  const request = async (key: string, args: A, seq: number = 0): Promise<void> => {
    currentKey = key
    running++
    handlers.loading(isLoading())
    try {
      // the loader may answer with the key of a later request (see serialLoader)
      const result = await loader.load(key, args, seq)
      if (result.key === currentKey && result.data) {
        shownKey = result.key
        handlers.show(result.data)
      }
    } catch (error) {
      // the error has been handled by the fetch
    } finally {
      running--
      handlers.loading(isLoading())
    }
  }

  return { request }
}
