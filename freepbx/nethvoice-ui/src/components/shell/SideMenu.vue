<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faHouse as fasHouse,
  faUserGroup as fasUserGroup,
  faNetworkWired as fasNetworkWired,
  faRoute as fasRoute,
  faCubes as fasCubes,
  faGear as fasGear,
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
  faGear as falGear,
  faOfficePhone as falOfficePhone,
  faShieldHalved as falShieldHalved,
} from '@nethesis/nethesis-light-svg-icons'
import { AGENTS_SECTION, SUPERADMIN, type Permission } from '@/lib/permissions/permissions'
import { faAiSparkLight as falAiSpark } from '@/lib/agents/icons'
import { usePermissions } from '@/queries/permissions/me'
import { useAgentsAvailability } from '@/queries/agents/agents'

type MenuItem = {
  name: string
  section?: 'telephony' | 'administration'
  to: string
  permission: Permission
  solidIcon: IconDefinition
  lightIcon: IconDefinition
  available?: () => boolean
}

const { t } = useI18n()
const route = useRoute()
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
    section: 'telephony',
    permission: 'users',
    solidIcon: fasUserGroup,
    lightIcon: falUserGroup,
  },
  {
    name: 'trunks.title',
    to: 'trunks',
    section: 'telephony',
    permission: 'trunks',
    solidIcon: fasNetworkWired,
    lightIcon: falNetworkWired,
  },
  {
    name: 'routes.title',
    to: 'routes',
    section: 'telephony',
    permission: 'routes',
    solidIcon: fasRoute,
    lightIcon: falRoute,
  },
  {
    name: 'phones.title',
    to: 'phones',
    section: 'telephony',
    permission: 'phones',
    solidIcon: fasOfficePhone,
    lightIcon: falOfficePhone,
  },
  {
    name: 'agents.title',
    to: 'agents',
    section: 'telephony',
    permission: AGENTS_SECTION,
    solidIcon: fasAiSpark,
    lightIcon: falAiSpark,
    available: () => agentsAvailability.value.data === true,
  },
  {
    name: 'integrations.title',
    to: 'integrations',
    section: 'telephony',
    permission: 'integrations',
    solidIcon: fasCubes,
    lightIcon: falCubes,
  },
  {
    name: 'settings.title',
    to: 'settings',
    section: 'administration',
    permission: SUPERADMIN,
    solidIcon: fasGear,
    lightIcon: falGear,
  },
  {
    name: 'admin_control.title',
    to: 'admin-control',
    section: 'administration',
    permission: SUPERADMIN,
    solidIcon: fasShieldHalved,
    lightIcon: falShieldHalved,
  },
]

const SECTIONS = [
  { id: 'telephony', label: 'shell.telephony' },
  { id: 'administration', label: 'shell.administration' },
] as const

const allowedNavigation = computed(() =>
  navigation.filter((item) => can(item.permission) && (item.available?.() ?? true)),
)

const topItems = computed(() => allowedNavigation.value.filter((item) => !item.section))

const menuSections = computed(() =>
  SECTIONS.map((section) => ({
    ...section,
    items: allowedNavigation.value.filter((item) => item.section === section.id),
  })).filter((section) => section.items.length > 0),
)

function isCurrentRoute(itemPath: string) {
  return route.path === `/${itemPath}` || route.path.startsWith(`/${itemPath}/`)
}

function linkClasses(itemPath: string) {
  return [
    isCurrentRoute(itemPath)
      ? 'border-primary-700 dark:border-primary-500 bg-elevation-2 text-primary-neutral'
      : 'text-tertiary-neutral hover:text-primary-neutral border-transparent',
    'group hover:bg-elevation-2 flex cursor-pointer items-center gap-x-3 rounded-md border-l-4 px-3 py-2 text-sm leading-6 font-medium transition-colors duration-(--duration-small)',
  ]
}
</script>

<template>
  <li v-for="item in topItems" :key="item.to">
    <router-link
      :to="`/${item.to}`"
      :aria-current="isCurrentRoute(item.to) ? 'page' : undefined"
      :class="linkClasses(item.to)"
    >
      <FontAwesomeIcon
        :icon="isCurrentRoute(item.to) ? item.solidIcon : item.lightIcon"
        class="h-6 w-8 shrink-0"
        aria-hidden="true"
      />
      {{ t(item.name) }}
    </router-link>
  </li>
  <li
    v-for="section in menuSections"
    :key="section.id"
    class="mt-1"
    :data-testid="`side-menu-section-${section.id}`"
  >
    <p class="text-tertiary-neutral px-3 pt-5 pb-1 text-sm leading-4 font-normal uppercase">
      {{ t(section.label) }}
    </p>
    <ul role="list" class="mt-0.5 space-y-1" :aria-label="t(section.label)">
      <li v-for="item in section.items" :key="item.to">
        <router-link
          :to="`/${item.to}`"
          :aria-current="isCurrentRoute(item.to) ? 'page' : undefined"
          :class="linkClasses(item.to)"
        >
          <FontAwesomeIcon
            :icon="isCurrentRoute(item.to) ? item.solidIcon : item.lightIcon"
            class="h-6 w-8 shrink-0"
            aria-hidden="true"
          />
          {{ t(item.name) }}
        </router-link>
      </li>
    </ul>
  </li>
</template>
