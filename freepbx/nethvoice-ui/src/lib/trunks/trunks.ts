//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import type { components } from '@/lib/api/schema-v2'
import { compareNatural, matchesText } from '@/lib/common'

export const TRUNKS_KEY = 'trunks'

const VOIP_TECHNOLOGIES = ['sip', 'pjsip']

const NAME_AS_USERNAME_PROVIDERS = ['elevenlabs']

const TRUNK_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/

const PHONE_NUMBER_PATTERN = /^\+?[0-9]+$/

const PHONE_NUMBER_SEPARATORS = /[\s.-]/g

export const TRUNK_NAME_MAX_LENGTH = 50

const GATEWAY_TRUNK_NAME_PATTERN = /^.+_[0-9a-f]{6}_(isdn|pri|fxo)_\d+$/i

const VOICE_AGENT_PROVIDER = 'satellite-agent'

const VOICE_AGENT_CONTEXT = 'voice-agent-trunk-hangup'

const nullableText = v.pipe(
  v.nullish(v.string(), ''),
  v.transform((value) => value ?? ''),
)

const TrunkResponseSchema = v.object({
  id: v.pipe(v.number(), v.integer()),
  name: nullableText,
  technology: v.string(),
  provider: nullableText,
  phone_number: nullableText,
  username: nullableText,
  sip_server: nullableText,
  codecs: v.nullish(v.array(v.string()), []),
  context: nullableText,
  disabled: v.boolean(),
})

const TrunksResponseSchema = v.array(TrunkResponseSchema)

export type Trunk = {
  id: number
  name: string
  technology: string
  phoneNumber: string
  username: string
  provider: string
  sipServer: string
  codecs: string[]
  disabled: boolean
  context: string
}

export type TrunkManagement = 'editable' | 'voice_agents' | 'other_technology'

export type TrunkRouteUsage<T> = {
  remaining: T[]
  orphaned: T[]
}

export type VoipTrunkForm = {
  provider: string
  name: string
  phoneNumber: string
  username: string
  password: string
  codecs: string[]
  forceCodec: boolean
}

export type VoipTrunkField =
  'provider' | 'name' | 'phoneNumber' | 'username' | 'password' | 'codecs'

export type VoipTrunkValidationIssues = Partial<Record<VoipTrunkField, string>>

export type CreateTrunkRequest = components['schemas']['V2TrunkCreate']

export type UpdateTrunkRequest = components['schemas']['V2TrunkUpdate']

export const parseTrunks = (raw: unknown): Trunk[] =>
  v
    .parse(TrunksResponseSchema, raw)
    .map((trunk) => ({
      id: trunk.id,
      name: trunk.name,
      technology: trunk.technology.toLowerCase(),
      phoneNumber: trunk.phone_number,
      username: trunk.username,
      provider: trunk.provider,
      sipServer: trunk.sip_server,
      codecs: trunk.codecs,
      disabled: trunk.disabled,
      context: trunk.context,
    }))
    .sort((a, b) => compareNatural(a.name, b.name))

export const getTrunks = async (): Promise<Trunk[]> =>
  parseTrunks(unwrap(await apiV2.GET('/trunks')).trunks)

export const isVoipTrunk = (trunk: Trunk): boolean => VOIP_TECHNOLOGIES.includes(trunk.technology)

export const isGatewayTrunkName = (name: string): boolean => GATEWAY_TRUNK_NAME_PATTERN.test(name)

export const getVoipTrunks = (trunks: Trunk[], gatewayTrunkIds?: number[]): Trunk[] =>
  trunks.filter((trunk) =>
    gatewayTrunkIds ? !gatewayTrunkIds.includes(trunk.id) : !isGatewayTrunkName(trunk.name),
  )

export const getTrunkManagement = (trunk: Trunk): TrunkManagement => {
  if (trunk.provider === VOICE_AGENT_PROVIDER || trunk.context === VOICE_AGENT_CONTEXT) {
    return 'voice_agents'
  }
  return isVoipTrunk(trunk) ? 'editable' : 'other_technology'
}

export const filterVoipTrunks = (
  trunks: Trunk[],
  textFilter: string,
  getProviderLabel: (trunk: Trunk) => string,
  getCodecLabel: (codec: string) => string = (codec) => codec,
): Trunk[] =>
  trunks.filter((trunk) =>
    matchesText(
      textFilter,
      trunk.name,
      trunk.phoneNumber,
      trunk.username,
      getProviderLabel(trunk),
      trunk.codecs.join(' '),
      trunk.codecs.map(getCodecLabel).join(' '),
    ),
  )

export const getTrunkRouteUsage = <T extends { trunks: { id: number }[] }>(
  routes: T[],
  trunkIds: number[],
): TrunkRouteUsage<T> => {
  const usingRoutes = routes.filter((route) =>
    route.trunks.some((trunk) => trunkIds.includes(trunk.id)),
  )

  return {
    remaining: usingRoutes.filter((route) =>
      route.trunks.some((trunk) => !trunkIds.includes(trunk.id)),
    ),
    orphaned: usingRoutes.filter((route) =>
      route.trunks.every((trunk) => trunkIds.includes(trunk.id)),
    ),
  }
}

export const usesNameAsUsername = (provider: string): boolean =>
  NAME_AS_USERNAME_PROVIDERS.includes(provider)

export const getEmptyVoipTrunkForm = (): VoipTrunkForm => ({
  provider: '',
  name: '',
  phoneNumber: '',
  username: '',
  password: '',
  codecs: [],
  forceCodec: false,
})

