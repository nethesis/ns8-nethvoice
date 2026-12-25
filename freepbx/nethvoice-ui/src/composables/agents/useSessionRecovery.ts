//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AGENTS_DRAFT_RECOVERY_KEY } from '@/lib/agents/api'
import { useAgentsNotify } from '@/composables/agents/useNotify'
import { useLoginStore } from '@/stores/login'

export type RecoveredDraft = Record<string, unknown> & { user: string; path: string }

const readRecovery = (): RecoveredDraft | undefined => {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(AGENTS_DRAFT_RECOVERY_KEY) || 'null')
    return value && typeof value === 'object' ? (value as RecoveredDraft) : undefined
  } catch {
    return undefined
  }
}

const forgetRecovery = () => {
  try {
    sessionStorage.removeItem(AGENTS_DRAFT_RECOVERY_KEY)
  } catch {
    return
  }
}

export function useSessionRecovery(options: {
  path: () => string
  hasChanges: () => boolean
  snapshot: () => Record<string, unknown>
}) {
  const loginStore = useLoginStore()
  const notify = useAgentsNotify()
  const { t } = useI18n()

  watch(
    () => loginStore.username,
    (username, previous) => {
      if (username || !previous || !options.hasChanges()) {
        return
      }
      try {
        sessionStorage.setItem(
          AGENTS_DRAFT_RECOVERY_KEY,
          JSON.stringify({ ...options.snapshot(), user: previous, path: options.path() }),
        )
      } catch {
        return
      }
    },
    { flush: 'sync' },
  )

  const recover = (): RecoveredDraft | undefined => {
    const saved = readRecovery()

    if (!saved) {
      return undefined
    }

    if (saved.user !== loginStore.username) {
      forgetRecovery()
      return undefined
    }

    if (saved.path !== options.path()) {
      return undefined
    }
    forgetRecovery()
    notify(t('agents.session.restored_title'), t('agents.session.restored_description'), 'info')
    return saved
  }

  return { recover, signedOut: () => !loginStore.isAuthenticated }
}
