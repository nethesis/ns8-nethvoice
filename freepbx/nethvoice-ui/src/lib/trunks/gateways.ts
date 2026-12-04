//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import i18n from '@/i18n'
import { getFieldErrors } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import type { components } from '@/lib/api/schema-v2'
import { compareNatural, matchesText } from '@/lib/common'
import { getClientErrorDetail } from '@/stores/notifications'
import type { Trunk } from './trunks'
import type { TrunksLiveState } from './liveState'

export const GATEWAYS_KEY = 'gateways'
export const GATEWAY_MODELS_KEY = 'gatewayModels'
export const HOST_NETWORKS_KEY = 'hostNetworks'

const ZERO_BASED_PORT_MANUFACTURERS = ['patton']

const IPV4_PATTERN = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

const HOST_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/

const LINE_NUMBER_PATTERN = /^\+?[0-9]+$/

const NUMERIC_HOST_PATTERN = /^[\d.]+$/

const NETWORK_FIELDS = ['ipAddress', 'netmask', 'networkGateway'] as const

const IntegerSchema = v.pipe(v.number(), v.integer())

const TextSchema = v.pipe(
  v.nullish(v.string(), ''),
  v.transform((value) => value ?? ''),
)

const GatewayModelsResponseSchema = v.object({
  models: v.array(
    v.object({
      id: IntegerSchema,
      model: v.string(),
      manufacturer: v.string(),
      description: TextSchema,
      isdn_ports: IntegerSchema,
      pri_ports: IntegerSchema,
      fxo_ports: IntegerSchema,
      fxs_ports: IntegerSchema,
    }),
  ),
  pbx_address: TextSchema,
})

const GatewaysResponseSchema = v.array(
  v.object({
    id: IntegerSchema,
    name: TextSchema,
    model_id: IntegerSchema,
    manufacturer: TextSchema,
    mac: TextSchema,
    ip_address: TextSchema,
    netmask: TextSchema,
    network_gateway: TextSchema,
    pbx_address: TextSchema,
    isdn_ports: v.array(v.object({ trunk_id: IntegerSchema, mode: v.picklist(['pp', 'pmp']) })),
    pri_ports: v.array(v.object({ trunk_id: IntegerSchema })),
    fxo_ports: v.array(v.object({ trunk_id: IntegerSchema, number: TextSchema })),
    fxs_ports: v.array(v.object({ extension: TextSchema })),
  }),
)

const HostNetworksResponseSchema = v.array(
  v.object({
    ip: TextSchema,
    netmask: TextSchema,
    gateway: TextSchema,
  }),
)

const GatewayConfigurationSchema = v.object({
  filename: v.string(),
  content: v.string(),
})

export type IsdnPortMode = 'pp' | 'pmp'

export type GatewayModel = {
  id: number
  manufacturer: string
  model: string
  description: string
  isdnPorts: number
  priPorts: number
  fxoPorts: number
  fxsPorts: number
  defaultPbxAddress: string
}

export type Gateway = {
  id: number
  name: string
  modelId: number
  manufacturer: string
  macAddress: string
  ipAddress: string
  netmask: string
  networkGateway: string
  pbxAddress: string
  isdnModes: IsdnPortMode[]
  fxoNumbers: string[]
  fxsExtensions: string[]
  trunkIds: number[]
}

export type GatewayForm = {
  manufacturer: string
  modelId: string
  macAddress: string
  ipAddress: string
  netmask: string
  networkGateway: string
  pbxAddress: string
  isdnModes: IsdnPortMode[]
  fxoNumbers: string[]
  fxsExtensions: string[]
}

export type GatewayField =
  | 'manufacturer'
  | 'modelId'
  | 'macAddress'
  | 'ipAddress'
  | 'netmask'
  | 'networkGateway'
  | 'pbxAddress'

export type GatewayValidationIssues = Partial<Record<GatewayField, string>> & {
  fxoNumbers?: Record<number, string>
  fxsExtensions?: Record<number, string>
}

export type GatewayStatus = 'connected' | 'not_connected' | 'unmonitored' | 'unknown' | 'disabled'

export type HostNetwork = {
  ip: string
  netmask: string
  gateway: string
}

export type GatewayCreateRequest = components['schemas']['V2GatewayCreate']

export type GatewayUpdateRequest = components['schemas']['V2GatewayUpdate']

export type GatewayConfigFile = {
  fileName: string
  file: Blob
}

