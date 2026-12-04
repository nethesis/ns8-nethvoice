<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeLink, NeSkeleton } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faAngleRight } from '@fortawesome/free-solid-svg-icons'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'

const {
  section,
  to = undefined,
  current = undefined,
  loading = false,
} = defineProps<{
  section: string
  to?: RouteLocationRaw
  current?: string
  loading?: boolean
}>()

const { t } = useI18n()
</script>

<template>
  <nav :aria-label="t('common.breadcrumb')" class="mb-7">
    <ol class="flex min-w-0 items-center gap-2 text-xs">
      <li class="shrink-0">
        <RouterLink v-if="to" v-slot="{ href, navigate }" :to="to" custom>
          <NeLink :href="href" @click="navigate">
            {{ section }}
          </NeLink>
        </RouterLink>
        <span v-else>
          {{ section }}
        </span>
      </li>
      <li aria-hidden="true" class="text-tertiary-neutral flex shrink-0">
        <FontAwesomeIcon :icon="faAngleRight" class="size-3" />
      </li>
      <li aria-current="page" class="text-tertiary-neutral min-w-0 truncate">
        <NeSkeleton v-if="loading" size="sm" class="w-32" />
        <template v-else>
          {{ current || '-' }}
        </template>
      </li>
    </ol>
  </nav>
</template>
