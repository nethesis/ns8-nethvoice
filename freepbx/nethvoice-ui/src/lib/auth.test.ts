//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import {
  checkStoredAccount,
  parseRetryAfter,
  parseSignInResult,
  postSignIn,
  toSignInError,
} from './auth'

vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  REST_API_URL: 'https://voice.example.org/freepbx/rest',
}))

const apiError = (status: number, body: unknown = null) =>
  new ApiError({ status, method: 'POST', url: '/freepbx/rest/signin', body })

describe('parseSignInResult', () => {
  it('keeps the known permissions only', () => {
    expect(
      parseSignInResult({
        user: 'a.miller',
        secretkey: 'b'.repeat(40),
        permissions: ['users', 'unknown', 'phones'],
        read_only: [],
        administrator: false,
        two_factor_required: false,
        two_factor_setup_required: false,
        source: 'domain',
      }),
    ).toEqual({
      user: 'a.miller',
      secretkey: 'b'.repeat(40),
      permissions: ['users', 'phones'],
      twoFactorSetupRequired: false,
      freepbxAccess: false,
    })
  })

  it('tells whether the administrator may open the FreePBX GUI', () => {
    expect(
      parseSignInResult({
        user: 'a.miller',
        secretkey: 'b'.repeat(40),
        permissions: ['dashboard', 'users'],
        two_factor_setup_required: false,
        freepbx_access: true,
        source: 'domain',
      }).freepbxAccess,
    ).toBe(true)
  })

  it('tells when the session must set up two-factor authentication', () => {
    expect(
      parseSignInResult({
        user: 'admin',
        secretkey: 'b'.repeat(40),
        permissions: ['superadmin'],
        administrator: true,
        two_factor_required: true,
        two_factor_setup_required: true,
        source: 'domain',
      }).twoFactorSetupRequired,
    ).toBe(true)
  })

  it('rejects an answer without the key', () => {
    expect(() =>
      parseSignInResult({ user: 'admin', secretkey: '', permissions: [], source: 'domain' }),
    ).toThrow()
    expect(() => parseSignInResult({ result: 'shared-secret' })).toThrow()
  })
})

describe('toSignInError', () => {
  it('maps each answer of the server', () => {
    const failure = (error: unknown, retryAfter: string | null = null) =>
      toSignInError(error, retryAfter).failure

    expect(failure(apiError(401, { code: 'invalid_credentials' }))).toBe('invalid_credentials')
    expect(failure(apiError(403, { code: 'password_expired' }))).toBe('password_expired')
    expect(failure(apiError(403, { code: 'account_conflict' }))).toBe('account_conflict')
    expect(failure(apiError(403, 'Forbidden'))).toBe('generic')
    expect(failure(apiError(429, { code: 'too_many_attempts' }))).toBe('too_many_attempts')
    expect(failure(apiError(503, { code: 'domain_unavailable' }))).toBe('domain_unavailable')
    expect(failure(apiError(503, { code: 'throttle_unavailable' }))).toBe('throttle_unavailable')
    expect(failure(apiError(503, null))).toBe('domain_unavailable')
    expect(failure(apiError(400, { code: 'invalid_request' }))).toBe('generic')
    expect(failure(apiError(404, { code: 'not_enabled' }))).toBe('generic')
    expect(failure(apiError(500))).toBe('generic')
    expect(failure(new TypeError('Failed to fetch'))).toBe('generic')
  })

  it('maps the answers of two-factor authentication', () => {
    const failure = (error: unknown) => toSignInError(error, null).failure

    expect(failure(apiError(401, { code: 'otp_required' }))).toBe('otp_required')
    expect(failure(apiError(401, { code: 'invalid_otp' }))).toBe('invalid_otp')
    expect(failure(apiError(503, { code: 'two_factor_unavailable' }))).toBe(
      'two_factor_unavailable',
    )
    expect(failure(apiError(403, { code: 'otp_required' }))).toBe('generic')
  })

  it('reads the wait time of too many attempts', () => {
    expect(toSignInError(apiError(429), '120').retryAfter).toBe(120)
    expect(toSignInError(apiError(429), null).retryAfter).toBeNull()
    expect(toSignInError(apiError(401), '120').retryAfter).toBeNull()
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds or a date', () => {
    const now = Date.parse('2026-11-23T10:00:00Z')

    expect(parseRetryAfter('300', now)).toBe(300)
    expect(parseRetryAfter('Mon, 23 Nov 2026 10:01:30 GMT', now)).toBe(90)
    expect(parseRetryAfter('Mon, 23 Nov 2026 09:59:00 GMT', now)).toBe(0)
    expect(parseRetryAfter('soon', now)).toBeNull()
    expect(parseRetryAfter('', now)).toBeNull()
    expect(parseRetryAfter(null, now)).toBeNull()
  })
})

