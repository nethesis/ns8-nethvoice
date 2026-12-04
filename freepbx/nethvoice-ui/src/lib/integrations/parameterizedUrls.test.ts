//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  areAllProfilesBound,
  buildParameterizedUrlPayload,
  deleteParameterizedUrl,
  getAvailableProfiles,
  getProfileName,
  type ParameterizedUrlForm,
  parseParameterizedUrls,
  saveParameterizedUrl,
  sortParameterizedUrls,
  toDuplicatedParameterizedUrlForm,
  toParameterizedUrlForm,
  validateParameterizedUrlForm,
} from './parameterizedUrls'

const CRM = 'https://crm.example.com/open?number=$CALLER_NUMBER'
const SUPPORT = 'https://support.example.com/ticket?caller=$CALLER_NUMBER'

const rawUrls = [
  { id: 17, profile_id: 3, url: SUPPORT, only_queues: true, name: 'Helpdesk ticket' },
  { id: 14, profile_id: 2, url: CRM, only_queues: false, name: 'CRM standard' },
  { id: 12, profile_id: 1, url: CRM, only_queues: false, name: 'CRM base' },
]

const PROFILES = [
  { id: '1', name: 'Standard' },
  { id: '2', name: 'Base' },
  { id: '3', name: 'Advanced' },
  { id: '5', name: 'Sales' },
]

const rows = () => parseParameterizedUrls(rawUrls)
const row = (profileId: string) => rows().find((item) => item.profileId === profileId)!

const form = (changes: Partial<ParameterizedUrlForm> = {}): ParameterizedUrlForm => ({
  name: 'ERP call',
  url: 'https://erp.example.com/call?from=$CALLER_NUMBER',
  profileId: '5',
  onlyQueues: false,
  ...changes,
})

describe('parseParameterizedUrls', () => {
  it('should return the row of each profile, sorted by name', () => {
    expect(rows()).toEqual([
      { id: '12', name: 'CRM base', url: CRM, profileId: '1', onlyQueues: false },
      { id: '14', name: 'CRM standard', url: CRM, profileId: '2', onlyQueues: false },
      { id: '17', name: 'Helpdesk ticket', url: SUPPORT, profileId: '3', onlyQueues: true },
    ])
  })

  it('should sort by name before URL', () => {
    expect(
      parseParameterizedUrls([
        { id: 1, profile_id: 1, url: CRM, only_queues: false, name: 'Zendesk' },
        { id: 2, profile_id: 2, url: SUPPORT, only_queues: false, name: 'Accounting' },
      ]).map((item) => item.name),
    ).toEqual(['Accounting', 'Zendesk'])
  })

  it('should accept an empty list', () => {
    expect(parseParameterizedUrls([])).toEqual([])
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseParameterizedUrls({})).toThrow()
    expect(() =>
      parseParameterizedUrls([{ id: '1', url: CRM, profiles: '1', only_queues: '1' }]),
    ).toThrow()
  })
})

describe('profiles', () => {
  it('should name a profile, or show its id when it is unknown', () => {
    expect(getProfileName('3', PROFILES)).toBe('Advanced')
    expect(getProfileName('9', PROFILES)).toBe('#9')
  })

  it('should sort by name, then by URL and by profile name', () => {
    expect(sortParameterizedUrls(rows(), PROFILES).map((item) => item.profileId)).toEqual([
      '1',
      '2',
      '3',
    ])
    expect(
      sortParameterizedUrls(
        rows().map((item) => ({ ...item, name: '' })),
        PROFILES,
      ).map((item) => item.profileId),
    ).toEqual(['2', '1', '3'])
  })

  it('should offer only the profiles without a URL, plus the one being edited', () => {
    expect(getAvailableProfiles(PROFILES, rows()).map((profile) => profile.id)).toEqual(['5'])
    expect(getAvailableProfiles(PROFILES, rows(), row('3')).map((profile) => profile.id)).toEqual([
      '3',
      '5',
    ])
  })

  it('should tell when every profile has a URL', () => {
    expect(areAllProfilesBound(PROFILES, rows())).toBe(false)
    expect(areAllProfilesBound(PROFILES.slice(0, 3), rows())).toBe(true)
    expect(areAllProfilesBound([], [])).toBe(false)
  })
})

describe('forms', () => {
  it('should fill the edit form from a row', () => {
    expect(toParameterizedUrlForm(row('3'))).toEqual({
      name: 'Helpdesk ticket',
      url: SUPPORT,
      profileId: '3',
      onlyQueues: true,
    })
  })

  it('should copy the name, keep URL and calls and empty the profile when duplicating', () => {
    expect(toDuplicatedParameterizedUrlForm(row('3'), (name) => `${name} (copy)`)).toEqual({
      name: 'Helpdesk ticket (copy)',
      url: SUPPORT,
      profileId: '',
      onlyQueues: true,
    })
  })
})