export const parseGatewayModels = (raw: unknown): GatewayModel[] => {
  const { models, pbx_address: defaultPbxAddress } = v.parse(GatewayModelsResponseSchema, raw)
  const manufacturers = [...new Set(models.map((model) => model.manufacturer))]

  return manufacturers.flatMap((manufacturer) =>
    models
      .filter((model) => model.manufacturer === manufacturer)
      .map((model) => ({
        id: model.id,
        manufacturer: model.manufacturer,
        model: model.model,
        description: model.description.trim() || model.model,
        isdnPorts: model.isdn_ports,
        priPorts: model.pri_ports,
        fxoPorts: model.fxo_ports,
        fxsPorts: model.fxs_ports,
        defaultPbxAddress,
      }))
      .sort((a, b) => compareNatural(a.description, b.description)),
  )
}

export const parseGateways = (raw: unknown): Gateway[] =>
  v
    .parse(GatewaysResponseSchema, raw)
    .map((gateway) => ({
      id: gateway.id,
      name: gateway.name,
      modelId: gateway.model_id,
      manufacturer: gateway.manufacturer,
      macAddress: gateway.mac.toUpperCase(),
      ipAddress: gateway.ip_address,
      netmask: gateway.netmask,
      networkGateway: gateway.network_gateway,
      pbxAddress: gateway.pbx_address,
      isdnModes: gateway.isdn_ports.map((port) => port.mode),
      fxoNumbers: gateway.fxo_ports.map((port) => port.number),
      fxsExtensions: gateway.fxs_ports.map((port) => port.extension),
      trunkIds: [
        ...gateway.isdn_ports.map((port) => port.trunk_id),
        ...gateway.pri_ports.map((port) => port.trunk_id),
        ...gateway.fxo_ports.map((port) => port.trunk_id),
      ],
    }))
    .sort(
      (a, b) =>
        compareNatural(a.manufacturer, b.manufacturer) || compareNatural(a.ipAddress, b.ipAddress),
    )

export const parseHostNetworks = (raw: unknown): HostNetwork[] =>
  v.parse(HostNetworksResponseSchema, raw)

export const getGatewayModels = async (): Promise<GatewayModel[]> =>
  parseGatewayModels(unwrap(await apiV2.GET('/gateway-models')))

export const getGateways = async (): Promise<Gateway[]> =>
  parseGateways(unwrap(await apiV2.GET('/gateways')).gateways)

export const getHostNetworks = async (): Promise<HostNetwork[]> =>
  parseHostNetworks(unwrap(await apiV2.GET('/host-networks')).networks)

export const getManufacturers = (models: GatewayModel[]): string[] => [
  ...new Set(models.map((model) => model.manufacturer)),
]

export const findGatewayModel = (
  models: GatewayModel[],
  modelId: number | string,
): GatewayModel | undefined => models.find((model) => model.id === Number(modelId))

export const getModelLabel = (model: GatewayModel): string =>
  model.description === model.model ? model.model : `${model.description} (${model.model})`

export const getGatewayModelDescription = (gateway: Gateway, models: GatewayModel[]): string =>
  findGatewayModel(models, gateway.modelId)?.description ?? ''

export const getGatewayLabel = (gateway: Gateway, models: GatewayModel[]): string => {
  const description = getGatewayModelDescription(gateway, models)

  return description
    ? [gateway.manufacturer, description].filter(Boolean).join(' ')
    : gateway.name || gateway.manufacturer
}

export const getGatewayDisplayName = (gateway: Pick<Gateway, 'name' | 'manufacturer'>): string => {
  const prefix = `${gateway.manufacturer}-`

  return gateway.manufacturer && gateway.name.startsWith(prefix)
    ? `${gateway.manufacturer} ${gateway.name.slice(prefix.length)}`
    : gateway.name || gateway.manufacturer
}

export const getPortNumber = (manufacturer: string, index: number): number =>
  ZERO_BASED_PORT_MANUFACTURERS.includes(manufacturer.toLowerCase()) ? index : index + 1

export const hasGatewayLines = (
  gateway: Pick<Gateway, 'isdnModes' | 'fxoNumbers' | 'trunkIds'>,
): boolean =>
  gateway.isdnModes.length > 0 || gateway.fxoNumbers.length > 0 || gateway.trunkIds.length > 0

export const getGatewayTrunkIds = (gateways: Gateway[]): number[] =>
  gateways.flatMap((gateway) => gateway.trunkIds)

export const filterGateways = (
  gateways: Gateway[],
  textFilter: string,
  models: GatewayModel[],
): Gateway[] =>
  gateways.filter((gateway) =>
    matchesText(
      textFilter,
      gateway.manufacturer,
      getGatewayModelDescription(gateway, models),
      gateway.ipAddress,
      formatMacAddress(gateway.macAddress),
      gateway.macAddress,
    ),
  )

