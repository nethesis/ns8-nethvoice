//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import type { components } from '@/lib/api/schema-v2'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural } from '@/lib/common'
import { hasControlCharacters } from '@/lib/users/csv'
import type { ProfileOption } from './lookups'
import { type FieldIssues, HttpUrlSchema, validateForm } from './validation'

export const PARAMETERIZED_URLS_KEY = 'parameterizedUrls'

export const PARAMETERIZED_URL_MAX_LENGTH = 255

export const PARAMETERIZED_URL_NAME_MAX_LENGTH = 50

export const PARAMETERIZED_URL_PLACEHOLDERS = [
  '$CALLER_NUMBER',
  '$CALLER_NAME',
  '$CALLED',
  '$UNIQUEID',
]

export const PARAMETERIZED_URL_EXAMPLE = 'https://crm.example.com/search?phone=$CALLER_NUMBER'

type ParamUrlInput = components['schemas']['V2IntegrationsParameterizedUrlInput']

const ParamUrlsResponseSchema = v.array(
  v.object({
    id: v.number(),
    profile_id: v.number(),
    url: v.string(),
    only_queues: v.boolean(),
    name: v.string(),
  }),
)

export type ParameterizedUrl = {
  id: string
  name: string
  url: string
  profileId: string
  onlyQueues: boolean
}

export type ParameterizedUrlForm = {
  name: string
  url: string
  profileId: string
  onlyQueues: boolean
}

export const parseParameterizedUrls = (raw: unknown): ParameterizedUrl[] =>
  v
    .parse(ParamUrlsResponseSchema, raw)
    .map((item) => ({
      id: String(item.id),
      name: item.name,
      url: item.url,
      profileId: String(item.profile_id),
      onlyQueues: item.only_queues,
    }))
    .sort(
      (a, b) =>
        compareNatural(a.name, b.name) ||
        compareNatural(a.url, b.url) ||
        compareNatural(a.profileId, b.profileId),
    )

export const getProfileName = (profileId: string, profiles: ProfileOption[]): string =>
  profiles.find((profile) => profile.id === profileId)?.name ?? `#${profileId}`

export const sortParameterizedUrls = (
  rows: ParameterizedUrl[],
  profiles: ProfileOption[],
): ParameterizedUrl[] =>
  [...rows].sort(
    (a, b) =>
      compareNatural(a.name, b.name) ||
      compareNatural(a.url, b.url) ||
      compareNatural(getProfileName(a.profileId, profiles), getProfileName(b.profileId, profiles)),
  )

export const emptyParameterizedUrlForm = (): ParameterizedUrlForm => ({
  name: '',
  url: '',
  profileId: '',
  onlyQueues: false,
})

export const toParameterizedUrlForm = (item: ParameterizedUrl): ParameterizedUrlForm => ({
  name: item.name,
  url: item.url,
  profileId: item.profileId,
  onlyQueues: item.onlyQueues,
})

export const toDuplicatedParameterizedUrlForm = (
  item: ParameterizedUrl,
  copyName: (name: string) => string,
): ParameterizedUrlForm => ({
  ...toParameterizedUrlForm(item),
  name: copyName(item.name),
  profileId: '',
})

export const getAvailableProfiles = (
  profiles: ProfileOption[],
  rows: ParameterizedUrl[],
  editing?: ParameterizedUrl,
): ProfileOption[] =>
  profiles.filter(
    (profile) =>
      profile.id === editing?.profileId || !rows.some((row) => row.profileId === profile.id),
  )

export const areAllProfilesBound = (profiles: ProfileOption[], rows: ParameterizedUrl[]) =>
  profiles.length > 0 && getAvailableProfiles(profiles, rows).length === 0

export const isSameParameterizedUrlName = (a: string, b: string): boolean =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()

const ParameterizedUrlFormSchema = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty('integrations.param_urls.name_required'),
    v.maxLength(PARAMETERIZED_URL_NAME_MAX_LENGTH, 'integrations.param_urls.name_too_long'),
    v.check((name) => !hasControlCharacters(name), 'integrations.param_urls.name_invalid'),
  ),
  url: v.pipe(
    HttpUrlSchema('integrations.url_required', 'integrations.param_urls.url_invalid'),
    v.maxLength(PARAMETERIZED_URL_MAX_LENGTH, 'integrations.param_urls.url_too_long'),
  ),
  profileId: v.pipe(v.string(), v.nonEmpty('integrations.param_urls.profile_required')),
})

export const validateParameterizedUrlForm = (
  form: ParameterizedUrlForm,
  rows: ParameterizedUrl[],
  editing?: ParameterizedUrl,
): FieldIssues => {
  const issues = validateForm(ParameterizedUrlFormSchema, form)

  if (
    !issues.profileId &&
    rows.some((row) => row.profileId === form.profileId && row.profileId !== editing?.profileId)
  ) {
    issues.profileId = 'integrations.param_urls.profile_already_used'
  }
  if (
    !issues.name &&
    rows.some(
      (row) =>
        row.profileId !== editing?.profileId && isSameParameterizedUrlName(row.name, form.name),
    )
  ) {
    return { name: 'integrations.param_urls.name_in_use', ...issues }
  }
  return issues
}

export const buildParameterizedUrlPayload = (form: ParameterizedUrlForm): ParamUrlInput => ({
  name: form.name.trim(),
  url: form.url.trim(),
  profile_id: Number(form.profileId),
  only_queues: form.onlyQueues,
})

export const getParameterizedUrls = async (): Promise<ParameterizedUrl[]> =>
  parseParameterizedUrls(unwrap(await apiV2.GET('/parameterized-urls')).parameterized_urls)

export const saveParameterizedUrl = async (
  form: ParameterizedUrlForm,
  editing?: ParameterizedUrl,
): Promise<void> => {
  const body = buildParameterizedUrlPayload(form)

  if (editing) {
    await apiV2.PUT('/parameterized-urls/{id}', {
      params: { path: { id: Number(editing.id) } },
      body,
    })
  } else {
    await apiV2.POST('/parameterized-urls', { body })
  }
}

export const deleteParameterizedUrl = async (item: ParameterizedUrl): Promise<void> => {
  await apiV2.DELETE('/parameterized-urls/{id}', { params: { path: { id: Number(item.id) } } })
}
