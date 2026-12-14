<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faHouse as fasHouse,
  faUserGroup as fasUserGroup,
  faNetworkWired as fasNetworkWired,
  faRoute as fasRoute,
  faCubes as fasCubes,
  faShieldHalved as fasShieldHalved,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'
import {
  faAiSpark as fasAiSpark,
  faOfficePhone as fasOfficePhone,
} from '@nethesis/nethesis-solid-svg-icons'
import {
  faHouse as falHouse,
  faUserGroup as falUserGroup,
  faNetworkWired as falNetworkWired,
  faRoute as falRoute,
  faCubes as falCubes,
  faOfficePhone as falOfficePhone,
  faShieldHalved as falShieldHalved,
} from '@nethesis/nethesis-light-svg-icons'
import { AGENTS_SECTION, SUPERADMIN, type Permission } from '@/lib/permissions/permissions'
import { faAiSparkLight as falAiSpark } from '@/lib/agents/icons'
import { usePermissions } from '@/queries/permissions/me'
import { useAgentsAvailability } from '@/queries/agents/agents'
import { preloadRoute } from '@/lib/routePreload'
import { useAfterFirstView } from '@/composables/useAfterFirstView'
import { useNavigationStore } from '@/stores/navigation'

type MenuItem = {
  name: string
  to: string
  permission: Permission
  solidIcon: IconDefinition
  lightIcon: IconDefinition
  available?: () => boolean
}

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const navigationStore = useNavigationStore()
const afterFirstView = useAfterFirstView()
const { can } = usePermissions()
const { state: agentsAvailability } = useAgentsAvailability()

const navigation: MenuItem[] = [
  {
    name: 'dashboard.title',
    to: 'dashboard',
    permission: 'dashboard',
    solidIcon: fasHouse,
    lightIcon: falHouse,
  },
  {
    name: 'users.title',
    to: 'users',
    permission: 'users',
    solidIcon: fasUserGroup,
    lightIcon: falUserGroup,
  },
  {
    name: 'trunks.title',
    to: 'trunks',
    permission: 'trunks',
    solidIcon: fasNetworkWired,
    lightIcon: falNetworkWired,
  },
  {
    name: 'routes.title',
    to: 'routes',
    permission: 'routes',
    solidIcon: fasRoute,
    lightIcon: falRoute,
  },
  {
    name: 'phones.title',
    to: 'phones',
    permission: 'phones',
    solidIcon: fasOfficePhone,
    lightIcon: falOfficePhone,
  },
  {
    name: 'agents.title',
    to: 'agents',
    permission: AGENTS_SECTION,
    solidIcon: fasAiSpark,
    lightIcon: falAiSpark,
    available: () => agentsAvailability.value.data === true,
  },
  {
    name: 'integrations.title',
    to: 'integrations',
    permission: 'integrations',
    solidIcon: fasCubes,
    lightIcon: falCubes,
  },
  {
    name: 'admin_control.title',
    to: 'admin-control',
    permission: SUPERADMIN,
    solidIcon: fasShieldHalved,
    lightIcon: falShieldHalved,
  },
]

const allowedNavigation = computed(() =>
  navigation.filter((item) => can(item.permission) && (item.available?.() ?? true)),
)

const isUnder = (path: string, itemPath: string) =>
  path === `/${itemPath}` || path.startsWith(`/${itemPath}/`)

function isCurrentRoute(itemPath: string) {
  return isUnder(route.path, itemPath)
}

function isHighlighted(itemPath: string) {
  return isUnder(navigationStore.pendingPath ?? route.path, itemPath)
}

const preload = (itemPath: string) => preloadRoute(router, `/${itemPath}`)

onMounted(async () => {
  await afterFirstView()

  for (const item of allowedNavigation.value) {
    preload(item.to)
  }
})

function linkClasses(itemPath: string) {
  return [
    isHighlighted(itemPath)
      ? 'border-primary-700 dark:border-primary-500 bg-elevation-2 text-primary-neutral'
      : 'text-tertiary-neutral hover:text-primary-neutral border-transparent',
    'group hover:bg-elevation-2 flex min-h-12.5 cursor-pointer items-center gap-x-4 rounded-md border-l-4 py-2 pr-3 pl-2 text-base leading-6 font-medium transition-colors duration-(--duration-small)',
  ]
}
</script>

<template>
  <li v-for="item in allowedNavigation" :key="item.to">
    <router-link
      :to="`/${item.to}`"
      :aria-current="isCurrentRoute(item.to) ? 'page' : undefined"
      :class="linkClasses(item.to)"
      @mouseenter="preload(item.to)"
      @focus="preload(item.to)"
    >
      <FontAwesomeIcon
        :icon="isHighlighted(item.to) ? item.solidIcon : item.lightIcon"
        class="size-6 shrink-0"
        aria-hidden="true"
      />
      {{ t(item.name) }}
    </router-link>
  </li>
</template>