export const getGatewayStatus = (
  gateway: Gateway,
  trunks: Trunk[] | undefined,
  liveState: TrunksLiveState | undefined,
): GatewayStatus => {
  if (gateway.trunkIds.length === 0) {
    return 'unmonitored'
  }

  const gatewayTrunks = trunks?.filter((trunk) => gateway.trunkIds.includes(trunk.id)) ?? []

  if (gatewayTrunks.length > 0 && gatewayTrunks.every((trunk) => trunk.disabled)) {
    return 'disabled'
  }

  if (!trunks || !liveState) {
    return 'unknown'
  }
  const states = gatewayTrunks
    .filter((trunk) => !trunk.disabled)
    .map((trunk) => liveState[trunk.name]?.status)
    .filter((status) => status !== undefined && status !== 'unmonitored')

  if (states.length === 0) {
    return 'unknown'
  }
  return states.some((status) => status === 'online' || status === 'busy')
    ? 'connected'
    : 'not_connected'
}

export const normalizeMacAddress = (macAddress: string): string => {
  const digits = macAddress.replace(/[:.\-\s]/g, '').toUpperCase()

  if (!/^[0-9A-F]{12}$/.test(digits)) {
    return ''
  }
  return digits.replace(/(.{2})(?=.)/g, '$1:')
}

export const formatMacAddress = (macAddress: string): string =>
  normalizeMacAddress(macAddress) || macAddress

const isUnicastMacAddress = (macAddress: string): boolean =>
  (parseInt(macAddress.slice(0, 2), 16) & 1) === 0 && !/^(00:){5}00$/.test(macAddress)

export const isIpv4Address = (value: string): boolean => IPV4_PATTERN.test(value)

const toIpv4Number = (value: string): number =>
  value.split('.').reduce((result, octet) => result * 256 + Number(octet), 0)

export const isNetmask = (value: string): boolean => {
  if (!isIpv4Address(value)) {
    return false
  }
  const bits = value
    .split('.')
    .map((octet) => Number(octet).toString(2).padStart(8, '0'))
    .join('')

  return /^1+0*$/.test(bits)
}

const getNetworkIssues = (
  ipAddress: string,
  netmask: string,
  networkGateway: string,
): Pick<GatewayValidationIssues, 'ipAddress' | 'netmask' | 'networkGateway'> => {
  if (!isIpv4Address(ipAddress) || !isNetmask(netmask)) {
    return {}
  }
  const mask = toIpv4Number(netmask)
  const hostBits = 2 ** 32 - 1 - mask

  if (hostBits < 3) {
    return { netmask: 'trunks.physical.netmask_without_hosts' }
  }
  const ip = toIpv4Number(ipAddress)
  const hostPart = ip % (hostBits + 1)

  if (hostPart === 0 || hostPart === hostBits) {
    return { ipAddress: 'trunks.physical.ip_address_not_host' }
  }

  if (!isIpv4Address(networkGateway)) {
    return {}
  }
  const gateway = toIpv4Number(networkGateway)

  if (gateway === ip) {
    return { networkGateway: 'trunks.physical.network_gateway_same_as_ip' }
  }

  if (ip - hostPart !== gateway - (gateway % (hostBits + 1))) {
    return { networkGateway: 'trunks.physical.network_gateway_outside_subnet' }
  }
  return {}
}

const resizePorts = <T>(ports: T[], length: number, fallback: T): T[] =>
  Array.from({ length }, (_, index) => ports[index] ?? fallback)

export const getEmptyGatewayForm = (
  defaultPbxAddress = '',
  network?: HostNetwork,
): GatewayForm => ({
  manufacturer: '',
  modelId: '',
  macAddress: '',
  ipAddress: '',
  netmask: network?.netmask ?? '',
  networkGateway: network?.gateway ?? '',
  pbxAddress: defaultPbxAddress,
  isdnModes: [],
  fxoNumbers: [],
  fxsExtensions: [],
})

export const getGatewayForm = (gateway: Gateway): GatewayForm => ({
  manufacturer: gateway.manufacturer,
  modelId: String(gateway.modelId),
  macAddress: gateway.macAddress,
  ipAddress: gateway.ipAddress,
  netmask: gateway.netmask,
  networkGateway: gateway.networkGateway,
  pbxAddress: gateway.pbxAddress,
  isdnModes: [...gateway.isdnModes],
  fxoNumbers: [...gateway.fxoNumbers],
  fxsExtensions: [...gateway.fxsExtensions],
})

