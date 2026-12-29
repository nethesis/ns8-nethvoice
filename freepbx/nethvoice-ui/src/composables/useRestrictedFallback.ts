//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed } from 'vue'
import { useRoute } from 'vue-router'
import {
  AGENTS_SECTION,
  canAccess,
  getRestrictedFallback,
  isSuperadmin,
  type Section,
} from '@/lib/permissions/permissions'
import { useMe } from '@/queries/permissions/me'
import { useWizardState } from '@/queries/setup/wizardState'
import { useAgentsAvailability } from '@/queries/agents/agents'

export const useRestrictedFallback = () => {
  const route = useRoute()
  const { state: me } = useMe()
  const { state: wizardState } = useWizardState()
  const { state: agentsAvailability } = useAgentsAvailability()

  return computed(() => {
    const permissions = me.value.data?.permissions
    const unavailable: Section[] =
      permissions &&
      !isSuperadmin(permissions) &&
      canAccess(permissions, AGENTS_SECTION) &&
      agentsAvailability.value.data !== true
        ? [AGENTS_SECTION]
        : []

    return getRestrictedFallback(
      route.name,
      route.meta.section,
      permissions,
      wizardState.value.data,
      unavailable,
    )
  })
}
