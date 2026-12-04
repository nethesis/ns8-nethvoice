<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeButton } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { useRouter } from 'vue-router'
import { faCirclePlus } from '@fortawesome/free-solid-svg-icons'
import { getVisualPlanLocation, type InboundRoutesVariant } from '@/lib/routes/inbound'
import { usePermissions } from '@/queries/permissions/me'

const {
  kind = 'primary',
  size = 'md',
  variant = 'admin',
} = defineProps<{
  kind?: 'primary' | 'secondary'
  size?: 'md' | 'lg'
  variant?: InboundRoutesVariant
}>()

const { canWrite } = usePermissions()
const router = useRouter()

function createRoute() {
  router.push(getVisualPlanLocation(undefined, variant))
}
</script>

<template>
  <NeButton
    v-if="canWrite('routes')"
    :kind="kind"
    :size="size"
    class="shrink-0"
    @click="createRoute"
  >
    <template #prefix>
      <FontAwesomeIcon :icon="faCirclePlus" class="h-4 w-4" aria-hidden="true" />
    </template>
    {{ $t('routes.create_route') }}
  </NeButton>
</template>
