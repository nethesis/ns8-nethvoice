//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, effectScope, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { api } from '@/lib/api/client'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import {
  checkStoredVideoSource,
  VIDEO_STATUS_CACHE_TIME,
  VIDEO_STATUS_CONCURRENCY,
  type VideoSource,
  type VideoSourceCheck,
} from '@/lib/integrations/videoSources'
import { useLoginStore } from '@/stores/login'
import { useVideoSourceChecks } from './videoSources'

vi.mock('@/lib/integrations/videoSources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/integrations/videoSources')>()),
  checkStoredVideoSource: vi.fn(),
}))

const source = (name: string, url = `rtsp://192.0.2.1/${name}`): VideoSource => ({
  name,
  type: 'rtsp',
  url,
  user: '',
  hasSecret: false,
  extension: '',
  gates: [],
  tlsSkipVerify: false,
  tlsUnpinned: false,
  doorPhone: '',
  profileIds: [],
  pbxServer: false,
})

const check = (success: boolean): VideoSourceCheck => ({
  success,
  type: 'rtsp',
  imageUrl: success ? 'data:image/jpeg;base64,AA==' : '',
  mime: success ? 'image/jpeg' : '',
  video: null,
  warnings: [],
  reason: success ? null : 'timeout',
  message: '',
})

const pending: ((value: VideoSourceCheck) => void)[] = []

const flush = async () => {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve()
  }
  await nextTick()
}

const install = () => {
  localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify({ user: 'admin', hash: 'key' }))
  const pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada)
  setActivePinia(pinia)
}

const mount = (initial: VideoSource[], enabled = true) => {
  const sources = ref(initial)
  const isEnabled = ref(enabled)
  const scope = effectScope()
  const checks = scope.run(() =>
    useVideoSourceChecks(
      () => sources.value,
      () => isEnabled.value,
    ),
  )!
  return { checks, sources, isEnabled, scope }
}

const setup = (initial: VideoSource[], enabled = true) => {
  install()
  return mount(initial, enabled)
}

