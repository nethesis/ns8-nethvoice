//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  getProviderStatus,
  getRegistrationStatus,
  getTrunkProviderStatus,
  getTrunkRegistrationStatus,
  markTrunkChanged,
  getTrunksLiveState,
  parseTrunksLiveState,
  type TrunksLiveState,
} from './liveState'

vi.mock('@/lib/api/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/v2')>()),
  apiV2: { GET: vi.fn() },
}))

const liveState: TrunksLiveState = {
  online: { status: 'online', registration: 'registered' },
  busy: { status: 'busy', registration: 'registered' },
  offline: { status: 'offline', registration: 'rejected' },
  unmonitored: { status: 'unmonitored', registration: 'unmonitored' },
  sent: { status: 'offline', registration: 'sent' },
  noauth: { status: 'offline', registration: 'noauth' },
  failed: { status: 'offline', registration: 'failed' },
  unregistered: { status: 'offline', registration: 'unregistered' },
}

describe('parseTrunksLiveState', () => {
  it('should keep status and registration of each trunk', () => {
    expect(
      parseTrunksLiveState({
        main_trunk: {
          name: 'main_trunk',
          ip: '192.0.2.10',
          status: 'online',
          registration: 'registered',
          conversations: {},
        },
      }),
    ).toEqual({ main_trunk: { status: 'online', registration: 'registered' } })
  })

  it('should default missing values to unmonitored', () => {
    expect(parseTrunksLiveState({ main_trunk: {} })).toEqual({
      main_trunk: { status: 'unmonitored', registration: 'unmonitored' },
    })
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseTrunksLiveState([{ name: 'main_trunk' }])).toThrow()
  })
})

describe('getProviderStatus', () => {
  it('should be unknown when the live state is not available', () => {
    expect(getProviderStatus('online', undefined)).toBe('unknown')
  })

  it('should be pending until the trunk is known to the PBX', () => {
    expect(getProviderStatus('just_created', liveState)).toBe('pending')
  })

  it('should map the live status', () => {
    expect(getProviderStatus('online', liveState)).toBe('online')
    expect(getProviderStatus('busy', liveState)).toBe('online')
    expect(getProviderStatus('offline', liveState)).toBe('offline')
    expect(getProviderStatus('unmonitored', liveState)).toBe('unmonitored')
  })
})

describe('getRegistrationStatus', () => {
  it('should be unknown when the live state is not available', () => {
    expect(getRegistrationStatus('online', undefined)).toBe('unknown')
  })

  it('should be pending while the registration is in progress', () => {
    expect(getRegistrationStatus('just_created', liveState)).toBe('pending')
    expect(getRegistrationStatus('sent', liveState)).toBe('pending')
  })

  it('should map every failure to rejected', () => {
    expect(getRegistrationStatus('offline', liveState)).toBe('rejected')
    expect(getRegistrationStatus('noauth', liveState)).toBe('rejected')
    expect(getRegistrationStatus('failed', liveState)).toBe('rejected')
    expect(getRegistrationStatus('unregistered', liveState)).toBe('rejected')
  })

  it('should map registered and unmonitored', () => {
    expect(getRegistrationStatus('online', liveState)).toBe('registered')
    expect(getRegistrationStatus('unmonitored', liveState)).toBe('unmonitored')
  })
})

describe('getTrunkProviderStatus', () => {
  it('should be unmonitored for a trunk the live state does not know', () => {
    expect(getTrunkProviderStatus('legacy_trunk', liveState)).toBe('unmonitored')
    expect(getTrunkRegistrationStatus('legacy_trunk', liveState)).toBe('unmonitored')
  })

  it('should stay pending for a while after the trunk is changed', () => {
    markTrunkChanged('new_trunk', 1000)

    expect(getTrunkProviderStatus('new_trunk', liveState, 2000)).toBe('pending')
    expect(getTrunkRegistrationStatus('new_trunk', liveState, 2000)).toBe('pending')
    expect(getTrunkProviderStatus('new_trunk', liveState, 1000 + 3 * 60 * 1000)).toBe('unmonitored')
  })

  it('should keep the live status of a known trunk', () => {
    expect(getTrunkProviderStatus('online', liveState)).toBe('online')
    expect(getTrunkRegistrationStatus('sent', liveState)).toBe('pending')
    expect(getTrunkProviderStatus('online', undefined)).toBe('unknown')
  })
})

describe('getTrunksLiveState', () => {
  it('should read the trunks from the live trunks route', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue({
      data: {
        code: 200,
        message: 'live trunks',
        data: {
          trunks: {
            Provider: {
              name: 'Provider',
              status: 'online',
              registration: 'registered',
              conversations: {},
            },
            Unmonitored: { name: 'Unmonitored', status: null, conversations: {} },
          },
        },
      },
      response: new Response(),
    } as never)

    await expect(getTrunksLiveState()).resolves.toEqual({
      Provider: { status: 'online', registration: 'registered' },
      Unmonitored: { status: 'unmonitored', registration: 'unmonitored' },
    })
    expect(apiV2.GET).toHaveBeenCalledWith('/live/trunks', { signal: undefined })
  })
})
