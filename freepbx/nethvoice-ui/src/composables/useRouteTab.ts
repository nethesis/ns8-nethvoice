//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { readViewState, writeViewState } from '@/composables/useViewState'
import { useLoginStore } from '@/stores/login'

export function useRouteTab<T extends string>(tabNames: readonly T[], persistId?: string) {
  const route = useRoute()
  const router = useRouter()
  const routeName = route.name
  const username = useLoginStore().username

  const findTab = (name: unknown) => tabNames.find((tabName) => tabName === name)

  const routeTab = () => {
    const current = route.params.tab
    return findTab(Array.isArray(current) ? current[0] : current)
  }

  const lastTab = ref<T | undefined>(
    persistId ? findTab(readViewState(persistId, username).tab) : undefined,
  )

  const selectedTab = computed<T>({
    get() {
      return routeTab() ?? lastTab.value ?? tabNames[0]
    },
    set(tabName) {
      const current = routeTab()

      if (current === tabName) {
        return
      }
      const location = { name: route.name, params: { ...route.params, tab: tabName } }

      if (current === undefined && selectedTab.value === tabName) {
        router.replace({ ...location, query: route.query, hash: route.hash })
        return
      }
      router.push(location)
    },
  })

  if (persistId) {
    watch(
      routeTab,
      (tab) => {
        if (route.name !== routeName) {
          return
        }

        if (tab) {
          lastTab.value = tab
          writeViewState(persistId, username, tab === tabNames[0] ? {} : { tab })
          return
        }

        if (lastTab.value && lastTab.value !== tabNames[0]) {
          router.replace({
            name: routeName,
            params: { ...route.params, tab: lastTab.value },
            query: route.query,
            hash: route.hash,
          })
        }
      },
      { immediate: true },
    )
  }

  return { selectedTab }
}
