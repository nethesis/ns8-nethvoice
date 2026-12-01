<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, useTemplateRef, watch, type ComponentPublicInstance } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import SetupStepLayout from './SetupStepLayout.vue'
import CreateInboundRouteButton from '@/components/routes/CreateInboundRouteButton.vue'
import InboundRoutesTable from '@/components/routes/InboundRoutesTable.vue'
import { useSetupNavigation } from '@/composables/useSetupNavigation'
import { useInboundRoutes } from '@/queries/routes/inbound'
import { SETUP_INBOUND_ROUTE_EDITOR_ROUTE } from '@/lib/setup/guard'

const route = useRoute()
const { advancing, goToNextStep } = useSetupNavigation('inbound-routes')
const { state } = useInboundRoutes()
const editorDialog = useTemplateRef<HTMLElement>('editorDialog')
const headerCreateButton = useTemplateRef<ComponentPublicInstance>('headerCreateButton')
const stepLayout = useTemplateRef<InstanceType<typeof SetupStepLayout>>('stepLayout')

const isEditorOpen = computed(() => route.name === SETUP_INBOUND_ROUTE_EDITOR_ROUTE)

const hasRoutes = computed(() => (state.value.data ?? []).length > 0)

let returnFocus: HTMLElement | null = null

watch(
  isEditorOpen,
  (open) => {
    if (open && document.activeElement instanceof HTMLElement) {
      returnFocus = document.activeElement
    }
  },
  { flush: 'sync' },
)

function focusEditor() {
  editorDialog.value?.focus()
}

function restoreFocus() {
  const createButton = headerCreateButton.value?.$el
  if (returnFocus?.isConnected) {
    returnFocus.focus()
  } else if (createButton instanceof HTMLElement) {
    createButton.focus()
  } else {
    stepLayout.value?.focusTitle()
  }
  returnFocus = null
}
</script>

<template>
  <SetupStepLayout
    ref="stepLayout"
    step-id="inbound-routes"
    :title="$t('setup.inbound_routes.title')"
    :next-loading="advancing"
    :inert="isEditorOpen"
    @next="goToNextStep()"
  >
    <template #description>
      <p class="text-secondary-neutral max-w-3xl">
        {{ $t('routes.inbound_description') }}
      </p>
    </template>
    <template v-if="hasRoutes" #actions>
      <CreateInboundRouteButton ref="headerCreateButton" variant="setup" kind="secondary" />
    </template>
    <InboundRoutesTable variant="setup">
      <template #empty-state-action>
        <CreateInboundRouteButton variant="setup" kind="secondary" size="lg" />
      </template>
    </InboundRoutesTable>
  </SetupStepLayout>
  <RouterView v-slot="{ Component }">
    <Teleport to="body">
      <Transition
        enter-active-class="transition-opacity duration-400 ease-out motion-reduce:transition-none"
        enter-from-class="opacity-0"
        leave-active-class="transition-opacity duration-350 ease-in motion-reduce:transition-none"
        leave-to-class="opacity-0"
      >
        <div
          v-if="Component"
          class="fixed inset-0 z-60 bg-gray-500/75 dark:bg-gray-700/75"
          aria-hidden="true"
          data-testid="visual-plan-backdrop"
        />
      </Transition>
      <Transition
        enter-active-class="transition duration-600 ease-out motion-reduce:transition-none"
        enter-from-class="scale-95 opacity-0"
        leave-active-class="transition duration-350 ease-in motion-reduce:transition-none"
        leave-to-class="scale-95 opacity-0"
        @enter="focusEditor"
        @after-leave="restoreFocus"
      >
        <div
          v-if="Component"
          ref="editorDialog"
          role="dialog"
          aria-modal="true"
          :aria-label="$t('visual_plan.title')"
          tabindex="-1"
          class="fixed inset-0 z-60 overflow-hidden bg-gray-50 focus:outline-hidden dark:bg-gray-900"
        >
          <component :is="Component" />
        </div>
      </Transition>
    </Teleport>
  </RouterView>
</template>
