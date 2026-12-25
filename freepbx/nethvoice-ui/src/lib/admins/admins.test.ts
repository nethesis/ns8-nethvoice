//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { ApiError } from '@/lib/api/errors'
import {
  buildLevelSettings,
  buildNewAdmin,
  buildPermissions,
  canResetTwoFactor,
  getAccessLevel,
  getAdminAccess,
  getAdminErrorCode,
  getAdminSections,
  getLevelSections,
  getNewAdminFieldIssue,
  getTwoFactorStatus,
  grantAdmin,
  isSameSettings,
  NewAdminAccountSchema,
  parseAdminCandidates,
  parseAdminControl,
  searchAdminCandidates,
  SectionsSchema,
  sortPermissions,
  updateAdmin,
  withoutAdmin,
  withSavedAdmin,
} from './admins'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() },
  unwrap: vi.fn(),
}))

const failure = (code: number, type: string) => ({ code, message: type, data: { type } })

const invalid = (key: string, message: string) => ({
  code: 400,
  message: 'validation failed',
  data: { type: 'validation_error', errors: [{ key, message }] },
})

const apiError = (status: number, body: unknown) =>
  new ApiError({ status, method: 'POST', url: '/freepbx/rest/v2/admins', body })

const rawAdmin = (overrides: Record<string, unknown> = {}) => ({
  username: 'a.miller',
  display_name: 'Anna Miller',
  source: 'granted',
  permissions: ['phones', 'users'],
  read_only: false,
  two_factor_required: false,
  two_factor_enabled: false,
  locked: false,
  exists: true,
  editable: true,
  removable: true,
  ...overrides,
})

describe('parseAdminControl', () => {
  it('reads the administrator and the granted users', () => {
    const control = parseAdminControl({
      admins: [
        rawAdmin({
          username: 'admin',
          display_name: 'NethVoice administrator',
          source: 'administrator',
          permissions: ['superadmin'],
          read_only: true,
          two_factor_required: true,
          two_factor_enabled: true,
          editable: true,
          removable: true,
        }),
        rawAdmin({ read_only: true, two_factor_enabled: null }),
        rawAdmin({ username: 'b.smith', display_name: null, exists: false, permissions: ['x'] }),
      ],
      manageable: true,
      reason: null,
      store_available: true,
    })

    expect(control.manageable).toBe(true)
    expect(control.reason).toBeNull()
    expect(control.storeAvailable).toBe(true)
    expect(control.admins[0]).toMatchObject({
      username: 'admin',
      administrator: true,
      permissions: ['superadmin'],
      readOnly: false,
      twoFactorRequired: true,
      editable: false,
      removable: false,
    })
    expect(control.admins[1]).toMatchObject({
      administrator: false,
      permissions: ['users', 'phones'],
      readOnly: true,
      twoFactorEnabled: null,
    })
    expect(control.admins[2]).toMatchObject({ displayName: '', exists: false, permissions: [] })
  })

  it('says why the user domain cannot be managed', () => {
    const base = { admins: [], store_available: false }

    expect(parseAdminControl({ ...base, manageable: false, reason: 'external' })).toMatchObject({
      reason: 'external',
      storeAvailable: false,
    })
    expect(parseAdminControl({ ...base, manageable: false, reason: null }).reason).toBe(
      'unavailable',
    )
    expect(parseAdminControl({ ...base, manageable: true, reason: 'external' }).reason).toBeNull()
  })

  it('rejects an answer of the previous contract', () => {
    expect(() =>
      parseAdminControl({ admins: [rawAdmin({ source: 'domain' })], manageable: true }),
    ).toThrow()
  })
})

