<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, onMounted, ref, toRaw, watch } from 'vue'
import { cloneDeep } from 'lodash'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { NeButton, NeEmptyState, NeSkeleton } from '@nethesis/vue-components'
import { faArrowLeft, faPhoneVolume } from '@fortawesome/free-solid-svg-icons'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import {
  inboundRouteKey,
  inboundRouteKeyFromQuery,
  inboundRouteQuery,
} from '@/lib/visualplan/model'
import { leaveEditor } from '@/lib/visualplan/navigation'
import { saveVisualPlanLayout } from '@/lib/visualplan/api'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { useVisualPlanData } from '@/queries/visualplan/visualPlan'
import { usePermissions } from '@/queries/permissions/me'
import { useVisualPlanStore } from '@/stores/visualPlan'
import LoadError from '@/components/common/LoadError.vue'
import VisualPlanEditor, {
  type Breadcrumb,
  type SaveOutcome,
} from '@/components/visualplan/VisualPlanEditor.vue'
import {
  getInboundRoutesLocation,
  getVisualPlanRouteName,
  type InboundRoutesVariant,
} from '@/lib/routes/inbound'

const { variant = 'admin' } = defineProps<{ variant?: InboundRoutesVariant }>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const store = useVisualPlanStore()
const notificationsStore = useNotificationsStore()
const { canWrite } = usePermissions()
const canEdit = computed(() => canWrite('routes'))
const { state, refetch } = useVisualPlanData()
const isLarge = useMediaQuery('(min-width: 1024px)')

const loadedKey = ref<string | undefined>(undefined)
const fresh = ref(false)
const reloading = ref(false)
const pendingReload = ref<{ key: string; refs: Record<string, string> } | null>(null)

const backLocation = getInboundRoutesLocation(variant)

const breadcrumbs = computed<Breadcrumb[]>(() => [
  {
    label: variant === 'setup' ? t('setup.setup_wizard') : t('routes.title'),
    to: backLocation,
  },
  { label: t('routes.inbound_routes'), to: backLocation },
])

const routeKey = computed(() =>
  typeof route.query.route === 'string' ? inboundRouteKeyFromQuery(route.query.route) : null,
)

const notFound = computed(
  () =>
    fresh.value &&
    !reloading.value &&
    routeKey.value !== null &&
    Boolean(state.value.data) &&
    !state.value.data?.inboundRoutes.some((item) => inboundRouteKey(item) === routeKey.value),
)

const loadError = computed(() => (state.value.status === 'error' ? state.value.error : null))

onMounted(async () => {
  await refetch()
  fresh.value = true
})

watch(
  [() => state.value.data, routeKey, fresh],
  ([data, key, isFresh]) => {
    const marker = key ?? ''
    if (data && isFresh && !reloading.value && !notFound.value && loadedKey.value !== marker) {
      store.load(data, key)
      loadedKey.value = marker

      if (variant === 'setup' && !isLarge.value) {
        store.selectedIds = []
      }
    }
  },
  { immediate: true },
)

async function reload() {
  const pending = pendingReload.value
  if (!pending) {
    await refetch()
    return
  }
  reloading.value = true
  const result = await refetch()
  pendingReload.value = null
  if (result.status === 'success') {
    loadedKey.value = pending.key
    store.load(result.data, pending.key, pending.refs)
    try {
      const sent = cloneDeep(toRaw(store.positions))
      await saveVisualPlanLayout(pending.key, sent)
      store.markLayoutSaved(sent)
    } catch (error) {
      notifyLayoutError(error)
    }
  } else {
    notifyLayoutError(result.error)
  }
  reloading.value = false
}

function notifyLayoutError(error: unknown) {
  notificationsStore.createNotification({
    kind: 'error',
    title: t('visual_plan.cannot_save_layout'),
    description: describeError(error),
  })
}

async function reloadData() {
  const result = await refetch()
  if (result.status === 'success' && !store.isDirty) {
    store.load(result.data, routeKey.value)
  }
}

async function onSaved(
  savedKey: string | null,
  refs: Record<string, string>,
  outcome: SaveOutcome,
) {
  if (savedKey === null) {
    return
  }
  pendingReload.value = { key: savedKey, refs }
  reloading.value = true
  if (savedKey !== routeKey.value) {
    loadedKey.value = savedKey
    await router.replace({
      name: getVisualPlanRouteName(variant),
      query: { route: inboundRouteQuery(savedKey) },
    })
  }
  await reload()
  finish(outcome)
}

function finish(outcome: SaveOutcome) {
  void leaveEditor(router, backLocation)
  setTimeout(() => {
    notificationsStore.createNotification({
      kind: 'success',
      title: outcome.created ? t('routes.inbound_created') : t('routes.inbound_updated'),
      description: outcome.created
        ? t('routes.inbound_created_description', { name: outcome.name })
        : t('routes.inbound_updated_description', { name: outcome.name }),
    })
  }, 500)
}

function goBack() {
  void leaveEditor(router, backLocation)
}
</script>

<template>
  <div class="h-full">
    <div v-if="!canEdit && routeKey === null" class="p-6">
      <NeEmptyState
        :title="t('visual_plan.create_not_allowed')"
        :description="t('visual_plan.create_not_allowed_description')"
        :icon="faPhoneVolume"
        data-testid="visual-plan-create-not-allowed"
      >
        <NeButton kind="secondary" @click="goBack">{{
          t('visual_plan.go_to_inbound_routes')
        }}</NeButton>
      </NeEmptyState>
    </div>
    <div v-else-if="loadError && !reloading" class="space-y-6 p-6">
      <NeButton kind="tertiary" size="sm" @click="goBack">
        <template #prefix>
          <FontAwesomeIcon :icon="faArrowLeft" aria-hidden="true" />
        </template>
        {{ t('visual_plan.back_to_routes') }}
      </NeButton>
      <LoadError :error="loadError" :title="t('visual_plan.cannot_load')" @retry="reload()" />
    </div>
    <div
      v-else-if="!fresh || !state.data || (!notFound && loadedKey === undefined)"
      class="flex h-full flex-col"
    >
      <div class="border-b border-gray-200 px-4 pt-5 pb-4 sm:px-6 lg:px-8 dark:border-gray-700">
        <NeSkeleton :lines="2" class="max-w-sm" />
      </div>
      <div class="flex min-h-0 flex-1 gap-6 p-6">
        <NeSkeleton :lines="12" class="hidden w-60 lg:block" />
        <NeSkeleton :lines="6" class="flex-1" />
      </div>
      <div
        class="h-16 shrink-0 border-t border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-950"
      />
    </div>
    <div v-else-if="notFound" class="p-6">
      <NeEmptyState
        :title="t('visual_plan.route_not_found')"
        :description="t('visual_plan.route_not_found_description')"
        :icon="faPhoneVolume"
      >
        <NeButton kind="secondary" @click="goBack">{{
          t('visual_plan.go_to_inbound_routes')
        }}</NeButton>
      </NeEmptyState>
    </div>
    <VisualPlanEditor
      v-else
      :read-only="!canEdit"
      :reloading="reloading"
      :breadcrumbs="breadcrumbs"
      :back-to="backLocation"
      :back-on-escape="variant === 'setup'"
      @saved="onSaved"
      @done="finish"
      @reload="reloadData"
    />
  </div>
</template>
