//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { getApiErrorType, isApiError } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural, matchesText } from '@/lib/common'
import {
  getPhysicalPhones,
  hasMainExtension,
  MAX_DEVICES_PER_USER,
  type User,
} from '@/lib/users/users'
import type { PhoneEncryption } from './encryption'
import { findDuplicatedMacs, formatMac, isUnicastMac, isValidMac, toTancrediMac } from './mac'
import { getModelBrand, type PhoneModel } from './models'
import type { PhoneRegistrations } from './registration'
import { getTancrediProblemType, tancredi } from './tancrediClient'
import { PhoneSettingsNotSavedError } from './persistence'

export const PHONES_KEY = 'phones'

export const UNASSIGNED_FILTER_ID = '__unassigned__'

export const MAX_NEW_PHONES = 50

export const PHONE_STATUSES = ['registered', 'unregistered'] as const

export type PhoneStatus = (typeof PHONE_STATUSES)[number] | 'unknown'

export const PROVISIONING_CONCURRENCY = 4

export const REMOTE_PROVISIONING_VENDORS = ['fanvil', 'gigaset', 'nethesis', 'snom', 'yealink']

export type TancrediPhone = {
  mac: string
  model: string
  vendor: string
}

export type PhoneUser = {
  username: string
  displayName: string
  mainExtension: string
}

export type Phone = {
  mac: string
  model: string
  modelLabel: string
  vendor: string
  user: PhoneUser | null
  extension: string
  encrypted: boolean
}

export type PhoneFilters = {
  text: string
  models: string[]
  users: string[]
  statuses?: PhoneStatus[]
}

export type NewPhoneRow = {
  mac: string
  model: string
  mainExtension: string
}

export type NewPhoneRowIssue =
  | 'phones.inventory.mac_invalid'
  | 'phones.inventory.mac_not_unicast'
  | 'phones.inventory.mac_already_exists'
  | 'phones.inventory.mac_duplicated'
  | 'phones.inventory.model_required'

export type NewPhoneRowIssues = {
  mac?: NewPhoneRowIssue
  model?: NewPhoneRowIssue
}

export type PhoneAssignmentOptions = {
  webPassword: string
  encrypted: boolean
}

export type AddPhoneResult = {
  mac: string
  rpsFailed: boolean
}

export type PhoneChanges = {
  model: string
  mainExtension: string
  encrypted: boolean
}

export type ProvisioningUrls = {
  firstAccess: string
  permanent: string
}

export type ProvisioningResult = {
  started: number
  failed: number
}

export class PhoneAssignmentError extends Error {
  readonly reason: unknown

  constructor(reason: unknown) {
    super(reason instanceof Error ? reason.message : 'Phone assignment failed')
    this.name = 'PhoneAssignmentError'
    this.reason = reason
  }
}

export class PhoneReassignmentError extends Error {
  readonly reason: unknown

  constructor(reason: unknown) {
    super(reason instanceof Error ? reason.message : 'Phone reassignment incomplete')
    this.name = 'PhoneReassignmentError'
    this.reason = reason
  }
}

export class MissingWebPasswordError extends Error {
  constructor() {
    super('The default settings of the phones are not available')
    this.name = 'MissingWebPasswordError'
  }
}

const TancrediPhoneSchema = v.object({
  mac: v.string(),
  model: v.nullish(v.string(), ''),
  display_name: v.nullish(v.string(), ''),
})

const TancrediPhonesResponseSchema = v.array(TancrediPhoneSchema)

const TancrediPhoneDetailSchema = v.object({
  mac: v.string(),
  model: v.nullish(v.string(), ''),
  provisioning_url1: v.nullish(v.string(), ''),
  provisioning_url2: v.nullish(v.string(), ''),
})

const PhoneAssignmentResponseSchema = v.object({
  extension: v.pipe(v.string(), v.nonEmpty()),
})

const PHONE_DEFAULTS_UNAVAILABLE = 'phone_defaults_unavailable'

const EXTENSION_NOT_RELEASED = 'extension_not_released'

export const parseTancrediPhones = (raw: unknown): TancrediPhone[] =>
  v.parse(TancrediPhonesResponseSchema, raw).map((phone) => ({
    mac: toTancrediMac(phone.mac),
    model: phone.model,
    vendor: phone.display_name,
  }))

export const parseProvisioningUrls = (raw: unknown): ProvisioningUrls => {
  const phone = v.parse(TancrediPhoneDetailSchema, raw)
  return { firstAccess: phone.provisioning_url1, permanent: phone.provisioning_url2 }
}

export const getAssignableUsers = (users: User[]): User[] =>
  users.filter(hasMainExtension).sort((a, b) => compareNatural(a.displayName, b.displayName))

