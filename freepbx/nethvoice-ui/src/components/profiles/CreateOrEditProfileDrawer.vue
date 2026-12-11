<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, reactive, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as v from 'valibot'
import { useMutation } from '@pinia/colada'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronDown, faChevronUp } from '@fortawesome/free-solid-svg-icons'
import {
  focusElement,
  NeButton,
  NeInlineNotification,
  NeModal,
  NeSideDrawer,
  NeTextInput,
  NeToggle,
  type NeMultiselectComboboxOption,
} from '@nethesis/vue-components'
import MultiselectWithSelectAll from '@/components/common/MultiselectWithSelectAll.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import ProfileFeatureToggle from '@/components/profiles/ProfileFeatureToggle.vue'
import ProfileSection from '@/components/profiles/ProfileSection.vue'
import { buildFeatureTree, CALL_FEATURES_MACRO, type FeatureGroupId } from '@/lib/profiles/features'
import {
  BASE_PROFILE_ID,
  buildProfileNameSchema,
  canRenameProfile,
  createProfile,
  CTI_MACRO,
  getCopyName,
  getNewlyEnabledPrivacyPermissions,
  getOutboundRouteCategory,
  getProfileNameIssue,
  getProfileSaveErrorKey,
  getProfileUsers,
  isDefaultProfile,
  PROFILE_NAME_MAX_LENGTH,
  ProfileUsersError,
  RESERVED_PROFILE_NAME,
  toProfileForm,
  updateProfile,
  type Profile,
  type ProfileDrawerMode,
  type ProfileForm,
  type ProfileOutboundRoute,
} from '@/lib/profiles/profiles'
import { hasMainExtension, type User } from '@/lib/users/users'
import { useInvalidateUsers } from '@/queries/users/users'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useOpenedReadOnly } from '@/composables/useOpenedReadOnly'

