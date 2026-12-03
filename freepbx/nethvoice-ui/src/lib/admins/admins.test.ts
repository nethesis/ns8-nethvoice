//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import * as v from 'valibot'
import { apiV2 } from '@/lib/api/v2'
import { ApiError } from '@/lib/api/errors'
import type { UserAccount } from '@/lib/users/accounts'
import {
  AdminFormSchema,
  applyAdminAccess,
  buildNewAdmin,
  buildPermissions,
  canResetTwoFactor,
  convertLocalAdmin,
  createAdmin,
  getAdminAccess,
  getAdminCandidates,
  getAdminErrorCode,
  getNewAdminConflict,
  getNewAdminFieldIssue,
  getReadOnlySections,
  isSameAccess,
  NewAdminAccountSchema,
  getAdminSections,
  isFullAccess,
  isReservedUsername,
  isSuperadminAccess,
  parseAdminControl,
  setAdminPermissions,
  sortPermissions,
  type AdminAccess,
  type AdminAccount,
  type AdminPermission,
} from './admins'

vi.mock('@/lib/api/v2', () => ({ apiV2: { POST: vi.fn(), PUT: vi.fn() }, unwrap: vi.fn() }))

const failure = (code: number, type: string) => ({ code, message: type, data: { type } })

const invalid = (key: string, message: string) => ({
  code: 400,
  message: 'validation failed',
  data: { type: 'validation_error', errors: [{ key, message }] },
})

const GROUPS = {
  full_access: 'nethvoice3-admins',
  dashboard: 'nethvoice3-dashboard',
  users: 'nethvoice3-users',
  trunks: 'nethvoice3-trunks',
  routes: 'nethvoice3-routes',
  phones: 'nethvoice3-phones',
  agents: 'nethvoice3-voiceagents',
  integrations: 'nethvoice3-integrations',
}

const rawAdmin = (overrides: Record<string, unknown>) => ({
  username: 'a.miller',
  display_name: 'Anna Miller',
  source: 'domain',
  permissions: ['users'],
  groups: ['nethvoice3-users'],
  locked: false,
  editable: true,
  removable: true,
  reason: null,
  ...overrides,
})

const account = (username: string, overrides: Partial<UserAccount> = {}): UserAccount => ({
  username,
  displayName: username.toUpperCase(),
  mail: '',
  locked: false,
  domainAdmin: false,
  adminAccess: null,
  readOnly: null,
  member: null,
  ...overrides,
})

const admin = (username: string): AdminAccount => ({
  username,
  displayName: '',
  source: 'domain',
  permissions: ['users'],
  readOnly: false,
  groups: [],
  locked: false,
  editable: true,
  removable: true,
  reason: null,
  twoFactor: null,
})

describe('canResetTwoFactor', () => {
  it('offers the reset only for another administrator with two-factor authentication', () => {
    expect(canResetTwoFactor({ ...admin('alice'), twoFactor: true })).toBe(true)
    expect(canResetTwoFactor({ ...admin('alice'), twoFactor: false })).toBe(false)
    expect(canResetTwoFactor({ ...admin('alice'), twoFactor: null })).toBe(false)
    expect(canResetTwoFactor({ ...admin('alice'), twoFactor: true, reason: 'own_account' })).toBe(
      false,
    )
  })
})

