//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '@/lib/agents/api'
import { useAgentsNotify } from '@/composables/agents/useNotify'

type Translate = (key: string) => string

export const errorMessage = (error: unknown, t: Translate, te: (key: string) => boolean) => {
  const code = errorCode(error)
  return te(`agents.error.${code}`) ? t(`agents.error.${code}`) : t('agents.error.request_failed')
}

export function useTask() {
  const pending = ref(false)
  const error = ref('')
  const { t, te } = useI18n()
  const notify = useAgentsNotify()

  async function run<T>(
    operation: () => Promise<T>,
    notification: boolean | { title: string; description?: string } = true,
  ): Promise<T | undefined> {
    if (pending.value) {
      return undefined
    }
    pending.value = true
    error.value = ''

    try {
      const value = await operation()

      if (typeof notification === 'object') {
        notify(notification.title, notification.description)
      } else if (notification) {
        notify(t('agents.success'))
      }
      return value
    } catch (failure) {
      error.value = errorMessage(failure, t, te)
      return undefined
    } finally {
      pending.value = false
    }
  }

  return { pending, error, run }
}