const {
  isShown = false,
  mode = undefined,
  profiles,
  users,
  subscriptionActive = false,
  readOnly: readOnlyProp = false,
} = defineProps<{
  isShown: boolean
  mode: ProfileDrawerMode | undefined
  profiles: Profile[]
  users: User[]
  subscriptionActive?: boolean
  readOnly?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

useFocusReturn(() => isShown)

const readOnly = useOpenedReadOnly(
  () => isShown,
  () => readOnlyProp,
)

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const invalidateUsers = useInvalidateUsers()
const notificationsStore = useNotificationsStore()

const emptyForm = (): ProfileForm => ({
  name: '',
  macroPermissions: {},
  outboundEnabled: true,
  outboundRoutes: [],
})

const form = reactive<ProfileForm>(emptyForm())
const initialForm = ref<ProfileForm>(emptyForm())
const nameRef = useTemplateRef<InstanceType<typeof NeTextInput>>('nameRef')
const usersRef = useTemplateRef<{ focus: () => void }>('usersRef')
const nameIssue = ref('')
const usersIssue = ref('')
const selectedUsers = ref<NeMultiselectComboboxOption[]>([])
const collapsedGroups = ref<FeatureGroupId[]>([])
const isShownUnsavedModal = ref(false)

const editedProfile = computed(() => (mode?.kind === 'edit' ? mode.profile : undefined))

const initialUserIds = computed(() =>
  editedProfile.value ? getProfileUsers(editedProfile.value.id, users).map((user) => user.id) : [],
)

const toUsernames = (userIds: number[]): string[] =>
  userIds.flatMap((userId) => users.find((user) => user.id === userId)?.username ?? [])

const selectedUserIds = computed(() => selectedUsers.value.map((option) => Number(option.id)))

const removedUserIds = computed(() =>
  initialUserIds.value.filter((userId) => !selectedUserIds.value.includes(userId)),
)

const isBaseProfile = computed(() => editedProfile.value?.id === BASE_PROFILE_ID)

const isNameEditable = computed(() => !editedProfile.value || canRenameProfile(editedProfile.value))

const isDirty = computed(
  () =>
    !readOnly.value &&
    (JSON.stringify(form) !== JSON.stringify(initialForm.value) ||
      removedUserIds.value.length > 0 ||
      selectedUserIds.value.some((userId) => !initialUserIds.value.includes(userId))),
)

const featureTree = computed(() => buildFeatureTree(form))

const privacyPermissions = computed(() =>
  getNewlyEnabledPrivacyPermissions(initialForm.value, form),
)

const profileName = computed(() =>
  editedProfile.value && isDefaultProfile(editedProfile.value)
    ? t('profiles.default_profile_name', { name: editedProfile.value.name })
    : (editedProfile.value?.name ?? ''),
)

const title = computed(() =>
  readOnly.value
    ? t('common.details_of', { name: profileName.value })
    : editedProfile.value
      ? t('profiles.edit_profile_name', { name: profileName.value })
      : t('profiles.create_profile'),
)

const userOptions = computed<NeMultiselectComboboxOption[]>(() =>
  users
    .filter((user) => hasMainExtension(user) || initialUserIds.value.includes(user.id))
    .map((user) => {
      const currentProfile = profiles.find((profile) => profile.id === user.profileId)
      const assignedElsewhere = currentProfile && currentProfile.id !== editedProfile.value?.id

      return {
        id: String(user.id),
        label: user.username,
        description: assignedElsewhere
          ? t('profiles.current_profile', { name: currentProfile.name })
          : user.displayName === user.username
            ? undefined
            : user.displayName,
      }
    }),
)

const {
  mutate: saveProfileMutate,
  isLoading: saving,
  reset: saveProfileReset,
  error: saveProfileError,
} = useMutation({
  mutation: async ({ profileForm, userIds }: { profileForm: ProfileForm; userIds: number[] }) => {
    if (editedProfile.value) {
      await updateProfile(
        editedProfile.value.id,
        profileForm,
        toUsernames(initialUserIds.value),
        toUsernames(userIds),
      )
      return
    }
    await createProfile(profileForm, toUsernames(userIds))
  },
  onError(error, { profileForm }) {
    if (error instanceof ProfileUsersError) {
      setTimeout(() => {
        notificationsStore.createNotification({
          kind: 'error',
          title: t('profiles.cannot_assign_profile_users'),
          description: t('profiles.profile_created_without_users_description', {
            name: profileForm.name,
            error: describeError(error.cause),
          }),
        })
      }, 500)
      emit('close')
      return
    }
    if (getProfileNameIssue(error)) {
      focusElement(nameRef)
    }
  },
  onSuccess(_data, { profileForm }) {
    const edited = !!editedProfile.value

    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: edited ? t('profiles.profile_saved') : t('profiles.profile_created'),
        description: edited
          ? t('profiles.profile_updated_description', { name: profileForm.name })
          : t('profiles.profile_created_description', { name: profileForm.name }),
      })
    }, 500)
    emit('close')
  },
  onSettled: () => {
    invalidateUsers()
  },
})

const saveErrorNameIssue = computed(() => getProfileNameIssue(saveProfileError.value))

const saveErrorDescription = computed(() => {
  const key = getProfileSaveErrorKey(saveProfileError.value)
  return key ? t(key) : describeError(saveProfileError.value)
})

watch(
  () => isShown,
  () => {
    if (!isShown || !mode) {
      return
    }
    saveProfileReset()
    nameIssue.value = ''
    usersIssue.value = ''
    collapsedGroups.value = []
    isShownUnsavedModal.value = false

    const source = mode.kind === 'edit' ? mode.profile : mode.source
    const name =
      mode.kind === 'edit'
        ? source.name
        : getCopyName(
            source.name,
            t('profiles.copy_suffix'),
            profiles.map((profile) => profile.name),
          )

    Object.assign(form, toProfileForm(source, name))
    initialForm.value = toProfileForm(source, name)
    selectedUsers.value = userOptions.value.filter((option) =>
      initialUserIds.value.includes(Number(option.id)),
    )
    focusElement(mode.kind === 'edit' ? usersRef : nameRef)
  },
)

function getRouteLabel(route: ProfileOutboundRoute) {
  const category = getOutboundRouteCategory(route.name)
  return category ? t(`profiles.outbound.${category}`) : route.name
}

function toggleGroup(groupId: FeatureGroupId) {
  collapsedGroups.value = collapsedGroups.value.includes(groupId)
    ? collapsedGroups.value.filter((id) => id !== groupId)
    : [...collapsedGroups.value, groupId]
}

