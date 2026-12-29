//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { useQueryCache } from '@pinia/colada'
import { configureApiClient, type Credentials } from '@/lib/api/client'
import { apiV2 } from '@/lib/api/v2'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import { checkStoredAccount, postSignIn, SignInError } from '@/lib/auth'
import { ME_KEY } from '@/lib/permissions/permissions'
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
  // A session that ended while in use: by its age ('expired') or for a reason the server does not
  // tell ('ended': a sign-out, a revoked access, a reset second factor, a new administrator).
  const sessionExpired = ref(false)
  const sessionEndReason = ref<'expired' | 'ended'>('ended')
  const accessRemoved = ref(false)
  const previousInterfaceUser = ref('')
  const signInAgain = ref(false)
  const twoFactorSetupRequests = ref(0)
  // Set at the first request refused for a pending two-factor enrollment, until the router reaches
  // the setup page or finds that no enrollment is pending: the page of the app is hidden meanwhile,
  // so that the refusal never shows up as an error of the page.
  const leavingForTwoFactorSetup = ref(false)
  const freepbxSessionOpened = ref(false)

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

  // The permissions of a closed session must not drive the next one, not even for a moment: a
  // stale answer that says nothing of a pending two-factor enrollment would enable the queries
  // that the server refuses during it.
  const forgetMe = () => {
    for (const entry of queryCache.getEntries({ key: [ME_KEY] })) {
      queryCache.setEntryState(entry, { data: undefined, error: null, status: 'pending' })
    }
  }

  const clearSession = () => {
    queryCache.cancelQueries()
    clearCachedChecks()
    forgetMe()
    leavingForTwoFactorSetup.value = false
    freepbxSessionOpened.value = false
    storeCredentials(null)
    queryCache.invalidateQueries(undefined, false).catch(() => undefined)
  }

  // Reloads the permissions after a refusal. A read already in flight is left alone: replacing
  // it would abort the one that the router guard awaits, which then sees no permissions at all.
  const reloadMe = () => {
    const loading = queryCache
      .getEntries({ key: [ME_KEY] })
      .some((entry) => entry.asyncStatus.value === 'loading')

    if (!loading) {
      queryCache.invalidateQueries({ key: [ME_KEY] }).catch(() => undefined)
    }
  }

  const login = async (user: string, password: string, rememberUsername: boolean, otp = '') => {
    const signIn = await postSignIn(user, password, otp)

    storeCredentials({ user: signIn.user, hash: signIn.secretkey })
    sessionExpired.value = false
    accessRemoved.value = false
    signInAgain.value = false
    previousInterfaceUser.value = ''
    leavingForTwoFactorSetup.value = false

    tryStorage(() =>
      rememberUsername
        ? localStorage.setItem(REMEMBERED_USERNAME_STORAGE_KEY, signIn.user)
        : localStorage.removeItem(REMEMBERED_USERNAME_STORAGE_KEY),
    )

    if (!signIn.twoFactorSetupRequired && signIn.freepbxAccess) {
      await openFreepbxSession()
    }
  }

  const openFreepbxSession = async () => {
    freepbxSessionOpened.value = true
    await apiV2.POST('/freepbx-sessions').catch(() => {
      freepbxSessionOpened.value = false
    })
  }

  const ensureFreepbxSession = async () => {
    if (!freepbxSessionOpened.value) {
      await openFreepbxSession()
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

  const logout = async (askToSignInAgain = false) => {
    const signedIn = credentials.value

    previousInterfaceUser.value = ''
    signInAgain.value = askToSignInAgain
    clearSession()
    await endServerSession(signedIn)
  }

  const replaceSecretKey = (hash: string) => {
    const current = credentials.value

    if (!current) {
      return
    }
    const rotated = { user: current.user, hash }

    credentials.value = rotated
    tryStorage(() => localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify(rotated)))
  }

  const handleAuthenticationFailure = (removed = false, expired = false) => {
    const expiredCredentials = credentials.value
    const stored = readStoredCredentials()

    // Another tab rotated the key of the same session (two-factor enrollment): adopt it.
    if (
      expiredCredentials &&
      stored &&
      stored.user === expiredCredentials.user &&
      stored.hash !== expiredCredentials.hash
    ) {
      credentials.value = stored
      queryCache.invalidateQueries().catch(() => undefined)
      return
    }
    if (expiredCredentials) {
      sessionExpired.value = !removed
      sessionEndReason.value = expired ? 'expired' : 'ended'
      accessRemoved.value = removed
      signInAgain.value = false
      clearSession()
      void endServerSession(expiredCredentials)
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
    forgetMe()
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
        sessionEndReason.value = 'ended'
        accessRemoved.value = result === 'removed'
        tryStorage(() => localStorage.removeItem(CREDENTIALS_STORAGE_KEY))
        void endServerSession(stored)
      }
    })
  }

  const handlePermissionDenied = () => {
    if (credentials.value) {
      reloadMe()
    }
  }

  const handleTwoFactorSetupRequired = () => {
    if (credentials.value) {
      leavingForTwoFactorSetup.value = true
      twoFactorSetupRequests.value += 1
      reloadMe()
    }
  }

  configureApiClient({
    getCredentials: () => credentials.value,
    onAuthenticationFailure: handleAuthenticationFailure,
    onUnsupportedAccount: handleUnsupportedAccount,
    onPermissionDenied: handlePermissionDenied,
    onTwoFactorSetupRequired: handleTwoFactorSetupRequired,
  })

  return {
    credentials,
    isAuthenticated,
    username,
    sessionExpired,
    sessionEndReason,
    accessRemoved,
    previousInterfaceUser,
    signInAgain,
    twoFactorSetupRequests,
    leavingForTwoFactorSetup,
    rememberedUsername,
    login,
    openFreepbxSession,
    ensureFreepbxSession,
    replaceSecretKey,
    logout,
    handleAuthenticationFailure,
    handleUnsupportedAccount,
  }
})