export const getUserLabel = (user: Pick<User, 'displayName' | 'username'>): string =>
  `${user.displayName} (${user.username})`

export const isUserAtDeviceLimit = (user: Pick<User, 'devices'>): boolean =>
  user.devices.length >= MAX_DEVICES_PER_USER

export const getPhoneStatus = (
  phone: Pick<Phone, 'extension'>,
  registrations: PhoneRegistrations | undefined,
): PhoneStatus => {
  if (!phone.extension) {
    return 'unregistered'
  }

  if (!registrations) {
    return 'unknown'
  }
  return registrations[phone.extension]?.registered ? 'registered' : 'unregistered'
}

export const buildPhones = (
  tancrediPhones: TancrediPhone[],
  models: PhoneModel[],
  users: User[],
  encryption: PhoneEncryption,
): Phone[] => {
  const modelLabels = new Map(models.map((model) => [model.name, model.displayName]))
  const assignments = new Map<string, { user: PhoneUser; extension: string }>()

  for (const user of users) {
    for (const device of getPhysicalPhones(user)) {
      if (!isValidMac(device.mac) || !device.extension) {
        continue
      }
      const mac = toTancrediMac(device.mac)

      if (!assignments.has(mac)) {
        assignments.set(mac, {
          user: {
            username: user.username,
            displayName: user.displayName,
            mainExtension: user.mainExtension,
          },
          extension: device.extension,
        })
      }
    }
  }

  return tancrediPhones
    .map((phone) => {
      const assignment = assignments.get(phone.mac)

      return {
        mac: phone.mac,
        model: phone.model,
        modelLabel: modelLabels.get(phone.model) ?? phone.model,
        vendor: phone.vendor || getModelBrand(phone.model),
        user: assignment?.user ?? null,
        extension: assignment?.extension ?? '',
        encrypted: assignment ? encryption[assignment.extension] === true : false,
      }
    })
    .sort((a, b) => compareNatural(a.mac, b.mac))
}

export const filterPhones = (
  phones: Phone[],
  filters: PhoneFilters,
  registrations?: PhoneRegistrations,
): Phone[] =>
  phones.filter((phone) => {
    if (filters.models.length > 0 && !filters.models.includes(phone.model)) {
      return false
    }

    if (
      filters.statuses &&
      filters.statuses.length > 0 &&
      !filters.statuses.includes(getPhoneStatus(phone, registrations))
    ) {
      return false
    }

    if (
      filters.users.length > 0 &&
      !filters.users.includes(phone.user?.username ?? UNASSIGNED_FILTER_ID)
    ) {
      return false
    }
    return matchesText(
      filters.text,
      phone.mac,
      formatMac(phone.mac),
      phone.mac.replace(/-/g, ''),
      phone.modelLabel,
      phone.user?.displayName,
      phone.user?.username,
      phone.extension,
    )
  })

export const validateNewPhoneRows = (
  rows: NewPhoneRow[],
  existingMacs: string[],
): NewPhoneRowIssues[] => {
  const duplicated = findDuplicatedMacs(rows.map((row) => row.mac))

  return rows.map((row) => {
    const issues: NewPhoneRowIssues = {}

    if (!isValidMac(row.mac)) {
      issues.mac = 'phones.inventory.mac_invalid'
    } else if (!isUnicastMac(row.mac)) {
      issues.mac = 'phones.inventory.mac_not_unicast'
    } else if (existingMacs.includes(toTancrediMac(row.mac))) {
      issues.mac = 'phones.inventory.mac_already_exists'
    } else if (duplicated.includes(toTancrediMac(row.mac))) {
      issues.mac = 'phones.inventory.mac_duplicated'
    }

    if (!row.model) {
      issues.model = 'phones.inventory.model_required'
    }
    return issues
  })
}

export const isPhoneAlreadyRegistered = (error: unknown): boolean =>
  isApiError(error) && error.status === 409 && getTancrediProblemType(error.body) === 'phone-exists'

const phonePath = (mac: string) => `/phones/${encodeURIComponent(mac)}`

export const getTancrediPhones = async (): Promise<TancrediPhone[]> =>
  parseTancrediPhones(await tancredi.get('/phones'))

export const getProvisioningUrls = async (mac: string): Promise<ProvisioningUrls> =>
  parseProvisioningUrls(await tancredi.get(phonePath(mac)))

const assertPhoneModelSaved = async (mac: string, model: string): Promise<void> => {
  const phone = v.parse(TancrediPhoneDetailSchema, await tancredi.get(phonePath(mac)))

  if (phone.model !== model) {
    throw new PhoneSettingsNotSavedError()
  }
}

export const getProvisioningUrl = async (mac: string): Promise<string> => {
  const urls = await getProvisioningUrls(mac)
  return urls.firstAccess || urls.permanent
}

