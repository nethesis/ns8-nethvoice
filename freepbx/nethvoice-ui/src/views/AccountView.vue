<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeButton, NeSkeleton } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleCheck, faCircleXmark } from '@fortawesome/free-solid-svg-icons'
import DisableTwoFactorModal from '@/components/account/DisableTwoFactorModal.vue'
import EnableTwoFactorDrawer from '@/components/account/EnableTwoFactorDrawer.vue'
import LoadError from '@/components/common/LoadError.vue'
import { useTwoFactorStatus } from '@/queries/account/twoFactor'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { t } = useI18n()
const loginStore = useLoginStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state, refetch } = useTwoFactorStatus()

const isShownEnableDrawer = ref(false)
const isShownDisableModal = ref(false)

const enabled = computed(() => state.value.data === true)
</script>

<template>
  <div>
    <div class="mb-8 flex max-w-186 flex-col gap-2">
      <h1 class="text-primary-neutral text-2xl font-medium">{{ t('account.title') }}</h1>
      <p class="text-secondary-neutral">
        {{ t('account.description', { name: loginStore.username }) }}
      </p>
    </div>
    <div class="flex max-w-186 flex-col gap-8">
      <section aria-labelledby="two-factor-heading" class="flex flex-col gap-6 pb-8 lg:flex-row">
        <h4
          id="two-factor-heading"
          class="text-primary-neutral w-75 shrink-0 text-base font-medium"
        >
          {{ t('account.two_factor.title') }}
        </h4>
        <div class="flex min-w-0 flex-1 flex-col gap-4">
          <NeSkeleton v-if="state.status === 'pending'" :lines="3" />
          <LoadError
            v-else-if="state.status === 'error' && state.data === undefined"
            :error="state.error"
            :title="t('account.two_factor.cannot_load')"
            @retry="refetch()"
          />
          <template v-else>
            <span class="flex items-center gap-2" data-testid="two-factor-status">
              <FontAwesomeIcon
                :icon="enabled ? faCircleCheck : faCircleXmark"
                :class="['size-4 shrink-0', enabled ? 'text-icon-enabled' : 'text-icon-neutral']"
                aria-hidden="true"
              />
              {{ enabled ? t('common.enabled') : t('common.disabled') }}
            </span>
            <p class="text-secondary-neutral">
              {{
                enabled
                  ? t('account.two_factor.enabled_description', {
                      cti: runtimeConfigStore.config.ctiProductName,
                    })
                  : t('account.two_factor.disabled_state_description', {
                      cti: runtimeConfigStore.config.ctiProductName,
                    })
              }}
            </p>
            <div>
              <NeButton
                v-if="enabled"
                kind="secondary"
                size="lg"
                @click="isShownDisableModal = true"
              >
                {{ t('account.two_factor.disable_two_factor') }}
              </NeButton>
              <NeButton v-else kind="secondary" size="lg" @click="isShownEnableDrawer = true">
                {{ t('account.two_factor.enable_two_factor') }}
              </NeButton>
            </div>
          </template>
        </div>
      </section>
    </div>
    <EnableTwoFactorDrawer :is-shown="isShownEnableDrawer" @close="isShownEnableDrawer = false" />
    <DisableTwoFactorModal :visible="isShownDisableModal" @close="isShownDisableModal = false" />
  </div>
</template>