describe('permissions', () => {
  it('orders the permissions and keeps the widest one', () => {
    expect(sortPermissions(['phones', 'users'])).toEqual(['users', 'phones'])
    expect(sortPermissions(['users', 'full_access'])).toEqual(['full_access'])
    expect(sortPermissions(['superadmin', 'users'])).toEqual(['superadmin'])
  })

  it('builds the permissions from the form', () => {
    expect(buildPermissions('full', ['users'])).toEqual(['full_access'])
    expect(buildPermissions('sections', ['phones', 'users', 'nope'])).toEqual(['users', 'phones'])
    expect(getAdminAccess(['full_access'])).toBe('full')
    expect(getAdminAccess(['users'])).toBe('sections')
    expect(getAdminSections(['users', 'full_access'])).toEqual(['users'])
  })

  it('requires a section unless the access is full', () => {
    expect(v.safeParse(SectionsSchema, { access: 'full', sections: [] }).success).toBe(true)
    expect(v.safeParse(SectionsSchema, { access: 'sections', sections: ['users'] }).success).toBe(
      true,
    )
    const result = v.safeParse(SectionsSchema, { access: 'sections', sections: [] })
    expect(result.issues?.[0].message).toBe('admin_control.sections_required')
  })

  it('compares the settings', () => {
    const settings = { permissions: ['users' as const], readOnly: false, twoFactorRequired: false }

    expect(isSameSettings(settings, { ...settings })).toBe(true)
    expect(isSameSettings(settings, { ...settings, readOnly: true })).toBe(false)
    expect(isSameSettings(settings, { ...settings, twoFactorRequired: true })).toBe(false)
    expect(isSameSettings(settings, { ...settings, permissions: ['full_access'] })).toBe(false)
  })

  it('tells the access level of each account', () => {
    const control = parseAdminControl({
      admins: [
        rawAdmin({ username: 'admin', source: 'administrator', permissions: ['superadmin'] }),
        rawAdmin({ permissions: ['full_access'] }),
        rawAdmin({ permissions: ['users'] }),
        rawAdmin({ permissions: ['users'], read_only: true }),
        rawAdmin({ permissions: ['full_access'], read_only: true }),
      ],
      manageable: true,
    })

    expect(control.admins.map(getAccessLevel)).toEqual([
      'superadmin',
      'administrator',
      'limited',
      'read_only',
      'read_only',
    ])
  })

  it('opens a read-only full access as every section', () => {
    expect(getLevelSections(['full_access'])).toEqual([
      'dashboard',
      'users',
      'trunks',
      'routes',
      'phones',
      'agents',
      'integrations',
    ])
    expect(getLevelSections(['phones', 'users'])).toEqual(['phones', 'users'])
  })

  it('builds the settings of each access level', () => {
    expect(buildLevelSettings('administrator', ['users'], true)).toEqual({
      permissions: ['full_access'],
      readOnly: false,
      twoFactorRequired: true,
    })
    expect(buildLevelSettings('limited', ['phones', 'users'], false)).toEqual({
      permissions: ['users', 'phones'],
      readOnly: false,
      twoFactorRequired: false,
    })
    expect(buildLevelSettings('read_only', ['trunks'], false)).toEqual({
      permissions: ['trunks'],
      readOnly: true,
      twoFactorRequired: false,
    })
  })

  it('tells the two-factor authentication status', () => {
    const status = (twoFactorEnabled: boolean | null, twoFactorRequired: boolean) =>
      getTwoFactorStatus({ twoFactorEnabled, twoFactorRequired })

    expect(status(true, false)).toBe('configured')
    expect(status(true, true)).toBe('configured')
    expect(status(false, true)).toBe('not_configured')
    expect(status(false, false)).toBe('disabled')
    expect(status(null, true)).toBe('unknown')
  })

  it('resets two-factor authentication only of granted users that enabled it', () => {
    const control = parseAdminControl({
      admins: [
        rawAdmin({ username: 'admin', source: 'administrator', two_factor_enabled: true }),
        rawAdmin({ two_factor_enabled: true }),
        rawAdmin({ two_factor_enabled: false }),
        rawAdmin({ two_factor_enabled: null }),
      ],
      manageable: true,
    })

    expect(control.admins.map(canResetTwoFactor)).toEqual([false, true, false, false])
  })
})

describe('candidates', () => {
  it('reads the users that can be granted access', () => {
    expect(
      parseAdminCandidates({
        candidates: [
          { username: 'c.davis', display_name: 'Christopher Davis', locked: false },
          { username: 'd.jones', display_name: null, locked: null },
        ],
        truncated: false,
      }),
    ).toEqual([
      { username: 'c.davis', displayName: 'Christopher Davis', locked: false },
      { username: 'd.jones', displayName: '', locked: null },
    ])
  })

  it('sends the search only when there is one', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue({ data: undefined } as never)
    vi.mocked(unwrap).mockReturnValue({ candidates: [], truncated: false })

    await searchAdminCandidates('')
    await searchAdminCandidates('dav')

    expect(vi.mocked(apiV2.GET).mock.calls.map((call) => call[1])).toEqual([
      { params: { query: {} }, signal: undefined },
      { params: { query: { search: 'dav' } }, signal: undefined },
    ])
  })
})