const macPath = (mac: string) => ({ params: { path: { mac } } })

const addToInventory = async (mac: string, model: string): Promise<void> => {
  await apiV2.POST('/phones', { body: { mac, model } })
}

const assertWebPassword = (webPassword: string | null) => {
  if (webPassword === '') {
    throw new MissingWebPasswordError()
  }
}

const putAssignment = async (
  mac: string,
  mainExtension: string,
  encrypted: boolean,
): Promise<string> => {
  try {
    return v.parse(
      PhoneAssignmentResponseSchema,
      unwrap(
        await apiV2.PUT('/phones/{mac}/assignment', {
          ...macPath(mac),
          body: { main_extension: mainExtension, encrypted },
        }),
      ),
    ).extension
  } catch (error) {
    if (getApiErrorType(error) === PHONE_DEFAULTS_UNAVAILABLE) {
      throw new MissingWebPasswordError()
    }
    throw error
  }
}

const deleteAssignment = async (mac: string): Promise<void> => {
  await apiV2.DELETE('/phones/{mac}/assignment', macPath(mac))
}

const registerToRemoteProvisioning = async (mac: string): Promise<boolean> => {
  try {
    await apiV2.PUT('/phones/{mac}/remote-provisioning', macPath(mac))
    return true
  } catch {
    return false
  }
}

export const addPhone = async (
  row: NewPhoneRow,
  vendor: string,
  options: PhoneAssignmentOptions,
): Promise<AddPhoneResult> => {
  const mac = toTancrediMac(row.mac)

  assertWebPassword(options.webPassword)
  await tancredi.post('/phones', { mac, model: row.model, display_name: vendor })

  try {
    await addToInventory(mac, row.model)
  } catch (error) {
    await tancredi.delete(phonePath(mac)).catch(() => undefined)
    throw error
  }
  const registered = await registerToRemoteProvisioning(mac)

  if (row.mainExtension) {
    try {
      await putAssignment(mac, row.mainExtension, options.encrypted)
    } catch (error) {
      throw new PhoneAssignmentError(error)
    }
  }
  return {
    mac,
    rpsFailed: !registered && REMOTE_PROVISIONING_VENDORS.includes(vendor.toLowerCase()),
  }
}

const reassignPhone = async (phone: Phone, changes: PhoneChanges): Promise<void> => {
  if (!changes.mainExtension) {
    await deleteAssignment(phone.mac)
    return
  }

  try {
    await putAssignment(phone.mac, changes.mainExtension, changes.encrypted)
  } catch (error) {
    throw getApiErrorType(error) === EXTENSION_NOT_RELEASED
      ? new PhoneReassignmentError(error)
      : error
  }
}

export const updatePhone = async (
  phone: Phone,
  changes: PhoneChanges,
  webPassword: string | null,
): Promise<void> => {
  const userChanged = changes.mainExtension !== (phone.user?.mainExtension ?? '')

  if (userChanged && changes.mainExtension) {
    assertWebPassword(webPassword)
  }

  if (changes.model !== phone.model) {
    await tancredi.patch(phonePath(phone.mac), { model: changes.model })

    try {
      await assertPhoneModelSaved(phone.mac, changes.model)
      await apiV2.PATCH('/phones/{mac}', { ...macPath(phone.mac), body: { model: changes.model } })
    } catch (error) {
      await tancredi.patch(phonePath(phone.mac), { model: phone.model }).catch(() => undefined)
      throw error
    }
  }

  if (userChanged) {
    await reassignPhone(phone, changes)
    return
  }

  if (phone.extension && changes.encrypted !== phone.encrypted) {
    await apiV2.PATCH('/phones/{mac}', {
      ...macPath(phone.mac),
      body: { encrypted: changes.encrypted },
    })
  }
}

export const deletePhone = async (phone: Phone): Promise<void> => {
  await apiV2.DELETE('/phones/{mac}', macPath(phone.mac))

  try {
    await tancredi.delete(phonePath(phone.mac))
  } catch (error) {
    if (!isApiError(error) || error.status !== 404) {
      throw error
    }
  }
}

export const runProvisioning = async (phones: Phone[]): Promise<ProvisioningResult> => {
  const queue = phones.filter((phone) => phone.extension !== '')
  const result: ProvisioningResult = { started: 0, failed: 0 }

  const reconfigureNext = async (): Promise<void> => {
    for (let phone = queue.shift(); phone; phone = queue.shift()) {
      try {
        await apiV2.POST('/phones/{mac}/reconfigure', macPath(phone.mac))
        result.started += 1
      } catch {
        result.failed += 1
      }
    }
  }

  await Promise.all(Array.from({ length: PROVISIONING_CONCURRENCY }, reconfigureNext))
  return result
}