describe('parseAdminControl', () => {
  it('reads the groups and the administrators sorted by username', () => {
    const control = parseAdminControl({
      prefix: 'nethvoice3',
      groups: GROUPS,
      manageable: true,
      reason: null,
      admins: [
        rawAdmin({ username: 'b.smith', permissions: ['phones', 'dashboard', 'settings'] }),
        rawAdmin({
          username: 'Administrator',
          display_name: null,
          source: 'domain_admin',
          permissions: ['superadmin'],
          groups: [],
          locked: null,
          editable: false,
          removable: false,
          reason: 'domain_admin',
          two_factor: true,
        }),
      ],
      domain_groups: [
        {
          permission: 'superadmin',
          group: 'Domain Admins',
          exists: true,
          members: ['Administrator'],
        },
        { permission: 'full_access', group: 'nethvoice3-admins', exists: false, members: [] },
        { permission: 'trunks', group: 'nethvoice3-trunks', exists: null, members: null },
        { permission: 'bogus', group: 'nethvoice3-bogus', exists: true, members: [] },
      ],
      local_admins: [
        { username: 'qa_users', permissions: ['users', 'superadmin', 'unknown'], read_only: true },
        { username: 'qa_boss', permissions: ['full_access'] },
      ],
    })

    expect(control.prefix).toBe('nethvoice3')
    expect(control.groups.full_access).toBe('nethvoice3-admins')
    expect(control.reason).toBeNull()
    expect(control.domainGroups).toEqual([
      {
        permission: 'superadmin',
        group: 'Domain Admins',
        exists: true,
        members: ['Administrator'],
      },
      { permission: 'full_access', group: 'nethvoice3-admins', exists: false, members: [] },
      { permission: 'trunks', group: 'nethvoice3-trunks', exists: null, members: null },
    ])
    expect(control.localAdmins).toEqual([
      { username: 'qa_boss', permissions: ['full_access'], readOnly: false },
      { username: 'qa_users', permissions: ['users'], readOnly: true },
    ])
    expect(control.admins).toEqual([
      {
        username: 'Administrator',
        displayName: '',
        source: 'domain_admin',
        permissions: ['superadmin'],
        readOnly: false,
        groups: [],
        locked: null,
        editable: false,
        removable: false,
        reason: 'domain_admin',
        twoFactor: true,
      },
      {
        username: 'b.smith',
        displayName: 'Anna Miller',
        source: 'domain',
        permissions: ['dashboard', 'phones'],
        readOnly: false,
        groups: ['nethvoice3-users'],
        locked: false,
        editable: true,
        removable: true,
        reason: null,
        twoFactor: null,
      },
    ])
  })

  it('keeps the reason only when the domain is not manageable', () => {
    const base = { prefix: 'nethvoice', groups: GROUPS, admins: [] }

    expect(parseAdminControl({ ...base, manageable: true, reason: 'external' }).reason).toBeNull()
    expect(parseAdminControl({ ...base, manageable: false, reason: 'external' }).reason).toBe(
      'external',
    )
    expect(parseAdminControl({ ...base, manageable: false, reason: null }).reason).toBe(
      'unavailable',
    )
  })

  it('reads an answer without the domain groups and the local administrators', () => {
    const control = parseAdminControl({
      prefix: 'nethvoice',
      groups: GROUPS,
      manageable: true,
      admins: [],
    })
    expect(control.domainGroups).toEqual([])
    expect(control.localAdmins).toEqual([])
  })

  it('rejects an unexpected answer', () => {
    expect(() => parseAdminControl({ prefix: 'nethvoice', admins: [] })).toThrow()
    for (const source of ['ldap', 'local']) {
      expect(() =>
        parseAdminControl({
          prefix: 'nethvoice',
          groups: GROUPS,
          manageable: true,
          admins: [rawAdmin({ source })],
        }),
      ).toThrow()
    }
    expect(() =>
      parseAdminControl({
        prefix: 'nethvoice',
        groups: { ...GROUPS, full_access: undefined, superadmin: 'nethvoice-admins' },
        manageable: true,
        admins: [],
      }),
    ).toThrow()
  })
})

