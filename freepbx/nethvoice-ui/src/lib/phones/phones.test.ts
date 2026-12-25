//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { apiV2 } from '@/lib/api/v2'
import { parseUsers } from '@/lib/users/users'
import { parsePhoneModels } from './models'
import {
  addPhone,
  buildPhones,
  deletePhone,
  filterPhones,
  getAssignableUsers,
  getPhoneStatus,
  getUserLabel,
  isPhoneAlreadyRegistered,
  isUserAtDeviceLimit,
  MissingWebPasswordError,
  parseProvisioningUrls,
  parseTancrediPhones,
  PhoneReassignmentError,
  PROVISIONING_CONCURRENCY,
  runProvisioning,
  UNASSIGNED_FILTER_ID,
  updatePhone,
  validateNewPhoneRows,
  type Phone,
} from './phones'
import { PhoneSettingsNotSavedError } from './persistence'
import { tancredi } from './tancrediClient'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
  unwrap: (result: { data: { data: unknown } }) => result.data.data,
}))

vi.mock('./tancrediClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tancrediClient')>()),
  tancredi: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

const serverError = (url: string, type = 'internal_error') =>
  new ApiError({
    status: type === 'phone_defaults_unavailable' ? 503 : 500,
    method: 'PUT',
    url,
    body: { code: 500, message: 'failed', data: { type } },
  })

const users = parseUsers({
  users: [
    {
      id: 1,
      username: 'a.miller',
      display_name: 'Anna Miller',
      main_extension: '300',
      devices: [
        { id: 1, type: 'webrtc', extension: '300' },
        { id: 2, type: 'physical', extension: '93300', mac: '00:15:65:AB:CD:01', model: 'x' },
      ],
    },
    { id: 2, username: 'j.smith', display_name: 'John Smith', main_extension: '301', devices: [] },
    { id: 3, username: 'nobody', display_name: '', main_extension: null, devices: [] },
  ],
})

const models = parsePhoneModels([
  { name: 'yealink-T46', display_name: 'Yealink T46' },
  { name: 'fanvil-X4U', display_name: 'Fanvil X4U' },
])

const tancrediPhones = parseTancrediPhones([
  { mac: '0C-38-3E-00-00-02', model: 'fanvil-X4U', display_name: 'Fanvil' },
  { mac: '00-15-65-AB-CD-01', model: 'yealink-T46', display_name: '' },
])

const phones = buildPhones(tancrediPhones, models, users, { '93300': true })

describe('buildPhones', () => {
  it('should join Tancredi phones with models, users and encryption', () => {
    expect(phones).toEqual([
      {
        mac: '00-15-65-AB-CD-01',
        model: 'yealink-T46',
        modelLabel: 'Yealink T46',
        vendor: 'Yealink',
        user: { username: 'a.miller', displayName: 'Anna Miller', mainExtension: '300' },
        extension: '93300',
        encrypted: true,
      },
      {
        mac: '0C-38-3E-00-00-02',
        model: 'fanvil-X4U',
        modelLabel: 'Fanvil X4U',
        vendor: 'Fanvil',
        user: null,
        extension: '',
        encrypted: false,
      },
    ])
  })

  it('should reject an unexpected Tancredi shape', () => {
    expect(() => parseTancrediPhones([{ model: 'x' }])).toThrow()
  })
})

