//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as v from 'valibot'
import i18n from '@/i18n'
import { APP_BASE_PATH, CTI_PRODUCT_NAME, PRODUCT_NAME, RUNTIME_CONFIG_URL } from '@/lib/config'
import { isRebranded } from '@/lib/signInSplash'

const OptionalText = v.optional(v.fallback(v.string(), ''), '')

export const STOCK_FAVICON_URL = `${APP_BASE_PATH}favicon.ico`

export const RuntimeConfigSchema = v.object({
  BRAND_NAME: OptionalText,
  BRAND_SITE: OptionalText,
  BRAND_DOCS: OptionalText,
  NAVBAR_LOGO_URL: OptionalText,
  LOGO_LIGHT_URL: OptionalText,
  LOGIN_LOGO_URL: OptionalText,
  LOGIN_BACKGROUND_URL: OptionalText,
  FAVICON_URL: OptionalText,
  CTI_PRODUCT_NAME: OptionalText,
  HOSTNAME: OptionalText,
  INSTANCE_NAME: OptionalText,
  TIMEZONE: OptionalText,
})

export type RuntimeConfig = {
  brandName: string
  brandSite: string
  docsUrl: string
  navbarLogoUrl: string
  logoLightUrl: string
  loginLogoUrl: string
  loginBackgroundUrl: string
  faviconUrl: string
  ctiProductName: string
  hostname: string
  instanceName: string
  timeZone: string
}

export const DEFAULT_DOCS_URL = 'https://docs.nethvoice.com/'

const DOCS_LOCALES = ['it']

export const localizeDocsUrl = (docsUrl: string, locale: string): string => {
  const defaultDocs = new URL(DEFAULT_DOCS_URL)
  let url: URL

  try {
    url = new URL(docsUrl)
  } catch {
    return docsUrl
  }

  if (url.host !== defaultDocs.host) {
    return docsUrl
  }
  const [first = '', ...rest] = url.pathname.split('/').filter(Boolean)
  const path = DOCS_LOCALES.includes(first) ? rest : [first, ...rest].filter(Boolean)
  const language = locale.split('-')[0].toLowerCase()
  const prefix = DOCS_LOCALES.includes(language) ? [language] : []
  const segments = [...prefix, ...path]

  url.pathname = segments.length ? `/${segments.join('/')}/` : '/'
  return url.href
}

export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
  brandName: PRODUCT_NAME,
  brandSite: '',
  docsUrl: DEFAULT_DOCS_URL,
  navbarLogoUrl: '',
  logoLightUrl: '',
  loginLogoUrl: '',
  loginBackgroundUrl: '',
  faviconUrl: '',
  ctiProductName: CTI_PRODUCT_NAME,
  hostname: '',
  instanceName: '',
  timeZone: '',
}

const safeUrl = (value: string): string => {
  if (!value) {
    return ''
  }

  try {
    const url = new URL(value, window.location.origin)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : ''
  } catch {
    return ''
  }
}

export const parseRuntimeConfig = (raw: unknown): RuntimeConfig => {
  const result = v.safeParse(RuntimeConfigSchema, raw)

  if (!result.success) {
    return { ...DEFAULT_RUNTIME_CONFIG }
  }
  const config = result.output

  return {
    brandName: config.BRAND_NAME.trim() || DEFAULT_RUNTIME_CONFIG.brandName,
    brandSite: safeUrl(config.BRAND_SITE),
    docsUrl: safeUrl(config.BRAND_DOCS) || DEFAULT_DOCS_URL,
    navbarLogoUrl: safeUrl(config.NAVBAR_LOGO_URL),
    logoLightUrl: safeUrl(config.LOGO_LIGHT_URL),
    loginLogoUrl: safeUrl(config.LOGIN_LOGO_URL),
    loginBackgroundUrl: safeUrl(config.LOGIN_BACKGROUND_URL),
    faviconUrl: safeUrl(config.FAVICON_URL),
    ctiProductName: config.CTI_PRODUCT_NAME.trim() || CTI_PRODUCT_NAME,
    hostname: config.HOSTNAME.trim(),
    instanceName: config.INSTANCE_NAME.trim(),
    timeZone: config.TIMEZONE.trim(),
  }
}

export const useRuntimeConfigStore = defineStore('runtimeConfig', () => {
  const config = ref<RuntimeConfig>({ ...DEFAULT_RUNTIME_CONFIG })
  const loaded = ref(false)
  const failed = ref(false)

  const applyFavicon = (faviconUrl: string) => {
    const favicon = document.querySelector<HTMLLinkElement>("link[rel='icon']")
    const url = faviconUrl || favicon?.getAttribute('href') || STOCK_FAVICON_URL

    if (!favicon || url === STOCK_FAVICON_URL) {
      return
    }
    const image = new Image()
    image.addEventListener('load', () => {
      favicon.href = url
    })
    image.addEventListener('error', () => {
      favicon.href = STOCK_FAVICON_URL
    })
    image.src = url
  }

  const load = async () => {
    failed.value = false

    try {
      const response = await fetch(RUNTIME_CONFIG_URL, {
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(5000),
      })

      if (response.ok) {
        config.value = parseRuntimeConfig(await response.json())
      } else {
        failed.value = true
      }
    } catch {
      config.value = { ...DEFAULT_RUNTIME_CONFIG }
      failed.value = true
    } finally {
      loaded.value = true
      applyFavicon(config.value.faviconUrl)
    }
  }

  const hostname = computed(() => config.value.hostname || window.location.hostname)

  const instanceLabel = computed(() => config.value.instanceName || hostname.value)

  const docsUrl = computed(() => localizeDocsUrl(config.value.docsUrl, i18n.global.locale.value))

  const showDocs = computed(() => loaded.value && !failed.value && !isRebranded(config.value))

  return { config, loaded, failed, hostname, instanceLabel, docsUrl, showDocs, load }
})