export const withModelPorts = (
  form: GatewayForm,
  model: GatewayModel | undefined,
): GatewayForm => ({
  ...form,
  isdnModes: resizePorts<IsdnPortMode>(form.isdnModes, model?.isdnPorts ?? 0, 'pp'),
  fxoNumbers: resizePorts(form.fxoNumbers, model?.fxoPorts ?? 0, ''),
  fxsExtensions: resizePorts(form.fxsExtensions, model?.fxsPorts ?? 0, ''),
})

export const validateGatewayForm = (
  form: GatewayForm,
  options: { model: GatewayModel | undefined; existingMacAddresses: string[] },
): GatewayValidationIssues => {
  const issues: GatewayValidationIssues = {}
  const macAddress = normalizeMacAddress(form.macAddress)

  if (!form.manufacturer) {
    issues.manufacturer = 'trunks.physical.manufacturer_required'
  }

  if (!options.model) {
    issues.modelId = 'trunks.physical.model_required'
  }

  if (!form.macAddress.trim()) {
    issues.macAddress = 'trunks.physical.mac_address_required'
  } else if (!macAddress) {
    issues.macAddress = 'trunks.physical.mac_address_invalid'
  } else if (!isUnicastMacAddress(macAddress)) {
    issues.macAddress = 'trunks.physical.mac_address_not_unicast'
  } else if (
    options.existingMacAddresses.some((existing) => formatMacAddress(existing) === macAddress)
  ) {
    issues.macAddress = 'trunks.physical.mac_address_already_used'
  }

  if (!form.ipAddress.trim()) {
    issues.ipAddress = 'trunks.physical.ip_address_required'
  } else if (!isIpv4Address(form.ipAddress.trim())) {
    issues.ipAddress = 'trunks.physical.ip_address_invalid'
  }

  if (!form.netmask.trim()) {
    issues.netmask = 'trunks.physical.netmask_required'
  } else if (!isNetmask(form.netmask.trim())) {
    issues.netmask = 'trunks.physical.netmask_invalid'
  }

  if (!form.networkGateway.trim()) {
    issues.networkGateway = 'trunks.physical.network_gateway_required'
  } else if (!isIpv4Address(form.networkGateway.trim())) {
    issues.networkGateway = 'trunks.physical.ip_address_invalid'
  }

  if (!form.pbxAddress.trim()) {
    issues.pbxAddress = 'trunks.physical.pbx_address_required'
  } else if (
    !HOST_PATTERN.test(form.pbxAddress.trim()) ||
    (NUMERIC_HOST_PATTERN.test(form.pbxAddress.trim()) && !isIpv4Address(form.pbxAddress.trim()))
  ) {
    issues.pbxAddress = 'trunks.physical.pbx_address_invalid'
  }

  const networkIssues = getNetworkIssues(
    form.ipAddress.trim(),
    form.netmask.trim(),
    form.networkGateway.trim(),
  )

  for (const field of NETWORK_FIELDS) {
    const networkIssue = networkIssues[field]

    if (networkIssue && !issues[field]) {
      issues[field] = networkIssue
    }
  }

  const fxoIssues: Record<number, string> = {}

  form.fxoNumbers.forEach((number, index) => {
    if (number.trim() && !LINE_NUMBER_PATTERN.test(number.trim())) {
      fxoIssues[index] = 'trunks.physical.line_number_invalid'
    }
  })

  if (Object.keys(fxoIssues).length > 0) {
    issues.fxoNumbers = fxoIssues
  }

  const fxsIssues: Record<number, string> = {}

  form.fxsExtensions.forEach((extension, index) => {
    if (!extension) {
      return
    }

    if (form.fxsExtensions.slice(0, index).some((previous) => !previous)) {
      fxsIssues[index] = 'trunks.physical.fxs_previous_port_required'
    } else if (form.fxsExtensions.indexOf(extension) !== index) {
      fxsIssues[index] = 'trunks.physical.fxs_user_already_assigned'
    }
  })

  if (Object.keys(fxsIssues).length > 0) {
    issues.fxsExtensions = fxsIssues
  }
  return issues
}

export const hasGatewayValidationIssues = (issues: GatewayValidationIssues): boolean =>
  Object.keys(issues).length > 0

export const toGatewayUpdateRequest = (
  form: GatewayForm,
  model: GatewayModel,
): GatewayUpdateRequest => ({
  mac: normalizeMacAddress(form.macAddress),
  ip_address: form.ipAddress.trim(),
  netmask: form.netmask.trim(),
  network_gateway: form.networkGateway.trim(),
  pbx_address: form.pbxAddress.trim(),
  isdn_ports: form.isdnModes.slice(0, model.isdnPorts).map((mode) => ({ mode })),
  fxo_ports: form.fxoNumbers.slice(0, model.fxoPorts).map((number) => ({ number: number.trim() })),
  fxs_ports: form.fxsExtensions
    .slice(0, model.fxsPorts)
    .filter((extension) => extension !== '')
    .map((extension) => ({ extension })),
})