describe('filterPhones', () => {
  const noFilters = { text: '', models: [], users: [] }

  it('should match MAC in any format, model and user', () => {
    expect(filterPhones(phones, { ...noFilters, text: '00:15:65' })).toHaveLength(1)
    expect(filterPhones(phones, { ...noFilters, text: '0c383e' })).toHaveLength(1)
    expect(filterPhones(phones, { ...noFilters, text: 'miller' })[0].mac).toBe('00-15-65-AB-CD-01')
    expect(filterPhones(phones, { ...noFilters, text: 'fanvil x4u' })).toHaveLength(1)
  })

  it('should filter by model and by user, unassigned included', () => {
    expect(filterPhones(phones, { ...noFilters, models: ['fanvil-X4U'] })).toHaveLength(1)
    expect(filterPhones(phones, { ...noFilters, users: [UNASSIGNED_FILTER_ID] })[0].user).toBe(null)
    expect(filterPhones(phones, { ...noFilters, users: ['a.miller'] })).toHaveLength(1)
  })

  it('should filter by registration status', () => {
    const registrations = {
      '93300': { registered: true, ip: '192.0.2.10', port: '5060', userAgent: 'Yealink' },
    }

    expect(
      filterPhones(phones, { ...noFilters, statuses: ['registered'] }, registrations),
    ).toHaveLength(1)
    expect(
      filterPhones(phones, { ...noFilters, statuses: ['unregistered'] }, registrations)[0].mac,
    ).toBe('0C-38-3E-00-00-02')
    expect(filterPhones(phones, { ...noFilters, statuses: ['registered'] })).toHaveLength(0)
  })
})

describe('getPhoneStatus', () => {
  it('should read the registration of the extension of the phone', () => {
    const registrations = {
      '93300': { registered: true, ip: '', port: '', userAgent: '' },
      '93301': { registered: false, ip: '', port: '', userAgent: '' },
    }

    expect(getPhoneStatus({ extension: '93300' }, registrations)).toBe('registered')
    expect(getPhoneStatus({ extension: '93301' }, registrations)).toBe('unregistered')
    expect(getPhoneStatus({ extension: '93302' }, registrations)).toBe('unregistered')
    expect(getPhoneStatus({ extension: '' }, registrations)).toBe('unregistered')
    expect(getPhoneStatus({ extension: '93300' }, undefined)).toBe('unknown')
  })
})

describe('validateNewPhoneRows', () => {
  it('should flag invalid, existing and repeated MACs and missing models', () => {
    expect(
      validateNewPhoneRows(
        [
          { mac: 'xx', model: 'yealink-T46', mainExtension: '' },
          { mac: '00:15:65:ab:cd:01', model: 'yealink-T46', mainExtension: '' },
          { mac: '00:15:65:ab:cd:02', model: '', mainExtension: '' },
          { mac: '001565ABCD02', model: 'yealink-T46', mainExtension: '300' },
          { mac: '00:15:65:ab:cd:03', model: 'yealink-T46', mainExtension: '' },
          { mac: 'FF:FF:FF:FF:FF:FF', model: 'yealink-T46', mainExtension: '' },
        ],
        ['00-15-65-AB-CD-01'],
      ),
    ).toEqual([
      { mac: 'phones.inventory.mac_invalid' },
      { mac: 'phones.inventory.mac_already_exists' },
      { mac: 'phones.inventory.mac_duplicated', model: 'phones.inventory.model_required' },
      { mac: 'phones.inventory.mac_duplicated' },
      {},
      { mac: 'phones.inventory.mac_not_unicast' },
    ])
  })
})

describe('users helpers', () => {
  it('should offer only users with a main extension', () => {
    expect(getAssignableUsers(users).map((user) => user.username)).toEqual(['a.miller', 'j.smith'])
  })

  it('should label a user with name and username', () => {
    expect(getUserLabel(users[0])).toBe('Anna Miller (a.miller)')
  })

  it('should detect users that reached the device limit', () => {
    expect(isUserAtDeviceLimit(users[0])).toBe(false)
    expect(
      isUserAtDeviceLimit({
        devices: Array.from({ length: 9 }, (_, index) => ({ ...users[0].devices[0], id: index })),
      }),
    ).toBe(true)
  })
})

