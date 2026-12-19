//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import createClient from 'openapi-fetch'
import type { paths } from './schema-v2'
import { REST_API_URL } from '@/lib/config'
import { createAuthMiddleware } from './middleware'

export const REST_API_V2_URL = `${REST_API_URL}/v2`

export type Envelope<T> = {
  code: number
  message: string
  data: T
}

export const apiV2 = createClient<paths>({
  baseUrl: REST_API_V2_URL,
  headers: { Accept: 'application/json' },
  fetch: (request) => globalThis.fetch(request),
})

apiV2.use(
  createAuthMiddleware({ unauthenticatedPaths: [], permissionsPath: '/me', domainOnly: true }),
)

const isEnvelope = (value: unknown): value is Envelope<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as { code?: unknown }).code === 'number' &&
  typeof (value as { message?: unknown }).message === 'string' &&
  'data' in value

export const unwrap = <T>(result: { data?: Envelope<T> | null }): T => {
  if (!isEnvelope(result.data)) {
    throw new TypeError('The response of the REST API v2 is not an envelope')
  }
  return result.data.data as T
}
