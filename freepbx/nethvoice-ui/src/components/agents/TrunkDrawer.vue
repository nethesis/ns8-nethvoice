<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  NeButton,
  NeFormItemLabel,
  NeInlineNotification,
  NeModal,
  NeRadioSelection,
  NeSideDrawer,
  NeTextInput,
  NeTooltip,
} from '@nethesis/vue-components'
import { faCopy } from '@fortawesome/free-solid-svg-icons'
import { useI18n } from 'vue-i18n'
import FieldCombobox from '@/components/agents/FieldCombobox.vue'
import StatusBadge from '@/components/agents/StatusBadge.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import { useOpenedReadOnly } from '@/composables/useOpenedReadOnly'
import { errorCode, errorDetails, request } from '@/lib/agents/api'
import { PROVIDER_NAMES } from '@/lib/agents/trunks'
import {
  clearCredentialRejected,
  credentialRejected,
  isCredentialRejection,
  markCredentialRejected,
} from '@/lib/agents/credentials'
import { useTask } from '@/composables/agents/useTask'
import { useAgentsNotify } from '@/composables/agents/useNotify'
import { AGENT_TRUNKS_KEY, useAgentsCatalog } from '@/queries/agents/agents'
import type { Trunk } from '@/lib/agents/types'
const props = defineProps<{ isShown: boolean; trunk?: Trunk; readOnly?: boolean }>()
const emit = defineEmits<{ close: []; saved: [trunk: Trunk] }>()
const { t, te } = useI18n(),
  task = useTask(),
  notify = useAgentsNotify(),
  queryCache = useQueryCache()
