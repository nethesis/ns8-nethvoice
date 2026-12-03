//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  buildUserRows,
  findBaseProfile,
  getUsersDirectory,
  isDirectoryPartAvailable,
  parseMobiles,
  parseVoicemailExtensions,
  type UsersDirectory,
} from './directory'
import { parseUsers } from './users'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn() },
  unwrap: (result: { data: { data: unknown } }) => result.data.data,
}))

const USERS = parseUsers({
  users: [
    {
      id: 5,
      username: 'a.miller',
      display_name: 'Anna Miller',
      main_extension: '300',
      profile_id: 2,
      devices: [
        { id: 1, type: 'webrtc', extension: '300' },
        { id: 2, type: 'physical', extension: '91300', mac: '00:11:22:33:44:55' },
      ],
    },
    { id: 6, username: 'c.davis', display_name: 'Christopher Davis', main_extension: null },
  ],
})

const DIRECTORY: UsersDirectory = {
  groups: [
    { id: 1, name: 'Marketing', userIds: [5] },
    { id: 2, name: 'Backoffice', userIds: [5, 6] },
  ],
  profiles: [
    { id: 2, name: 'Standard' },
    { id: 1, name: 'Base' },
  ],
  voicemailExtensions: ['300'],
  mobiles: { 'a.miller': '3331234567' },
}

describe('directory parsers', () => {
  it('reads the voicemail extensions', () => {
    expect(parseVoicemailExtensions({ voicemails: [] })).toEqual([])
    expect(
      parseVoicemailExtensions({
        voicemails: [
          { extension: '300', name: 'Anna Miller', email: '' },
          { extension: '301', name: '', email: '' },
        ],
      }),
    ).toEqual(['300', '301'])
  })

  it('keeps only the users that have a mobile number', () => {
    expect(
      parseMobiles({
        mobiles: [
          { username: 'a.miller', mobile: '3331234567' },
          { username: 'c.davis', mobile: null },
          { username: 'd.jones', mobile: '' },
        ],
      }),
    ).toEqual({ 'a.miller': '3331234567' })
  })
})

describe('buildUserRows', () => {
  const [anna, christopher] = buildUserRows(USERS, DIRECTORY)

  it('joins groups, profile, voicemail, mobile and devices', () => {
    expect(anna).toMatchObject({
      username: 'a.miller',
      groups: [
        { id: 1, name: 'Marketing' },
        { id: 2, name: 'Backoffice' },
      ],
      profileName: 'Standard',
      voicemail: true,
      mobile: '3331234567',
      softwareDevices: ['webrtc'],
    })
    expect(anna.physicalPhones).toHaveLength(1)
  })

  it('leaves a user without extension unconfigured', () => {
    expect(christopher).toMatchObject({
      groups: [{ id: 2, name: 'Backoffice' }],
      profileName: '',
      voicemail: false,
      mobile: '',
      softwareDevices: [],
      physicalPhones: [],
    })
  })
})

describe('findBaseProfile', () => {
  it('prefers the profile named Base', () => {
    expect(findBaseProfile(DIRECTORY.profiles)).toEqual({ id: 1, name: 'Base' })
  })

  it('falls back to the first profile by id', () => {
    expect(
      findBaseProfile([
        { id: 7, name: 'Custom' },
        { id: 4, name: 'Sales' },
      ]),
    ).toEqual({ id: 4, name: 'Sales' })
    expect(findBaseProfile([])).toBeUndefined()
  })
})

describe('getUsersDirectory', () => {
  const groups = [{ id: 1, name: 'Sales', userIds: [5] }]

  it('keeps the parts that loaded and lists the ones that failed', async () => {
    vi.mocked(apiV2.GET).mockImplementation((async (path: string) => {
      if (path === '/voicemails') {
        return {
          data: { code: 200, message: 'success', data: { voicemails: [{ extension: '300' }] } },
          response: new Response(),
        }
      }
      throw new Error('boom')
    }) as never)

    const directory = await getUsersDirectory({
      groups: async () => groups,
      profiles: () => Promise.reject(new Error('boom')),
    })

    expect(directory).toEqual({
      groups,
      profiles: [],
      voicemailExtensions: ['300'],
      mobiles: {},
      unavailable: ['profiles', 'mobiles'],
    })
    expect(isDirectoryPartAvailable(directory, 'groups')).toBe(true)
    expect(isDirectoryPartAvailable(directory, 'profiles')).toBe(false)
  })

  it('fails when nothing can be loaded', async () => {
    const failure = new Error('offline')
    vi.mocked(apiV2.GET).mockRejectedValue(failure)

    await expect(
      getUsersDirectory({
        groups: () => Promise.reject(failure),
        profiles: () => Promise.reject(failure),
      }),
    ).rejects.toBe(failure)
  })
})
