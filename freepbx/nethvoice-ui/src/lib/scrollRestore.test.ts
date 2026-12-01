//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RouteLocationNormalized } from 'vue-router'
import {
  forgetScrollPositions,
  rememberScrollPosition,
  scrollBehavior,
  SCROLL_RESTORE_TIMEOUT,
} from './scrollRestore'

const location = (fullPath: string) =>
  ({ fullPath, matched: [{}] }) as unknown as RouteLocationNormalized

const scrollTo = (top: number) =>
  Object.defineProperty(window, 'scrollY', { value: top, configurable: true })

const setPageHeight = (height: number) =>
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    value: height,
    configurable: true,
  })

describe('scrollBehavior', () => {
  beforeEach(() => {
    forgetScrollPositions()
    setPageHeight(5000)
    scrollTo(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should go to the top on the first visit of a page', async () => {
    expect(await scrollBehavior(location('/users/users'), location('/dashboard'), null)).toEqual({
      top: 0,
    })
  })

  it('should restore the position of back and forward navigations', async () => {
    expect(
      await scrollBehavior(location('/users/users'), location('/dashboard'), { left: 0, top: 800 }),
    ).toEqual({ top: 800, left: 0 })
  })

  it('should restore the position of a page visited before in the app', async () => {
    scrollTo(640)
    rememberScrollPosition(location('/users/users'))

    expect(await scrollBehavior(location('/users/users'), location('/dashboard'), null)).toEqual({
      top: 640,
      left: 0,
    })
  })

  it('should forget the positions when the user signs out', async () => {
    scrollTo(640)
    rememberScrollPosition(location('/users/users'))
    forgetScrollPositions()

    expect(await scrollBehavior(location('/users/users'), location('/dashboard'), null)).toEqual({
      top: 0,
    })
  })

  it('should keep the position when the address does not change', async () => {
    expect(await scrollBehavior(location('/users/users'), location('/users/users'), null)).toBe(
      false,
    )
  })

  it('should wait for the page to be long enough before scrolling', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame'] })
    setPageHeight(100)
    let resolved = false
    const result = scrollBehavior(location('/users/users'), location('/dashboard'), {
      left: 0,
      top: 2000,
    })
    void Promise.resolve(result).then(() => (resolved = true))

    vi.advanceTimersByTime(100)
    await Promise.resolve()
    expect(resolved).toBe(false)

    setPageHeight(5000)
    vi.advanceTimersByTime(20)
    expect(await result).toEqual({ top: 2000, left: 0 })
  })

  it('should give up waiting after a timeout', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame'] })
    setPageHeight(100)
    const result = scrollBehavior(location('/users/users'), location('/dashboard'), {
      left: 0,
      top: 2000,
    })

    vi.advanceTimersByTime(SCROLL_RESTORE_TIMEOUT + 20)

    expect(await result).toEqual({ top: 2000, left: 0 })
  })
})