describe('postSignIn', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the credentials and returns the key', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            user: 'admin',
            secretkey: 'c'.repeat(40),
            permissions: ['superadmin'],
            source: 'domain',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(postSignIn('admin', 'Password,1')).resolves.toMatchObject({
      user: 'admin',
      secretkey: 'c'.repeat(40),
    })

    const request = (fetchMock.mock.calls[0] as unknown as [Request])[0]
    expect(new URL(request.url).pathname).toBe('/freepbx/rest/signin')
    expect(request.method).toBe('POST')
    expect(await request.json()).toEqual({ username: 'admin', password: 'Password,1' })
  })

  it('sends the verification code only when there is one', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            user: 'a.miller',
            secretkey: 'c'.repeat(40),
            permissions: ['users'],
            source: 'domain',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await postSignIn('a.miller', 'Password,1', '123456')
    await postSignIn('a.miller', 'Password,1', '')

    const bodies = await Promise.all(
      (fetchMock.mock.calls as unknown as [Request][]).map(([request]) => request.json()),
    )
    expect(bodies).toEqual([
      { username: 'a.miller', password: 'Password,1', otp: '123456' },
      { username: 'a.miller', password: 'Password,1' },
    ])
  })

  it('passes the wait time of the server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'too_many_attempts' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '240' },
          }),
      ),
    )

    await expect(postSignIn('admin', 'wrong')).rejects.toMatchObject({
      failure: 'too_many_attempts',
      retryAfter: 240,
    })
  })
})

describe('postSignIn of the admin account', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const answer = (status: number, body: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )

  it('explains that the admin account belongs to the previous interface', async () => {
    answer(401, { code: 'invalid_credentials' })

    await expect(postSignIn('admin', 'Password,1')).rejects.toMatchObject({
      failure: 'previous_interface_account',
    })
    await expect(postSignIn(' Admin ', 'Password,1')).rejects.toMatchObject({
      failure: 'previous_interface_account',
    })
    await expect(postSignIn('a.miller', 'Password,1')).rejects.toMatchObject({
      failure: 'invalid_credentials',
    })
    await expect(postSignIn('administrator', 'Password,1')).rejects.toMatchObject({
      failure: 'invalid_credentials',
    })
  })

  it('keeps the other failures of the admin account', async () => {
    answer(429, { code: 'too_many_attempts' })

    await expect(postSignIn('admin', 'Password,1')).rejects.toMatchObject({
      failure: 'too_many_attempts',
    })
  })
})

describe('checkStoredAccount', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const credentials = { user: 'admin', hash: 'd'.repeat(40) }

  it('recognizes the credentials the previous interface accepts', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response('[]', { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(checkStoredAccount(credentials)).resolves.toBe('previous_interface')

    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).pathname).toBe('/freepbx/rest/configuration/wizard')
    expect(init.headers).toEqual({ User: 'admin', Secretkey: 'd'.repeat(40) })
  })

  it('reports the credentials that no interface accepts', async () => {
    for (const [status, body] of [
      [403, { error: 'Forbidden: wrong secret key' }],
      [401, { error: 'Unauthorized: session expired', code: 'session_expired' }],
    ] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify(body), { status })),
      )

      await expect(checkStoredAccount(credentials)).resolves.toBe('rejected')
    }
  })

  it('reports the credentials of an account whose access was removed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'Forbidden: invalid user' }), {
            status: 403,
          }),
      ),
    )

    await expect(checkStoredAccount(credentials)).resolves.toBe('removed')
  })

  it('does not decide when the server cannot answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 502 })),
    )
    await expect(checkStoredAccount(credentials)).resolves.toBe('unknown')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network')
      }),
    )
    await expect(checkStoredAccount(credentials)).resolves.toBe('unknown')
  })
})
