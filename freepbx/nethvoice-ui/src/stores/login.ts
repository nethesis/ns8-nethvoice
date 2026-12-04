//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { useQueryCache } from '@pinia/colada'
import { configureApiClient, type Credentials } from '@/lib/api/client'
import { apiV2 } from '@/lib/api/v2'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import { checkStoredAccount, postSignIn, SignInError } from '@/lib/auth'
import { isSuperadmin, ME_KEY } from '@/lib/permissions/permissions'
import { clearCachedChecks } from '@/lib/integrations/checkCache'

const LAST_USER_STORAGE_KEY = 'lastUser'
const REMEMBERED_USERNAME_STORAGE_KEY = 'nethvoiceRememberedUsername'

const isCredentials = (value: unknown): value is Credentials => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as Record<string, unknown>

  return (
    typeof candidate.user === 'string' &&
    typeof candidate.hash === 'string' &&
    candidate.user !== '' &&
    candidate.hash !== ''
  )
}

const tryStorage = (action: () => void): boolean => {
  try {
    action()
    return true
  } catch {
    return false
  }
}

export const readStoredCredentials = (): Credentials | null => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CREDENTIALS_STORAGE_KEY) || 'null')
    return isCredentials(value) ? { user: value.user, hash: value.hash } : null
  } catch {
    return null
  }
}

export const useLoginStore = defineStore('login', () => {
  const queryCache = useQueryCache()
  const credentials = ref<Credentials | null>(readStoredCredentials())
  const sessionExpired = ref(false)
  const accessRemoved = ref(false)
  const previousInterfaceUser = ref('')

  const isAuthenticated = computed(() => credentials.value !== null)
  const username = computed(() => credentials.value?.user ?? '')

  const rememberedUsername = () => {
    let username = ''
    tryStorage(() => {
      username = localStorage.getItem(REMEMBERED_USERNAME_STORAGE_KEY) ?? ''
    })
    return username
  }

  const storeCredentials = (newCredentials: Credentials | null) => {
    if (!newCredentials) {
      credentials.value = null
      tryStorage(() => localStorage.removeItem(CREDENTIALS_STORAGE_KEY))
      return
    }
    const stored = tryStorage(() => {
      localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify(newCredentials))
      localStorage.setItem(LAST_USER_STORAGE_KEY, newCredentials.user)
    })

    if (!stored) {
      tryStorage(() => localStorage.removeItem(CREDENTIALS_STORAGE_KEY))
      throw new SignInError('storage_unavailable')
    }
    credentials.value = newCredentials
  }

  const clearSession = () => {
    queryCache.cancelQueries()
    clearCachedChecks()
    storeCredentials(null)
    queryCache.invalidateQueries(undefined, false).catch(() => undefined)
  }

  const login = async (user: string, password: string, rememberUsername: boolean, otp = '') => {
    const signIn = await postSignIn(user, password, otp)

    storeCredentials({ user: signIn.user, hash: signIn.secretkey })
    sessionExpired.value = false
    accessRemoved.value = false
    previousInterfaceUser.value = ''

    tryStorage(() =>
      rememberUsername
        ? localStorage.setItem(REMEMBERED_USERNAME_STORAGE_KEY, signIn.user)
        : localStorage.removeItem(REMEMBERED_USERNAME_STORAGE_KEY),
    )

    if (isSuperadmin(signIn.permissions)) {
      await apiV2.POST('/freepbx-sessions').catch(() => undefined)
    }
  }

  const endServerSession = async (sessionCredentials: Credentials | null): Promise<boolean> => {
    try {
      await apiV2.DELETE(
        '/sessions/current',
        sessionCredentials
          ? { headers: { User: sessionCredentials.user, Secretkey: sessionCredentials.hash } }
          : {},
      )
      return true
    } catch {
      return false
    }
  }

  const logout = async () => {
    const signedIn = credentials.value

    previousInterfaceUser.value = ''
    clearSession()
    await endServerSession(signedIn)
  }

  const handleAuthenticationFailure = (removed = false) => {
    const expired = credentials.value

    if (expired) {
      sessionExpired.value = !removed
      accessRemoved.value = removed
      clearSession()
      void endServerSession(expired)
    }
  }

  const isStillStored = (stored: Credentials) => {
    const current = readStoredCredentials()

    return current?.user === stored.user && current.hash === stored.hash
  }

  const handleUnsupportedAccount = () => {
    const stored = credentials.value

    if (!stored) {
      return
    }
    queryCache.cancelQueries()
    credentials.value = null
    sessionExpired.value = false
    accessRemoved.value = false
    queryCache.invalidateQueries(undefined, false).catch(() => undefined)

    void checkStoredAccount(stored).then((result) => {
      if (credentials.value !== null || !isStillStored(stored)) {
        return
      }
      if (result === 'previous_interface') {
        previousInterfaceUser.value = stored.user
      } else if (result === 'removed' || result === 'rejected') {
        sessionExpired.value = result === 'rejected'
        accessRemoved.value = result === 'removed'
        tryStorage(() => localStorage.removeItem(CREDENTIALS_STORAGE_KEY))
        void endServerSession(stored)
      }
    })
  }

  const handlePermissionDenied = () => {
    if (credentials.value) {
      queryCache.invalidateQueries({ key: [ME_KEY] }).catch(() => undefined)
    }
  }

  configureApiClient({
    getCredentials: () => credentials.value,
    onAuthenticationFailure: handleAuthenticationFailure,
    onUnsupportedAccount: handleUnsupportedAccount,
    onPermissionDenied: handlePermissionDenied,
  })

  return {
    credentials,
    isAuthenticated,
    username,
    sessionExpired,
    accessRemoved,
    previousInterfaceUser,
    rememberedUsername,
    login,
    logout,
    handleAuthenticationFailure,
    handleUnsupportedAccount,
  }
})
