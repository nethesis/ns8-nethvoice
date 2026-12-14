//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { whenIdle } from '@/composables/useAfterFirstView'

// The id of the element of index.html that lists the files of the phone island runtime,
// written by the build (vite.config.ts). The development server has none.
export const PHONE_ISLAND_ASSETS_ID = 'phone-island-assets'

const AssetPathSchema = v.pipe(v.string(), v.regex(/^\/[\w./-]+$/))

const AssetsSchema = v.object({ js: v.array(AssetPathSchema), css: v.array(AssetPathSchema) })

type Prefetch = { controller: AbortController; done: boolean }

let prefetch: Prefetch | null = null
let generation = 0

const readAssets = () => {
  const text = document.getElementById(PHONE_ISLAND_ASSETS_ID)?.textContent

  if (!text) {
    return null
  }
  try {
    const assets = v.safeParse(AssetsSchema, JSON.parse(text))
    return assets.success ? [...assets.output.js, ...assets.output.css] : null
  } catch {
    return null
  }
}

const saveData = () =>
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true

// The body is read to the end: only a complete answer is kept in the HTTP cache, where the
// import of the chunk finds it (the files have long-lived cache headers).
const download = async (href: string, signal: AbortSignal) => {
  const response = await fetch(href, {
    credentials: 'same-origin',
    priority: 'low',
    signal,
  } as RequestInit)

  if (!response.ok) {
    throw new Error(`${href}: ${response.status}`)
  }
  await response.arrayBuffer()
}

// Downloads the files of the phone island runtime into the HTTP cache without running them,
// while the sign-in form waits for the user: once signed in, the test phone registers as soon
// as its session is open instead of waiting for the largest chunk. Only the first call
// downloads, again after a call to stopPhoneIslandRuntimePrefetch.
export const prefetchPhoneIslandRuntime = () => {
  if (prefetch || saveData()) {
    return
  }
  const hrefs = readAssets()

  if (!hrefs) {
    return
  }
  const current: Prefetch = { controller: new AbortController(), done: false }
  prefetch = current

  Promise.all(hrefs.map((href) => download(href, current.controller.signal)))
    .then(() => {
      current.done = true
    })
    .catch(() => {
      if (prefetch === current) {
        prefetch = null
      }
    })
}

const pageLoaded = () =>
  new Promise<void>((resolve) => {
    if (document.readyState === 'complete') {
      resolve()
      return
    }
    window.addEventListener('load', () => resolve(), { once: true })
  })

// The same once the page has loaded and the browser is idle: the files of the sign-in form
// come first.
export const prefetchPhoneIslandRuntimeWhenIdle = async () => {
  const current = ++generation

  await pageLoaded()
  await whenIdle()

  if (current === generation) {
    prefetchPhoneIslandRuntime()
  }
}

// Stops a download still running (or about to start): on a slow link it would delay the
// sign-in and the first view, which come first. The shell downloads the runtime once the first
// view is shown.
export const stopPhoneIslandRuntimePrefetch = () => {
  generation += 1

  if (prefetch && !prefetch.done) {
    prefetch.controller.abort()
    prefetch = null
  }
}
