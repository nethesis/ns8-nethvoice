//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  countConfiguredUsers,
  findDevice,
  findUserByExtension,
  findUserByUsername,
  getUsers,
  getUsersSyncRunning,
  getPhysicalPhones,
  getSoftwareDeviceTypes,
  hasMainExtension,
  parseUsers,
} from './users'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn(), POST: vi.fn() },
  unwrap: (result: { data: { data: unknown } }) => result.data.data,
}))

const RAW_USERS = {
  users: [
    {
      id: '5',
      username: 'a.miller',
      display_name: 'Anna Miller',
      main_extension: '300',
      email: 'anna.miller@example.com',
      password: 'not-kept',
      profile_id: 3,
      devices: [
        {
          id: 1,
          type: 'webrtc',
          extension: '300',
          mac: null,
          model: null,
          line: null,
          registered: true,
        },
        { id: 2, type: 'mobile', extension: '91300', mac: null, line: 1, registered: false },
        {
          id: 3,
          type: 'physical',
          extension: '92300',
          mac: '00:11:22:33:44:55',
          vendor: 'Acme',
          model: 'acme-T1',
          line: '1',
          secret: 'not-kept',
          registered: false,
        },
        { id: 4, type: 'gswave', extension: '93300' },
      ],
    },
    {
      id: 6,
      username: 'c.davis',
      display_name: '',
      main_extension: null,
      profile_id: null,
    },
  ],
}

describe('parseUsers', () => {
  const users = parseUsers(RAW_USERS)

  it('normalizes ids, names and the main extension', () => {
    expect(users[0]).toMatchObject({
      id: 5,
      username: 'a.miller',
      displayName: 'Anna Miller',
      mainExtension: '300',
      profileId: 3,
      email: 'anna.miller@example.com',
    })
    expect(users[1]).toMatchObject({
      id: 6,
      displayName: 'c.davis',
      mainExtension: '',
      profileId: null,
      email: '',
      devices: [],
    })
  })

  it('maps the devices and drops the secrets', () => {
    expect(users[0].devices).toEqual([
      {
        id: 1,
        type: 'webrtc',
        extension: '300',
        mac: '',
        vendor: '',
        model: '',
        line: null,
        registered: true,
      },
      {
        id: 2,
        type: 'mobile',
        extension: '91300',
        mac: '',
        vendor: '',
        model: '',
        line: 1,
        registered: false,
      },
      {
        id: 3,
        type: 'physical',
        extension: '92300',
        mac: '00:11:22:33:44:55',
        vendor: 'Acme',
        model: 'acme-T1',
        line: 1,
        registered: false,
      },
      {
        id: 4,
        type: 'other',
        extension: '93300',
        mac: '',
        vendor: '',
        model: '',
        line: null,
        registered: false,
      },
    ])
    expect(JSON.stringify(users)).not.toContain('not-kept')
  })

  it('rejects a response that is not a list of users', () => {
    expect(() => parseUsers({ error: 'boom' })).toThrow()
    expect(() => parseUsers({ users: [{ id: 'x', username: 'a' }] })).toThrow()
    expect(() => parseUsers([])).toThrow()
  })
})

describe('user helpers', () => {
  const [anna, christopher] = parseUsers(RAW_USERS)

  it('tells who has a main extension', () => {
    expect(hasMainExtension(anna)).toBe(true)
    expect(hasMainExtension(christopher)).toBe(false)
    expect(countConfiguredUsers([anna, christopher])).toBe(1)
  })

  it('finds devices by type', () => {
    expect(findDevice(anna, 'mobile')?.extension).toBe('91300')
    expect(findDevice(christopher, 'webrtc')).toBeUndefined()
    expect(getSoftwareDeviceTypes(anna)).toEqual(['webrtc', 'mobile'])
    expect(getPhysicalPhones(anna).map((phone) => phone.model)).toEqual(['acme-T1'])
  })

  it('finds users by username and extension', () => {
    expect(findUserByUsername([anna, christopher], ' A.Miller ')).toBe(anna)
    expect(findUserByUsername([anna], 'nobody')).toBeUndefined()
    expect(findUserByExtension([anna, christopher], '300')).toBe(anna)
    expect(findUserByExtension([anna, christopher], '')).toBeUndefined()
  })
})

describe('users API', () => {
  const envelope = (data: unknown) => ({ data: { code: 200, message: 'success', data } })

  it('lists the users, only the configured ones when asked', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue(envelope(RAW_USERS) as never)

    expect(await getUsers()).toHaveLength(2)
    expect(apiV2.GET).toHaveBeenLastCalledWith('/users', { params: { query: {} } })
    await getUsers('configured')
    expect(apiV2.GET).toHaveBeenLastCalledWith('/users', {
      params: { query: { configured: 'true' } },
    })
  })

  it('starts the synchronization before listing the users in sync mode', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue(envelope(RAW_USERS) as never)
    vi.mocked(apiV2.POST).mockResolvedValue(envelope({ started: true }) as never)

    await getUsers('sync')

    expect(apiV2.POST).toHaveBeenCalledWith('/users/sync')
    expect(vi.mocked(apiV2.POST).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(apiV2.GET).mock.invocationCallOrder.at(-1) ?? 0,
    )
  })

  it('reads whether the synchronization is running', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue(envelope({ running: true }) as never)

    expect(await getUsersSyncRunning()).toBe(true)
    expect(apiV2.GET).toHaveBeenLastCalledWith('/users/sync/status')
  })
})