describe('useVideoSourceChecks', () => {
  afterEach(async () => {
    vi.useRealTimers()
    while (pending.length > 0) {
      pending.shift()?.(check(false))
      await flush()
    }
  })

  beforeEach(() => {
    sessionStorage.clear()
    pending.length = 0
    vi.mocked(checkStoredVideoSource).mockReset()
    vi.mocked(checkStoredVideoSource).mockImplementation(
      () => new Promise<VideoSourceCheck>((resolve) => pending.push(resolve)),
    )
  })

  it('tests every source once, with limited concurrency, and keeps the results', async () => {
    const { checks, sources } = setup(['a', 'b', 'c', 'd', 'e'].map((name) => source(name)))
    await flush()

    expect(checkStoredVideoSource).toHaveBeenCalledTimes(VIDEO_STATUS_CONCURRENCY)
    expect(checks.testingCount.value).toBe(5)
    expect(checks.statusOf('e')).toBe('testing')

    while (pending.length > 0) {
      pending.shift()?.(check(pending.length % 2 === 0))
      await flush()
    }
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(5)
    expect(checks.testingCount.value).toBe(0)
    expect(['connected', 'notConnected']).toContain(checks.statusOf('a'))

    sources.value = [...sources.value]
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(5)
  })

  it('stops the running and the queued tests on sign out, without testing again', async () => {
    const { checks } = setup(['a', 'b', 'c', 'd', 'e'].map((name) => source(name)))
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(VIDEO_STATUS_CONCURRENCY)
    const signals = vi
      .mocked(checkStoredVideoSource)
      .mock.calls.map(([, signal]) => signal as AbortSignal)
    vi.spyOn(api, 'GET').mockResolvedValue({ data: {}, response: new Response() } as never)

    await useLoginStore().logout()
    while (pending.length > 0) {
      pending.shift()?.(check(true))
      await flush()
    }

    expect(signals.every((signal) => signal.aborted)).toBe(true)
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(VIDEO_STATUS_CONCURRENCY)
    expect(checks.checkOf('a')).toBeNull()
  })

  it('runs two tests at a time', () => {
    expect(VIDEO_STATUS_CONCURRENCY).toBe(2)
  })

  it('reuses the results when the page opens again, until they expire', async () => {
    vi.useFakeTimers()
    const sources = ['a', 'b', 'c'].map((name) => source(name))
    const first = setup(sources)
    await flush()
    while (pending.length > 0) {
      pending.shift()?.(check(true))
      await flush()
    }
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(3)
    first.scope.stop()

    vi.advanceTimersByTime(VIDEO_STATUS_CACHE_TIME - 1000)
    const second = mount(sources)
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(3)
    expect(second.checks.statusOf('a')).toBe('connected')
    second.scope.stop()

    vi.advanceTimersByTime(VIDEO_STATUS_CACHE_TIME + 1000)
    const third = mount(sources)
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(3 + VIDEO_STATUS_CONCURRENCY)
    expect(third.checks.statusOf('a')).toBe('testing')
  })

  it('reuses the results after the page is loaded again in the same session', async () => {
    vi.useFakeTimers()
    const sources = ['a', 'b'].map((name) => source(name))
    const first = setup(sources)
    await flush()
    while (pending.length > 0) {
      pending.shift()?.(check(pending.length === 0))
      await flush()
    }
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(2)
    first.scope.stop()
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('base64')

    const reloaded = setup(sources)
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(2)
    expect([reloaded.checks.statusOf('a'), reloaded.checks.statusOf('b')].sort()).toEqual([
      'connected',
      'notConnected',
    ])
    reloaded.scope.stop()

    vi.advanceTimersByTime(VIDEO_STATUS_CACHE_TIME + 1000)
    setup(sources)
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(2 + VIDEO_STATUS_CONCURRENCY)
  })

  it('tests again after the administrator signs in again', async () => {
    const first = setup([source('a')])
    await flush()
    pending.shift()?.(check(true))
    await flush()
    first.scope.stop()
    vi.spyOn(api, 'GET').mockResolvedValue({ data: {}, response: new Response() } as never)
    await useLoginStore().logout()

    setup([source('a')])
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(2)
  })

  it('checks the status without the preview and asks for it only on request', async () => {
    const { checks } = setup([source('a')])
    await flush()
    expect(vi.mocked(checkStoredVideoSource).mock.lastCall?.[2]).toBe(false)
    pending.shift()?.(check(true))
    await flush()

    const previewed = checks.retest('a', { preview: true })
    await flush()
    expect(vi.mocked(checkStoredVideoSource).mock.lastCall?.[2]).toBe(true)
    pending.shift()?.(check(true))
    await expect(previewed).resolves.toMatchObject({ success: true })

    const tested = checks.retest('a')
    await flush()
    expect(vi.mocked(checkStoredVideoSource).mock.lastCall?.[2]).toBe(false)
    pending.shift()?.(check(true))
    await tested
  })

  it('waits until the sources are loaded', async () => {
    const { isEnabled } = setup([source('a')], false)
    await flush()
    expect(checkStoredVideoSource).not.toHaveBeenCalled()

    isEnabled.value = true
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(1)
  })

  it('tests again a source whose connection changed', async () => {
    const { checks, sources } = setup([source('a'), source('b')])
    await flush()
    pending.splice(0).forEach((resolve) => resolve(check(true)))
    await flush()
    expect(checks.statusOf('a')).toBe('connected')

    sources.value = [source('a', 'rtsp://192.0.2.9/other')]
    await flush()

    expect(checks.statusOf('a')).toBe('testing')
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(3)
    pending.splice(0).forEach((resolve) => resolve(check(false)))
    await flush()
    expect(checks.statusOf('a')).toBe('notConnected')
  })

  it('adopts a seeded result after a save without testing again', async () => {
    const { checks, sources } = setup([])
    checks.seed('Front door', check(true))
    sources.value = [source('Front door')]
    await flush()

    expect(checks.statusOf('Front door')).toBe('connected')
    expect(checks.checkOf('Front door')?.imageUrl).toBe('data:image/jpeg;base64,AA==')
    expect(checkStoredVideoSource).not.toHaveBeenCalled()

    sources.value = [source('Front door', 'rtsp://192.0.2.7/moved')]
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(1)
  })

  it('keeps a seeded result when an older check of the same source ends later', async () => {
    const { checks, sources } = setup([source('a', 'rtsp://192.0.2.1/old')])
    await flush()
    expect(checks.statusOf('a')).toBe('testing')

    checks.seed('a', check(true))
    sources.value = [source('a', 'rtsp://192.0.2.1/new')]
    await flush()
    expect(checks.statusOf('a')).toBe('connected')

    pending.shift()?.(check(false))
    await flush()
    expect(checks.statusOf('a')).toBe('connected')
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(1)
  })

  it('tests a source again on request and returns the new result', async () => {
    const { checks } = setup([source('a')])
    await flush()
    pending.shift()?.(check(false))
    await flush()
    expect(checks.statusOf('a')).toBe('notConnected')

    const retest = checks.retest('a')
    await flush()
    expect(checks.statusOf('a')).toBe('testing')
    pending.shift()?.(check(true))

    await expect(retest).resolves.toMatchObject({ success: true })
    expect(checks.statusOf('a')).toBe('connected')
    await expect(checks.retest('missing')).resolves.toBeNull()
  })

  it('forgets a deleted source', async () => {
    const { checks, sources } = setup([source('a')])
    await flush()
    pending.shift()?.(check(true))
    await flush()

    checks.forget('a')
    sources.value = []
    await flush()
    expect(checks.checkOf('a')).toBeNull()

    sources.value = [source('a')]
    await flush()
    expect(checkStoredVideoSource).toHaveBeenCalledTimes(2)
  })
})