export const toGatewayCreateRequest = (
  form: GatewayForm,
  model: GatewayModel,
): GatewayCreateRequest => ({ model_id: model.id, ...toGatewayUpdateRequest(form, model) })

export const postGateway = async (request: GatewayCreateRequest): Promise<number> =>
  unwrap(await apiV2.POST('/gateways', { body: request })).id

export const putGateway = async (
  gatewayId: number,
  request: GatewayUpdateRequest,
): Promise<void> => {
  await apiV2.PUT('/gateways/{id}', {
    params: { path: { id: gatewayId } },
    body: request,
  })
}

export const getRemovedFxsExtensions = (previous: string[], current: string[]): string[] =>
  previous.filter((extension, index) => extension !== '' && current[index] !== extension)

export const deleteGateway = async (gatewayId: number): Promise<void> => {
  await apiV2.DELETE('/gateways/{id}', { params: { path: { id: gatewayId } } })
}

export const decodeBase64 = (encoded: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))

export const parseGatewayConfigFile = (raw: unknown): GatewayConfigFile => {
  const { filename, content } = v.parse(GatewayConfigurationSchema, raw)

  return {
    fileName: filename,
    file: new Blob([decodeBase64(content)], { type: 'application/octet-stream' }),
  }
}

export const getGatewayConfigFile = async (gateway: Gateway): Promise<GatewayConfigFile> =>
  parseGatewayConfigFile(
    unwrap(
      await apiV2.GET('/gateways/{id}/configuration', { params: { path: { id: gateway.id } } }),
    ),
  )

const GATEWAY_SERVER_FIELDS: Record<string, GatewayField> = {
  mac: 'macAddress',
  ip_address: 'ipAddress',
  netmask: 'netmask',
  network_gateway: 'networkGateway',
  pbx_address: 'pbxAddress',
}

const GATEWAY_SERVER_MESSAGES: Record<GatewayField, Record<string, string>> = {
  manufacturer: {},
  modelId: {},
  macAddress: {
    required: 'trunks.physical.mac_address_required',
    invalid_format: 'trunks.physical.mac_address_invalid',
    already_exists: 'trunks.physical.mac_address_already_used',
  },
  ipAddress: {
    required: 'trunks.physical.ip_address_required',
    invalid_format: 'trunks.physical.ip_address_invalid',
  },
  netmask: {
    required: 'trunks.physical.netmask_required',
    invalid_format: 'trunks.physical.netmask_invalid',
  },
  networkGateway: {
    required: 'trunks.physical.network_gateway_required',
    invalid_format: 'trunks.physical.ip_address_invalid',
  },
  pbxAddress: {
    required: 'trunks.physical.pbx_address_required',
    invalid_format: 'trunks.physical.pbx_address_invalid',
  },
}

const GATEWAY_PORT_MESSAGES: Record<string, string> = {
  'fxo_ports.number.invalid_format': 'trunks.physical.line_number_invalid',
  'fxs_ports.extension.already_exists': 'trunks.physical.fxs_user_already_assigned',
  'fxs_ports.extension.not_found': 'trunks.physical.fxs_user_not_found',
}

export const getGatewayServerIssues = (error: unknown): GatewayValidationIssues => {
  const issues: GatewayValidationIssues = {}

  for (const [key, code] of Object.entries(getFieldErrors(error))) {
    const field = GATEWAY_SERVER_FIELDS[key]
    const message = field ? GATEWAY_SERVER_MESSAGES[field][code] : undefined

    if (field && message) {
      issues[field] = message
      continue
    }
    const port = /^(fxo_ports|fxs_ports)\.(\d+)\.(number|extension)$/.exec(key)
    const portMessage = port ? GATEWAY_PORT_MESSAGES[`${port[1]}.${port[3]}.${code}`] : undefined

    if (port && portMessage) {
      const kind = port[1] === 'fxo_ports' ? 'fxoNumbers' : 'fxsExtensions'
      issues[kind] = { ...issues[kind], [Number(port[2])]: portMessage }
    }
  }
  return issues
}

export const describeGatewayError = (error: unknown): string =>
  getFieldErrors(error).mac === 'already_exists'
    ? i18n.global.t('trunks.physical.mac_address_already_used')
    : getClientErrorDetail(error)
