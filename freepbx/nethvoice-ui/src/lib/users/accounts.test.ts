//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import * as v from 'valibot'
import { ApiError } from '@/lib/api/errors'
import {
  ChangePasswordSchema,
  EmailSchema,
  getAccountChanges,
  getAccountErrorCode,
  getAccountRestriction,
  isAccountMissing,
  isPbxAdministrator,
  parseDeleteResult,
  parseSyncResult,
  parseUserAccounts,
  parseUsersDomain,
  splitDisplayName,
} from './accounts'
import { PASSWORD_RULES } from './createUser'

const apiError = (status: number, body: unknown) =>
  new ApiError({ status, method: 'PUT', url: '/users/a/account/password', body })

describe('parseUsersDomain', () => {
  it('reads a manageable and an external domain', () => {
    expect(parseUsersDomain({ manageable: true, reason: null })).toEqual({
      manageable: true,
      reason: null,
    })
    expect(parseUsersDomain({ manageable: false, reason: 'external' })).toEqual({
      manageable: false,
      reason: 'external',
    })
    expect(parseUsersDomain({ manageable: true, reason: 'external' }).reason).toBeNull()
  })

  it('rejects an unexpected answer', () => {
    expect(() => parseUsersDomain([{ username: 'a.miller' }])).toThrow()
    expect(() => parseUsersDomain({ manageable: 'yes' })).toThrow()
  })
})

describe('parseUserAccounts', () => {
  it('keeps an unknown lock state and domain administrator flag as null', () => {
    expect(
      parseUserAccounts([
        {
          username: 'a.miller',
          display_name: 'Anna Miller',
          mail: 'anna@example.org',
          locked: true,
          domain_admin: false,
        },
        { username: 'c.davis' },
      ]),
    ).toEqual([
      {
        username: 'a.miller',
        displayName: 'Anna Miller',
        mail: 'anna@example.org',
        locked: true,
        domainAdmin: false,
        adminAccess: null,
        readOnly: false,
      },
      {
        username: 'c.davis',
        displayName: '',
        mail: '',
        locked: null,
        domainAdmin: null,
        adminAccess: null,
        readOnly: false,
      },
    ])
  })

  it('reads the read-only access of an administrator', () => {
    expect(
      parseUserAccounts([
        { username: 'a.miller', admin_access: 'full_access', read_only: true },
        { username: 'b.smith', admin_access: 'sections', read_only: false },
        { username: 'c.davis' },
      ]).map((account) => account.readOnly),
    ).toEqual([true, false, false])
  })

  it('reads the administrator access and ignores an unknown one', () => {
    const accesses = parseUserAccounts([
      { username: 'a.miller', admin_access: 'superadmin' },
      { username: 'b.smith', admin_access: 'sections' },
      { username: 'c.davis', admin_access: 'other_instance' },
      { username: 'd.jones', admin_access: null },
      { username: 'e.brown', admin_access: 'something_new' },
      { username: 'f.green', admin_access: 'full_access' },
    ]).map((account) => account.adminAccess)

    expect(accesses).toEqual(['superadmin', 'sections', null, null, null, 'full_access'])
  })

  it('rejects accounts without username', () => {
    expect(() => parseUserAccounts([{ display_name: 'Nobody' }])).toThrow()
  })
})

describe('getAccountErrorCode', () => {
  it('reads the known codes of client errors only', () => {
    expect(getAccountErrorCode(apiError(422, { code: 'password_history' }))).toBe(
      'password_history',
    )
    expect(getAccountErrorCode(apiError(403, { code: 'domain_admin' }))).toBe('domain_admin')
    expect(getAccountErrorCode(apiError(422, { code: 'invalid_display_name' }))).toBe(
      'invalid_display_name',
    )
    expect(getAccountErrorCode(apiError(403, { code: 'superadmin_account' }))).toBe(
      'superadmin_account',
    )
    expect(getAccountErrorCode(apiError(403, { code: 'nethvoice_admin' }))).toBe('nethvoice_admin')
    expect(getAccountErrorCode(apiError(422, { code: 'something_new' }))).toBeNull()
    expect(
      getAccountErrorCode(
        apiError(400, { code: 400, message: 'Invalid request', data: { type: 'bad_request' } }),
      ),
    ).toBe('invalid_request')
    expect(getAccountErrorCode(apiError(502, { code: 'provider_error' }))).toBeNull()
    expect(
      getAccountErrorCode(
        apiError(403, { code: 403, message: 'x', data: { type: 'not_instance_user' } }),
      ),
    ).toBe('not_instance_user')
    expect(
      getAccountErrorCode(
        apiError(503, { code: 503, message: 'x', data: { type: 'store_unavailable' } }),
      ),
    ).toBe('store_unavailable')
    expect(
      getAccountErrorCode(
        apiError(503, { code: 503, message: 'x', data: { type: 'domain_unavailable' } }),
      ),
    ).toBeNull()
    expect(getAccountErrorCode(apiError(403, 'Forbidden'))).toBeNull()
    expect(getAccountErrorCode(new Error('network'))).toBeNull()
  })
})

