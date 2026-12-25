<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeInlineNotification,
  NeListbox,
  NeRadioSelection,
  NeSkeleton,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCircleCheck,
  faCircleXmark,
  faDesktop,
  faKey,
  faMoon,
  faSun,
} from '@fortawesome/free-solid-svg-icons'
import ChangePasswordDrawer from '@/components/account/ChangePasswordDrawer.vue'
import DisableTwoFactorModal from '@/components/account/DisableTwoFactorModal.vue'
import EnableTwoFactorDrawer from '@/components/account/EnableTwoFactorDrawer.vue'
import ProfilePanel from '@/components/account/ProfilePanel.vue'
import FormLayout from '@/components/common/FormLayout.vue'
import LoadError from '@/components/common/LoadError.vue'
import { setLocale, SUPPORTED_LOCALES } from '@/i18n'
import { getLanguageLabel } from '@/lib/settings/system'
import { useOwnPasswordStatus } from '@/queries/account/password'
import { useTwoFactorStatus } from '@/queries/account/twoFactor'
import { useMe } from '@/queries/permissions/me'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { isTheme, useThemeStore } from '@/stores/theme'

const { t, locale } = useI18n({ useScope: 'global' })
const loginStore = useLoginStore()
const runtimeConfigStore = useRuntimeConfigStore()
const themeStore = useThemeStore()
const { state, refetch } = useTwoFactorStatus()
const { state: passwordState } = useOwnPasswordStatus()
const { state: meState } = useMe()

const isShownChangePasswordDrawer = ref(false)
const isShownEnableDrawer = ref(false)
const isShownDisableModal = ref(false)

const enabled = computed(() => state.value.data?.enabled === true)
const required = computed(() => state.value.data?.required === true)
const passwordChangeDisabled = computed(() => passwordState.value.data?.manageable === false)

const languageOptions = SUPPORTED_LOCALES.map((item) => ({
  id: item,
  label: getLanguageLabel(item),
}))

const uiLanguage = computed({
  get: () => locale.value,
  set: (value: string) => setLocale(value, loginStore.username),
})

const themeOptions = computed(() => [
  { id: 'light', label: t('account.theme_light'), icon: faSun },
  { id: 'dark', label: t('account.theme_dark'), icon: faMoon },
  { id: 'system', label: t('account.theme_system'), icon: faDesktop },
])

const uiTheme = computed({
  get: () => themeStore.theme,
  set: (value: string) => {
    if (isTheme(value) && value !== themeStore.theme) {
      themeStore.setTheme(value)
    }
  },
})
</script>

<template>
  <div>
    <div class="max-w-3xl space-y-8">
      <FormLayout :title="t('account.ui_language')" small-heading>
        <NeListbox
          v-model="uiLanguage"
          :label="t('account.language')"
          :options="languageOptions"
          :no-options-label="t('ne_combobox.no_options_label')"
          :optional-label="t('common.optional')"
        />
      </FormLayout>
      <hr class="border-gray-200 dark:border-gray-700" />
      <FormLayout :title="t('account.ui_theme')" small-heading>
        <NeRadioSelection
          v-model="uiTheme"
          card
          :label="t('account.theme')"
          :options="themeOptions"
          grid-style="grid-cols-1 gap-3 sm:grid-cols-3 md:grid-cols-1"
          data-testid="theme-picker"
        />
      </FormLayout>
      <hr class="border-gray-200 dark:border-gray-700" />
      <FormLayout :title="t('account.profile')" small-heading>
        <ProfilePanel />
      </FormLayout>
      <hr class="border-gray-200 dark:border-gray-700" />
      <FormLayout :title="t('account.change_password')" small-heading>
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
      </FormLayout>
      <hr class="border-gray-200 dark:border-gray-700" />
      <FormLayout :title="t('account.two_factor.title')" small-heading>
        <div class="flex flex-col gap-4">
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
            <p v-if="required" class="text-secondary-neutral" data-testid="two-factor-required">
              {{
                meState.data?.administrator
                  ? t('account.two_factor.required_administrator', {
                      brand: runtimeConfigStore.config.brandName,
                    })
                  : t('account.two_factor.required_by_administrator', {
                      brand: runtimeConfigStore.config.brandName,
                    })
              }}
            </p>
            <div v-if="!(enabled && required)">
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
      </FormLayout>
    </div>
    <ChangePasswordDrawer
      :is-shown="isShownChangePasswordDrawer"
      @close="isShownChangePasswordDrawer = false"
    />
    <EnableTwoFactorDrawer :is-shown="isShownEnableDrawer" @close="isShownEnableDrawer = false" />
    <DisableTwoFactorModal :visible="isShownDisableModal" @close="isShownDisableModal = false" />
  </div>
</template>
