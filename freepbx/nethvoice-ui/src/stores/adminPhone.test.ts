//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import i18n, { loadLocaleMessages } from '@/i18n'
import {
  ADMIN_PHONE_CHANNEL_NAME,
  ADMIN_PHONE_HOLDER_PREFIX,
  ADMIN_PHONE_HOLDER_TIMEOUT,
  ADMIN_PHONE_PREPARE_LIMIT,
  ADMIN_PHONE_RELOAD_DELAY,
  ADMIN_PHONE_RENEW_LIMIT,
  ADMIN_PHONE_TAKEOVER_WINDOW,
  getServiceExtension,
} from '@/lib/adminPhone/adminPhone'
import { apiV2 } from '@/lib/api/v2'
import { ApiError } from '@/lib/api/errors'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import { useLoginStore } from '@/stores/login'
import { useAdminPhoneStore } from './adminPhone'

vi.mock('@/lib/api/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/v2')>()),
  apiV2: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), use: vi.fn() },
}))

vi.mock('@/lib/api/client', () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn(), use: vi.fn() },
  configureApiClient: vi.fn(),
}))

const sessionEnvelope = (session: object) => ({
  code: 201,
  message: 'administrator phone session opened',
  data: { session },
})

const notifications = vi.hoisted(() => ({
  createNotification: vi.fn(),
  createNotificationFromError: vi.fn(),
}))

vi.mock('@/stores/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/notifications')>()),
  useNotificationsStore: () => notifications,
}))

const SESSION = {
  extension: '770000',
  secret: 'f00dcafe',
  display_name: 'Admin (test)',
  sip_host: '127.0.0.1',
  sip_port: 5060,
  cti_host: 'cti2.example.org',
  reloading: false,
  trunk_calls: true,
}

type PostRequest = { body: { holder_token?: string; take_over?: boolean } }

const mockSession = (session: object = SESSION) =>
  vi.mocked(apiV2.POST).mockResolvedValue({
    data: sessionEnvelope(session),
    response: new Response(),
  } as never)

const createStore = () => {
  localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify({ user: 'admin', hash: 'secret' }))
  const pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada).use(i18n)
  setActivePinia(pinia)
  return useAdminPhoneStore()
}

const emit = (name: string, detail: object = {}) =>
  window.dispatchEvent(new CustomEvent(name, { detail }))

const callStarts = () => {
  const numbers: string[] = []
  const listener = (event: Event) => {
    if (event instanceof CustomEvent) {
      numbers.push(String(event.detail.number))
    }
  }
  window.addEventListener('phone-island-call-start', listener)
  return { numbers, stop: () => window.removeEventListener('phone-island-call-start', listener) }
}

