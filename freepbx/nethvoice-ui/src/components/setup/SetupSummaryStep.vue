<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import { NeInlineNotification, NeModal, NeSpinner } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleInfo, faCheck } from '@fortawesome/free-solid-svg-icons'
import SetupStepLayout from './SetupStepLayout.vue'
import SetupSummarySection from './SetupSummarySection.vue'
import BrandLogo from '@/components/shell/BrandLogo.vue'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useOutboundRouteLabels } from '@/composables/useOutboundRouteLabels'
import { useInboundRouteLabels } from '@/composables/useInboundRouteLabels'
import { usePbxLanguages } from '@/queries/settings/system'
import { useUsers } from '@/queries/users/users'
import { useTrunks } from '@/queries/trunks/trunks'
import { useGateways } from '@/queries/trunks/gateways'
import { useInboundRoutes } from '@/queries/routes/inbound'
import { useOutboundRoutes } from '@/queries/routes/outbound'
import { getCountryLabel } from '@/lib/settings/system'
import { countConfiguredUsers } from '@/lib/users/users'
import { getTrunkManagement, getVoipTrunks } from '@/lib/trunks/trunks'
import {
  getGatewayDisplayName,
  getGatewayStatus,
  getGatewayTrunkIds,
  type Gateway,
} from '@/lib/trunks/gateways'
import { sortInboundRoutes, type InboundRoute } from '@/lib/routes/inbound'
import { getRouteTrunkState, isOutboundTrunk } from '@/lib/routes/outbound'
import { getLanguageName, getSummaryWarnings } from '@/lib/setup/summary'
import { LEGACY_FINAL_STEP } from '@/lib/setup/steps'
import { postWizardState, WIZARD_STATE_KEY } from '@/lib/setup/wizard'
import { useSetupStore } from '@/stores/setup'
import { usePbxCountry } from '@/queries/setup/pbxCountry'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { describeError } from '@/stores/notifications'
import {
  isSetupCompletedError,
  useSetupGuard,
  withoutSetupCompletedError,
} from '@/composables/useSetupGuard'

const { t, locale } = useI18n()
const router = useRouter()
const queryCache = useQueryCache()
const setupStore = useSetupStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { readSetupInProgress } = useSetupGuard()
const { getRouteTitle } = useOutboundRouteLabels()
const { getRouteName, describeDestination } = useInboundRouteLabels()

const { state: languagesState, refetch: refetchLanguages } = usePbxLanguages()
const { state: usersState, refetch: refetchUsers } = useUsers()
const { state: trunksState, refetch: refetchTrunks } = useTrunks()
const { state: gatewaysState, refetch: refetchGateways } = useGateways()
const { state: inboundState, refetch: refetchInbound } = useInboundRoutes()
const { state: outboundState, refetch: refetchOutbound } = useOutboundRoutes()

const isFinishModalShown = ref(false)
const finishDescriptionRef = useTemplateRef<HTMLElement>('finishDescriptionRef')

const { country } = usePbxCountry({ remember: false })

useFocusReturn(() => isFinishModalShown.value)

const configuredUsers = computed(() =>
  usersState.value.data ? countConfiguredUsers(usersState.value.data) : undefined,
)

const gateways = computed(() => gatewaysState.value.data ?? [])

const voipTrunks = computed(() =>
  trunksState.value.data && gatewaysState.value.data
    ? getVoipTrunks(trunksState.value.data, getGatewayTrunkIds(gatewaysState.value.data)).filter(
        (trunk) => getTrunkManagement(trunk) !== 'voice_agents',
      )
    : undefined,
)

const inboundRoutes = computed(() =>
  sortInboundRoutes(inboundState.value.data ?? [], 'number', false, () => ''),
)

const describeInboundRoute = (route: InboundRoute) =>
  [route.description ? getRouteName(route) : '', describeDestination(route.destination)]
    .filter(Boolean)
    .join(', ') || '-'

const isGatewayDisabled = (gateway: Gateway) =>
  getGatewayStatus(gateway, trunksState.value.data, undefined) === 'disabled'

const isRouteTrunkDisabled = (trunkId: number) =>
  getRouteTrunkState(trunkId, trunksState.value.data) === 'disabled'

const outboundRoutesWithUnusableTrunks = computed(() => {
  const trunks = trunksState.value.data

  return trunks && outboundState.value.data
    ? outboundState.value.data.filter(
        (route) =>
          route.trunks.length > 0 &&
          route.trunks.every((trunk) => getRouteTrunkState(trunk.id, trunks) !== 'active'),
      ).length
    : undefined
})

