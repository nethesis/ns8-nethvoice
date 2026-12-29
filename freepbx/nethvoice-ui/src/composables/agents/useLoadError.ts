//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useI18n } from 'vue-i18n'
import { loadErrorCode } from '@/lib/agents/api'

export function useLoadError() {
  const { t, te } = useI18n()

  return (...errors: unknown[]) => {
    const code = loadErrorCode(errors.find(Boolean), (value) => te(`agents.error.${value}`))
    return te(`agents.error.${code}`) ? t(`agents.error.${code}`) : t('agents.error.request_failed')
  }
}
