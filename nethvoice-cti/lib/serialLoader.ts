// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

export interface SerialLoadResult<T> {
  key: string
  data: T
}

export interface SerialLoader<A, T> {
  load: (key: string, args: A, seq?: number) => Promise<SerialLoadResult<T>>
}

interface QueuedLoad<A, T> {
  key: string
  args: A
  seq: number
  promise: Promise<SerialLoadResult<T>>
  resolve: (result: SerialLoadResult<T>) => void
  reject: (error: unknown) => void
}

/**
 * Runs one load at a time, shared by every caller.
 *
 * A request for the key that is loading joins that load when the load already
 * covers it: its seq is not newer than the seq the load started for (seq counts
 * the reloads asked, so two components that see the same reload ask for the
 * same seq). Any other request made while a load runs waits for it, and then
 * one more load runs for all of them, with the key and the arguments of the
 * last request: it resolves with that key, which callers compare with theirs.
 */
export function createSerialLoader<A, T>(fetch: (args: A) => Promise<T>): SerialLoader<A, T> {
  let running: { key: string; seq: number; promise: Promise<SerialLoadResult<T>> } | null = null
  let queued: QueuedLoad<A, T> | null = null

  const start = (key: string, args: A, seq: number): Promise<SerialLoadResult<T>> => {
    const promise = Promise.resolve()
      .then(() => fetch(args))
      .then((data) => ({ key, data }))
    running = { key, seq, promise }
    const next = () => {
      running = null
      if (queued) {
        const waiting = queued
        queued = null
        start(waiting.key, waiting.args, waiting.seq).then(waiting.resolve, waiting.reject)
      }
    }
    promise.then(next, next)
    return promise
  }

  const load = (key: string, args: A, seq: number = 0): Promise<SerialLoadResult<T>> => {
    if (!running) {
      return start(key, args, seq)
    }
    if (running.key === key && running.seq >= seq) {
      return running.promise
    }
    if (queued) {
      queued.key = key
      queued.args = args
      queued.seq = Math.max(queued.seq, seq)
      return queued.promise
    }
    let resolve: (result: SerialLoadResult<T>) => void = () => {}
    let reject: (error: unknown) => void = () => {}
    const promise = new Promise<SerialLoadResult<T>>((res, rej) => {
      resolve = res
      reject = rej
    })
    queued = { key, args, seq, promise, resolve, reject }
    return promise
  }

  return { load }
}
