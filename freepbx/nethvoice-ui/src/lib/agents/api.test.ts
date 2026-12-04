//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureApiClient } from '@/lib/api/client'
import { ApiError } from '@/lib/api/errors'
import {
  errorCode,
  errorDetails,
  forgetAccess,
  getAgentsAvailability,
  loadErrorCode,
  request,
} from './api'

vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  REST_API_URL: 'https://voice.example.org/freepbx/rest',
}))

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const envelope = (data: unknown, code = 200) => ({ code, message: 'success', data })

const typed = (status: number, type: string, extra: Record<string, unknown> = {}) => ({
  code: status,
  message: type.replace(/_/g, ' '),
  data: { type, ...extra },
})

const failure = (status: number, body: unknown = {}) =>
  new ApiError({ status, method: 'GET', url: '/freepbx/rest/v2/agents/profiles', body })

const path = (request: Request) => new URL(request.url).pathname

describe('agents api', () => {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    localStorage.setItem('secretkey', JSON.stringify({ user: 'admin', hash: 'secret-key' }))
    configureApiClient({
      getCredentials: () => ({ user: 'admin', hash: 'secret-key' }),
      onAuthenticationFailure: () => undefined,
    })
    forgetAccess()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fetchMock.mockReset()
    localStorage.clear()
  })

  it('reads without the CSRF token and returns the data of the envelope', async () => {
    fetchMock.mockResolvedValue(jsonResponse(envelope({ runs: { items: [] } })))

    await expect(
      request('GET', '/runs', undefined, { page: 2, agent_id: undefined }),
    ).resolves.toEqual({ runs: { items: [] } })

    const sent = fetchMock.mock.calls[0][0]
    expect(path(sent)).toBe('/freepbx/rest/v2/agents/runs')
    expect(new URL(sent.url).searchParams.get('page')).toBe('2')
    expect(new URL(sent.url).searchParams.has('agent_id')).toBe(false)
    expect(sent.headers.get('X-Agents-CSRF')).toBeNull()
    expect(sent.headers.get('User')).toBe('admin')
  })

  it('sends the CSRF token of the access envelope with a change', async () => {
    fetchMock.mockImplementation(async (sent) =>
      path(sent).endsWith('/access')
        ? jsonResponse(envelope({ access: { csrf: 'token-1' } }))
        : jsonResponse(envelope({ profile: { agent_id: 'front_desk' } })),
    )

    await request('PUT', '/profiles/front_desk', { profile: {}, expected_revision: 3 })

    const sent = fetchMock.mock.calls[1][0]
    expect(sent.method).toBe('PUT')
    expect(sent.headers.get('X-Agents-CSRF')).toBe('token-1')
    expect(sent.headers.get('Content-Type')).toContain('application/json')
    expect(await sent.json()).toEqual({ profile: {}, expected_revision: 3 })
    expect(path(fetchMock.mock.calls[0][0])).toBe('/freepbx/rest/v2/agents/access')
  })

  it('sends the revision of a deletion in the query, without a body', async () => {
    fetchMock.mockImplementation(async (sent) =>
      path(sent).endsWith('/access')
        ? jsonResponse(envelope({ access: { csrf: 'token-1' } }))
        : jsonResponse(envelope(null)),
    )

    await expect(
      request('DELETE', '/profiles/front_desk', undefined, { expected_revision: 4 }),
    ).resolves.toBeNull()

    const sent = fetchMock.mock.calls[1][0]
    expect(sent.method).toBe('DELETE')
    expect(new URL(sent.url).searchParams.get('expected_revision')).toBe('4')
    expect(sent.headers.get('X-Agents-CSRF')).toBe('token-1')
    expect(await sent.text()).toBe('')
  })

  it('renews a rejected CSRF token once', async () => {
    let tokens = 0
    let changes = 0
    fetchMock.mockImplementation(async (sent) => {
      if (path(sent).endsWith('/access')) {
        tokens += 1
        return jsonResponse(envelope({ access: { csrf: `token-${tokens}` } }))
      }
      changes += 1
      return changes === 1
        ? jsonResponse(typed(403, 'csrf_invalid'), 403)
        : jsonResponse(envelope({ sync_status: 'synced' }))
    })

    await expect(request('POST', '/sync', { retry: true })).resolves.toEqual({
      sync_status: 'synced',
    })
    expect(fetchMock.mock.calls[3][0].headers.get('X-Agents-CSRF')).toBe('token-2')
  })

  it('reports the preview as disabled when the access route is missing', async () => {
    fetchMock.mockResolvedValue(jsonResponse(typed(404, 'not_found'), 404))

    await expect(getAgentsAvailability()).resolves.toBe(false)
  })

  it('reports the preview as enabled when the access envelope answers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(envelope({ access: { csrf: 'token-1' } })))

    await expect(getAgentsAvailability()).resolves.toBe(true)
    expect(path(fetchMock.mock.calls[0][0])).toBe('/freepbx/rest/v2/agents/access')
  })

  it('fails the availability check on other errors', async () => {
    fetchMock.mockResolvedValue(jsonResponse(typed(503, 'access_unavailable'), 503))

    await expect(getAgentsAvailability()).rejects.toBeInstanceOf(ApiError)
  })

  it('maps errors to codes', () => {
    expect(errorCode(failure(409, typed(409, 'revision_conflict')))).toBe('revision_conflict')
    expect(errorCode(failure(400, typed(400, 'provider_credentials_rejected')))).toBe(
      'provider_credentials_rejected',
    )
    expect(
      errorCode(
        failure(
          400,
          typed(400, 'validation_error', {
            errors: [{ key: 'api_key', message: 'provider_credentials_rejected' }],
          }),
        ),
      ),
    ).toBe('provider_credentials_rejected')
    expect(errorCode(failure(409, { error: 'revision_conflict' }))).toBe('request_failed')
    expect(errorCode(failure(500, 'Fatal error'))).toBe('request_failed')
    expect(errorCode(failure(401, typed(401, 'session_expired')))).toBe('authentication_required')
    expect(
      errorCode(failure(403, { code: 403, message: 'Forbidden: invalid user', data: null })),
    ).toBe('authentication_required')
    expect(errorCode(new TypeError('Failed to fetch'))).toBe('request_uncertain')
    expect(errorCode(new DOMException('timeout', 'TimeoutError'))).toBe('request_uncertain')
    expect(errorCode(new Error('something'))).toBe('request_failed')
  })

  it('reads the field and the webhook check of an error', () => {
    expect(
      errorDetails(
        failure(
          400,
          typed(400, 'validation_error', {
            errors: [{ key: 'openai_project_id', message: 'provider_project_unverified' }],
            details: { webhook_check: 'signed_call_required' },
          }),
        ),
      ),
    ).toEqual({ field: 'openai_project_id', webhook_check: 'signed_call_required' })
    expect(
      errorDetails(
        failure(
          503,
          typed(503, 'provider_catalog_unavailable', {
            details: { field: 'api_key', webhook_check: 'not_required' },
          }),
        ),
      ),
    ).toEqual({ field: 'api_key', webhook_check: 'not_required' })
    expect(errorDetails(failure(409, typed(409, 'revision_conflict')))).toEqual({})
    expect(errorDetails(new TypeError('Failed to fetch'))).toEqual({})
  })

  it('prefers a specific load error code that has its own text', () => {
    expect(
      loadErrorCode(failure(404, typed(404, 'run_not_found')), (code) => code === 'run_not_found'),
    ).toBe('run_not_found')
  })

  it('uses the status when the load error code has no text', () => {
    expect(loadErrorCode(failure(404, typed(404, 'agent_not_found')))).toBe('not_found')
    expect(loadErrorCode(failure(503, typed(503, 'access_unavailable')))).toBe(
      'request_unavailable',
    )
    expect(loadErrorCode(new TypeError('Failed to fetch'))).toBe('load_timeout')
    expect(loadErrorCode(failure(400))).toBe('request_failed')
  })

  it('treats a malformed identifier as a missing item', () => {
    expect(loadErrorCode(failure(400, typed(400, 'invalid_identifier')), () => true)).toBe(
      'not_found',
    )
  })
})