function macroValue(macro: string) {
  return form.macroPermissions[macro]?.value ?? false
}

function setMacroValue(macro: string, value: boolean) {
  const target = form.macroPermissions[macro]

  if (target) {
    target.value = value
  }
}

function saveProfile() {
  if (readOnly.value) {
    return
  }
  saveProfileReset()
  nameIssue.value = ''
  usersIssue.value = ''

  if (isBaseProfile.value && removedUserIds.value.length > 0) {
    usersIssue.value = 'profiles.cannot_remove_from_base'
    focusElement(usersRef)
    return
  }

  if (isNameEditable.value) {
    const validation = v.safeParse(
      buildProfileNameSchema(
        profiles
          .filter((profile) => profile.id !== editedProfile.value?.id)
          .map((profile) => profile.name),
        editedProfile.value ? [RESERVED_PROFILE_NAME] : [],
      ),
      form.name,
    )

    if (!validation.success) {
      nameIssue.value = validation.issues[0].message
      focusElement(nameRef)
      return
    }
    form.name = validation.output
  }
  saveProfileMutate({ profileForm: form, userIds: selectedUserIds.value })
}

function requestClose() {
  if (saving.value) {
    return
  }

  if (isDirty.value) {
    isShownUnsavedModal.value = true
    return
  }
  emit('close')
}

