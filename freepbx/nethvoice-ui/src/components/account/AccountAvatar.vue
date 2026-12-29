<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { NeAvatar, type AvatarSize } from '@nethesis/vue-components'
import { useAccountAvatar } from '@/queries/account/avatar'
import { useLoginStore } from '@/stores/login'

const { size = 'md' } = defineProps<{ size?: AvatarSize }>()

const loginStore = useLoginStore()
const { url } = useAccountAvatar()

const initial = computed(() => loginStore.username.charAt(0).toUpperCase())
</script>

<template>
  <NeAvatar
    :key="url ?? 'initial'"
    :size="size"
    :initials="initial"
    :img="url ?? ''"
    aria-hidden="true"
    data-testid="account-avatar"
  />
</template>