describe('permissions', () => {
  it('orders the sections and keeps superadmin and full access alone', () => {
    expect(sortPermissions(['integrations', 'users'])).toEqual(['users', 'integrations'])
    expect(sortPermissions(['users', 'superadmin'])).toEqual(['superadmin'])
    expect(sortPermissions(['users', 'full_access'])).toEqual(['full_access'])
    expect(sortPermissions(['full_access', 'superadmin'])).toEqual(['superadmin'])
    expect(isSuperadminAccess(['superadmin'])).toBe(true)
    expect(isSuperadminAccess(['full_access'])).toBe(false)
    expect(isFullAccess(['full_access'])).toBe(true)
    expect(isFullAccess(['superadmin'])).toBe(false)
    expect(isFullAccess(['users'])).toBe(false)
    expect(getAdminSections(['superadmin', 'phones'])).toEqual(['phones'])
  })

  it('builds the permissions to send from the form', () => {
    expect(buildPermissions('full', ['users'])).toEqual(['full_access'])
    expect(buildPermissions('sections', ['integrations', 'users', 'settings'])).toEqual([
      'users',
      'integrations',
    ])
    expect(buildPermissions('read_only', ['phones', 'users'])).toEqual(['users', 'phones'])
    expect(
      buildPermissions('read_only', [
        'integrations',
        'agents',
        'phones',
        'routes',
        'trunks',
        'users',
        'dashboard',
      ]),
    ).toEqual(['full_access'])
    expect(
      buildPermissions('read_only', [
        'integrations',
        'phones',
        'routes',
        'trunks',
        'users',
        'dashboard',
      ]),
    ).toEqual(['dashboard', 'users', 'trunks', 'routes', 'phones', 'integrations'])
    expect(
      buildPermissions('sections', [
        'dashboard',
        'users',
        'trunks',
        'routes',
        'phones',
        'agents',
        'integrations',
      ]),
    ).toHaveLength(7)
    expect(buildPermissions('sections', ['integrations', 'agents'])).toEqual([
      'agents',
      'integrations',
    ])
  })

  it('compares the access of an administrator by what it grants', () => {
    const fullReadOnly = { permissions: ['full_access'] as AdminPermission[], readOnly: true }
    const allSections = getReadOnlySections(['full_access'])

    expect(
      isSameAccess(fullReadOnly, {
        permissions: buildPermissions('read_only', allSections),
        readOnly: true,
      }),
    ).toBe(true)
    expect(isSameAccess(fullReadOnly, { permissions: allSections, readOnly: true })).toBe(true)
    expect(isSameAccess(fullReadOnly, { permissions: ['users'], readOnly: true })).toBe(false)
    expect(isSameAccess(fullReadOnly, { permissions: ['full_access'], readOnly: false })).toBe(
      false,
    )
    expect(
      isSameAccess(
        { permissions: ['phones', 'users'], readOnly: false },
        { permissions: ['users', 'phones'], readOnly: false },
      ),
    ).toBe(true)
    expect(
      isSameAccess(
        { permissions: allSections, readOnly: false },
        { permissions: ['full_access'], readOnly: false },
      ),
    ).toBe(false)
  })

  it('reads the access of an administrator for the form', () => {
    expect(getAdminAccess({ permissions: ['full_access'], readOnly: false })).toBe('full')
    expect(getAdminAccess({ permissions: ['users'], readOnly: false })).toBe('sections')
    expect(getAdminAccess({ permissions: ['users'], readOnly: true })).toBe('read_only')
    expect(getAdminAccess({ permissions: ['full_access'], readOnly: true })).toBe('read_only')
    expect(getReadOnlySections(['full_access'])).toEqual([
      'dashboard',
      'users',
      'trunks',
      'routes',
      'phones',
      'agents',
      'integrations',
    ])
    expect(getReadOnlySections(['phones', 'users'])).toEqual(['phones', 'users'])
  })

  it('reads the read-only administrators and never a read-only superadmin', () => {
    const control = parseAdminControl({
      prefix: 'nethvoice3',
      groups: { ...GROUPS, read_only: 'nethvoice3-readonly' },
      manageable: true,
      reason: null,
      admins: [
        rawAdmin({ username: 'reader', permissions: ['users'], read_only: true }),
        rawAdmin({ username: 'boss', permissions: ['superadmin'], read_only: true }),
      ],
      domain_groups: [
        { permission: 'read_only', group: 'nethvoice3-readonly', exists: true, members: [] },
      ],
    })

    expect(control.groups.read_only).toBe('nethvoice3-readonly')
    expect(control.admins.map((entry) => [entry.username, entry.readOnly])).toEqual([
      ['boss', false],
      ['reader', true],
    ])
    expect(control.domainGroups.map((group) => group.permission)).toEqual(['read_only'])
  })

  it('sends read_only only for a read-only administrator', async () => {
    vi.mocked(apiV2.PUT).mockResolvedValue({ data: undefined } as never)
    await setAdminPermissions('reader', ['users'], true)
    expect(apiV2.PUT).toHaveBeenLastCalledWith('/admins/{username}', {
      params: { path: { username: 'reader' } },
      body: { permissions: ['users'], read_only: true },
    })
    await setAdminPermissions('writer', ['users'])
    expect(apiV2.PUT).toHaveBeenLastCalledWith('/admins/{username}', {
      params: { path: { username: 'writer' } },
      body: { permissions: ['users'] },
    })
  })
})

