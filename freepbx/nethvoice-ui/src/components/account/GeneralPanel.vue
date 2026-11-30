<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeButton, NeInlineNotification, NeListbox, NeSkeleton } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleCheck, faCircleXmark, faKey } from '@fortawesome/free-solid-svg-icons'
import ChangePasswordDrawer from '@/components/account/ChangePasswordDrawer.vue'
import DisableTwoFactorModal from '@/components/account/DisableTwoFactorModal.vue'
import EnableTwoFactorDrawer from '@/components/account/EnableTwoFactorDrawer.vue'
import LoadError from '@/components/common/LoadError.vue'
import { setLocale, SUPPORTED_LOCALES } from '@/i18n'
import { getLanguageLabel } from '@/lib/settings/system'
import { useOwnPasswordStatus } from '@/queries/account/password'
import { useTwoFactorStatus } from '@/queries/account/twoFactor'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { t, locale } = useI18n({ useScope: 'global' })
const loginStore = useLoginStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state, refetch } = useTwoFactorStatus()
const { state: passwordState } = useOwnPasswordStatus()

const isShownChangePasswordDrawer = ref(false)
const isShownEnableDrawer = ref(false)
const isShownDisableModal = ref(false)

const enabled = computed(() => state.value.data === true)
const passwordChangeDisabled = computed(() => passwordState.value.data?.manageable === false)

const languageOptions = SUPPORTED_LOCALES.map((item) => ({
  id: item,
  label: getLanguageLabel(item),
}))

const uiLanguage = computed({
  get: () => locale.value,
  set: (value: string) => setLocale(value, loginStore.username),
})
</script>

<template>
  <div>
    <div class="flex max-w-186 flex-col gap-8">
      <section aria-labelledby="ui-language-heading" class="flex flex-col gap-6 lg:flex-row">
        <h4
          id="ui-language-heading"
          class="text-primary-neutral w-75 shrink-0 text-base font-medium"
        >
          {{ t('account.ui_language') }}
        </h4>
        <div class="w-full max-w-105 min-w-0">
          <NeListbox
            v-model="uiLanguage"
            :label="t('account.language')"
            :options="languageOptions"
            :no-options-label="t('ne_combobox.no_options_label')"
            :optional-label="t('common.optional')"
          />
        </div>
      </section>
      <hr class="border-gray-200 dark:border-gray-700" />
      <section aria-labelledby="change-password-heading" class="flex flex-col gap-6 lg:flex-row">
        <h4
          id="change-password-heading"
          class="text-primary-neutral w-75 shrink-0 text-base font-medium"
        >
          {{ t('account.change_password') }}
        </h4>
        <div class="min-w-0 flex-1">
          <NeInlineNotification
            v-if="passwordChangeDisabled"
            kind="info"
            :title="t('account.password_change_disabled')"
            :description="t('account.password_change_disabled_external_description')"
            data-testid="password-change-disabled"
          />
          <NeButton v-else kind="secondary" size="lg" @click="isShownChangePasswordDrawer = true">
            <template #prefix>
              <FontAwesomeIcon :icon="faKey" class="size-4" aria-hidden="true" />
            </template>
            {{ t('account.change_password') }}
          </NeButton>
        </div>
      </section>
      <hr class="border-gray-200 dark:border-gray-700" />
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
    <ChangePasswordDrawer
      :is-shown="isShownChangePasswordDrawer"
      @close="isShownChangePasswordDrawer = false"
    />
    <EnableTwoFactorDrawer :is-shown="isShownEnableDrawer" @close="isShownEnableDrawer = false" />
    <DisableTwoFactorModal :visible="isShownDisableModal" @close="isShownDisableModal = false" />
  </div>
</template>
