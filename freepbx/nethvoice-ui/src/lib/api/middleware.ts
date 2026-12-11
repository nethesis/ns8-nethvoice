//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Middleware } from 'openapi-fetch'
import {
  ApiError,
  isAuthenticationFailure,
  isSessionExpired,
  isTwoFactorSetupRequired,
  isUnsupportedAccount,
} from './errors'

export type Credentials = { user: string; hash: string }

type ClientHooks = {
  getCredentials: () => Credentials | null
  onAuthenticationFailure: (accessRemoved: boolean, expired: boolean) => void
  onUnsupportedAccount?: () => void
  onPermissionDenied?: () => void
  onTwoFactorSetupRequired?: () => void
}

let hooks: ClientHooks = {
  getCredentials: () => null,
  onAuthenticationFailure: () => undefined,
}

export const configureApiClient = (clientHooks: ClientHooks) => {
  hooks = clientHooks
}

type AuthMiddlewareOptions = {
  unauthenticatedPaths: string[]
  permissionsPath: string | null
  domainOnly?: boolean
}

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text()

  if (!text) {
    return null
  }

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export const createAuthMiddleware = ({
  unauthenticatedPaths,
  permissionsPath,
  domainOnly = false,
}: AuthMiddlewareOptions): Middleware => ({
  onRequest({ request, schemaPath }) {
    if (unauthenticatedPaths.includes(schemaPath)) {
      return request
    }

    const credentials = hooks.getCredentials()

    if (credentials) {
      request.headers.set('User', credentials.user)
      request.headers.set('Secretkey', credentials.hash)
    }
    return request
  },

  async onResponse({ request, response, schemaPath }) {
    if (response.ok) {
      if (response.status === 204 || response.status === 205) {
        return response
      }
      const text = await response.clone().text()

      return text.trim()
        ? response
        : new Response(null, {
            status: 204,
            statusText: response.statusText,
            headers: response.headers,
          })
    }

    const body = await readBody(response.clone())

    if (!unauthenticatedPaths.includes(schemaPath)) {
      // First: a session pending the two-factor enrollment is refused with 403 too, and must not
      // be treated as a missing permission.
      if (isTwoFactorSetupRequired(response.status, body)) {
        hooks.onTwoFactorSetupRequired?.()
      } else if (
        (domainOnly || schemaPath === permissionsPath) &&
        hooks.onUnsupportedAccount &&
        isUnsupportedAccount(response.status, body)
      ) {
        hooks.onUnsupportedAccount()
      } else if (isAuthenticationFailure(response.status, body)) {
        hooks.onAuthenticationFailure(
          isUnsupportedAccount(response.status, body),
          isSessionExpired(response.status, body),
        )
      } else if (response.status === 403 && schemaPath !== permissionsPath) {
        hooks.onPermissionDenied?.()
      }
    }

    throw new ApiError({
      status: response.status,
      method: request.method,
      url: new URL(request.url).pathname,
      body,
    })
  },
})