export const isCodecForced = (codecs: string[], defaultCodecs: string[]): boolean =>
  codecs.length > 0 && defaultCodecs.some((codec) => !codecs.includes(codec))

export const getAddedProviderCodecs = (form: VoipTrunkForm, defaultCodecs: string[]): string[] =>
  form.forceCodec || form.codecs.length === 0
    ? []
    : defaultCodecs.filter((codec) => !form.codecs.includes(codec))

export const getVoipTrunkForm = (trunk: Trunk, defaultCodecs: string[] = []): VoipTrunkForm => ({
  provider: trunk.provider,
  name: trunk.name,
  phoneNumber: trunk.phoneNumber,
  username: trunk.username,
  password: '',
  codecs: [...trunk.codecs],
  forceCodec: isCodecForced(trunk.codecs, defaultCodecs),
})

export const normalizePhoneNumber = (phoneNumber: string): string =>
  phoneNumber.trim().replace(PHONE_NUMBER_SEPARATORS, '')

export const getSuggestedTrunkName = (providerName: string, phoneNumber: string): string => {
  const provider = providerName
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9_.-]/g, '')

  if (!provider) {
    return ''
  }
  const digits = phoneNumber.replace(/\D/g, '')

  return (digits ? `${provider}-${digits}` : provider).slice(0, TRUNK_NAME_MAX_LENGTH)
}

const hasSameCodecs = (first: string[], second: string[]): boolean =>
  first.length === second.length && first.every((codec, index) => codec === second[index])

export const validateVoipTrunkForm = (
  form: VoipTrunkForm,
  options: { trunk?: Trunk; existingNames: string[] },
): VoipTrunkValidationIssues => {
  const issues: VoipTrunkValidationIssues = {}
  const { trunk, existingNames } = options
  const name = form.name.trim()
  const phoneNumber = normalizePhoneNumber(form.phoneNumber)

  if (!trunk) {
    if (!form.provider) {
      issues.provider = 'trunks.voip.provider_required'
    }

    if (!name) {
      issues.name = 'trunks.voip.name_required'
    } else if (name.length > TRUNK_NAME_MAX_LENGTH) {
      issues.name = 'trunks.voip.name_too_long'
    } else if (!TRUNK_NAME_PATTERN.test(name)) {
      issues.name = 'trunks.voip.name_invalid'
    } else if (existingNames.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
      issues.name = 'trunks.voip.name_already_used'
    }

    if (!form.password) {
      issues.password = 'trunks.voip.password_required'
    }
  }

  if (form.password && !form.password.trim()) {
    issues.password = 'trunks.voip.password_only_spaces'
  }

  if (!trunk || form.phoneNumber.trim() !== trunk.phoneNumber) {
    if (!phoneNumber) {
      issues.phoneNumber = 'trunks.voip.phone_number_required'
    } else if (!PHONE_NUMBER_PATTERN.test(phoneNumber)) {
      issues.phoneNumber = 'trunks.voip.phone_number_invalid'
    }
  }

  const usernameRequired = trunk ? trunk.username !== '' : !usesNameAsUsername(form.provider)

  if (usernameRequired && !form.username.trim()) {
    issues.username = 'trunks.voip.username_required'
  }

  if (form.forceCodec && form.codecs.length === 0) {
    issues.codecs = 'trunks.voip.codecs_required_when_forced'
  }
  return issues
}

export const toCreateTrunkRequest = (form: VoipTrunkForm): CreateTrunkRequest => {
  const name = form.name.trim()

  return {
    provider: form.provider,
    name,
    username: usesNameAsUsername(form.provider) ? name : form.username.trim(),
    password: form.password,
    phone_number: normalizePhoneNumber(form.phoneNumber),
    codecs: form.codecs,
    force_codecs: form.forceCodec,
  }
}

export const toUpdateTrunkRequest = (
  form: VoipTrunkForm,
  trunk: Trunk,
  defaultCodecs: string[] = [],
): UpdateTrunkRequest => {
  const request: UpdateTrunkRequest = {}
  const username = form.username.trim()
  const phoneNumber = normalizePhoneNumber(form.phoneNumber)
  const phoneNumberChanged = form.phoneNumber.trim() !== trunk.phoneNumber

  if (username !== trunk.username || (phoneNumberChanged && username !== '')) {
    request.username = username
  }

  if (form.password) {
    request.password = form.password
  }

  if (phoneNumberChanged) {
    request.phone_number = phoneNumber
  }

  if (
    form.forceCodec !== isCodecForced(trunk.codecs, defaultCodecs) ||
    !hasSameCodecs(form.codecs, trunk.codecs)
  ) {
    request.codecs = form.codecs
    request.force_codecs = form.forceCodec
  }
  return request
}

export const isEmptyUpdateTrunkRequest = (request: UpdateTrunkRequest): boolean =>
  Object.keys(request).length === 0

export const postTrunk = async (request: CreateTrunkRequest): Promise<number> =>
  unwrap(await apiV2.POST('/trunks', { body: request })).id

export const patchTrunk = async (trunkId: number, request: UpdateTrunkRequest): Promise<void> => {
  await apiV2.PATCH('/trunks/{id}', {
    params: { path: { id: trunkId } },
    body: request,
  })
}

export const deleteTrunk = async (trunkId: number): Promise<void> => {
  await apiV2.DELETE('/trunks/{id}', { params: { path: { id: trunkId } } })
}