const warnings = computed(() =>
  getSummaryWarnings({
    usersWithExtension: configuredUsers.value,
    usableTrunks: trunksState.value.data?.filter(isOutboundTrunk).length,
    inboundRoutes: inboundState.value.data?.length,
    outboundRoutes: outboundState.value.data?.length,
    outboundRoutesWithoutTrunks: outboundState.value.data?.filter(
      (route) => route.trunks.length === 0,
    ).length,
    outboundRoutesWithUnusableTrunks: outboundRoutesWithUnusableTrunks.value,
  }),
)

const {
  mutate: completeSetupMutate,
  isLoading: completing,
  error: completeSetupError,
} = useMutation({
  mutation: async () => {
    try {
      await readSetupInProgress()
    } catch (error) {
      if (isSetupCompletedError(error)) {
        setupStore.reset()
      }
      throw error
    }
    await postWizardState(LEGACY_FINAL_STEP, false)
    setupStore.reset()
    await queryCache.invalidateQueries({ key: [WIZARD_STATE_KEY] }).catch(() => undefined)
    await router.replace({ name: 'dashboard' })
  },
})

const completionError = computed(() => withoutSetupCompletedError(completeSetupError.value))

function retryTrunks() {
  if (trunksState.value.error) {
    refetchTrunks()
  }

  if (gatewaysState.value.error) {
    refetchGateways()
  }
}

function askToCompleteSetup() {
  if (!completing.value) {
    isFinishModalShown.value = true
  }
}

function focusFinishCancel() {
  setTimeout(() => {
    const buttons = finishDescriptionRef.value?.closest('form')?.querySelectorAll('button')
    buttons?.[buttons.length - 1]?.focus()
  })
}

function completeSetup() {
  if (completing.value) {
    return
  }
  isFinishModalShown.value = false
  completeSetupMutate()
}
</script>

