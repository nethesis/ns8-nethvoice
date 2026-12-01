<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import { useObjectUrl } from '@vueuse/core'
import {
  focusElement,
  NeButton,
  NeFileInput,
  NeFormItemLabel,
  NeInlineNotification,
  NeSideDrawer,
} from '@nethesis/vue-components'
import { useFocusReturn } from '@/composables/useFocusReturn'
import {
  AVATAR_KEY,
  getPictureIssue,
  isPictureRefused,
  PICTURE_MAX_SOURCE_MB,
  PICTURE_TYPES,
  putAvatar,
  resizePicture,
} from '@/lib/account/avatar'
import { describeError, useNotificationsStore } from '@/stores/notifications'

const { isShown = false } = defineProps<{ isShown?: boolean }>()

const emit = defineEmits<{ close: [] }>()

useFocusReturn(() => isShown)

const { t } = useI18n()
const notificationsStore = useNotificationsStore()
const queryCache = useQueryCache()

const pictureFile = ref<File | null>(null)
const validationIssue = ref('')
const fileInputRef = useTemplateRef<InstanceType<typeof NeFileInput>>('fileInputRef')
const previewUrl = useObjectUrl(pictureFile)
const maxSize = `${PICTURE_MAX_SOURCE_MB} MB`

const {
  mutate: uploadPicture,
  isLoading: uploading,
  reset: uploadReset,
  error: uploadError,
} = useMutation({
  mutation: async (file: File) => putAvatar(await resizePicture(file)),
  onSuccess() {
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('account.profile_picture_updated'),
        description: t('account.profile_picture_updated_description'),
      })
    }, 500)
    emit('close')
  },
  onError(error) {
    if (isPictureRefused(error)) {
      validationIssue.value = 'account.picture_cannot_be_read'
    }
  },
  onSettled() {
    queryCache.invalidateQueries({ key: [AVATAR_KEY] })
  },
})

watch(
  uploading,
  (isUploading) => {
    if (!isUploading && uploadError.value && isPictureRefused(uploadError.value)) {
      focusElement(fileInputRef)
    }
  },
  { flush: 'post' },
)

const errorDescription = computed(() =>
  uploadError.value && !isPictureRefused(uploadError.value) ? describeError(uploadError.value) : '',
)

const invalidMessage = computed(() =>
  validationIssue.value ? t(validationIssue.value, { size: maxSize }) : '',
)

watch(
  () => isShown,
  (shown) => {
    if (!shown) {
      return
    }
    uploadReset()
    pictureFile.value = null
    validationIssue.value = ''
    focusElement(fileInputRef)
  },
)

function clearErrors() {
  uploadReset()
  validationIssue.value = ''
}

function savePicture() {
  clearErrors()
  const issue = getPictureIssue(pictureFile.value)

  if (issue || !pictureFile.value) {
    validationIssue.value = issue ?? 'account.no_file_selected'
    focusElement(fileInputRef)
    return
  }
  uploadPicture(pictureFile.value)
}

function requestClose() {
  if (!uploading.value) {
    emit('close')
  }
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="$t('account.change_picture')"
    :close-aria-label="$t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form novalidate @submit.prevent="savePicture">
      <div class="space-y-6">
        <NeFileInput
          ref="fileInputRef"
          v-model="pictureFile"
          :label="$t('account.picture')"
          :dropzone-label="$t('ne_file_input.drag_and_drop_or_click_to_upload')"
          :invalid-message="invalidMessage"
          :accept="PICTURE_TYPES.join(',')"
          :helper-text="$t('account.supported_formats_picture', { size: maxSize })"
          :disabled="uploading"
          data-testid="picture-input"
          @select="clearErrors"
        />
        <template v-if="previewUrl">
          <NeFormItemLabel>{{ $t('account.preview') }}</NeFormItemLabel>
          <div class="flex">
            <img
              :src="previewUrl"
              :alt="$t('account.preview')"
              class="size-20 rounded-full object-cover object-center"
            />
          </div>
        </template>
        <NeInlineNotification
          v-if="errorDescription"
          kind="error"
          :title="$t('account.cannot_change_picture')"
          :description="errorDescription"
        />
      </div>
      <hr class="my-8 border-gray-200 dark:border-gray-700" />
      <div class="flex justify-end">
        <NeButton
          kind="tertiary"
          size="lg"
          class="mr-3"
          :disabled="uploading"
          @click.prevent="requestClose"
        >
          {{ $t('common.cancel') }}
        </NeButton>
        <NeButton type="submit" kind="primary" size="lg" :disabled="uploading" :loading="uploading">
          {{ $t('common.save') }}
        </NeButton>
      </div>
    </form>
  </NeSideDrawer>
</template>
