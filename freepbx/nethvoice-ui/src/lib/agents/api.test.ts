//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureApiClient } from '@/lib/api/client'
import { ApiError } from '@/lib/api/errors'
import { errorCode, forgetAccess, getAgentsAvailability, loadErrorCode, request } from './api'

vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  REST_API_URL: 'https://voice.example.org/freepbx/rest',
}))

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const failure = (status: number, body: unknown = {}) =>
  new ApiError({ status, method: 'GET', url: '/freepbx/rest/agents/profiles', body })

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

  it('reads without the CSRF token', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [] }))

    await request('GET', '/runs', undefined, { page: 2, agent_id: undefined })

    const sent = fetchMock.mock.calls[0][0]
    expect(path(sent)).toBe('/freepbx/rest/agents/runs')
    expect(new URL(sent.url).searchParams.get('page')).toBe('2')
    expect(new URL(sent.url).searchParams.has('agent_id')).toBe(false)
    expect(sent.headers.get('X-Agents-CSRF')).toBeNull()
    expect(sent.headers.get('User')).toBe('admin')
  })

  it('sends the CSRF token of the access envelope with a change', async () => {
    fetchMock.mockImplementation(async (sent) =>
      path(sent).endsWith('/access')
        ? jsonResponse({ csrf: 'token-1' })
        : jsonResponse({ agent_id: 'front_desk' }),
    )

    await request('PUT', '/profiles/front_desk', { profile: {}, expected_revision: 3 })

    const sent = fetchMock.mock.calls[1][0]
    expect(sent.method).toBe('PUT')
    expect(sent.headers.get('X-Agents-CSRF')).toBe('token-1')
    expect(sent.headers.get('Content-Type')).toContain('application/json')
    expect(await sent.json()).toEqual({ profile: {}, expected_revision: 3 })
  })

  it('renews a rejected CSRF token once', async () => {
    let tokens = 0
    let changes = 0
    fetchMock.mockImplementation(async (sent) => {
      if (path(sent).endsWith('/access')) {
        tokens += 1
        return jsonResponse({ csrf: `token-${tokens}` })
      }
      changes += 1
      return changes === 1
        ? jsonResponse({ error: 'csrf_invalid' }, 403)
        : jsonResponse({ deleted: true })
    })

    await expect(
      request('DELETE', '/profiles/front_desk', { expected_revision: 1 }),
    ).resolves.toEqual({ deleted: true })
    expect(fetchMock.mock.calls[3][0].headers.get('X-Agents-CSRF')).toBe('token-2')
  })

  it('reports the preview as disabled when the access route is missing', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'Not found' }, 404))

    await expect(getAgentsAvailability()).resolves.toBe(false)
  })

  it('reports the preview as enabled when the access envelope answers', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ csrf: 'token-1' }))

    await expect(getAgentsAvailability()).resolves.toBe(true)
  })

  it('fails the availability check on other errors', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'access_unavailable' }, 503))

    await expect(getAgentsAvailability()).rejects.toBeInstanceOf(ApiError)
  })

  it('maps errors to codes', () => {
    expect(errorCode(failure(409, { error: 'revision_conflict' }))).toBe('revision_conflict')
    expect(errorCode(failure(500, 'Fatal error'))).toBe('request_failed')
    expect(errorCode(failure(401, { error: 'Unauthorized' }))).toBe('authentication_required')
    expect(errorCode(new TypeError('Failed to fetch'))).toBe('request_uncertain')
    expect(errorCode(new DOMException('timeout', 'TimeoutError'))).toBe('request_uncertain')
    expect(errorCode(new Error('something'))).toBe('request_failed')
  })

  it('prefers a specific load error code that has its own text', () => {
    expect(
      loadErrorCode(failure(404, { error: 'run_not_found' }), (code) => code === 'run_not_found'),
    ).toBe('run_not_found')
  })

  it('uses the status when the load error code has no text', () => {
    expect(loadErrorCode(failure(404, { error: 'agent_not_found' }))).toBe('not_found')
    expect(loadErrorCode(failure(503, { error: 'access_unavailable' }))).toBe('request_unavailable')
    expect(loadErrorCode(new TypeError('Failed to fetch'))).toBe('load_timeout')
    expect(loadErrorCode(failure(400))).toBe('request_failed')
  })

  it('treats a malformed identifier as a missing item', () => {
    expect(loadErrorCode(failure(422, { error: 'invalid_identifier' }), () => true)).toBe(
      'not_found',
    )
  })
})
