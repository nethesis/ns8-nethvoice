<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import SetupStepLayout from './SetupStepLayout.vue'
import CreateInboundRouteButton from '@/components/routes/CreateInboundRouteButton.vue'
import InboundRoutesTable from '@/components/routes/InboundRoutesTable.vue'
import { useSetupNavigation } from '@/composables/useSetupNavigation'
import { usePermissions } from '@/queries/permissions/me'

const { advancing, goToNextStep } = useSetupNavigation('inbound-routes')
const { isSuperadmin } = usePermissions()
</script>

<template>
  <SetupStepLayout
    step-id="inbound-routes"
    :title="$t('setup.inbound_routes.title')"
    :next-loading="advancing"
    @next="goToNextStep()"
  >
    <template #description>
      <p class="text-secondary-neutral max-w-3xl">
        {{ $t('setup.inbound_routes.description_line_1') }}<br />
        {{ $t('setup.inbound_routes.description_line_2') }}
      </p>
    </template>
    <template v-if="isSuperadmin" #actions>
      <CreateInboundRouteButton kind="secondary" size="md" />
    </template>
    <InboundRoutesTable />
  </SetupStepLayout>
</template>