describe('AdminFormSchema', () => {
  const parse = (input: { username: string; access: AdminAccess; sections: string[] }) =>
    v.safeParse(AdminFormSchema, input)

  it('requires a user', () => {
    const result = parse({ username: ' ', access: 'full', sections: [] })
    expect(result.success).toBe(false)
    expect(result.issues?.[0]?.message).toBe('admin_control.user_required')
  })

  it('requires at least one section unless the access is full', () => {
    expect(parse({ username: 'a.miller', access: 'full', sections: [] }).success).toBe(true)
    expect(parse({ username: 'a.miller', access: 'sections', sections: ['phones'] }).success).toBe(
      true,
    )

    const result = parse({ username: 'a.miller', access: 'sections', sections: [] })
    expect(result.success).toBe(false)
    expect(result.issues?.[0]?.message).toBe('admin_control.sections_required')
    expect(result.issues?.[0]?.path?.[0]?.key).toBe('sections')
  })

  it('requires at least one section for a read-only access', () => {
    expect(parse({ username: 'a.miller', access: 'read_only', sections: ['users'] }).success).toBe(
      true,
    )
    const result = parse({ username: 'a.miller', access: 'read_only', sections: [] })
    expect(result.success).toBe(false)
    expect(result.issues?.[0]?.message).toBe('admin_control.sections_required')
  })
})

describe('getAdminCandidates', () => {
  it('excludes the own account and tells why the others cannot be added', () => {
    const candidates = getAdminCandidates(
      [
        account('d.jones', { domainAdmin: true, adminAccess: 'superadmin' }),
        account('Helpdesk'),
        account('c.davis', { adminAccess: 'sections' }),
        account('Admin'),
        account('support-x'),
        account('e.brown', { adminAccess: 'superadmin' }),
        account('g.white', { adminAccess: 'full_access' }),
        account('f.green', { adminAccess: 'other_instance' }),
        account('a.miller'),
      ],
      [admin('C.Davis')],
      'helpdesk',
    )

    expect(candidates.map((candidate) => [candidate.username, candidate.unavailable])).toEqual([
      ['a.miller', null],
      ['Admin', 'reserved'],
      ['c.davis', 'already_admin'],
      ['d.jones', 'superadmin'],
      ['e.brown', 'superadmin'],
      ['f.green', null],
      ['g.white', null],
      ['support-x', 'reserved'],
    ])
    expect(candidates[0].displayName).toBe('A.MILLER')
  })

  it('recognizes the reserved usernames', () => {
    expect(isReservedUsername('admin')).toBe(true)
    expect(isReservedUsername('SUPPORT-team')).toBe(true)
    expect(isReservedUsername('administrator')).toBe(false)
    expect(isReservedUsername('my-support-x')).toBe(false)
  })
})

describe('getAdminErrorCode', () => {
  const apiError = (status: number, body: unknown) =>
    new ApiError({ status, method: 'PUT', url: '/freepbx/rest/v2/admins/a.miller', body })

  it('reads the known codes of the errors', () => {
    expect(getAdminErrorCode(apiError(403, failure(403, 'own_account')))).toBe('own_account')
    expect(getAdminErrorCode(apiError(404, failure(404, 'user_not_found')))).toBe('user_not_found')
    expect(getAdminErrorCode(apiError(409, failure(409, 'domain_not_manageable')))).toBe(
      'domain_not_manageable',
    )
    expect(getAdminErrorCode(apiError(403, failure(403, 'something_new')))).toBeNull()
    expect(getAdminErrorCode(apiError(503, failure(503, 'domain_unavailable')))).toBe(
      'domain_unavailable',
    )
    expect(getAdminErrorCode(apiError(502, 'Bad gateway'))).toBeNull()
    expect(getAdminErrorCode(new Error('network'))).toBeNull()
  })
})