type FakeRequest = {
  callback: (lock: Lock | null) => unknown
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

class FakeLockManager {
  held = false
  stolen = false
  private release: (() => void) | null = null
  private abortHolder: ((reason: unknown) => void) | null = null
  private queue: FakeRequest[] = []

  holdElsewhere() {
    this.held = true
    this.release = () => this.next()
    this.abortHolder = () => undefined
    return () => this.release?.()
  }

  request(_name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) {
    return new Promise((resolve, reject) => {
      const entry = { callback, resolve, reject }

      if (options.steal) {
        this.abortHolder?.(new DOMException('stolen', 'AbortError'))
        this.stolen = true
        this.grant(entry)
        return
      }
      if (!this.held) {
        this.grant(entry)
        return
      }
      if (options.ifAvailable) {
        Promise.resolve(callback(null)).then(resolve, reject)
        return
      }
      this.queue.push(entry)
      options.signal?.addEventListener('abort', () => {
        this.queue = this.queue.filter((queued) => queued !== entry)
        reject(new DOMException('aborted', 'AbortError'))
      })
    })
  }

  private grant(entry: FakeRequest) {
    this.held = true
    this.abortHolder = entry.reject
    const lock = { name: 'lock', mode: 'exclusive' } as Lock
    this.release = () => this.next()
    Promise.resolve(entry.callback(lock)).then((value) => {
      entry.resolve(value)
      if (this.abortHolder === entry.reject) {
        this.next()
      }
    }, entry.reject)
  }

  private next() {
    this.held = false
    this.abortHolder = null
    this.release = null
    const entry = this.queue.shift()
    if (entry) {
      this.grant(entry)
    }
  }
}

class FakeBroadcastChannel {
  static channels: FakeBroadcastChannel[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  private closed = false

  constructor(readonly name: string) {
    FakeBroadcastChannel.channels.push(this)
  }

  postMessage(data: unknown) {
    for (const channel of FakeBroadcastChannel.channels) {
      if (channel !== this && channel.name === this.name && !channel.closed) {
        queueMicrotask(() => channel.onmessage?.(new MessageEvent('message', { data })))
      }
    }
  }

  close() {
    this.closed = true
  }
}

const otherTab = (inCall: boolean) => {
  const channel = new FakeBroadcastChannel(ADMIN_PHONE_CHANNEL_NAME)
  const tab = { inCall, messages: [] as unknown[] }

  channel.onmessage = (event) => {
    tab.messages.push(event.data)

    if (event.data?.type === 'query') {
      channel.postMessage({ type: 'status', inCall: tab.inCall })
    }
  }
  return {
    messages: tab.messages,
    query: () => channel.postMessage({ type: 'query' }),
    setInCall: (value: boolean, announce = true) => {
      tab.inCall = value

      if (announce) {
        channel.postMessage({ type: 'status', inCall: value })
      }
    },
  }
}

describe('useAdminPhoneStore', () => {
  beforeAll(async () => {
    await loadLocaleMessages('en')
    i18n.global.locale.value = 'en'
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(apiV2.POST).mockReset()
    notifications.createNotification.mockReset()
    notifications.createNotificationFromError.mockReset()
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts disabled', () => {
    const store = createStore()

    expect(store.state).toBe('inactive')
    expect(store.isEnabled).toBe(false)
    expect(store.dataConfig).toBe('')
  })

  it('prepares the session and waits for the registration', async () => {
    mockSession()
    const store = createStore()

    await store.enable()

    expect(apiV2.POST).toHaveBeenCalledWith('/admin-phone/sessions', {
      body: { holder_token: expect.stringMatching(/^[0-9a-f]{32}$/), take_over: true },
    })
    expect(store.state).toBe('registering')
    expect(store.extension).toBe('770000')
    expect(atob(store.dataConfig)).toBe('cti2.example.org:::770000:f00dcafe:127.0.0.1:5060')
    await expect(getServiceExtension()).resolves.toBe('770000')

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.state).toBe('ready')
    expect(store.canCall).toBe(true)
  })

  it('keeps the secret out of the browser storage', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})

    const stored = [
      ...Object.values({ ...localStorage }),
      ...Object.values({ ...sessionStorage }),
    ].join('\n')
    expect(stored).not.toContain('f00dcafe')
  })

  it('waits for the reload of the PBX before mounting the phone', async () => {
    mockSession({ ...SESSION, reloading: true })
    const store = createStore()

    const enabling = store.enable()
    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_RELOAD_DELAY - 1)
    expect(store.state).toBe('starting')
    expect(store.dataConfig).toBe('')

    await vi.advanceTimersByTimeAsync(1)
    await enabling
    expect(store.state).toBe('registering')
    expect(store.dataConfig).not.toBe('')
  })

  it('shows the test phone as being prepared until it registers', async () => {
    mockSession({ ...SESSION, reloading: true })
    const store = createStore()

    const enabling = store.enable()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.isPreparing).toBe(true)
    expect(store.preparingExtension).toBe('770000')

    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_RELOAD_DELAY)
    await enabling
    expect(store.isPreparing).toBe(true)

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.state).toBe('ready')
    expect(store.isPreparing).toBe(false)
  })

  it('keeps the test phone as being prepared across the renewals until it registers', async () => {
    mockSession({ ...SESSION, reloading: true })
    const store = createStore()

    const enabling = store.enable()
    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_RELOAD_DELAY)
    await enabling
    mockSession()
    for (let failure = 0; failure <= ADMIN_PHONE_RENEW_LIMIT; failure++) {
      store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(store.state).toBe('error')
    expect(store.preparingExtension).toBe('770000')

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.state).toBe('ready')
    expect(store.isPreparing).toBe(false)
  })

  it('stops showing the test phone as being prepared after the limit', async () => {
    mockSession({ ...SESSION, reloading: true })
    const store = createStore()

    const enabling = store.enable()
    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_RELOAD_DELAY)
    await enabling
    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_PREPARE_LIMIT - ADMIN_PHONE_RELOAD_DELAY - 1)
    expect(store.isPreparing).toBe(true)

    await vi.advanceTimersByTimeAsync(1)
    expect(store.isPreparing).toBe(false)
    expect(store.state).toBe('registering')
  })

  it('does not show a phone that already exists as being prepared', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    expect(store.isPreparing).toBe(false)
  })

  it('shows the error when the session cannot be prepared', async () => {
    vi.mocked(apiV2.POST).mockRejectedValue(
      new ApiError({
        status: 500,
        method: 'POST',
        url: '/freepbx/rest/v2/admin-phone/sessions',
        body: { message: 'Cannot prepare the administrator phone' },
      }),
    )
    const store = createStore()

    await store.enable()

    expect(store.state).toBe('error')
    expect(store.isEnabled).toBe(false)
    expect(store.errorMessage).toBe(
      'The server could not complete the request (error 500). Try again later.',
    )
  })

  it('asks for new credentials when the registration is lost and recovers', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    mockSession({ ...SESSION, secret: 'beefcafe' })
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    expect(store.state).toBe('registering')
    expect(store.isEnabled).toBe(true)
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(2)
    expect(atob(store.dataConfig)).toBe('cti2.example.org:::770000:beefcafe:127.0.0.1:5060')
    expect(store.state).toBe('registering')

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.state).toBe('ready')
  })

  it('stops asking for new credentials after repeated failures until the phone registers', async () => {
    let sessions = 0
    vi.mocked(apiV2.POST).mockImplementation(async () => ({
      data: sessionEnvelope({ ...SESSION, secret: `f00d${++sessions}` }),
      response: new Response(),
    }))
    const store = createStore()

    await store.enable()
    for (let failure = 0; failure < ADMIN_PHONE_RENEW_LIMIT; failure++) {
      store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
      await vi.runAllTimersAsync()
      expect(store.state).toBe('registering')
    }
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    expect(store.state).toBe('error')
    expect(store.isEnabled).toBe(true)
    expect(apiV2.POST).toHaveBeenCalledTimes(1 + ADMIN_PHONE_RENEW_LIMIT)

    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    expect(apiV2.POST).toHaveBeenCalledTimes(1 + ADMIN_PHONE_RENEW_LIMIT)

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    expect(apiV2.POST).toHaveBeenCalledTimes(2 + ADMIN_PHONE_RENEW_LIMIT)
    expect(store.state).toBe('registering')
  })

  it('hands the phone over to another session that took it after a recovery', async () => {
    let sessions = 0
    vi.mocked(apiV2.POST).mockImplementation(async () => ({
      data: sessionEnvelope({ ...SESSION, secret: `f00d${++sessions}` }),
      response: new Response(),
    }))
    const store = createStore()
    const states: string[] = []
    store.$subscribe(() => states.push(store.state))

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.state).toBe('ready')
    expect(apiV2.POST).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_TAKEOVER_WINDOW - 1000)
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(2)
    expect(store.state).toBe('elsewhere')
    expect(store.takenOver).toBe(true)
    expect(store.isEnabled).toBe(false)
    expect(store.dataConfig).toBe('')
    expect(states).not.toContain('error')

    const starts = callStarts()
    await store.call('300')
    expect(apiV2.POST).toHaveBeenCalledTimes(3)
    expect(store.takenOver).toBe(false)
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    await vi.runAllTimersAsync()
    expect(starts.numbers).toEqual(['300'])
    starts.stop()
  })

  it('recovers again when the connection is lost long after a recovery', async () => {
    let sessions = 0
    vi.mocked(apiV2.POST).mockImplementation(async () => ({
      data: sessionEnvelope({ ...SESSION, secret: `f00d${++sessions}` }),
      response: new Response(),
    }))
    const store = createStore()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    store.handleIslandEvent('phone-island-webrtc-registered', {})

    await vi.advanceTimersByTimeAsync(ADMIN_PHONE_TAKEOVER_WINDOW + 1000)
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(3)
    expect(store.state).toBe('registering')
    expect(store.takenOver).toBe(false)
  })

  it('takes the phone back on request after another session took it', async () => {
    let sessions = 0
    vi.mocked(apiV2.POST).mockImplementation(async () => ({
      data: sessionEnvelope({ ...SESSION, secret: `f00d${++sessions}` }),
      response: new Response(),
    }))
    const store = createStore()

    store.start()
    await vi.runAllTimersAsync()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    expect(store.takenOver).toBe(true)
    const posts = vi.mocked(apiV2.POST).mock.calls.length

    store.useHere()
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(posts + 1)
    expect(store.takenOver).toBe(false)
    expect(store.state).toBe('registering')
    store.stop()
  })

  it('restarts the island with the kept credentials, up to the renew limit', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    const config = store.dataConfig
    for (let failure = 0; failure < ADMIN_PHONE_RENEW_LIMIT; failure++) {
      mockSession({ ...SESSION, reused: true })
      store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
      await vi.runAllTimersAsync()
      expect(store.state).toBe('registering')
      expect(store.dataConfig).toBe(config)
      expect(store.islandGeneration).toBe(failure + 1)
    }
    const calls = vi.mocked(apiV2.POST).mock.calls as unknown as [string, PostRequest][]
    expect(calls[0]?.[1].body.take_over).toBe(true)
    expect(calls[1]?.[1].body).toEqual({ holder_token: calls[0]?.[1].body.holder_token })

    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()
    expect(store.state).toBe('error')
    expect(apiV2.POST).toHaveBeenCalledTimes(1 + ADMIN_PHONE_RENEW_LIMIT)

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.state).toBe('ready')
  })

  it('sends the same holder token on every page load of the administrator', async () => {
    mockSession()
    const first = createStore()
    await first.enable()
    const second = createStore()
    await second.enable()

    const tokens = (vi.mocked(apiV2.POST).mock.calls as unknown as [string, PostRequest][]).map(
      ([, request]) => request.body.holder_token,
    )
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).toBe(tokens[1])
  })

  it('shows the phone as used in another browser when the server refuses to take it', async () => {
    vi.mocked(apiV2.POST).mockRejectedValue(
      new ApiError({
        status: 409,
        method: 'POST',
        url: '/freepbx/rest/v2/admin-phone/sessions',
        body: {
          code: 409,
          message: 'administrator phone in use elsewhere',
          data: { type: 'admin_phone_in_use' },
        },
      }),
    )
    const store = createStore()

    await store.enable()

    expect(store.state).toBe('elsewhere')
    expect(store.takenOver).toBe(true)
    expect(store.errorMessage).toBe('')
    expect(store.isEnabled).toBe(false)

    mockSession()
    await store.call('201')
    expect(apiV2.POST).toHaveBeenLastCalledWith('/admin-phone/sessions', {
      body: { holder_token: expect.stringMatching(/^[0-9a-f]{32}$/), take_over: true },
    })
    expect(store.state).toBe('registering')
    expect(store.takenOver).toBe(false)
  })

  it('hands the phone over when a renewal finds it used in another browser', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    vi.mocked(apiV2.POST).mockRejectedValue(
      new ApiError({
        status: 409,
        method: 'POST',
        url: '/freepbx/rest/v2/admin-phone/sessions',
        body: { code: 409, message: 'in use', data: { type: 'admin_phone_in_use' } },
      }),
    )
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()

    expect(store.state).toBe('elsewhere')
    expect(store.takenOver).toBe(true)
    expect(store.dataConfig).toBe('')
  })

  it('shows the island only during a call', async () => {
    mockSession()
    const store = createStore()

    expect(store.isIslandVisible).toBe(false)
    await store.enable()
    expect(store.isIslandVisible).toBe(false)
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    expect(store.isIslandVisible).toBe(false)
    await vi.runAllTimersAsync()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    expect(store.isIslandVisible).toBe(false)
    store.handleIslandEvent('phone-island-call-started', {})
    expect(store.isIslandVisible).toBe(true)
    store.handleIslandEvent('phone-island-call-ended', {})
    expect(store.isIslandVisible).toBe(false)
    store.handleIslandEvent('phone-island-call-ringing', {})
    expect(store.isIslandVisible).toBe(true)
    store.handleIslandEvent('phone-island-webrtc-unregistered', {})
    expect(store.isIslandVisible).toBe(false)
  })

  it('starts a trunk call at once when the kept session can now call through trunks', async () => {
    mockSession({ ...SESSION, trunk_calls: false })
    const store = createStore()
    const calls = callStarts()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    mockSession({ ...SESSION, reused: true })
    await store.call('***2*021234567')
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(2)
    expect(calls.numbers).toEqual(['***2*021234567'])
    calls.stop()
  })

  it('keeps the credentials when the connection is lost during a call', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    store.handleIslandEvent('phone-island-call-started', {})
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(1)
    expect(store.state).toBe('error')
  })

  it('turns the phone off when new credentials are refused', async () => {
    mockSession()
    const store = createStore()

    await store.enable()
    vi.mocked(apiV2.POST).mockRejectedValue(
      new ApiError({
        status: 403,
        method: 'POST',
        url: '/freepbx/rest/v2/admin-phone/sessions',
        body: { message: 'Forbidden' },
      }),
    )
    store.handleIslandEvent('phone-island-alert-set', { type: 'webrtc_down' })
    await vi.runAllTimersAsync()

    expect(store.state).toBe('error')
    expect(store.isEnabled).toBe(false)
    expect(store.dataConfig).toBe('')
  })

  it('enables the phone and then calls the pending number', async () => {
    mockSession()
    const store = createStore()
    const calls = callStarts()

    await store.call('201')
    expect(store.state).toBe('registering')
    await vi.runAllTimersAsync()
    expect(calls.numbers).toEqual([])

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    await vi.runAllTimersAsync()
    expect(calls.numbers).toEqual(['201'])
    calls.stop()
  })

  it('calls right away when the phone is ready and not during a call', async () => {
    mockSession()
    const store = createStore()
    const calls = callStarts()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    await store.call(' 202 ')
    await vi.runAllTimersAsync()
    expect(calls.numbers).toEqual(['202'])

    store.handleIslandEvent('phone-island-call-started', {})
    expect(store.inCall).toBe(true)
    await store.call('203')
    await store.call('20;3')
    await vi.runAllTimersAsync()
    expect(calls.numbers).toEqual(['202'])

    store.handleIslandEvent('phone-island-call-ended', {})
    expect(store.inCall).toBe(false)
    calls.stop()
  })

  it('opens a new session before a trunk call when the current one cannot call through trunks', async () => {
    mockSession({ ...SESSION, trunk_calls: false })
    const store = createStore()
    const calls = callStarts()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    mockSession({ ...SESSION, secret: 'beefcafe' })
    await store.call('***2*021234567')
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(2)
    expect(atob(store.dataConfig)).toBe('cti2.example.org:::770000:beefcafe:127.0.0.1:5060')
    expect(calls.numbers).toEqual([])

    store.handleIslandEvent('phone-island-webrtc-registered', {})
    await vi.runAllTimersAsync()
    expect(calls.numbers).toEqual(['***2*021234567'])

    store.handleIslandEvent('phone-island-call-ended', {})
    await store.call('***2*021234568')
    await store.call('201')
    await vi.runAllTimersAsync()
    expect(apiV2.POST).toHaveBeenCalledTimes(2)
    expect(calls.numbers).toEqual(['***2*021234567', '***2*021234568', '201'])
    calls.stop()
  })

  it('calls other numbers right away when the session cannot call through trunks', async () => {
    mockSession({ ...SESSION, trunk_calls: false })
    const store = createStore()
    const calls = callStarts()

    await store.enable()
    store.handleIslandEvent('phone-island-webrtc-registered', {})
    await store.call('201')
    await vi.runAllTimersAsync()

    expect(apiV2.POST).toHaveBeenCalledTimes(1)
    expect(calls.numbers).toEqual(['201'])
    calls.stop()
  })

  it('enables the phone on start when the browser has no lock manager', async () => {
    mockSession()
    const store = createStore()

    store.start()
    await vi.waitFor(() => expect(store.state).toBe('registering'))

    store.stop()
    expect(store.state).toBe('inactive')
  })

  describe('with another tab', () => {
    let fakeLocks: FakeLockManager

    beforeEach(() => {
      fakeLocks = new FakeLockManager()
      Object.defineProperty(navigator, 'locks', { value: fakeLocks, configurable: true })
      FakeBroadcastChannel.channels = []
      vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    })

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'locks')
      vi.unstubAllGlobals()
    })

    const stealFromOtherTab = () => {
      let release: () => void = () => undefined
      void fakeLocks
        .request('lock', { steal: true }, () => new Promise<void>((done) => (release = done)))
        .catch(() => undefined)
      return () => release()
    }

    it('takes the phone from another tab when it starts', async () => {
      mockSession()
      fakeLocks.holdElsewhere()
      otherTab(false)
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      expect(fakeLocks.stolen).toBe(true)
      store.stop()
    })

    it('takes the phone when no other tab answers, as after a reload', async () => {
      mockSession()
      fakeLocks.holdElsewhere()
      const store = createStore()

      store.start()
      await vi.advanceTimersByTimeAsync(ADMIN_PHONE_HOLDER_TIMEOUT - 1)
      expect(fakeLocks.stolen).toBe(false)

      await vi.waitFor(() => expect(store.state).toBe('registering'))
      expect(fakeLocks.stolen).toBe(true)
      store.stop()
    })

    it('waits for the tab in a call and takes the phone when the call ends', async () => {
      mockSession()
      fakeLocks.holdElsewhere()
      const other = otherTab(true)
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))
      await vi.advanceTimersByTimeAsync(ADMIN_PHONE_HOLDER_TIMEOUT)
      expect(fakeLocks.stolen).toBe(false)
      expect(store.otherTabInCall).toBe(true)
      expect(store.isCallBlocked).toBe(true)
      expect(apiV2.POST).not.toHaveBeenCalled()

      other.setInCall(false)
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      expect(fakeLocks.stolen).toBe(true)
      expect(store.otherTabInCall).toBe(false)
      store.stop()
    })

    it('gets the phone when the tab in a call closes', async () => {
      mockSession()
      const release = fakeLocks.holdElsewhere()
      otherTab(true)
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))

      release()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      expect(fakeLocks.stolen).toBe(false)
      store.stop()
    })

    it('does not take the phone from a tab in a call', async () => {
      mockSession()
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      const other = otherTab(false)
      const releaseOther = stealFromOtherTab()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))

      other.setInCall(true)
      await vi.waitFor(() => expect(store.otherTabInCall).toBe(true))
      vi.mocked(apiV2.POST).mockClear()

      await store.call('300')
      store.useHere()
      await vi.advanceTimersByTimeAsync(ADMIN_PHONE_HOLDER_TIMEOUT * 2)
      expect(store.state).toBe('elsewhere')
      expect(apiV2.POST).not.toHaveBeenCalled()

      other.setInCall(false)
      await vi.waitFor(() => expect(store.otherTabInCall).toBe(false))
      expect(store.state).toBe('elsewhere')
      releaseOther()
      store.stop()
    })

    it('asks the other tab before taking the phone to call', async () => {
      mockSession()
      const store = createStore()
      const calls = callStarts()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      const other = otherTab(false)
      const releaseOther = stealFromOtherTab()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))
      other.setInCall(true, false)
      vi.mocked(apiV2.POST).mockClear()

      await store.call('300')

      expect(store.state).toBe('elsewhere')
      expect(store.otherTabInCall).toBe(true)
      expect(apiV2.POST).not.toHaveBeenCalled()
      await vi.runOnlyPendingTimersAsync()
      expect(calls.numbers).toEqual([])
      calls.stop()
      releaseOther()
      store.stop()
    })

    it('tells the other tabs whether the phone is in a call', async () => {
      mockSession()
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      store.handleIslandEvent('phone-island-webrtc-registered', {})
      const other = otherTab(false)

      other.query()
      await vi.waitFor(() => expect(other.messages).toEqual([{ type: 'status', inCall: false }]))

      store.handleIslandEvent('phone-island-call-started', {})
      await vi.waitFor(() => expect(other.messages).toHaveLength(2))
      expect(other.messages[1]).toEqual({ type: 'status', inCall: true })
      store.stop()
    })

    it('uses the phone without the lock when the browser refuses it', async () => {
      mockSession()
      const request = vi.fn(() => Promise.reject(new DOMException('denied', 'SecurityError')))
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      await vi.advanceTimersByTimeAsync(ADMIN_PHONE_HOLDER_TIMEOUT * 2)
      expect(request).toHaveBeenCalledTimes(1)
      expect(apiV2.POST).toHaveBeenCalledTimes(1)
      store.stop()
    })

    it('waits when a newer tab takes the phone and takes it back when asked', async () => {
      mockSession()
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))

      const releaseOther = stealFromOtherTab()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))

      store.useHere()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      releaseOther()
      store.stop()
    })

    it('takes the phone back when the newer tab closes', async () => {
      mockSession()
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))

      const releaseOther = stealFromOtherTab()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))

      releaseOther()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      store.stop()
    })

    it('takes the phone back to call from a tab without it', async () => {
      mockSession()
      const store = createStore()

      store.start()
      await vi.waitFor(() => expect(store.state).toBe('registering'))
      otherTab(false)
      const releaseOther = stealFromOtherTab()
      await vi.waitFor(() => expect(store.state).toBe('elsewhere'))
      vi.mocked(apiV2.POST).mockClear()

      await store.call('300')

      await vi.waitFor(() => expect(store.state).toBe('registering'))
      expect(apiV2.POST).toHaveBeenCalledTimes(1)
      releaseOther()
      store.stop()
    })
  })

  it('disables the phone and ignores a late session', async () => {
    let resolve: (value: { data: object; response: Response }) => void = () => undefined
    vi.mocked(apiV2.POST).mockReturnValue(
      new Promise((done) => {
        resolve = done
      }),
    )
    const store = createStore()

    const enabling = store.enable()
    store.disable()
    resolve({ data: SESSION, response: new Response() })
    await enabling

    expect(store.state).toBe('inactive')
    expect(store.dataConfig).toBe('')
  })

  it('disables the phone on sign out', async () => {
    mockSession()
    const store = createStore()
    const loginStore = useLoginStore()

    await store.enable()
    expect(Object.keys(localStorage).some((key) => key.startsWith(ADMIN_PHONE_HOLDER_PREFIX))).toBe(
      true,
    )
    loginStore.handleAuthenticationFailure()
    await nextTick()

    expect(store.state).toBe('inactive')
    expect(store.dataConfig).toBe('')
    expect(Object.keys(localStorage).some((key) => key.startsWith(ADMIN_PHONE_HOLDER_PREFIX))).toBe(
      false,
    )
  })

  it('ignores the events of the island when the phone is disabled', () => {
    const store = createStore()

    emit('phone-island-webrtc-registered')
    store.handleIslandEvent('phone-island-webrtc-registered', {})

    expect(store.state).toBe('inactive')
  })
})
