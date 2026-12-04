<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeInlineNotification } from '@nethesis/vue-components'
</script>

<template>
  <NeInlineNotification
    kind="info"
    data-testid="read-only-notice"
    :title="$t('permissions.read_only_title')"
    :description="$t('permissions.read_only_description')"
  />
</template>