describe('parseSyncResult', () => {
  it('tells a synchronization that ran from one that was not needed', () => {
    expect(parseSyncResult({ synchronized: true })).toBe(true)
    expect(parseSyncResult({ synchronized: false })).toBe(false)
    expect(parseSyncResult({ synchronized: null })).toBeNull()
  })

  it('treats an unexpected answer as a failed synchronization', () => {
    expect(parseSyncResult({})).toBe(false)
    expect(parseSyncResult({ synchronized: 'yes' })).toBe(false)
    expect(parseSyncResult(undefined)).toBe(false)
  })
})

describe('parseDeleteResult', () => {
  it('reads the synchronization and the deletion of the data', () => {
    expect(parseDeleteResult({ synchronized: true, cleaned: true })).toEqual({
      synchronized: true,
      cleaned: true,
    })
    expect(parseDeleteResult({ synchronized: false, cleaned: false })).toEqual({
      synchronized: false,
      cleaned: false,
    })
  })

  it('treats an unexpected answer as data left behind', () => {
    expect(parseDeleteResult({ synchronized: true })).toEqual({
      synchronized: false,
      cleaned: false,
    })
    expect(parseDeleteResult(undefined)).toEqual({ synchronized: false, cleaned: false })
  })
})

describe('isAccountMissing', () => {
  it('recognizes an account removed from the account provider', () => {
    expect(isAccountMissing(apiError(404, { code: 'user_not_found' }))).toBe(true)
    expect(getAccountErrorCode(apiError(404, { code: 'user_not_found' }))).toBe('user_not_found')
    expect(isAccountMissing(apiError(404, 'Not Found'))).toBe(false)
    expect(isAccountMissing(apiError(502, { code: 'user_not_found' }))).toBe(false)
  })
})

describe('getAccountRestriction', () => {
  const account = {
    username: 'd.jones',
    displayName: 'Daniel Jones',
    mail: '',
    locked: false,
    domainAdmin: true,
    adminAccess: 'superadmin' as const,
    readOnly: false,
  }

  it('protects the own account from everyone', () => {
    expect(
      getAccountRestriction({
        username: 'Helpdesk',
        signedInUsername: 'helpdesk',
        isSuperadmin: true,
      }),
    ).toBe('own_account')
  })

  it('protects every account while the accounts are not loaded', () => {
    const base = { signedInUsername: 'helpdesk', isSuperadmin: true, accountsLoaded: false }

    expect(getAccountRestriction({ ...base, username: 'c.davis' })).toBe('accounts_unavailable')
    expect(getAccountRestriction({ ...base, username: 'd.jones', account })).toBe(
      'accounts_unavailable',
    )
    expect(getAccountRestriction({ ...base, username: 'helpdesk' })).toBe('own_account')
    expect(getAccountRestriction({ ...base, username: 'c.davis', accountsLoaded: true })).toBeNull()
  })

  it('protects domain administrators from every administrator', () => {
    const base = { username: 'd.jones', signedInUsername: 'helpdesk', account }

    expect(getAccountRestriction({ ...base, isSuperadmin: false })).toBe('domain_admin')
    expect(getAccountRestriction({ ...base, isSuperadmin: true })).toBe('domain_admin')
    expect(
      getAccountRestriction({
        ...base,
        isSuperadmin: false,
        account: { ...account, domainAdmin: null, adminAccess: null },
      }),
    ).toBeNull()
  })

  it('protects the NethVoice administrator from everyone', () => {
    for (const isSuperadmin of [true, false]) {
      expect(
        getAccountRestriction({
          username: 'd.jones',
          signedInUsername: 'helpdesk',
          isSuperadmin,
          account: { ...account, domainAdmin: false, adminAccess: 'superadmin' },
        }),
      ).toBe('superadmin_account')
    }
  })

  it('protects full access administrators from everyone but the superadmin', () => {
    const base = {
      username: 'd.jones',
      signedInUsername: 'helpdesk',
      account: { ...account, domainAdmin: false, adminAccess: 'full_access' as const },
    }

    expect(getAccountRestriction({ ...base, isSuperadmin: false })).toBe('nethvoice_admin')
    expect(getAccountRestriction({ ...base, isSuperadmin: true })).toBeNull()
  })

  it('protects section administrators from limited administrators only', () => {
    const base = {
      username: 'd.jones',
      signedInUsername: 'helpdesk',
      account: { ...account, domainAdmin: false, adminAccess: 'sections' as const },
    }

    expect(getAccountRestriction({ ...base, isSuperadmin: false })).toBe('nethvoice_admin')
    expect(getAccountRestriction({ ...base, isSuperadmin: true })).toBeNull()
    expect(
      getAccountRestriction({
        ...base,
        isSuperadmin: false,
        account: { ...base.account, adminAccess: null },
      }),
    ).toBeNull()
  })
})

