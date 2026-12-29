<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NeButton, NeEmptyState } from '@nethesis/vue-components'
import { faBan } from '@fortawesome/free-solid-svg-icons'
import PageTitle from '@/components/common/PageTitle.vue'
import type { NamedRoute } from '@/lib/setup/guard'

const props = defineProps<{ fallback: NamedRoute }>()

const route = useRoute()
const router = useRouter()
const fallbackTitleKey = computed(() => router.resolve(props.fallback).meta.titleKey ?? '')
</script>

<template>
  <div data-testid="restricted-page">
    <PageTitle v-if="route.meta.titleKey" class="mb-7">{{ $t(route.meta.titleKey) }}</PageTitle>
    <NeEmptyState
      :title="$t('permissions.restricted_title')"
      :description="$t('permissions.restricted_description')"
      :icon="faBan"
    >
      <NeButton kind="primary" size="lg" @click="router.push(fallback)">
        {{ $t('permissions.go_to_section', { section: $t(fallbackTitleKey) }) }}
      </NeButton>
    </NeEmptyState>
  </div>
</template>
