//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { configureApiClient } from '@/lib/api/client'
import { apiV2 } from '@/lib/api/v2'
import { checkStoredAccount, postSignIn, SignInError, type SignInResult } from '@/lib/auth'
import { ME_KEY } from '@/lib/permissions/permissions'
import { useLoginStore } from './login'

vi.mock('@/lib/api/client', () => ({
  configureApiClient: vi.fn(),
}))

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn(), use: vi.fn() },
}))

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  postSignIn: vi.fn(),
  checkStoredAccount: vi.fn(),
}))

const createStore = () => {
  const pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada)
  setActivePinia(pinia)
  return useLoginStore()
}

const signIn = (overrides: Partial<SignInResult> = {}): SignInResult => ({
  user: 'admin',
  secretkey: 'a'.repeat(40),
  permissions: ['superadmin'],
  twoFactorSetupRequired: false,
  freepbxAccess: true,
  ...overrides,
})

const sessionCalls = () =>
  (vi.mocked(apiV2.POST).mock.calls as unknown[][]).filter(([path]) => path === '/freepbx-sessions')

const logoutCalls = () =>
  (vi.mocked(apiV2.DELETE).mock.calls as unknown[][]).filter(
    ([path]) => path === '/sessions/current',
  )

const resetServer = () => {
  vi.mocked(apiV2.POST)
    .mockReset()
    .mockResolvedValue({ data: {}, response: new Response() } as never)
  vi.mocked(apiV2.DELETE)
    .mockReset()
    .mockResolvedValue({ data: {}, response: new Response() } as never)
}

const clientHooks = () => vi.mocked(configureApiClient).mock.calls.at(-1)?.[0]

describe('useLoginStore login', () => {
  beforeEach(() => {
    localStorage.clear()
    resetServer()
    vi.mocked(postSignIn).mockReset()
  })

  it('should store the key returned by the sign in, as the previous interface reads it', async () => {
    vi.mocked(postSignIn).mockResolvedValue(signIn())
    const store = createStore()

    await store.login('admin', 'Password,1', false)

    expect(postSignIn).toHaveBeenCalledWith('admin', 'Password,1', '')
    expect(store.credentials).toEqual({ user: 'admin', hash: 'a'.repeat(40) })
    expect(JSON.parse(localStorage.getItem('secretkey') ?? 'null')).toEqual({
      user: 'admin',
      hash: 'a'.repeat(40),
    })
  })

  it('should keep the username as the account provider stores it', async () => {
    vi.mocked(postSignIn).mockResolvedValue(signIn({ user: 'a.miller', permissions: ['users'] }))
    const store = createStore()

    await store.login('A.Miller', 'Password,1', true)

    expect(store.username).toBe('a.miller')
    expect(store.rememberedUsername()).toBe('a.miller')
  })

  it('should open the FreePBX session for a superadmin', async () => {
    vi.mocked(postSignIn).mockResolvedValue(signIn())
    const store = createStore()

    await store.login('admin', 'Password,1', false)

    expect(sessionCalls()).toHaveLength(1)
  })

  it('should open the FreePBX session for a full access administrator that is not read-only', async () => {
    vi.mocked(postSignIn).mockResolvedValue(
      signIn({ user: 'operator', permissions: ['dashboard', 'users'], freepbxAccess: true }),
    )
    const store = createStore()

    await store.login('operator', 'Password,1', false)

    expect(sessionCalls()).toHaveLength(1)
  })

  it('should not open the FreePBX session before two-factor authentication is set up', async () => {
    vi.mocked(postSignIn).mockResolvedValue(signIn({ twoFactorSetupRequired: true }))
    const store = createStore()

    await store.login('admin', 'Password,1', false)

    expect(store.isAuthenticated).toBe(true)
    expect(sessionCalls()).toHaveLength(0)
  })

  it('should not open the FreePBX session for a section administrator', async () => {
    vi.mocked(postSignIn).mockResolvedValue(
      signIn({ user: 'operator', permissions: ['dashboard', 'users'], freepbxAccess: false }),
    )
    const store = createStore()

    await store.login('operator', 'Password,1', false)

    expect(store.isAuthenticated).toBe(true)
    expect(sessionCalls()).toHaveLength(0)
  })

  it('should store nothing when the sign in fails', async () => {
    vi.mocked(postSignIn).mockRejectedValue(new SignInError('invalid_credentials'))
    const store = createStore()

    await expect(store.login('admin', 'wrong', true)).rejects.toMatchObject({
      failure: 'invalid_credentials',
    })

    expect(store.isAuthenticated).toBe(false)
    expect(localStorage.getItem('secretkey')).toBeNull()
    expect(store.rememberedUsername()).toBe('')
    expect(sessionCalls()).toHaveLength(0)
  })

  it('should open the FreePBX session once per page load, again after a failure or a sign-out', async () => {
    vi.mocked(postSignIn).mockResolvedValue(signIn())
    const store = createStore()

    await store.ensureFreepbxSession()
    await store.ensureFreepbxSession()
    expect(sessionCalls()).toHaveLength(1)

    await store.login('admin', 'Password,1', false)
    await store.ensureFreepbxSession()
    expect(sessionCalls()).toHaveLength(2)

    await store.logout()
    vi.mocked(apiV2.POST).mockRejectedValueOnce(new Error('refused'))
    await store.ensureFreepbxSession()
    await store.ensureFreepbxSession()
    expect(sessionCalls()).toHaveLength(4)
  })
})