const { state: catalogState } = useAgentsCatalog()
const catalogData = computed(() => catalogState.value.data)
const lab = computed(() => !!catalogData.value?.sip_lab_enabled)
const blank = () => ({
  name: '',
  provider: 'openai',
  openai_project_id: '',
  grok_phone_number: '',
  sip_auth_mode: 'none',
  sip_auth_username: '',
  sip_password: '',
  credential_mode: 'inherit',
  api_key: '',
  webhook_secret: '',
})
const form = ref(blank())
const errors = ref<Record<string, string>>({})
type TestResult = { ok: boolean; rejected: boolean; message: string; webhook: string }
const testResult = ref<TestResult | null>(null)
const testing = ref(false)
const confirmingRejected = ref(false)
const formRef = ref<HTMLFormElement>()
watch(
  () => [
    form.value.credential_mode,
    form.value.api_key,
    form.value.provider,
    form.value.openai_project_id,
    form.value.webhook_secret,
  ],
  () => {
    testResult.value = null
  },
)
const editing = computed(() => !!props.trunk)
const readOnly = useOpenedReadOnly(
  () => props.isShown,
  () => props.readOnly === true,
)
const title = computed(() =>
  readOnly.value
    ? t('common.details_of', { name: props.trunk?.name ?? '' })
    : t(editing.value ? 'agents.edit_trunk' : 'agents.new_trunk'),
)
const providerName = computed(() => PROVIDER_NAMES[form.value.provider] || form.value.provider)
watch(
  () => props.isShown,
  (shown) => {
    if (!shown) return
    testResult.value = null
    confirmingRejected.value = false
    task.error.value = ''
    errors.value = {}
    const trunk = props.trunk
    form.value = {
      ...blank(),
      ...(trunk
        ? {
            credential_mode: trunk.api_key_source === 'stored' ? 'dedicated' : 'inherit',
            name: trunk.name,
            provider: trunk.provider,
            openai_project_id: trunk.openai_project_id || '',
            grok_phone_number: trunk.grok_phone_number || '',
            sip_auth_mode: trunk.sip_auth_mode || 'none',
            sip_auth_username: trunk.sip_auth_username || '',
          }
        : {}),
    }
  },
  { immediate: true },
)
const providers = computed(() =>
  Object.entries(PROVIDER_NAMES)
    .map(([id, label]) => ({ id, label }))
    .filter((item) => item.id === 'openai' || lab.value || props.trunk?.provider === item.id),
)
const provider = computed({
  get: () => form.value.provider,
  set: (value: string) => {
    if (value === form.value.provider) return
    form.value.provider = value
    form.value.api_key = ''
    form.value.webhook_secret = ''
    form.value.sip_password = ''
    errors.value = {}
  },
})
const showProject = computed(
  () => form.value.provider === 'cleverai' || (form.value.provider === 'openai' && lab.value),
)
const showWebhook = computed(() => lab.value && form.value.provider !== 'cleverai')
const environmentKey = computed(
  () =>
    catalogData.value?.provider_credentials?.[form.value.provider]?.environment_available || false,
)
const integrationKeyDescription = computed(
  () =>
    [
      catalogData.value
        ? t(
            environmentKey.value
              ? 'agents.trunk_form.integration_key_set'
              : 'agents.trunk_form.integration_key_not_set',
          )
        : '',
      form.value.provider === 'openai' ? t('agents.trunk_form.integration_key_help') : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined,
)
const storedKey = computed(() => props.trunk?.api_key_source === 'stored')
const apiKeyHelper = computed(() => (storedKey.value ? t('agents.trunk_form.keep_api_key') : ''))
const endpoint = computed(() =>
  form.value.provider === 'openai'
    ? catalogData.value?.openai_webhook_url || ''
    : catalogData.value?.grok_webhook_url ||
      window.location.origin + '/satellite-webhooks/' + form.value.provider,
)
async function copyEndpoint() {
  try {
    await navigator.clipboard.writeText(endpoint.value)
    notify(t('agents.trunk_form.endpoint_copied'), t('agents.trunk_form.endpoint_copied_help'))
  } catch {
    notify(t('agents.error.request_failed'), undefined, 'error')
  }
}
function validate() {
  const f = form.value,
    create = !editing.value,
    next: Record<string, string> = {}
  if (!f.name.trim()) next.name = t('agents.trunk_form.enter_name')
  if (f.provider === 'cleverai' && !f.openai_project_id.trim())
    next.openai_project_id = t('agents.trunk_form.enter_project')
  if (f.provider === 'grok') {
    if (!f.grok_phone_number.trim()) next.grok_phone_number = t('agents.trunk_form.enter_number')
    if (f.sip_auth_mode === 'digest' && !f.sip_auth_username.trim())
      next.sip_auth_username = t('agents.trunk_form.enter_sip_username')
    if (f.sip_auth_mode === 'digest' && create && !f.sip_password)
      next.sip_password = t('agents.trunk_form.enter_sip_password')
  }
  if (
    f.provider !== 'cleverai' &&
    (f.credential_mode === 'dedicated'
      ? !f.api_key && props.trunk?.api_key_source !== 'stored'
      : !environmentKey.value)
  )
    next.api_key = t(
      f.credential_mode === 'inherit' && f.provider === 'openai'
        ? 'agents.trunk_form.integration_key_missing'
        : 'agents.trunk_form.enter_api_key',
    )
  if (f.provider === 'grok' && create && !f.webhook_secret)
    next.webhook_secret = t('agents.trunk_form.enter_secret')
  errors.value = next
  return !Object.keys(next).length
}
async function focusFirstError() {
  await nextTick()
  const field = Array.from(formRef.value?.querySelectorAll<HTMLElement>('[data-field]') ?? []).find(
    (element) => errors.value[element.dataset.field ?? ''],
  )
  const target =
    field instanceof HTMLInputElement
      ? field
      : field?.querySelector<HTMLElement>('input[type=radio]:checked')
  target?.focus()
}
function errorText(code: string) {
  return te('agents.trunk_drawer.errors.' + code)
    ? t('agents.trunk_drawer.errors.' + code)
    : te('agents.error.' + code)
      ? t('agents.error.' + code)
      : t('agents.error.request_failed')
}
function fieldShown(field: unknown) {
  const f = form.value
  const digest = f.provider === 'grok' && f.sip_auth_mode === 'digest'
  const shown: Record<string, boolean> = {
    name: true,
    openai_project_id: showProject.value,
    grok_phone_number: f.provider === 'grok',
    sip_auth_username: digest,
    sip_password: digest,
    api_key: f.provider !== 'cleverai',
    webhook_secret: showWebhook.value,
  }
  return typeof field === 'string' && shown[field] === true
}
function webhookText(check: unknown) {
  return typeof check === 'string' && te('agents.trunk_drawer.webhook_check.' + check)
    ? t('agents.trunk_drawer.webhook_check.' + check)
    : ''
}
function sipWebhook(check: unknown) {
  return form.value.provider === 'openai' && lab.value ? webhookText(check) : ''
}
async function testCredential() {
  if (testing.value) return
  const f = form.value
  const sip = f.provider === 'openai' && lab.value
  testing.value = true
  testResult.value = null
  try {
    const { models: result } = await request<{
      models: { items: unknown[]; webhook_check?: string }
    }>('POST', '/trunks/models', {
      provider: f.provider,
      credential_mode: f.credential_mode,
      test: true,
      api_key: f.credential_mode === 'dedicated' ? f.api_key : '',
      ...(props.trunk ? { binding_id: props.trunk.binding_id } : {}),
      ...(sip ? { openai_project_id: f.openai_project_id.trim() } : {}),
      ...(sip && f.webhook_secret ? { webhook_secret: f.webhook_secret } : {}),
    })
    testResult.value = result.items.length
      ? {
          ok: true,
          rejected: false,
          message: t('agents.credential_valid'),
          webhook: sipWebhook(result.webhook_check),
        }
      : {
          ok: false,
          rejected: true,
          message: t('agents.error.provider_model_unavailable'),
          webhook: sipWebhook(result.webhook_check),
        }
    if (result.items.length && props.trunk) clearCredentialRejected(props.trunk.binding_id)
  } catch (failure) {
    const code = errorCode(failure),
      details = errorDetails(failure)
    const message = errorText(code)
    if (details.field === 'openai_project_id' && showProject.value)
      errors.value = { ...errors.value, openai_project_id: message }
    testResult.value = {
      ok: false,
      rejected: isCredentialRejection(code),
      message,
      webhook: sipWebhook(details.webhook_check),
    }
  } finally {
    testing.value = false
  }
}
async function save(confirmed = false) {
  if (readOnly.value) return
  if (!validate()) {
    await focusFirstError()
    return
  }
  const rejected = !!testResult.value?.rejected
  if (rejected && !confirmed) {
    confirmingRejected.value = true
    return
  }
  confirmingRejected.value = false
  const tested = testResult.value
  const f = form.value
  const keptRejected =
    !!props.trunk &&
    credentialRejected(props.trunk) &&
    !f.api_key &&
    f.credential_mode === (props.trunk.api_key_source === 'stored' ? 'dedicated' : 'inherit') &&
    f.openai_project_id.trim() === (props.trunk.openai_project_id || '')
  const name = f.name.trim()
  const credentials = {
    credential_mode: f.credential_mode,
    api_key: f.credential_mode === 'dedicated' ? f.api_key : '',
  }
  const trunk =
    f.provider === 'cleverai'
      ? {
          name,
          provider: 'cleverai',
          openai_project_id: f.openai_project_id.trim(),
        }
      : f.provider === 'grok'
        ? {
            name,
            provider: 'grok',
            ...credentials,
            grok_phone_number: f.grok_phone_number.trim(),
            sip_auth_mode: f.sip_auth_mode,
            sip_auth_username: f.sip_auth_username,
            sip_password: f.sip_password,
            webhook_secret: f.webhook_secret,
          }
        : {
            name,
            provider: 'openai',
            ...credentials,
            sip_auth_mode: 'none',
            ...(showProject.value ? { openai_project_id: f.openai_project_id.trim() } : {}),
            ...(showWebhook.value ? { webhook_secret: f.webhook_secret } : {}),
          }
  const updated = editing.value
  await task.run(async () => {
    let saved: Trunk
    try {
      saved = (
        await request<{ trunk: Trunk }>(
          updated ? 'PUT' : 'POST',
          updated && props.trunk
            ? '/trunks/' + encodeURIComponent(props.trunk.binding_id)
            : '/trunks',
          { trunk, expected_revision: props.trunk?.revision || 0 },
        )
      ).trunk
    } catch (failure) {
      const field = errorDetails(failure).field
      if (fieldShown(field)) {
        errors.value = {
          ...errors.value,
          [field as string]: errorText(errorCode(failure)),
        }
        await focusFirstError()
        return
      }
      throw failure
    }
    if (rejected || (keptRejected && !tested?.ok)) markCredentialRejected(saved)
    else if (tested?.ok) clearCredentialRejected(saved.binding_id)
    await queryCache.invalidateQueries({ key: [...AGENT_TRUNKS_KEY] })
    emit('saved', saved)
    notify(
      t(updated ? 'agents.trunk_updated' : 'agents.trunk_created'),
      t(updated ? 'agents.trunk_updated_help' : 'agents.trunk_created_help', { name }),
    )
    close()
  }, false)
}
function close() {
  form.value.api_key = ''
  form.value.webhook_secret = ''
  form.value.sip_password = ''
  testResult.value = null
  emit('close')
}
</script>
<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="title"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="close"
  >
    <div v-if="readOnly" class="flex flex-col gap-6" data-testid="trunk-details">
      <ReadOnlyField :value="providerName" :label="t('agents.provider')" />
      <ReadOnlyField :value="form.name" :label="t('common.name')" />
      <ReadOnlyField
        v-if="showProject && form.openai_project_id"
        :value="form.openai_project_id"
        :label="t('agents.openai_project')"
      />
      <template v-if="form.provider === 'grok'">
        <ReadOnlyField :value="form.grok_phone_number" :label="t('agents.grok_number')" />
        <ReadOnlyField
          :value="form.sip_auth_mode === 'digest' ? 'Digest' : t('agents.sip_allowed_addresses')"
          :label="t('agents.sip_authentication')"
        />
        <ReadOnlyField
          v-if="form.sip_auth_mode === 'digest'"
          :value="form.sip_auth_username"
          :label="t('agents.sip_username')"
        />
      </template>
      <template v-if="form.provider !== 'cleverai'">
        <ReadOnlyField
          :value="
            form.credential_mode === 'dedicated'
              ? t('agents.dedicated_key')
              : t('agents.integration_key')
          "
          :label="t('agents.api_key_source')"
        />
        <ReadOnlyField v-if="showWebhook" :value="endpoint" :label="t('agents.webhook_endpoint')" />
      </template>
      <hr class="my-2" />
      <div class="flex justify-end">
        <NeButton kind="primary" size="lg" @click.prevent="close">{{ t('common.close') }}</NeButton>
      </div>
    </div>
    <form v-else ref="formRef" class="flex flex-col gap-6" novalidate @submit.prevent="save()">
      <FieldCombobox
        :model-value="provider"
        :label="t('agents.provider')"
        :options="providers"
        :disabled="editing || providers.length < 2"
        :helper-text="editing ? t('agents.trunk_form.provider_locked') : ''"
        data-testid="trunk-provider"
        @update:model-value="provider = $event || provider"
      />
      <NeInlineNotification
        v-if="form.provider === 'cleverai'"
        kind="info"
        :title="t('agents.trunk_form.clever_ai_title')"
        :description="t('agents.trunk_form.clever_ai_help')"
      />
      <NeTextInput
        data-field="name"
        v-model="form.name"
        :label="t('common.name')"
        :placeholder="t('agents.trunk_form.name_placeholder')"
        maxlength="100"
        :invalid-message="errors.name"
        @update:model-value="errors.name = ''"
      />
      <NeTextInput
        data-field="openai_project_id"
        v-if="showProject"
        v-model="form.openai_project_id"
        :label="t('agents.openai_project')"
        :optional="form.provider === 'openai'"
        :optional-label="t('common.optional')"
        :helper-text="
          form.provider === 'openai'
            ? t('agents.trunk_drawer.project_sip_help')
            : t('agents.trunk_drawer.project_help')
        "
        :placeholder="t('agents.trunk_drawer.project_placeholder')"
        maxlength="128"
        :invalid-message="errors.openai_project_id"
        @update:model-value="errors.openai_project_id = ''"
      />
      <template v-if="form.provider === 'grok'">
        <NeTextInput
          data-field="grok_phone_number"
          v-model="form.grok_phone_number"
          :label="t('agents.grok_number')"
          :placeholder="t('agents.trunk_drawer.number_placeholder')"
          :helper-text="t('agents.trunk_drawer.number_help')"
          maxlength="32"
          :invalid-message="errors.grok_phone_number"
          @update:model-value="errors.grok_phone_number = ''"
        />
        <NeRadioSelection
          v-model="form.sip_auth_mode"
          :label="t('agents.sip_authentication')"
          name="sipAuth"
          :options="[
            { id: 'none', label: t('agents.sip_allowed_addresses') },
            { id: 'digest', label: 'Digest' },
          ]"
        />
        <template v-if="form.sip_auth_mode === 'digest'">
          <NeTextInput
            data-field="sip_auth_username"
            v-model="form.sip_auth_username"
            :label="t('agents.sip_username')"
            maxlength="128"
            autocomplete="off"
            :invalid-message="errors.sip_auth_username"
            @update:model-value="errors.sip_auth_username = ''"
          />
          <NeTextInput
            data-field="sip_password"
            v-model="form.sip_password"
            :label="t('agents.sip_password')"
            is-password
            :show-password-label="t('ne_text_input.show_password')"
            :hide-password-label="t('ne_text_input.hide_password')"
            maxlength="4096"
            autocomplete="new-password"
            :helper-text="editing ? t('agents.trunk_form.keep_password') : ''"
            :invalid-message="errors.sip_password"
            @update:model-value="errors.sip_password = ''"
          />
        </template>
      </template>
      <template v-if="form.provider !== 'cleverai'">
        <div :data-field="form.credential_mode === 'inherit' ? 'api_key' : undefined">
          <NeRadioSelection
            v-model="form.credential_mode"
            name="credential-mode"
            :label="t('agents.api_key_source')"
            :options="[
              {
                id: 'inherit',
                label: t('agents.integration_key'),
                description: integrationKeyDescription,
              },
              { id: 'dedicated', label: t('agents.dedicated_key') },
            ]"
          />
        </div>
        <NeTextInput
          data-field="api_key"
          v-if="form.credential_mode === 'dedicated'"
          v-model="form.api_key"
          :label="t('agents.provider_api_key')"
          is-password
          :show-password-label="t('agents.show_api_key')"
          :hide-password-label="t('agents.hide_api_key')"
          :optional="storedKey"
          :optional-label="t('common.optional')"
          :helper-text="apiKeyHelper"
          maxlength="4096"
          autocomplete="new-password"
          :invalid-message="errors.api_key"
          @update:model-value="errors.api_key = ''"
        />
        <p
          v-if="form.credential_mode === 'inherit' && errors.api_key"
          role="alert"
          class="text-danger text-sm"
        >
          {{ errors.api_key }}
        </p>
        <template v-if="showWebhook">
          <NeTextInput
            data-field="webhook_secret"
            v-model="form.webhook_secret"
            :label="t('agents.webhook_signing_secret')"
            :optional="form.provider === 'openai' || editing"
            :optional-label="t('common.optional')"
            is-password
            :show-password-label="t('agents.show_secret')"
            :hide-password-label="t('agents.hide_secret')"
            :helper-text="
              form.provider === 'openai'
                ? t('agents.webhook.manual_help')
                : t(
                    editing
                      ? 'agents.trunk_form.keep_secret'
                      : 'agents.trunk_form.secret_encrypted',
                  )
            "
            maxlength="4096"
            autocomplete="new-password"
            :invalid-message="errors.webhook_secret"
            @update:model-value="errors.webhook_secret = ''"
          />
          <div>
            <NeFormItemLabel for="webhook-endpoint">{{
              t('agents.webhook_endpoint')
            }}</NeFormItemLabel>
            <div class="flex items-center gap-2">
              <NeTextInput
                id="webhook-endpoint"
                class="flex-1"
                :model-value="endpoint"
                readonly
                aria-describedby="webhook-endpoint-help"
              />
              <NeTooltip trigger-event="mouseenter focus" placement="top">
                <template #trigger
                  ><NeButton
                    kind="tertiary"
                    :aria-label="t('agents.trunk_form.copy_endpoint')"
                    @click="copyEndpoint"
                    ><FontAwesomeIcon :icon="faCopy" class="size-4" aria-hidden="true" /></NeButton
                ></template>
                <template #content>{{ t('agents.trunk_form.copy_endpoint') }}</template>
              </NeTooltip>
            </div>
            <p id="webhook-endpoint-help" class="text-tertiary-neutral mt-2 text-sm">
              {{
                t(
                  form.provider === 'grok'
                    ? 'agents.trunk_form.grok_endpoint_help'
                    : 'agents.trunk_form.openai_endpoint_help',
                )
              }}
            </p>
          </div>
        </template>
        <div v-if="form.provider === 'openai'">
          <div role="status" data-testid="credential-test-result" class="flex flex-col gap-1">
            <template v-if="testResult">
              <StatusBadge
                :status="testResult.ok ? 'completed' : 'failed'"
                :label="testResult.ok ? testResult.message : t('agents.trunk_drawer.test_failed')"
              />
              <p v-if="!testResult.ok" class="text-secondary-neutral text-sm">
                {{ testResult.message }}
              </p>
              <p v-if="testResult.webhook" class="text-secondary-neutral text-sm">
                {{ testResult.webhook }}
              </p>
            </template>
          </div>
        </div>
      </template>
      <NeInlineNotification v-if="task.error.value" kind="error" :title="task.error.value" />
      <hr class="my-2" />
      <div class="flex flex-wrap justify-end gap-3">
        <NeButton kind="tertiary" size="lg" :disabled="task.pending.value" @click.prevent="close">{{
          t('common.cancel')
        }}</NeButton
        ><NeButton
          v-if="form.provider === 'openai'"
          kind="secondary"
          size="lg"
          :loading="testing"
          :disabled="testing || task.pending.value"
          @click.prevent="testCredential"
          >{{ t('agents.test_credential') }}</NeButton
        ><NeButton
          type="submit"
          kind="primary"
          size="lg"
          :loading="task.pending.value"
          :disabled="task.pending.value"
          >{{ t(editing ? 'common.save' : 'common.create') }}</NeButton
        >
      </div>
    </form>
    <NeModal
      :visible="confirmingRejected"
      kind="warning"
      :title="t('agents.trunk_drawer.rejected_dialog.title')"
      :primary-label="
        t(
          editing
            ? 'agents.trunk_drawer.rejected_dialog.save'
            : 'agents.trunk_drawer.rejected_dialog.create',
        )
      "
      :cancel-label="t('common.cancel')"
      :close-aria-label="t('common.close')"
      @primary-click="save(true)"
      @close="confirmingRejected = false"
    >
      <p>{{ t('agents.trunk_drawer.rejected_dialog.description') }}</p>
      <p v-if="testResult" class="mt-2">{{ testResult.message }}</p>
    </NeModal>
  </NeSideDrawer>
</template>