describe('changes', () => {
  const settings = { permissions: ['users' as const], readOnly: true, twoFactorRequired: true }

  it('grants access to an existing user', async () => {
    vi.mocked(apiV2.POST).mockResolvedValue({ data: undefined } as never)

    await grantAdmin(buildNewAdmin('c.davis', settings))

    expect(apiV2.POST).toHaveBeenCalledWith('/admins', {
      body: {
        username: 'c.davis',
        permissions: ['users'],
        read_only: true,
        two_factor_required: true,
      },
    })
  })

  it('creates the user in the user domain', () => {
    const account = v.parse(NewAdminAccountSchema, {
      username: 'Z.Hart',
      name: 'Zoe',
      surname: 'Hart',
      password: 'Invented-Secret-42!',
      confirmPassword: 'Invented-Secret-42!',
      email: '',
    })

    expect(buildNewAdmin(account.username, settings, account)).toEqual({
      username: 'z.hart',
      permissions: ['users'],
      read_only: true,
      two_factor_required: true,
      account: { display_name: 'Zoe Hart', password: 'Invented-Secret-42!' },
    })
    expect(
      buildNewAdmin(account.username, settings, { ...account, email: 'zoe@example.org' }).account
        ?.mail,
    ).toBe('zoe@example.org')
  })

  it('replaces the access of a granted user', async () => {
    vi.mocked(apiV2.PUT).mockResolvedValue({ data: undefined } as never)

    await updateAdmin('a.miller', settings)

    expect(apiV2.PUT).toHaveBeenCalledWith('/admins/{username}', {
      params: { path: { username: 'a.miller' } },
      body: { permissions: ['users'], read_only: true, two_factor_required: true },
    })
  })

  it('returns the saved account as the list shows it', async () => {
    vi.mocked(apiV2.POST).mockResolvedValue({ data: undefined } as never)
    vi.mocked(unwrap).mockReturnValueOnce({ admin: rawAdmin({ username: 'c.davis' }) })

    expect(await grantAdmin(buildNewAdmin('c.davis', settings))).toMatchObject({
      username: 'c.davis',
      permissions: ['users', 'phones'],
    })
    vi.mocked(unwrap).mockReturnValueOnce({})
    expect(await updateAdmin('a.miller', settings)).toBeNull()
  })

  it('puts a saved account in the list in the order of the server', () => {
    const control = parseAdminControl({
      admins: [
        rawAdmin({ username: 'admin', source: 'administrator', permissions: ['superadmin'] }),
        rawAdmin({ username: 'b.smith' }),
        rawAdmin({ username: 'D.Jones' }),
      ],
      manageable: true,
    })
    const added = parseAdminControl({
      admins: [
        rawAdmin({ username: 'c.davis' }),
        rawAdmin({ username: 'b.smith', read_only: true }),
      ],
      manageable: true,
    }).admins

    let changed = withSavedAdmin(control, added[0]!)
    changed = withSavedAdmin(changed, added[1]!)

    expect(changed.admins.map((admin) => admin.username)).toEqual([
      'admin',
      'b.smith',
      'c.davis',
      'D.Jones',
    ])
    expect(changed.admins[1]?.readOnly).toBe(true)
    expect(withoutAdmin(changed, 'd.jones').admins.map((admin) => admin.username)).toEqual([
      'admin',
      'b.smith',
      'c.davis',
    ])
    expect(control.admins).toHaveLength(3)
  })

  it('validates the new user', () => {
    const result = v.safeParse(NewAdminAccountSchema, {
      username: '',
      name: 'Zoe',
      surname: 'Hart',
      password: 'Invented-Secret-42!',
      confirmPassword: 'other',
      email: 'not-a-mail',
    })
    const messages = result.issues?.map((issue) => issue.message)

    expect(messages).toContain('users.username_required')
    expect(messages).toContain('users.email_invalid')
    expect(messages).toContain('users.passwords_do_not_match')
  })
})

describe('errors', () => {
  it('reads the error codes of the access control', () => {
    expect(getAdminErrorCode(apiError(409, failure(409, 'already_granted')))).toBe(
      'already_granted',
    )
    expect(getAdminErrorCode(apiError(503, failure(503, 'store_unavailable')))).toBe(
      'store_unavailable',
    )
    expect(getAdminErrorCode(apiError(400, invalid('permissions', 'invalid_format')))).toBe(
      'invalid_request',
    )
    expect(getAdminErrorCode(apiError(500, failure(500, 'boom')))).toBeNull()
    expect(getAdminErrorCode(new TypeError('Failed to fetch'))).toBeNull()
  })

  it('moves the refusals about one field to that field', () => {
    expect(getNewAdminFieldIssue(apiError(400, invalid('username', 'already_exists')))).toEqual({
      field: 'username',
      message: 'users.username_already_exists',
    })
    expect(getNewAdminFieldIssue(apiError(400, invalid('account.mail', 'invalid_mail')))).toEqual({
      field: 'email',
      message: 'users.email_invalid',
    })
    expect(
      getNewAdminFieldIssue(apiError(400, invalid('account.password', 'password_rejected'))),
    ).toEqual({ field: 'password', message: 'admin_control.password_rejected' })
    expect(getNewAdminFieldIssue(apiError(400, invalid('username', 'invalid_format')))).toEqual({
      field: 'username',
      message: 'users.username_invalid',
    })
    expect(getNewAdminFieldIssue(apiError(403, failure(403, 'protected_account')))).toEqual({
      field: 'username',
      message: 'admin_control.username_reserved',
    })
    expect(getNewAdminFieldIssue(apiError(502, failure(502, 'account_created')))).toBeNull()
  })
})