function discardChanges() {
  isShownUnsavedModal.value = false
  emit('close')
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="title"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form @submit.prevent="saveProfile">
      <div class="space-y-6">
        <NeTextInput
          v-if="isNameEditable"
          ref="nameRef"
          v-model="form.name"
          :label="t('profiles.name')"
          :invalid-message="
            nameIssue
              ? t(nameIssue, { max: PROFILE_NAME_MAX_LENGTH })
              : saveErrorNameIssue
                ? t(saveErrorNameIssue)
                : ''
          "
          :disabled="saving"
          :readonly="readOnly"
          @blur="form.name = form.name.trim()"
        />
        <MultiselectWithSelectAll
          ref="usersRef"
          v-model="selectedUsers"
          :label="t('profiles.assign_users')"
          :options="userOptions"
          :placeholder="t('profiles.choose_users')"
          :invalid-message="usersIssue ? t(usersIssue) : ''"
          :disabled="saving"
          :read-only="readOnly"
          optional
          :optional-label="t('common.optional')"
          :no-results-label="t('ne_combobox.no_results')"
          :limited-options-label="t('ne_combobox.limited_options_label')"
          :no-options-label="t('ne_combobox.no_options_label')"
          :user-input-label="t('ne_combobox.user_input_label')"
          :remove-label="t('common.remove')"
        />
        <NeInlineNotification
          v-if="!isBaseProfile && removedUserIds.length > 0"
          kind="info"
          :title="t('profiles.users_moved_to_base_title')"
          :description="t('profiles.users_moved_to_base_description')"
        />
        <ProfileSection
          v-if="form.macroPermissions[CALL_FEATURES_MACRO]"
          section-id="call_features"
          :model-value="macroValue(CALL_FEATURES_MACRO)"
          :title="t('profiles.call_features')"
          :description="
            t('profiles.call_features_description', { brand: runtimeConfigStore.config.brandName })
          "
          :disabled="saving"
          :read-only="readOnly"
          initially-expanded
          @update:model-value="setMacroValue(CALL_FEATURES_MACRO, $event)"
        >
          <div class="space-y-8">
            <ProfileFeatureToggle
              v-for="node in featureTree.callFeatures"
              :key="node.key"
              :node="node"
              :form="form"
              :parent-enabled="macroValue(CALL_FEATURES_MACRO)"
              :disabled="saving"
              :read-only="readOnly"
            />
          </div>
        </ProfileSection>
        <ProfileSection
          v-model="form.outboundEnabled"
          section-id="outbound_calling"
          :title="t('profiles.outbound_calling')"
          :description="t('profiles.outbound_calling_description')"
          :disabled="saving"
          :read-only="readOnly"
        >
          <p v-if="form.outboundRoutes.length === 0" class="text-tertiary-neutral">
            {{ t('profiles.no_outbound_routes') }}
          </p>
          <div v-else class="space-y-6">
            <div
              v-for="route in form.outboundRoutes"
              :key="route.routeId"
              :data-feature="`route.${route.routeId}`"
            >
              <ReadOnlyField
                v-if="readOnly"
                :value="route.allowed ? t('common.enabled') : t('common.disabled')"
                :label="getRouteLabel(route)"
              />
              <NeToggle
                v-else
                v-model="route.allowed"
                :top-label="getRouteLabel(route)"
                :label="route.allowed ? t('common.enabled') : t('common.disabled')"
                :disabled="saving || !form.outboundEnabled"
              />
            </div>
          </div>
        </ProfileSection>
        <ProfileSection
          v-if="form.macroPermissions[CTI_MACRO]"
          section-id="cti_features"
          :model-value="macroValue(CTI_MACRO)"
          :title="t('profiles.cti_features', { brand: runtimeConfigStore.config.brandName })"
          :description="
            t('profiles.cti_features_description', { brand: runtimeConfigStore.config.brandName })
          "
          :disabled="saving"
          :read-only="readOnly"
          @update:model-value="setMacroValue(CTI_MACRO, $event)"
        >
          <div class="space-y-8 pt-4">
            <div v-for="group in featureTree.ctiGroups" :key="group.id" class="space-y-2">
              <button
                type="button"
                class="text-secondary-neutral flex w-full items-center gap-2 border-b border-gray-200 py-2 text-left text-sm font-medium uppercase dark:border-gray-700"
                :aria-expanded="!collapsedGroups.includes(group.id)"
                @click="toggleGroup(group.id)"
              >
                <FontAwesomeIcon
                  :icon="collapsedGroups.includes(group.id) ? faChevronDown : faChevronUp"
                  class="size-4"
                  aria-hidden="true"
                />
                {{ t(`profiles.groups.${group.id}`) }}
              </button>
              <div v-show="!collapsedGroups.includes(group.id)" class="space-y-6">
                <ProfileFeatureToggle
                  v-for="node in group.nodes"
                  :key="node.key"
                  :node="node"
                  :form="form"
                  :parent-enabled="macroValue(CTI_MACRO)"
                  :disabled="saving"
                  :read-only="readOnly"
                  :subscription-active="subscriptionActive"
                />
              </div>
            </div>
          </div>
        </ProfileSection>
        <NeInlineNotification
          v-if="privacyPermissions.length > 0"
          kind="warning"
          :title="t('profiles.privacy_warning_title')"
          :description="t('profiles.privacy_warning_description')"
        />
        <NeInlineNotification
          v-if="
            saveProfileError &&
            !saveErrorNameIssue &&
            !(saveProfileError instanceof ProfileUsersError)
          "
          kind="error"
          :title="
            editedProfile ? t('profiles.cannot_save_profile') : t('profiles.cannot_create_profile')
          "
          :description="saveErrorDescription"
        />
      </div>
      <hr class="my-8" />
      <div class="flex justify-end gap-3">
        <NeButton v-if="readOnly" kind="primary" size="lg" @click.prevent="emit('close')">
          {{ t('common.close') }}
        </NeButton>
        <template v-else>
          <NeButton kind="tertiary" size="lg" :disabled="saving" @click.prevent="emit('close')">
            {{ t('common.cancel') }}
          </NeButton>
          <NeButton type="submit" kind="primary" size="lg" :disabled="saving" :loading="saving">
            {{ editedProfile ? t('common.save') : t('profiles.create') }}
          </NeButton>
        </template>
      </div>
    </form>
    <NeModal
      :visible="isShownUnsavedModal"
      :title="t('common.unsaved_changes')"
      kind="warning"
      :primary-label="t('common.discard_changes')"
      primary-button-kind="danger"
      :cancel-label="t('common.keep_editing')"
      :close-aria-label="t('common.close')"
      @close="isShownUnsavedModal = false"
      @primary-click="discardChanges"
    >
      <p>{{ t('common.unsaved_changes_description') }}</p>
    </NeModal>
  </NeSideDrawer>
</template>