<template>
  <SetupStepLayout
    step-id="summary"
    :title="t('setup.summary.title')"
    :description="t('setup.summary.description')"
    :next-label="t('setup.summary.finish_setup')"
    :next-loading="completing"
    hide-next-icon
    :next-prefix-icon="faCheck"
    :inert="completing || undefined"
    @next="askToCompleteSetup"
  >
    <div class="flex flex-col gap-8">
      <NeInlineNotification
        v-if="warnings.length"
        kind="warning"
        :title="t('setup.summary.warnings_title')"
        class="max-w-3xl"
      >
        <template #description>
          <ul class="list-inside list-disc">
            <li v-for="warning in warnings" :key="warning">
              {{ t(`setup.summary.warning.${warning}`) }}
            </li>
          </ul>
        </template>
      </NeInlineNotification>
      <SetupSummarySection
        :title="`1. ${t('setup.system.title')}`"
        :loading="languagesState.status === 'pending'"
        :error="languagesState.error"
        :has-data="languagesState.data !== undefined"
        @retry="refetchLanguages()"
      >
        <p>
          <span class="text-primary-neutral font-medium">{{ t('setup.system.pbx_country') }}:</span>
          {{ country ? getCountryLabel(country, locale) : t('setup.summary.not_set') }}
        </p>
        <p>
          <span class="text-primary-neutral font-medium"
            >{{ t('setup.system.pbx_language') }}:</span
          >
          {{
            languagesState.data?.defaultLanguage
              ? getLanguageName(languagesState.data.defaultLanguage, locale)
              : t('setup.summary.not_set')
          }}
        </p>
      </SetupSummarySection>
      <SetupSummarySection
        :title="`2. ${t('setup.summary.extensions')}`"
        :loading="usersState.status === 'pending'"
        :error="usersState.error"
        :has-data="usersState.data !== undefined"
        @retry="refetchUsers()"
      >
        <p>
          {{
            t('setup.summary.users_with_extension', {
              configured: configuredUsers ?? 0,
              total: usersState.data?.length ?? 0,
            })
          }}
        </p>
        <p class="flex items-center gap-2">
          <FontAwesomeIcon
            :icon="faCircleInfo"
            class="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400"
            aria-hidden="true"
          />
          {{ t('setup.summary.users_defaults') }}
        </p>
      </SetupSummarySection>
      <SetupSummarySection
        :title="`3. ${t('setup.trunks.title')}`"
        :loading="trunksState.status === 'pending' || gatewaysState.status === 'pending'"
        :error="trunksState.error ?? gatewaysState.error"
        :has-data="voipTrunks !== undefined"
        @retry="retryTrunks"
      >
        <div class="flex flex-col gap-1" data-testid="setup-summary-voip-trunks">
          <h3 class="text-secondary-neutral font-medium">{{ t('trunks.voip_trunks') }}</h3>
          <ul v-if="voipTrunks?.length">
            <li v-for="trunk in voipTrunks" :key="trunk.id" class="flex flex-wrap gap-x-2">
              <span class="text-primary-neutral font-medium wrap-break-word">{{ trunk.name }}</span>
              <span v-if="trunk.phoneNumber" class="wrap-break-word">{{ trunk.phoneNumber }}</span>
              <span v-if="trunk.disabled" class="text-tertiary-neutral">
                ({{ t('common.disabled') }})
              </span>
            </li>
          </ul>
          <p v-else>{{ t('setup.summary.no_voip_trunks') }}</p>
        </div>
        <div class="mt-2 flex flex-col gap-1" data-testid="setup-summary-physical-trunks">
          <h3 class="text-secondary-neutral font-medium">{{ t('trunks.physical_trunks') }}</h3>
          <ul v-if="gateways.length">
            <li v-for="gateway in gateways" :key="gateway.id" class="wrap-break-word">
              <span class="text-primary-neutral font-medium">{{
                getGatewayDisplayName(gateway)
              }}</span
              >{{ gateway.ipAddress ? ` ${gateway.ipAddress}` : ''
              }}<span v-if="isGatewayDisabled(gateway)" class="text-tertiary-neutral">{{
                ` (${t('common.disabled')})`
              }}</span>
            </li>
          </ul>
          <p v-else>{{ t('setup.summary.no_physical_trunks') }}</p>
        </div>
      </SetupSummarySection>
      <SetupSummarySection
        :title="`4. ${t('setup.inbound_routes.title')}`"
        :loading="inboundState.status === 'pending'"
        :error="inboundState.error"
        :has-data="inboundState.data !== undefined"
        @retry="refetchInbound()"
      >
        <ul v-if="inboundRoutes.length">
          <li v-for="route in inboundRoutes" :key="route.id" class="wrap-break-word">
            <span class="text-primary-neutral font-medium"
              >{{ route.description || getRouteName(route) }}:</span
            >
            {{ describeInboundRoute(route) }}
          </li>
        </ul>
        <p v-else>{{ t('setup.summary.no_inbound_routes') }}</p>
      </SetupSummarySection>
      <SetupSummarySection
        :title="`5. ${t('setup.outbound_routes.title')}`"
        :loading="outboundState.status === 'pending'"
        :error="outboundState.error"
        :has-data="outboundState.data !== undefined"
        @retry="refetchOutbound()"
      >
        <ul v-if="outboundState.data?.length">
          <li v-for="route in outboundState.data" :key="route.id" class="wrap-break-word">
            <span class="text-primary-neutral font-medium">{{ getRouteTitle(route) }}:</span>
            {{ route.trunks.length ? '' : t('routes.no_trunks')
            }}<span v-for="(trunk, index) in route.trunks" :key="trunk.id"
              >{{ index > 0 ? ', ' : '' }}{{ trunk.name
              }}<span v-if="isRouteTrunkDisabled(trunk.id)" class="text-tertiary-neutral">{{
                ` (${t('common.disabled')})`
              }}</span></span
            >
          </li>
        </ul>
        <p v-else>{{ t('setup.summary.no_outbound_routes') }}</p>
      </SetupSummarySection>
      <NeInlineNotification
        v-if="completionError"
        kind="error"
        :title="t('setup.summary.cannot_complete_setup')"
        :description="describeError(completionError, { serverDetail: false })"
        class="max-w-3xl"
      />
    </div>
  </SetupStepLayout>
  <NeModal
    :visible="isFinishModalShown"
    kind="warning"
    :title="t('setup.summary.finish_setup')"
    :primary-label="t('setup.summary.finish')"
    :cancel-label="t('common.cancel')"
    :close-aria-label="t('common.close')"
    @close="isFinishModalShown = false"
    @primary-click="completeSetup"
    @show="focusFinishCancel"
  >
    <p ref="finishDescriptionRef">
      {{
        t('setup.summary.finish_setup_description', {
          brand: runtimeConfigStore.config.brandName,
        })
      }}
    </p>
  </NeModal>
  <Teleport to="body">
    <div
      v-if="completing"
      class="elevation-1 fixed inset-0 z-100 flex flex-col items-center justify-center gap-10"
      role="status"
      aria-live="polite"
    >
      <NeSpinner size="8" />
      <BrandLogo class="h-12 w-auto" />
      <p class="text-secondary-neutral text-sm">
        {{ t('setup.summary.completing', { brand: runtimeConfigStore.config.brandName }) }}
      </p>
    </div>
  </Teleport>
</template>