describe('parseProvisioningUrls', () => {
  it('should read both provisioning URLs', () => {
    expect(
      parseProvisioningUrls({
        mac: '00-15-65-AB-CD-01',
        provisioning_url1: null,
        provisioning_url2: 'https://pbx.example.com/provisioning/token/001565abcd01.cfg',
      }),
    ).toEqual({
      firstAccess: '',
      permanent: 'https://pbx.example.com/provisioning/token/001565abcd01.cfg',
    })
  })
})

describe('isPhoneAlreadyRegistered', () => {
  it('should recognize the Tancredi phone-exists problem', () => {
    const conflict = new ApiError({
      status: 409,
      method: 'POST',
      url: '/tancredi/api/v1/phones',
      body: {
        type: 'https://nethesis.github.io/tancredi/problems/#phone-exists',
        title: 'The phone mac address is already registered',
      },
    })

    expect(isPhoneAlreadyRegistered(conflict)).toBe(true)
    expect(isPhoneAlreadyRegistered(new Error('x'))).toBe(false)
  })
})

describe('phone writes', () => {
  const calls: string[] = []
  const assigned: Phone = phones[0]
  const record =
    (name: string, result: unknown = { data: undefined }) =>
    async () => {
      calls.push(name)
      return result
    }
  const answer = (data: unknown = null) => ({
    data: { code: 200, message: 'success', data },
    response: new Response(),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    calls.length = 0
    for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
      vi.mocked(apiV2[method]).mockImplementation((async (path: string) => {
        calls.push(`${method} ${path}`)
        return answer()
      }) as never)
    }
    vi.mocked(apiV2.PUT).mockImplementation((async (path: string) => {
      calls.push(`PUT ${path}`)
      return answer(path.endsWith('/assignment') ? { extension: '91301' } : null)
    }) as never)
    vi.mocked(tancredi.patch).mockImplementation(record('tancredi PATCH'))
    vi.mocked(tancredi.post).mockImplementation(record('tancredi POST'))
    vi.mocked(tancredi.delete).mockImplementation(record('tancredi DELETE'))
    vi.mocked(tancredi.get).mockImplementation(async () => {
      const body = vi.mocked(tancredi.patch).mock.lastCall?.[1]

      return {
        mac: assigned.mac,
        model: typeof body === 'object' && body !== null && 'model' in body ? body.model : '',
      }
    })
  })

  it('should move a phone to another user with one assignment', async () => {
    await updatePhone(
      assigned,
      { model: assigned.model, mainExtension: '301', encrypted: true },
      'Secret-1x',
    )

    expect(calls).toEqual(['PUT /phones/{mac}/assignment'])
    expect(apiV2.PUT).toHaveBeenCalledWith('/phones/{mac}/assignment', {
      params: { path: { mac: '00-15-65-AB-CD-01' } },
      body: { main_extension: '301', encrypted: true },
    })
  })

  it('should release a phone from its user', async () => {
    await updatePhone(
      assigned,
      { model: assigned.model, mainExtension: '', encrypted: true },
      'Secret-1x',
    )

    expect(calls).toEqual(['DELETE /phones/{mac}/assignment'])
  })

  it('should report a failed assignment as it is', async () => {
    vi.mocked(apiV2.PUT).mockRejectedValueOnce(serverError('/phones/mac/assignment'))

    await expect(
      updatePhone(
        assigned,
        { model: assigned.model, mainExtension: '301', encrypted: true },
        'Secret-1x',
      ),
    ).rejects.toThrow(ApiError)
  })

  it('should report a reassignment completed with errors', async () => {
    vi.mocked(apiV2.PUT).mockRejectedValueOnce(
      serverError('/phones/mac/assignment', 'extension_not_released'),
    )

    await expect(
      updatePhone(
        assigned,
        { model: assigned.model, mainExtension: '301', encrypted: true },
        'Secret-1x',
      ),
    ).rejects.toBeInstanceOf(PhoneReassignmentError)
  })

  it('should not assign a phone without the admin password of the phones', async () => {
    await expect(
      updatePhone(phones[1], { model: phones[1].model, mainExtension: '301', encrypted: true }, ''),
    ).rejects.toBeInstanceOf(MissingWebPasswordError)
    await expect(
      addPhone({ mac: '00:15:65:00:00:09', model: 'yealink-T46', mainExtension: '' }, 'Yealink', {
        webPassword: '',
        encrypted: true,
      }),
    ).rejects.toBeInstanceOf(MissingWebPasswordError)
    expect(calls).toEqual([])
  })

  it('should report the missing phone defaults of the PBX like a missing password', async () => {
    vi.mocked(apiV2.PUT).mockRejectedValueOnce(
      serverError('/phones/mac/assignment', 'phone_defaults_unavailable'),
    )

    await expect(
      updatePhone(
        phones[1],
        { model: phones[1].model, mainExtension: '301', encrypted: true },
        null,
      ),
    ).rejects.toBeInstanceOf(MissingWebPasswordError)
  })

  it('should let the PBX choose the admin password when the caller cannot read it', async () => {
    await updatePhone(
      phones[1],
      { model: phones[1].model, mainExtension: '301', encrypted: false },
      null,
    )

    expect(apiV2.PUT).toHaveBeenCalledWith('/phones/{mac}/assignment', {
      params: { path: { mac: phones[1].mac } },
      body: { main_extension: '301', encrypted: false },
    })
  })

  it('should change only the encryption of an assigned phone', async () => {
    await updatePhone(
      assigned,
      { model: assigned.model, mainExtension: '300', encrypted: !assigned.encrypted },
      'Secret-1x',
    )

    expect(apiV2.PATCH).toHaveBeenCalledWith('/phones/{mac}', {
      params: { path: { mac: '00-15-65-AB-CD-01' } },
      body: { encrypted: !assigned.encrypted },
    })
  })

  it('should restore the Tancredi model when the PBX rejects it', async () => {
    vi.mocked(apiV2.PATCH).mockRejectedValueOnce(serverError('/phones/mac'))

    await expect(
      updatePhone(
        assigned,
        { model: 'yealink-T54', mainExtension: '300', encrypted: true },
        'Secret-1x',
      ),
    ).rejects.toThrow(ApiError)
    expect(vi.mocked(tancredi.patch).mock.calls).toEqual([
      ['/phones/00-15-65-AB-CD-01', { model: 'yealink-T54' }],
      ['/phones/00-15-65-AB-CD-01', { model: 'yealink-T46' }],
    ])
  })

  it('should not change the PBX model when Tancredi did not store it', async () => {
    vi.mocked(tancredi.get).mockResolvedValue({ mac: assigned.mac, model: assigned.model })

    await expect(
      updatePhone(
        assigned,
        { model: 'yealink-T54', mainExtension: '300', encrypted: true },
        'Secret-1x',
      ),
    ).rejects.toBeInstanceOf(PhoneSettingsNotSavedError)
    expect(apiV2.PATCH).not.toHaveBeenCalled()
  })

  it('should change the PBX model after Tancredi stored it', async () => {
    await updatePhone(
      assigned,
      { model: 'yealink-T54', mainExtension: '300', encrypted: assigned.encrypted },
      'Secret-1x',
    )

    expect(tancredi.get).toHaveBeenCalledWith('/phones/00-15-65-AB-CD-01')
    expect(calls).toEqual(['tancredi PATCH', 'PATCH /phones/{mac}'])
    expect(apiV2.PATCH).toHaveBeenCalledWith('/phones/{mac}', {
      params: { path: { mac: '00-15-65-AB-CD-01' } },
      body: { model: 'yealink-T54' },
    })
  })

  it('should delete a phone from the PBX before Tancredi', async () => {
    await deletePhone(assigned)
    expect(calls).toEqual(['DELETE /phones/{mac}', 'tancredi DELETE'])
  })

  it('should add a phone to the inventory, register it and assign it', async () => {
    await expect(
      addPhone(
        { mac: '00:15:65:00:00:09', model: 'yealink-T46', mainExtension: '301' },
        'Yealink',
        {
          webPassword: 'Secret-1x',
          encrypted: true,
        },
      ),
    ).resolves.toEqual({ mac: '00-15-65-00-00-09', rpsFailed: false })
    expect(calls).toEqual([
      'tancredi POST',
      'POST /phones',
      'PUT /phones/{mac}/remote-provisioning',
      'PUT /phones/{mac}/assignment',
    ])
    expect(apiV2.POST).toHaveBeenCalledWith('/phones', {
      body: { mac: '00-15-65-00-00-09', model: 'yealink-T46' },
    })
    expect(apiV2.PUT).toHaveBeenCalledWith('/phones/{mac}/remote-provisioning', {
      params: { path: { mac: '00-15-65-00-00-09' } },
    })
    expect(tancredi.get).not.toHaveBeenCalled()
  })

  it('should remove the phone from Tancredi when the PBX refuses it', async () => {
    vi.mocked(apiV2.POST).mockRejectedValueOnce(serverError('/phones'))

    await expect(
      addPhone({ mac: '00:15:65:00:00:09', model: 'yealink-T46', mainExtension: '' }, 'Yealink', {
        webPassword: 'Secret-1x',
        encrypted: true,
      }),
    ).rejects.toThrow(ApiError)
    expect(calls).toEqual(['tancredi POST', 'tancredi DELETE'])
  })

  it('should warn about remote provisioning only for the vendors that support it', async () => {
    vi.mocked(apiV2.PUT).mockRejectedValue(serverError('/phones/mac/remote-provisioning'))
    const options = { webPassword: 'Secret-1x', encrypted: true }

    await expect(
      addPhone(
        { mac: '00:15:65:00:00:09', model: 'yealink-T46', mainExtension: '' },
        'Yealink',
        options,
      ),
    ).resolves.toEqual({ mac: '00-15-65-00-00-09', rpsFailed: true })
    await expect(
      addPhone(
        { mac: '00:0B:82:00:00:09', model: 'grandstream-GXP2170', mainExtension: '' },
        'Grandstream',
        options,
      ),
    ).resolves.toEqual({ mac: '00-0B-82-00-00-09', rpsFailed: false })
  })

  it('should run the provisioning of a few phones at a time and count the results', async () => {
    const targets = Array.from({ length: 10 }, (_, index) => ({
      ...assigned,
      mac: `00-15-65-00-00-1${index}`,
      extension: String(91300 + index),
    }))
    let running = 0
    let maxRunning = 0

    vi.mocked(apiV2.POST).mockImplementation((async (_path: string, init: unknown) => {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      await Promise.resolve()
      running -= 1
      const mac = (init as { params: { path: { mac: string } } }).params.path.mac

      if (mac.endsWith('3') || mac.endsWith('7')) {
        throw serverError('/phones/mac/reconfigure')
      }
      return answer()
    }) as never)

    const result = runProvisioning([...targets, { ...assigned, extension: '' }])

    await expect(result).resolves.toEqual({ started: 8, failed: 2 })
    expect(maxRunning).toBe(PROVISIONING_CONCURRENCY)
    expect(apiV2.POST).toHaveBeenCalledTimes(10)
    expect(apiV2.POST).toHaveBeenCalledWith('/phones/{mac}/reconfigure', {
      params: { path: { mac: '00-15-65-00-00-10' } },
    })
  })

  it('should keep the phone in Tancredi when the PBX deletion fails', async () => {
    vi.mocked(apiV2.DELETE).mockRejectedValueOnce(serverError('/phones/mac'))

    await expect(deletePhone(assigned)).rejects.toThrow(ApiError)
    expect(tancredi.delete).not.toHaveBeenCalled()
  })
})