describe('validateParameterizedUrlForm', () => {
  it('should accept a valid URL with a free profile', () => {
    expect(validateParameterizedUrlForm(form(), rows())).toEqual({})
  })

  it('should accept the URL of another profile', () => {
    expect(validateParameterizedUrlForm(form({ url: CRM }), rows())).toEqual({})
  })

  it('should require name, URL and profile', () => {
    expect(
      validateParameterizedUrlForm(form({ name: ' ', url: ' ', profileId: '' }), rows()),
    ).toEqual({
      name: 'integrations.param_urls.name_required',
      url: 'integrations.url_required',
      profileId: 'integrations.param_urls.profile_required',
    })
  })

  it('should reject malformed and oversized URLs', () => {
    for (const url of ['crm.example.com', 'ftp://crm.example.com', 'https://crm.example.com/a b']) {
      expect(validateParameterizedUrlForm(form({ url }), rows())).toEqual({
        url: 'integrations.param_urls.url_invalid',
      })
    }
    expect(
      validateParameterizedUrlForm(form({ url: `https://crm.example.com/${'a'.repeat(240)}` }), []),
    ).toEqual({ url: 'integrations.param_urls.url_too_long' })
  })

  it('should reject a name longer than 50 characters or with control characters', () => {
    expect(validateParameterizedUrlForm(form({ name: 'a'.repeat(50) }), rows())).toEqual({})
    expect(validateParameterizedUrlForm(form({ name: ` ${'a'.repeat(50)} ` }), rows())).toEqual({})
    expect(validateParameterizedUrlForm(form({ name: 'a'.repeat(51) }), rows())).toEqual({
      name: 'integrations.param_urls.name_too_long',
    })
    for (const name of ['ERP\tcall', 'ERP\u0000call', 'ERP\u007fcall']) {
      expect(validateParameterizedUrlForm(form({ name }), rows())).toEqual({
        name: 'integrations.param_urls.name_invalid',
      })
    }
  })

  it('should list the name first when it is in use, for the focus', () => {
    expect(
      Object.keys(validateParameterizedUrlForm(form({ name: 'CRM base', url: '' }), rows())),
    ).toEqual(['name', 'url'])
  })

  it('should reject the name of another row, ignoring case and spaces, except its own', () => {
    for (const name of ['CRM base', ' crm BASE ']) {
      expect(validateParameterizedUrlForm(form({ name }), rows())).toEqual({
        name: 'integrations.param_urls.name_in_use',
      })
    }
    expect(
      validateParameterizedUrlForm(form({ name: 'CRM base', profileId: '1' }), rows(), row('1')),
    ).toEqual({})
    expect(
      validateParameterizedUrlForm(
        form({ name: 'crm standard', profileId: '1' }),
        rows(),
        row('1'),
      ),
    ).toEqual({
      name: 'integrations.param_urls.name_in_use',
    })
  })

  it('should reject a profile that already has a URL, except the one being edited', () => {
    expect(validateParameterizedUrlForm(form({ profileId: '3' }), rows())).toEqual({
      profileId: 'integrations.param_urls.profile_already_used',
    })
    expect(validateParameterizedUrlForm(form({ profileId: '3' }), rows(), row('3'))).toEqual({})
  })
})

describe('saving', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should build the body of one profile', () => {
    expect(
      buildParameterizedUrlPayload(form({ name: ' ERP call ', url: ' https://erp.example.com ' })),
    ).toEqual({
      name: 'ERP call',
      url: 'https://erp.example.com',
      profile_id: 5,
      only_queues: false,
    })
  })

  it('should create a new URL and replace an edited one by its id', async () => {
    const post = vi
      .spyOn(apiV2, 'POST')
      .mockResolvedValue({ data: { code: 201, message: 'created', data: { id: 20 } } } as never)
    const put = vi
      .spyOn(apiV2, 'PUT')
      .mockResolvedValue({ data: { code: 200, message: 'updated', data: null } } as never)

    await saveParameterizedUrl(form())
    await saveParameterizedUrl(form({ profileId: '3', onlyQueues: true }), row('3'))

    expect(post).toHaveBeenCalledWith('/parameterized-urls', {
      body: buildParameterizedUrlPayload(form()),
    })
    expect(put).toHaveBeenCalledWith('/parameterized-urls/{id}', {
      params: { path: { id: 17 } },
      body: buildParameterizedUrlPayload(form({ profileId: '3', onlyQueues: true })),
    })
  })

  it('should delete only the URL of the row', async () => {
    const remove = vi
      .spyOn(apiV2, 'DELETE')
      .mockResolvedValue({ data: { code: 200, message: 'deleted', data: null } } as never)

    await deleteParameterizedUrl(row('1'))

    expect(remove).toHaveBeenCalledWith('/parameterized-urls/{id}', {
      params: { path: { id: 12 } },
    })
  })
})
