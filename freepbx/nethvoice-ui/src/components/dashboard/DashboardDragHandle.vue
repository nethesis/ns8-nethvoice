<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeTooltip } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faGripVertical } from '@fortawesome/free-solid-svg-icons'
import type { CardMoveDirection } from '@/lib/dashboard/layout'

const { card, dragging = false } = defineProps<{ card: string; dragging?: boolean }>()

const emit = defineEmits<{ grab: [event: PointerEvent]; move: [direction: CardMoveDirection] }>()

const { t } = useI18n()

const grip = useTemplateRef<HTMLElement>('grip')

let tooltip: { hide: () => void } | undefined

const TOOLTIP_PROPS = {
  delay: [500, 0] as [number, number],
  getReferenceClientRect: () => grip.value?.getBoundingClientRect() ?? new DOMRect(),
  onCreate: (instance: { hide: () => void }) => {
    tooltip = instance
  },
  onShow: () => {
    if (dragging) {
      return false
    }
  },
}

watch(
  () => dragging,
  (isDragging) => {
    if (isDragging) {
      tooltip?.hide()
    }
  },
)

const KEY_DIRECTIONS: Record<string, CardMoveDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'previous',
  ArrowRight: 'next',
}

function onKeydown(event: KeyboardEvent) {
  const direction = KEY_DIRECTIONS[event.key]

  if (direction !== undefined && !dragging) {
    event.preventDefault()
    emit('move', direction)
  }
}

function onTouchMove(event: TouchEvent) {
  if (dragging) {
    event.preventDefault()
  }
}
</script>

<template>
  <NeTooltip trigger-event="mouseenter focus" placement="top" :tippy-props="TOOLTIP_PROPS">
    <template #trigger>
      <span class="flex">
        <button
          type="button"
          :class="[
            'peer focus-visible:ring-primary-500 dark:focus-visible:ring-primary-300 absolute inset-x-0 top-0 h-14 touch-manipulation select-none focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset sm:rounded-t-lg',
            dragging ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing',
          ]"
          :aria-label="t('dashboard.move_card', { card })"
          data-testid="drag-handle"
          @pointerdown="emit('grab', $event)"
          @keydown="onKeydown"
          @touchmove="onTouchMove"
        />
        <span
          ref="grip"
          :class="[
            'peer-hover:text-primary-neutral peer-focus-visible:text-primary-neutral pointer-events-none absolute top-6 right-4 flex sm:right-6',
            dragging ? 'text-primary-neutral' : 'text-secondary-neutral',
          ]"
        >
          <FontAwesomeIcon :icon="faGripVertical" class="size-4" aria-hidden="true" />
        </span>
      </span>
    </template>
    <template #content>{{ t('dashboard.drag_to_reorder') }}</template>
  </NeTooltip>
</template>
