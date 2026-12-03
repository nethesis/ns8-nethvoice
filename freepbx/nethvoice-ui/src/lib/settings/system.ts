//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { api } from '@/lib/api/client'
import { apiV2, unwrap } from '@/lib/api/v2'

export const PBX_LANGUAGES_KEY = 'pbxLanguages'
export const PBX_COUNTRIES_KEY = 'pbxCountries'

const LanguagesResponseSchema = v.object({
  language: v.nullish(v.string(), null),
  languages: v.array(v.string()),
})

const CountriesResponseSchema = v.object({
  templates: v.array(v.object({ locale: v.string() })),
})

export type PbxLanguages = {
  languages: string[]
  defaultLanguage: string
}

export const SystemSettingsSchema = v.object({
  country: v.pipe(v.string(), v.nonEmpty('setup.system.country_required')),
  language: v.pipe(v.string(), v.nonEmpty('setup.system.language_required')),
})

export type SystemSettings = v.InferOutput<typeof SystemSettingsSchema>

export const parsePbxLanguages = (raw: unknown): PbxLanguages => {
  const { language, languages } = v.parse(LanguagesResponseSchema, raw)

  return {
    languages,
    defaultLanguage: language && languages.includes(language) ? language : '',
  }
}

export const getPbxLanguages = async (): Promise<PbxLanguages> =>
  parsePbxLanguages(unwrap(await apiV2.GET('/settings/language')))

export const postPbxDefaultLanguage = async (language: string): Promise<void> => {
  await api.POST('/settings/defaultlanguage', { body: { lang: language } })
}

export const parsePbxCountries = (raw: unknown): string[] =>
  v.parse(CountriesResponseSchema, raw).templates.map((template) => template.locale)

export const getPbxCountries = async (): Promise<string[]> =>
  parsePbxCountries(unwrap(await apiV2.GET('/outbound-routes/templates')))

const COUNTRY_REGION_BY_LOCALE: Record<string, string> = {
  en: 'US',
}

export const getCountryLabel = (pbxLocale: string, uiLocale: string): string => {
  const region = COUNTRY_REGION_BY_LOCALE[pbxLocale] ?? pbxLocale.toUpperCase()

  try {
    return new Intl.DisplayNames([uiLocale], { type: 'region' }).of(region) ?? pbxLocale
  } catch {
    return pbxLocale
  }
}

export const getLanguageLabel = (language: string): string => {
  try {
    const label = new Intl.DisplayNames([language], { type: 'language' }).of(language) ?? language
    return label.charAt(0).toUpperCase() + label.slice(1)
  } catch {
    return language
  }
}
