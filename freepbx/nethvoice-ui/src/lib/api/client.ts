//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import createClient from 'openapi-fetch'
import type { paths } from './schema'
import { REST_API_URL } from '@/lib/config'
import { createAuthMiddleware } from './middleware'

export { configureApiClient, createAuthMiddleware, type Credentials } from './middleware'

export const api = createClient<paths>({
  baseUrl: REST_API_URL,
  headers: { Accept: 'application/json' },
  fetch: (request) => globalThis.fetch(request),
})

api.use(createAuthMiddleware({ unauthenticatedPaths: ['/testauth'], permissionsPath: '/me' }))
