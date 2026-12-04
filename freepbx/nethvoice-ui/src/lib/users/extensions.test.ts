//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import { ApiError } from '@/lib/api/errors'
import {
  countConfiguredDrafts,
  getExtensionErrorKind,
  getReassignTargets,
  isChangingExtension,
  isRemovingExtension,
  isValidExtension,
  parseReassignResult,
  parseUserLimits,
  planExtensionSteps,
  reassignMainExtension,
  validateExtensionDrafts,
} from './extensions'
import type { User } from './users'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
  unwrap: (result: { data: { data: unknown } }) => result.data.data,
}))

const user = (username: string, mainExtension: string): User => ({
  id: username.length,
  username,
  displayName: username,
  mainExtension,
  profileId: null,
  email: '',
  devices: [],
})

const apiError = (status: number) =>
  new ApiError({ status, method: 'POST', url: '/freepbx/rest/mainextensions', body: null })

const plan = (users: User[], drafts: Record<string, string>) =>
  planExtensionSteps(users, drafts).map((step) => `${step.user.username}:${step.extension}`)

describe('parseUserLimits', () => {
  it('reads the limits of the community version', () => {
    expect(parseUserLimits({ configured: 3, limit: 8, configurable: 5 })).toEqual({
      configured: 3,
      limit: 8,
      configurable: 5,
    })
  })

  it('has no limit when a subscription is active', () => {
    expect(parseUserLimits({ configured: 40, limit: false, configurable: false })).toEqual({
      configured: 40,
      limit: null,
      configurable: null,
    })
  })
})

describe('extension drafts', () => {
  it('accepts only numbers from 2 to 6 digits', () => {
    expect(isValidExtension('201')).toBe(true)
    expect(isValidExtension('20')).toBe(true)
    expect(isValidExtension('200001')).toBe(true)
    expect(isValidExtension('2')).toBe(false)
    expect(isValidExtension('2000001')).toBe(false)
    expect(isValidExtension('')).toBe(false)
    expect(isValidExtension('20a')).toBe(false)
    expect(isValidExtension('+201')).toBe(false)
  })

  it('reports new extensions that are too short or too long but keeps the saved ones', () => {
    expect(
      validateExtensionDrafts(
        { 'a.miller': '2', 'c.davis': '2000001', 'd.jones': '9000001', 'e.johnson': '9000002' },
        { 'a.miller': '', 'c.davis': '', 'd.jones': '9000001', 'e.johnson': '9000001' },
      ),
    ).toEqual({ 'a.miller': 'invalid', 'c.davis': 'invalid', 'e.johnson': 'invalid' })
  })

  it('reports invalid and duplicated extensions', () => {
    expect(
      validateExtensionDrafts({
        'a.miller': '300',
        'c.davis': ' 300 ',
        'd.jones': 'abc',
        'e.johnson': '',
        'j.smith': '304',
      }),
    ).toEqual({ 'c.davis': 'duplicate', 'd.jones': 'invalid' })
  })

  it('requires an extension for the users that already have one', () => {
    expect(
      validateExtensionDrafts(
        { 'a.miller': ' ', 'c.davis': '', 'd.jones': '302' },
        { 'a.miller': '300', 'c.davis': '', 'd.jones': '301' },
      ),
    ).toEqual({ 'a.miller': 'required' })
  })

  it('tells a removed extension from a changed one', () => {
    expect(isRemovingExtension('300', ' ')).toBe(true)
    expect(isRemovingExtension('', '')).toBe(false)
    expect(isChangingExtension('300', '301')).toBe(true)
    expect(isChangingExtension('300', ' 300 ')).toBe(false)
    expect(isChangingExtension('', '301')).toBe(false)
    expect(isChangingExtension('300', '')).toBe(false)
  })

  it('counts only the users with a valid extension', () => {
    expect(countConfiguredDrafts({ a: '300', b: '300', c: 'x', d: '', e: '301' })).toBe(2)
  })
})

describe('planExtensionSteps', () => {
  it('sends only the changed users', () => {
    const users = [user('a.miller', '300'), user('c.davis', ''), user('d.jones', '')]

    expect(plan(users, { 'a.miller': '300', 'c.davis': '301', 'd.jones': '' })).toEqual([
      'c.davis:301',
    ])
  })

  it('removes an extension that was cleared', () => {
    expect(plan([user('a.miller', '300')], { 'a.miller': '' })).toEqual(['a.miller:'])
  })

  it('frees an extension before giving it to another user', () => {
    const users = [user('a.miller', '300'), user('c.davis', '301')]

    expect(plan(users, { 'a.miller': '301', 'c.davis': '302' })).toEqual([
      'c.davis:302',
      'a.miller:301',
    ])
  })

  it('breaks a swap by clearing one of the two users first', () => {
    const users = [user('a.miller', '300'), user('c.davis', '301')]

    expect(plan(users, { 'a.miller': '301', 'c.davis': '300' })).toEqual([
      'a.miller:',
      'c.davis:300',
      'a.miller:301',
    ])
  })

  it('still ends when the wanted extension belongs to an unchanged user', () => {
    const users = [user('a.miller', '300'), user('c.davis', '')]

    expect(plan(users, { 'c.davis': '300' })).toEqual(['c.davis:300'])
  })
})

