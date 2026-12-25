//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureApiClient } from './client'
import {
  ApiError,
  getApiErrorMessage,
  getApiErrorType,
  getFieldErrors,
  isTwoFactorSetupError,
} from './errors'
import { apiV2, unwrap } from './v2'

vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  REST_API_URL: 'https://voice.example.org/freepbx/rest',
}))

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const envelope = (code: number, message: string, data: unknown) => ({ code, message, data })

describe('api v2 client', () => {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>()
  const onAuthenticationFailure = vi.fn()
  const onPermissionDenied = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    configureApiClient({
      getCredentials: () => ({ user: 'admin', hash: 'secret-key' }),
      onAuthenticationFailure,
      onPermissionDenied,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fetchMock.mockReset()
    onAuthenticationFailure.mockReset()
    onPermissionDenied.mockReset()
  })

  it('should call the v2 base path with the session headers and unwrap the envelope', async () => {
    fetchMock.mockResolvedValue(jsonResponse(envelope(200, 'groups listed', { groups: [] })))

    const groups = unwrap(await apiV2.GET('/groups'))

    const request = fetchMock.mock.calls[0][0]
    expect(new URL(request.url).pathname).toBe('/freepbx/rest/v2/groups')
    expect(request.headers.get('User')).toBe('admin')
    expect(request.headers.get('Secretkey')).toBe('secret-key')
    expect(groups).toEqual({ groups: [] })
  })

  it('should send the path parameters and the JSON body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(envelope(200, 'saved', { user_ids: [5] })))

    await apiV2.PUT('/groups/{id}/members', {
      params: { path: { id: 3 } },
      body: { user_ids: [5] },
    })

    const request = fetchMock.mock.calls[0][0]
    expect(request.method).toBe('PUT')
    expect(new URL(request.url).pathname).toBe('/freepbx/rest/v2/groups/3/members')
    expect(await request.json()).toEqual({ user_ids: [5] })
  })

  it('should refuse an answer that is not an envelope', () => {
    expect(() => unwrap({ data: [] as never })).toThrow(TypeError)
    expect(() => unwrap({})).toThrow(TypeError)
  })

  it('should throw an ApiError with the type and the field errors of a validation error', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        envelope(400, 'validation failed', {
          type: 'validation_error',
          errors: [
            { key: 'name', message: 'required' },
            { key: 'extension', message: 'in_use', value: '201' },
            { message: 'without key' },
          ],
        }),
        400,
      ),
    )

    const error = await apiV2.POST('/groups', { body: { name: '' } }).catch((caught) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(400)
    expect(getApiErrorType(error)).toBe('validation_error')
    expect(getFieldErrors(error)).toEqual({ name: 'required', extension: 'in_use' })
    expect(getApiErrorMessage(error.body)).toBe('validation failed')
    expect(onPermissionDenied).not.toHaveBeenCalled()
  })

  it('should report a missing section and an expired session like the v1 client', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(envelope(403, 'Forbidden: missing permission', { type: 'forbidden' }), 403),
    )
    await apiV2.GET('/users/mobiles').catch(() => undefined)
    expect(onPermissionDenied).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(
      jsonResponse(envelope(401, 'unauthorized', { type: 'session_expired' }), 401),
    )
    await apiV2.GET('/users/mobiles').catch(() => undefined)
    expect(onAuthenticationFailure).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(
      jsonResponse(envelope(403, 'Forbidden: invalid user', { type: 'forbidden' }), 403),
    )
    await apiV2.GET('/users/mobiles').catch(() => undefined)
    expect(onAuthenticationFailure).toHaveBeenCalledTimes(2)
  })

  it('should end the session on a 401 for missing or wrong credentials without a permission notice', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(envelope(401, 'credentials required', { type: 'unauthorized' }), 401),
    )
    await apiV2.GET('/users/mobiles').catch(() => undefined)
    fetchMock.mockResolvedValueOnce(
      jsonResponse(envelope(401, 'invalid credentials', { type: 'unauthorized' }), 401),
    )
    await apiV2.GET('/users/mobiles').catch(() => undefined)

    expect(onAuthenticationFailure).toHaveBeenCalledTimes(2)
    expect(onPermissionDenied).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the envelope of the v2 routes',
      envelope(403, 'Set up two-factor authentication to continue', {
        type: 'two_factor_setup_required',
      }),
    ],
    [
      'the answer of the authentication middleware',
      {
        code: 'two_factor_setup_required',
        message: 'Set up two-factor authentication to continue',
      },
    ],
  ])(
    'should send a session that must set up two-factor authentication to the setup (%s)',
    async (_shape, body) => {
      const onTwoFactorSetupRequired = vi.fn()
      const onUnsupportedAccount = vi.fn()
      configureApiClient({
        getCredentials: () => ({ user: 'admin', hash: 'secret-key' }),
        onAuthenticationFailure,
        onPermissionDenied,
        onUnsupportedAccount,
        onTwoFactorSetupRequired,
      })
      fetchMock.mockImplementation(async () => jsonResponse(body, 403))

      await expect(apiV2.GET('/groups')).rejects.toMatchObject({ status: 403 })
      await expect(apiV2.GET('/setup')).rejects.toSatisfy(isTwoFactorSetupError)
      expect(onTwoFactorSetupRequired).toHaveBeenCalledTimes(2)
      expect(onPermissionDenied).not.toHaveBeenCalled()
      expect(onUnsupportedAccount).not.toHaveBeenCalled()
      expect(onAuthenticationFailure).not.toHaveBeenCalled()
    },
  )

  it('should sign out a session whose key expired, and tell it', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(envelope(401, 'Session expired', { type: 'session_expired' }), 401),
    )

    await expect(apiV2.PUT('/me/two-factor', { body: { otp: '123456' } })).rejects.toMatchObject({
      status: 401,
    })
    expect(onAuthenticationFailure).toHaveBeenCalledExactlyOnceWith(false, true)
  })

  it('should sign out a session whose key was replaced or revoked', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(envelope(401, 'invalid credentials', { type: 'unauthorized' }), 401),
    )

    await expect(apiV2.GET('/users/mobiles')).rejects.toMatchObject({ status: 401 })
    expect(onAuthenticationFailure).toHaveBeenCalledExactlyOnceWith(false, false)
  })

  it('should report a local account of the previous interface on every v2 path', async () => {
    const onUnsupportedAccount = vi.fn()
    configureApiClient({
      getCredentials: () => ({ user: 'admin', hash: 'secret-key' }),
      onAuthenticationFailure,
      onPermissionDenied,
      onUnsupportedAccount,
    })
    fetchMock.mockImplementation(async () =>
      jsonResponse(envelope(403, 'Forbidden: invalid user', { type: 'forbidden' }), 403),
    )

    await apiV2.GET('/setup').catch(() => undefined)
    await apiV2.GET('/me').catch(() => undefined)

    expect(onUnsupportedAccount).toHaveBeenCalledTimes(2)
    expect(onAuthenticationFailure).not.toHaveBeenCalled()
    expect(onPermissionDenied).not.toHaveBeenCalled()
  })

  it('should give no type and no field errors for other errors', () => {
    expect(getApiErrorType(new Error('x'))).toBeNull()
    expect(getFieldErrors(new Error('x'))).toEqual({})
    const legacy = new ApiError({ status: 400, method: 'GET', url: '/x', body: { message: 'Bad' } })
    expect(getApiErrorType(legacy)).toBeNull()
    expect(getFieldErrors(legacy)).toEqual({})
  })
})
