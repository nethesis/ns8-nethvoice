//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const JS = '/pbx/assets/phoneIslandRuntime-abc123.js'
const CSS_FILE = '/pbx/assets/phoneIslandRuntime-def456.css'

type Module = typeof import('./runtimePreload')

const writeAssets = (id: string, text: string) => {
  const element = document.createElement('script')
  element.type = 'application/json'
  element.id = id
  element.textContent = text
  document.head.appendChild(element)
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let fetchMock: ReturnType<typeof vi.fn>
let runtime: Module

beforeEach(async () => {
  vi.resetModules()
  fetchMock = vi.fn(
    (_href: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
        setTimeout(() => resolve(new Response('x')), 0)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  runtime = await import('./runtimePreload')
})

afterEach(() => {
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
})

const fetched = () => fetchMock.mock.calls.map(([href]) => href)

describe('prefetchPhoneIslandRuntime', () => {
  it('downloads the files listed by the build once, without running them', async () => {
    writeAssets(runtime.PHONE_ISLAND_ASSETS_ID, JSON.stringify({ js: [JS], css: [CSS_FILE] }))

    runtime.prefetchPhoneIslandRuntime()
    runtime.prefetchPhoneIslandRuntime()
    await settle()
    runtime.stopPhoneIslandRuntimePrefetch()
    runtime.prefetchPhoneIslandRuntime()

    expect(fetched()).toEqual([JS, CSS_FILE])
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ priority: 'low' })
    expect(document.head.querySelector('script[src], link')).toBeNull()
  })

  it('stops a download still running, and downloads again when asked', async () => {
    writeAssets(runtime.PHONE_ISLAND_ASSETS_ID, JSON.stringify({ js: [JS], css: [] }))

    runtime.prefetchPhoneIslandRuntime()
    const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal
    runtime.stopPhoneIslandRuntimePrefetch()

    expect(signal?.aborted).toBe(true)
    await settle()
    runtime.prefetchPhoneIslandRuntime()
    expect(fetched()).toEqual([JS, JS])
  })

  it('does not start a download waiting for the idle browser once stopped', async () => {
    writeAssets(runtime.PHONE_ISLAND_ASSETS_ID, JSON.stringify({ js: [JS], css: [] }))

    const waiting = runtime.prefetchPhoneIslandRuntimeWhenIdle()
    runtime.stopPhoneIslandRuntimePrefetch()
    await waiting

    expect(fetched()).toEqual([])
  })

  it('does nothing without the list (development server) or with an invalid one', () => {
    runtime.prefetchPhoneIslandRuntime()
    writeAssets(runtime.PHONE_ISLAND_ASSETS_ID, '{"js":["https://example.com/x.js"],"css":[]}')
    runtime.prefetchPhoneIslandRuntime()
    document.head.innerHTML = ''
    writeAssets(runtime.PHONE_ISLAND_ASSETS_ID, 'not json')
    runtime.prefetchPhoneIslandRuntime()

    expect(fetched()).toEqual([])
  })
})