describe('NewAdminAccountSchema', () => {
  const VALID = {
    username: ' Z.Hart ',
    name: ' Zoe ',
    surname: 'Hart',
    email: '',
    password: 'Invented-Secret-42!',
    confirmPassword: 'Invented-Secret-42!',
  }
  const issues = (input: Partial<typeof VALID>) => {
    const result = v.safeParse(NewAdminAccountSchema, { ...VALID, ...input })
    return result.success
      ? {}
      : Object.fromEntries(
          [...result.issues]
            .reverse()
            .map((issue) => [String(issue.path?.[0]?.key), issue.message]),
        )
  }

  it('accepts an account with the rules of the Users page', () => {
    const result = v.safeParse(NewAdminAccountSchema, VALID)
    expect(result.success).toBe(true)
    expect(result.output).toMatchObject({ username: 'z.hart', name: 'Zoe', email: '' })
  })

  it('reports each invalid field with the texts of the Users page', () => {
    expect(
      issues({ username: '', name: '', surname: '', password: '', confirmPassword: '' }),
    ).toEqual({
      username: 'users.username_required',
      name: 'users.name_required',
      surname: 'users.surname_required',
      password: 'users.password_required',
      confirmPassword: 'users.confirm_password_required',
    })
    expect(issues({ username: '1zoe' })).toEqual({ username: 'users.username_invalid' })
    expect(issues({ username: 'z'.repeat(33) })).toEqual({ username: 'users.username_too_long' })
    expect(issues({ password: 'short', confirmPassword: 'short' })).toEqual({
      password: 'users.password_invalid',
    })
    expect(issues({ confirmPassword: 'Other-Secret-42!' })).toEqual({
      confirmPassword: 'users.passwords_do_not_match',
    })
    expect(issues({ name: 'Z'.repeat(30), surname: 'H'.repeat(20) })).toEqual({
      name: 'users.full_name_too_long',
    })
    expect(issues({ surname: 'Ha\trt' })).toEqual({ surname: 'users.name_control_characters' })
    expect(issues({ email: 'zoe@' })).toEqual({ email: 'users.email_invalid' })
  })
})

describe('new administrator', () => {
  it('builds the request without an extension and with the optional email', () => {
    const account = {
      username: 'z.hart',
      name: 'Zoe',
      surname: 'Hart',
      email: '',
      password: 'Invented-Secret-42!',
      confirmPassword: 'Invented-Secret-42!',
    }
    expect(buildNewAdmin(account, ['users'])).toEqual({
      username: 'z.hart',
      display_name: 'Zoe Hart',
      password: 'Invented-Secret-42!',
      permissions: ['users'],
    })
    expect(buildNewAdmin({ ...account, email: 'zoe@example.org' }, ['full_access'])).toEqual({
      username: 'z.hart',
      display_name: 'Zoe Hart',
      password: 'Invented-Secret-42!',
      mail: 'zoe@example.org',
      permissions: ['full_access'],
    })
    expect(buildNewAdmin(account, ['users'], true)).toEqual({
      username: 'z.hart',
      display_name: 'Zoe Hart',
      password: 'Invented-Secret-42!',
      permissions: ['users'],
      read_only: true,
    })
  })

  it('posts the new administrator', async () => {
    const body = {
      username: 'z.hart',
      display_name: 'Zoe Hart',
      password: 'Invented-Secret-42!',
      permissions: ['users' as const],
    }
    vi.mocked(apiV2.POST).mockResolvedValue({ data: undefined } as never)
    await createAdmin(body)
    expect(apiV2.POST).toHaveBeenCalledWith('/admins', { body })
  })

  it('posts the conversion of a local administrator', async () => {
    const conversion = { username: 'qa_users', permissions: ['users' as const] }
    vi.mocked(apiV2.POST).mockResolvedValue({ data: undefined } as never)
    await convertLocalAdmin('qa_users', conversion)
    expect(apiV2.POST).toHaveBeenCalledWith('/admins/{username}/convert', {
      params: { path: { username: 'qa_users' } },
      body: conversion,
    })
  })

  it('finds the usernames that cannot be created', () => {
    const accounts = [account('C.Davis')]
    const admins = [admin('a.miller')]
    const locals = [{ username: 'Operator', permissions: ['dashboard' as const], readOnly: false }]

    expect(getNewAdminConflict('c.davis', accounts, admins)).toBe('users.username_already_exists')
    expect(getNewAdminConflict('operator', accounts, admins, locals)).toBe(
      'admin_control.username_local_admin',
    )
    expect(getNewAdminConflict('operator', accounts, admins, locals, 'operator')).toBeNull()
    expect(getNewAdminConflict('a.miller', accounts, admins)).toBe('users.username_already_exists')
    for (const username of ['admin', 'support-team', 'administrator', 'guest']) {
      expect(getNewAdminConflict(username, accounts, admins)).toBe(
        'admin_control.username_reserved',
      )
    }
    expect(getNewAdminConflict('z.hart', accounts, admins)).toBeNull()
  })

  it('moves the refusals about one field to that field', () => {
    const refusal = (code: string) =>
      code === 'invalid_mail'
        ? new ApiError({ status: 400, method: 'POST', url: '/admins', body: invalid('mail', code) })
        : new ApiError({ status: 409, method: 'POST', url: '/admins', body: failure(409, code) })

    expect(getNewAdminFieldIssue(refusal('username_taken'))).toEqual({
      field: 'username',
      message: 'users.username_already_exists',
    })
    expect(getNewAdminFieldIssue(refusal('local_account'))).toEqual({
      field: 'username',
      message: 'admin_control.username_local_admin',
    })
    expect(getNewAdminFieldIssue(refusal('protected_account'))).toEqual({
      field: 'username',
      message: 'admin_control.username_reserved',
    })
    expect(getNewAdminFieldIssue(refusal('invalid_mail'))).toEqual({
      field: 'email',
      message: 'users.email_invalid',
    })
    expect(getNewAdminFieldIssue(refusal('account_created'))).toBeNull()
    expect(getNewAdminFieldIssue(new Error('network'))).toBeNull()
  })

  it('reads the codes of the creation', () => {
    for (const code of ['username_taken', 'account_created']) {
      expect(
        getAdminErrorCode(
          new ApiError({ status: 409, method: 'POST', url: '/admins', body: failure(409, code) }),
        ),
      ).toBe(code)
    }
    expect(
      getAdminErrorCode(
        new ApiError({
          status: 400,
          method: 'POST',
          url: '/admins',
          body: invalid('mail', 'invalid_mail'),
        }),
      ),
    ).toBe('invalid_mail')
    expect(
      getAdminErrorCode(
        new ApiError({
          status: 400,
          method: 'POST',
          url: '/admins',
          body: invalid('password', 'password_rejected'),
        }),
      ),
    ).toBe('password_rejected')
    expect(
      getAdminErrorCode(
        new ApiError({
          status: 400,
          method: 'POST',
          url: '/admins',
          body: invalid('username', 'invalid_format'),
        }),
      ),
    ).toBe('invalid_request')
  })
})

