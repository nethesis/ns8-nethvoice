<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import OutboundRoutesTable from './OutboundRoutesTable.vue'
</script>

<template>
  <div>
    <p class="text-secondary-neutral mb-8 max-w-2xl">
      {{ $t('routes.outbound_description') }}
    </p>
    <OutboundRoutesTable />
  </div>
</template>