describe('getAccountRestriction for users without an extension', () => {
  it('leaves them to every administrator of the users', () => {
    expect(
      getAccountRestriction({
        username: 'c.davis',
        signedInUsername: 'helpdesk',
        isSuperadmin: false,
      }),
    ).toBeNull()
  })
})

describe('splitDisplayName', () => {
  it('takes the last word as surname', () => {
    expect(splitDisplayName('Anna Maria  Rossi ')).toEqual({ name: 'Anna Maria', surname: 'Rossi' })
    expect(splitDisplayName('Daniel')).toEqual({ name: 'Daniel', surname: '' })
    expect(splitDisplayName('')).toEqual({ name: '', surname: '' })
  })
})

describe('getAccountChanges', () => {
  const current = { displayName: 'Anna Miller', mail: 'anna@example.org', locked: false }

  it('sends only what changed', () => {
    expect(getAccountChanges(current, { ...current })).toEqual({})
    expect(getAccountChanges(current, { ...current, displayName: ' Anna  Miller ' })).toEqual({
      display_name: 'Anna  Miller',
    })
    expect(getAccountChanges(current, { ...current, locked: true })).toEqual({ locked: true })
    expect(getAccountChanges(current, { ...current, mail: '' })).toEqual({ mail: '' })
  })
})

describe('EmailSchema', () => {
  it('accepts an empty or a valid address', () => {
    expect(v.safeParse(EmailSchema, '').success).toBe(true)
    expect(v.safeParse(EmailSchema, ' anna@example.org ').success).toBe(true)
    expect(v.safeParse(EmailSchema, 'anna@example').success).toBe(false)
  })
})

describe('ChangePasswordSchema', () => {
  const parse = (password: string, confirmPassword = password) =>
    v.safeParse(ChangePasswordSchema, { password, confirmPassword })

  it('reuses the rules of the create user form', () => {
    expect(parse('Invented-Pass1!').success).toBe(true)

    for (const weak of ['Short1!', 'nouppercase1!', 'NOLOWERCASE1!', 'NoNumber!!', 'NoSpecial11']) {
      expect(PASSWORD_RULES.some((rule) => !rule.validate(weak))).toBe(true)
      const result = parse(weak)
      expect(result.success).toBe(false)
      expect(result.issues?.[0]?.message).toBe('users.password_invalid')
    }
  })

  it('requires the confirmation to match', () => {
    const result = parse('Invented-Pass1!', 'Invented-Pass2!')
    expect(result.success).toBe(false)
    expect(result.issues?.[0]?.message).toBe('users.passwords_do_not_match')
    expect(result.issues?.[0]?.path?.[0]?.key).toBe('confirmPassword')
  })
})

describe('isPbxAdministrator', () => {
  it('is true for every access to the administration of this PBX', () => {
    expect(isPbxAdministrator('superadmin')).toBe(true)
    expect(isPbxAdministrator('full_access')).toBe(true)
    expect(isPbxAdministrator('sections')).toBe(true)
  })

  it('is false for a plain user', () => {
    expect(isPbxAdministrator(null)).toBe(false)
    expect(isPbxAdministrator(undefined)).toBe(false)
  })
})