describe('getExtensionErrorKind', () => {
  it('maps the status codes of POST /mainextensions', () => {
    expect(getExtensionErrorKind(apiError(400))).toBe('unknown')
    expect(
      getExtensionErrorKind(
        new ApiError({
          status: 400,
          method: 'PUT',
          url: '/freepbx/rest/v2/users/a/main-extension',
          body: { code: 400, message: 'validation failed', data: { type: 'validation_error' } },
        }),
      ),
    ).toBe('in_use')
    expect(getExtensionErrorKind(apiError(403))).toBe('users_limit')
    expect(
      getExtensionErrorKind(
        new ApiError({
          status: 409,
          method: 'PUT',
          url: '/freepbx/rest/v2/users/a/main-extension',
          body: {
            code: 409,
            message: 'community version is limited to 8 users',
            data: { type: 'users_limit' },
          },
        }),
      ),
    ).toBe('users_limit')
    expect(
      getExtensionErrorKind(
        new ApiError({
          status: 403,
          method: 'POST',
          url: '/freepbx/rest/mainextensions',
          body: {
            code: 403,
            message: 'not a member',
            data: { type: 'not_instance_user' },
          },
        }),
      ),
    ).toBe('not_instance_user')
    expect(getExtensionErrorKind(apiError(404))).toBe('user_not_found')
    expect(
      getExtensionErrorKind(
        new ApiError({
          status: 400,
          method: 'PUT',
          url: '/v2/users/a/main-extension',
          body: {
            code: 400,
            message: 'validation failed',
            data: { type: 'validation_error', errors: [{ key: 'extension', message: 'in_use' }] },
          },
        }),
      ),
    ).toBe('in_use')
    expect(
      getExtensionErrorKind(
        new ApiError({
          status: 400,
          method: 'PUT',
          url: '/v2/users/a/main-extension',
          body: {
            code: 400,
            message: 'validation failed',
            data: {
              type: 'validation_error',
              errors: [{ key: 'extension', message: 'invalid_format' }],
            },
          },
        }),
      ),
    ).toBe('unknown')
    expect(getExtensionErrorKind(apiError(500))).toBe('unknown')
    expect(getExtensionErrorKind(new Error('offline'))).toBe('unknown')
  })
})

describe('getReassignTargets', () => {
  it('lists the other users without a main extension sorted by name', () => {
    const owner = user('alice', '201')
    const users = [owner, user('zoe', ''), user('dave', '202'), user('bob', '')]

    expect(getReassignTargets(users, owner).map((target) => target.username)).toEqual([
      'bob',
      'zoe',
    ])
  })
})

describe('reassignMainExtension', () => {
  it('posts the new owner of the main extension and returns the key labels result', async () => {
    vi.mocked(apiV2.PUT).mockResolvedValue({
      data: {
        code: 200,
        message: 'success',
        data: { key_labels_updated: 3, key_labels_incomplete: false },
      },
      response: new Response(),
    } as never)

    await expect(reassignMainExtension('201', 'bob')).resolves.toEqual({
      keyLabelsUpdated: 3,
      keyLabelsIncomplete: false,
    })
    expect(apiV2.PUT).toHaveBeenCalledWith('/main-extensions/{extension}/owner', {
      params: { path: { extension: '201' } },
      body: { username: 'bob' },
    })
  })
})

describe('parseReassignResult', () => {
  it('reads the key labels result', () => {
    expect(parseReassignResult({ key_labels_updated: 0, key_labels_incomplete: true })).toEqual({
      keyLabelsUpdated: 0,
      keyLabelsIncomplete: true,
    })
  })

  it('reports no key labels change for an empty or unexpected response', () => {
    const none = { keyLabelsUpdated: 0, keyLabelsIncomplete: false }

    expect(parseReassignResult(undefined)).toEqual(none)
    expect(parseReassignResult('')).toEqual(none)
    expect(parseReassignResult({ key_labels_updated: -1, key_labels_incomplete: 'yes' })).toEqual(
      none,
    )
    expect(parseReassignResult({ key_labels_updated: 2 })).toEqual({
      keyLabelsUpdated: 2,
      keyLabelsIncomplete: false,
    })
  })
})
