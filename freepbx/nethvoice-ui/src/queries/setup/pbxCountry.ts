//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, watch } from 'vue'
import { derivePbxCountry } from '@/lib/setup/country'
import { getRoutesLocale } from '@/lib/routes/outbound'
import { useOutboundRoutes } from '@/queries/routes/outbound'
import { usePbxCountries, usePbxLanguages } from '@/queries/settings/system'
import { useWizardState } from '@/queries/setup/wizardState'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useSetupStore } from '@/stores/setup'

export function usePbxCountry({ remember = true }: { remember?: boolean } = {}) {
  const setupStore = useSetupStore()
  const runtimeConfigStore = useRuntimeConfigStore()
  const { state: routesState } = useOutboundRoutes()
  const { state: countriesState } = usePbxCountries()
  const { state: languagesState } = usePbxLanguages()
  const { state: wizardState } = useWizardState()

  const settled = computed(
    () =>
      runtimeConfigStore.loaded &&
      wizardState.value.status !== 'pending' &&
      routesState.value.status !== 'pending' &&
      countriesState.value.status !== 'pending' &&
      languagesState.value.status !== 'pending',
  )

  const country = computed(() =>
    derivePbxCountry({
      saved: wizardState.value.data?.country,
      cached: setupStore.country,
      routesLocale: getRoutesLocale(routesState.value.data ?? []),
      countries: countriesState.value.data,
      timeZone: runtimeConfigStore.config.timeZone,
      defaultLanguage: languagesState.value.data?.defaultLanguage,
    }),
  )

  watch(
    () => [settled.value, country.value] as const,
    ([isSettled, value]) => {
      if (remember && isSettled && value && !setupStore.country) {
        setupStore.country = value
      }
    },
    { immediate: true },
  )

  return { country, settled }
}
