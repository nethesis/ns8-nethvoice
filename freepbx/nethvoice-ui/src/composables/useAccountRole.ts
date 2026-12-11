//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { SECTIONS } from '@/lib/permissions/permissions'
import { usePermissions } from '@/queries/permissions/me'

export const useAccountRole = () => {
  const { t } = useI18n()
  const runtimeConfigStore = useRuntimeConfigStore()
  const { isSuperadmin, isReadOnlyAdmin, permissions } = usePermissions()

  return computed(() => {
    if (isSuperadmin.value) {
      return t('shell.superadmin', { brand: runtimeConfigStore.config.brandName })
    }
    if (permissions.value.length === 0) {
      return ''
    }
    if (isReadOnlyAdmin.value) {
      return t('shell.read_only_access')
    }
    return SECTIONS.every((section) => permissions.value.includes(section))
      ? t('shell.administrator')
      : t('shell.limited_access')
  })
}
