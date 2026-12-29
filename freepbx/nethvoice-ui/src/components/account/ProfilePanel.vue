<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeButton, NeCard, NeDropdown, NeFormItemLabel } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleMinus, faPenToSquare } from '@fortawesome/free-solid-svg-icons'
import AccountAvatar from '@/components/account/AccountAvatar.vue'
import ChangePictureDrawer from '@/components/account/ChangePictureDrawer.vue'
import RemoveAvatarModal from '@/components/account/RemoveAvatarModal.vue'
import { useAccountRole } from '@/composables/useAccountRole'
import { useAccountAvatar } from '@/queries/account/avatar'
import { useLoginStore } from '@/stores/login'

const { t } = useI18n()
const loginStore = useLoginStore()
const roleLabel = useAccountRole()
const { hasAvatar } = useAccountAvatar()

const isChangePictureDrawerShown = ref(false)
const isRemoveAvatarModalShown = ref(false)

const kebabMenuItems = computed(() => [
  {
    id: 'removePicture',
    label: t('account.remove_picture'),
    icon: faCircleMinus,
    action: () => {
      isRemoveAvatarModalShown.value = true
    },
    disabled: !hasAvatar.value,
  },
])
</script>

<template>
  <div class="space-y-7">
    <NeCard data-testid="profile-picture">
      <div class="flex items-center justify-between gap-4">
        <AccountAvatar size="3xl" />
        <div class="flex shrink-0 items-center gap-2">
          <NeButton kind="secondary" size="lg" @click="isChangePictureDrawerShown = true">
            <template #prefix>
              <FontAwesomeIcon :icon="faPenToSquare" class="size-4" aria-hidden="true" />
            </template>
            {{ t('account.change_picture') }}
          </NeButton>
          <NeDropdown
            :items="kebabMenuItems"
            :align-to-right="true"
            :open-menu-aria-label="t('account.picture_actions')"
          />
        </div>
      </div>
    </NeCard>
    <div>
      <NeFormItemLabel>{{ t('account.username') }}</NeFormItemLabel>
      <div data-testid="account-username">{{ loginStore.username }}</div>
    </div>
    <div v-if="roleLabel">
      <NeFormItemLabel>{{ t('account.access') }}</NeFormItemLabel>
      <div data-testid="account-access">{{ roleLabel }}</div>
    </div>
  </div>
  <ChangePictureDrawer
    :is-shown="isChangePictureDrawerShown"
    @close="isChangePictureDrawerShown = false"
  />
  <RemoveAvatarModal
    :visible="isRemoveAvatarModalShown"
    @close="isRemoveAvatarModalShown = false"
  />
</template>