describe('applyAdminAccess', () => {
  const control = parseAdminControl({
    prefix: 'nethvoice3',
    groups: { ...GROUPS, read_only: 'nethvoice3-readonly' },
    manageable: true,
    admins: [
      rawAdmin({
        username: 'qa_manual_user',
        permissions: ['full_access'],
        read_only: true,
        groups: ['nethvoice3-admins', 'nethvoice3-readonly', 'sales'],
      }),
      rawAdmin({ username: 'b.smith', permissions: ['users'], groups: ['nethvoice3-users'] }),
    ],
    domain_groups: [
      { permission: 'superadmin', group: 'domain admins', exists: true, members: ['admin'] },
      {
        permission: 'full_access',
        group: 'nethvoice3-admins',
        exists: true,
        members: ['qa_manual_user'],
      },
      { permission: 'users', group: 'nethvoice3-users', exists: true, members: ['b.smith'] },
      { permission: 'routes', group: 'nethvoice3-routes', exists: false, members: [] },
      { permission: 'trunks', group: 'nethvoice3-trunks', exists: null, members: null },
      {
        permission: 'read_only',
        group: 'nethvoice3-readonly',
        exists: true,
        members: ['QA_Manual_User'],
      },
    ],
  })

  it('shows the new access of an administrator and of the domain groups', () => {
    const updated = applyAdminAccess(control, 'qa_manual_user', ['routes', 'users'], false)
    const changed = updated.admins.find((item) => item.username === 'qa_manual_user')

    expect(changed?.permissions).toEqual(['users', 'routes'])
    expect(changed?.readOnly).toBe(false)
    expect(changed?.groups).toEqual(['sales', 'nethvoice3-users', 'nethvoice3-routes'])
    expect(updated.admins.find((item) => item.username === 'b.smith')).toEqual(
      control.admins.find((item) => item.username === 'b.smith'),
    )
    expect(
      updated.domainGroups.map((group) => [group.permission, group.exists, group.members]),
    ).toEqual([
      ['superadmin', true, ['admin']],
      ['full_access', true, []],
      ['users', true, ['b.smith', 'qa_manual_user']],
      ['routes', true, ['qa_manual_user']],
      ['trunks', null, null],
      ['read_only', true, []],
    ])
  })

  it('keeps the data when the administrator is not listed', () => {
    expect(applyAdminAccess(control, 'nobody', ['users'], false)).toBe(control)
  })
})