describe('useLoginStore storage', () => {
  beforeEach(() => {
    localStorage.clear()
    resetServer()
    vi.mocked(postSignIn).mockReset().mockResolvedValue(signIn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should refuse the sign in with a clear failure when the browser blocks the storage', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    const store = createStore()

    await expect(store.login('admin', 'Password,1', true)).rejects.toMatchObject({
      failure: 'storage_unavailable',
    })

    expect(store.isAuthenticated).toBe(false)
    expect(store.credentials).toBeNull()
    expect(localStorage.getItem('secretkey')).toBeNull()
    expect(sessionCalls()).toHaveLength(0)
  })

  it('should not store half of the credentials when the storage fills up', async () => {
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === 'lastUser') {
        throw new DOMException('full', 'QuotaExceededError')
      }
      setItem.call(this, key, value)
    })
    const store = createStore()

    await expect(store.login('admin', 'Password,1', false)).rejects.toBeInstanceOf(SignInError)

    expect(store.isAuthenticated).toBe(false)
    expect(localStorage.getItem('secretkey')).toBeNull()
  })

  it('should show the sign in page when the remembered username cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    const store = createStore()

    expect(store.rememberedUsername()).toBe('')
    expect(store.isAuthenticated).toBe(false)
  })
})

describe('useLoginStore session', () => {
  beforeEach(() => {
    localStorage.clear()
    resetServer()
    vi.mocked(postSignIn).mockReset().mockResolvedValue(signIn())
  })

  it('should end the FreePBX session with the expired credentials when the session expires', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)
    vi.mocked(apiV2.DELETE).mockClear().mockRejectedValue(new Error('forbidden'))

    store.handleAuthenticationFailure()
    await Promise.resolve()

    expect(store.isAuthenticated).toBe(false)
    expect(store.sessionExpired).toBe(true)
    expect(localStorage.getItem('secretkey')).toBeNull()
    expect(logoutCalls()).toEqual([
      ['/sessions/current', { headers: { User: 'admin', Secretkey: 'a'.repeat(40) } }],
    ])
  })

  it('should cancel the running queries and drop the credentials before ending the session', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)
    const queryCache = useQueryCache()
    const cancel = vi.spyOn(queryCache, 'cancelQueries')
    const invalidate = vi.spyOn(queryCache, 'invalidateQueries')
    const signedInAtLogout: boolean[] = []
    vi.mocked(apiV2.DELETE)
      .mockClear()
      .mockImplementation(async () => {
        signedInAtLogout.push(store.isAuthenticated)
        return { data: {}, response: new Response() } as never
      })

    await store.logout()

    expect(cancel).toHaveBeenCalledOnce()
    expect(invalidate).toHaveBeenCalledWith(undefined, false)
    expect(signedInAtLogout).toEqual([false])
    expect(logoutCalls()).toEqual([
      ['/sessions/current', { headers: { User: 'admin', Secretkey: 'a'.repeat(40) } }],
    ])
  })

  it('should end the FreePBX session once, even when more calls fail together', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)
    vi.mocked(apiV2.DELETE).mockClear()

    store.handleAuthenticationFailure()
    store.handleAuthenticationFailure()

    expect(logoutCalls()).toHaveLength(1)
  })

  it('should ask the permissions again when a section call is refused', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)
    const invalidate = vi.spyOn(useQueryCache(), 'invalidateQueries').mockResolvedValue([])

    clientHooks()?.onPermissionDenied?.()

    expect(invalidate).toHaveBeenCalledWith({ key: [ME_KEY] })
  })

  it('should ask for the two-factor setup when a call needs it', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)
    const invalidate = vi.spyOn(useQueryCache(), 'invalidateQueries').mockResolvedValue([])

    clientHooks()?.onTwoFactorSetupRequired?.()

    expect(store.twoFactorSetupRequests).toBe(1)
    expect(invalidate).toHaveBeenCalledWith({ key: [ME_KEY] })
  })

  it('should ask to sign in again after a sign out that needs it', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)

    await store.logout(true)

    expect(store.isAuthenticated).toBe(false)
    expect(store.signInAgain).toBe(true)
    expect(logoutCalls()).toHaveLength(1)

    await store.login('admin', 'Password,1', false)
    expect(store.signInAgain).toBe(false)
  })

  it('should send the new key of the session after the two-factor enrollment', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)

    store.replaceSecretKey('b'.repeat(40))

    expect(clientHooks()?.getCredentials()).toEqual({ user: 'admin', hash: 'b'.repeat(40) })
    expect(JSON.parse(localStorage.getItem('secretkey') ?? 'null')).toEqual({
      user: 'admin',
      hash: 'b'.repeat(40),
    })
  })

  it('should adopt the key rotated by another tab instead of signing out', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)
    vi.mocked(apiV2.DELETE).mockClear()
    localStorage.setItem('secretkey', JSON.stringify({ user: 'admin', hash: 'c'.repeat(40) }))

    store.handleAuthenticationFailure()

    expect(store.isAuthenticated).toBe(true)
    expect(store.sessionExpired).toBe(false)
    expect(clientHooks()?.getCredentials()).toEqual({ user: 'admin', hash: 'c'.repeat(40) })
    expect(logoutCalls()).toHaveLength(0)
  })

  it('should not ask the permissions after the sign out', () => {
    createStore()
    const invalidate = vi.spyOn(useQueryCache(), 'invalidateQueries').mockResolvedValue([])

    clientHooks()?.onPermissionDenied?.()

    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('useLoginStore account of the previous interface', () => {
  const localAdmin = { user: 'admin', hash: 'b'.repeat(40) }

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('secretkey', JSON.stringify(localAdmin))
    resetServer()
    vi.mocked(postSignIn)
      .mockReset()
      .mockResolvedValue(signIn({ user: 'a.miller' }))
    vi.mocked(checkStoredAccount).mockReset()
  })

  it('should keep the session of the previous interface and name its account', async () => {
    vi.mocked(checkStoredAccount).mockResolvedValue('previous_interface')
    const store = createStore()

    clientHooks()?.onUnsupportedAccount?.()

    expect(store.isAuthenticated).toBe(false)
    await vi.waitFor(() => expect(store.previousInterfaceUser).toBe('admin'))
    expect(checkStoredAccount).toHaveBeenCalledWith(localAdmin)
    expect(store.sessionExpired).toBe(false)
    expect(JSON.parse(localStorage.getItem('secretkey') ?? 'null')).toEqual(localAdmin)
    expect(logoutCalls()).toEqual([])
  })

  it('should replace the session of the previous interface when another account signs in', async () => {
    vi.mocked(checkStoredAccount).mockResolvedValue('previous_interface')
    const store = createStore()
    clientHooks()?.onUnsupportedAccount?.()
    await vi.waitFor(() => expect(store.previousInterfaceUser).toBe('admin'))

    await store.login('a.miller', 'Password,1', false)

    expect(store.previousInterfaceUser).toBe('')
    expect(JSON.parse(localStorage.getItem('secretkey') ?? 'null')).toEqual({
      user: 'a.miller',
      hash: 'a'.repeat(40),
    })
  })

  it('should sign out credentials that no interface accepts', async () => {
    vi.mocked(checkStoredAccount).mockResolvedValue('rejected')
    const store = createStore()

    clientHooks()?.onUnsupportedAccount?.()

    await vi.waitFor(() => expect(store.sessionExpired).toBe(true))
    expect(store.previousInterfaceUser).toBe('')
    expect(localStorage.getItem('secretkey')).toBeNull()
    expect(logoutCalls()).toEqual([
      ['/sessions/current', { headers: { User: 'admin', Secretkey: 'b'.repeat(40) } }],
    ])
  })

  it('should explain that the access was removed', async () => {
    vi.mocked(checkStoredAccount).mockResolvedValue('removed')
    const store = createStore()

    clientHooks()?.onUnsupportedAccount?.()

    await vi.waitFor(() => expect(store.accessRemoved).toBe(true))
    expect(store.sessionExpired).toBe(false)
    expect(localStorage.getItem('secretkey')).toBeNull()
    expect(logoutCalls()).toHaveLength(1)

    await store.login('a.miller', 'Password,1', false)
    expect(store.accessRemoved).toBe(false)
  })

  it('should tell an expired session from one that ended for another reason', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)

    clientHooks()?.onAuthenticationFailure(false, true)
    expect(store.sessionExpired).toBe(true)
    expect(store.sessionEndReason).toBe('expired')

    await store.login('admin', 'Password,1', false)
    clientHooks()?.onAuthenticationFailure(false, false)
    expect(store.sessionExpired).toBe(true)
    expect(store.sessionEndReason).toBe('ended')
  })

  it('should hide the pages from the first refusal for a pending enrollment until the sign-out', async () => {
    const store = createStore()
    await store.login('admin', 'Password,1', false)

    clientHooks()?.onTwoFactorSetupRequired?.()
    expect(store.leavingForTwoFactorSetup).toBe(true)
    expect(store.twoFactorSetupRequests).toBe(1)

    await store.logout()
    expect(store.leavingForTwoFactorSetup).toBe(false)
  })

  it('should explain a removed access reported by the previous API', async () => {
    const store = createStore()

    clientHooks()?.onAuthenticationFailure(true, false)

    expect(store.accessRemoved).toBe(true)
    expect(store.sessionExpired).toBe(false)
    expect(store.isAuthenticated).toBe(false)
  })

  it('should leave the stored session alone when the check cannot answer', async () => {
    vi.mocked(checkStoredAccount).mockResolvedValue('unknown')
    const store = createStore()

    clientHooks()?.onUnsupportedAccount?.()
    await vi.waitFor(() => expect(checkStoredAccount).toHaveBeenCalled())
    await Promise.resolve()

    expect(store.isAuthenticated).toBe(false)
    expect(store.sessionExpired).toBe(false)
    expect(store.previousInterfaceUser).toBe('')
    expect(JSON.parse(localStorage.getItem('secretkey') ?? 'null')).toEqual(localAdmin)
    expect(logoutCalls()).toEqual([])
  })

  it('should not touch a session signed in while the check was running', async () => {
    let answer: (result: 'rejected') => void = () => undefined
    vi.mocked(checkStoredAccount).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const store = createStore()

    clientHooks()?.onUnsupportedAccount?.()
    await store.login('a.miller', 'Password,1', false)
    answer('rejected')
    await Promise.resolve()
    await Promise.resolve()

    expect(store.isAuthenticated).toBe(true)
    expect(store.sessionExpired).toBe(false)
    expect(JSON.parse(localStorage.getItem('secretkey') ?? 'null')).toEqual({
      user: 'a.miller',
      hash: 'a'.repeat(40),
    })
    expect(logoutCalls()).toEqual([])
  })
})
