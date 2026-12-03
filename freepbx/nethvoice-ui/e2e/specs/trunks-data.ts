//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { REST_V2, v2, v2Users, type MockApi } from '../fixtures/mockApi'

export const PROVIDERS = [
  { id: 4, provider: 'messagenet', description: 'MessageNet', codecs: 'ulaw,alaw,g729' },
  { id: 13, provider: 'twt', description: 'TWT', codecs: 'ulaw,alaw' },
  { id: 32, provider: 'elevenlabs', description: 'ElevenLabs', codecs: 'ulaw,alaw,g722' },
]

export const CODECS = [
  { codec: 'alaw', enabled: true },
  { codec: 'ulaw', enabled: true },
  { codec: 'g729', enabled: true },
]

export const VOIP_TRUNK = {
  trunkid: 2,
  tech: 'pjsip',
  channelid: 'main_trunk',
  name: 'main_trunk',
  outcid: '0212345670',
  keepcid: 'off',
  maxchans: '',
  failscript: '',
  dialoutprefix: '',
  usercontext: '',
  provider: 'twt',
  disabled: 'off',
  continue: 'off',
  routedisplay: 'on',
  dialopts: false,
  username: 'account_98765',
  details: {
    username: 'account_98765',
    secret: 'invented-secret',
    sip_server: 'sip.example.org',
    codecs: 'g729',
    registration: 'send',
  },
}

export const BACKUP_TRUNK = {
  ...VOIP_TRUNK,
  trunkid: 3,
  channelid: 'backup_trunk',
  name: 'backup_trunk',
  outcid: '0212345671',
  provider: '',
  username: 'backup_user',
  details: { ...VOIP_TRUNK.details, sip_server: 'sip.backup.example.org', codecs: 'alaw,ulaw' },
}

export const GATEWAY_TRUNK = {
  ...VOIP_TRUNK,
  trunkid: 5,
  channelid: 'Patton_0b1cdd_isdn_0',
  name: 'Patton_0b1cdd_isdn_0',
  outcid: '',
  provider: '',
  username: 'Patton_0b1cdd_isdn_0',
  details: { ...VOIP_TRUNK.details, sip_server: '192.168.10.20', codecs: 'g729,alaw,ulaw' },
}

export const AI_AGENT_TRUNK = {
  ...VOIP_TRUNK,
  trunkid: 1,
  channelid: 'VoiceAgentTrunk_2',
  name: 'VoiceAgentTrunk_2',
  outcid: '',
  provider: 'satellite-agent',
  username: null,
  details: {
    sip_server: 'sip.agents.example.org',
    codecs: 'ulaw,alaw,g722',
    context: 'voice-agent-trunk-hangup',
  },
}

export const IAX_TRUNK = {
  ...VOIP_TRUNK,
  trunkid: 7,
  tech: 'iax2',
  channelid: 'legacy_iax',
  name: 'legacy_iax',
  outcid: '0212345672',
  provider: '',
  disabled: 'on',
  username: '',
  details: false,
}

export const OUTBOUND_ROUTES = [
  {
    route_id: 1,
    name: 'national_it',
    trunks: [
      { trunkid: 2, name: 'main_trunk' },
      { trunkid: 3, name: 'backup_trunk' },
    ],
  },
  { route_id: 2, name: 'cellphone_it', trunks: [{ trunkid: 3, name: 'backup_trunk' }] },
  { route_id: 3, name: 'Emergency', trunks: [{ trunkid: 5, name: 'Patton_0b1cdd_isdn_0' }] },
]

export const LIVE_STATE = {
  main_trunk: { name: 'main_trunk', status: 'online', registration: 'registered' },
  backup_trunk: { name: 'backup_trunk', status: 'offline', registration: 'rejected' },
  Patton_0b1cdd_isdn_0: { name: 'Patton_0b1cdd_isdn_0', status: 'online' },
}

const model = (
  id: number,
  name: string,
  manufacturer: string,
  description: string,
  ports: { isdn?: number; pri?: number; fxo?: number; fxs?: number },
) => ({
  id,
  model: name,
  manufacturer,
  tech: 'isdn',
  n_pri_trunks: ports.pri ?? 0,
  n_isdn_trunks: ports.isdn ?? 0,
  n_fxo_trunks: ports.fxo ?? 0,
  n_fxs_ext: ports.fxs ?? 0,
  description,
  proxy: 'sip:10.5.4.1:5060;lr',
  ipv4_green: 'voice.example.org',
})

export const GATEWAY_MODELS = {
  Patton: [
    model(11, 'TRI_FXO_2', 'Patton', 'TRINITY Analogico 2 Porte FXO', { fxo: 2 }),
    model(17, 'TRI_ISDN_2', 'Patton', 'TRINITY ISDN 2 Porte', { isdn: 2 }),
    model(19, 'TRI_PRI_1', 'Patton', 'TRINITY PRI 1 Porta', { pri: 1 }),
  ],
  Grandstream: [model(33, 'ht802', 'Grandstream', 'HT802 SIP 2 Porte FXS', { fxs: 2 })],
}

export const ISDN_GATEWAY = {
  id: 3,
  model_id: 17,
  name: 'Patton-TRINITY ISDN 2 Porte',
  ipv4: '',
  ipv4_new: '192.168.10.20',
  gateway: '192.168.10.1',
  ipv4_green: 'voice.example.org',
  netmask_green: '255.255.255.0',
  mac: '00:A0:BA:0B:1C:DD',
  proxy: 'proxy.example.org',
  model: 17,
  manufacturer: 'Patton',
  isConfigured: true,
  trunks_isdn: [{ name: 5, type: 'pmp' }],
  isConnected: false,
}

export const FXS_GATEWAY = {
  id: 4,
  model_id: 33,
  name: 'Grandstream-HT802 SIP 2 Porte FXS',
  ipv4: '',
  ipv4_new: '192.168.10.24',
  gateway: '192.168.10.1',
  ipv4_green: 'voice.example.org',
  netmask_green: '255.255.255.0',
  mac: '02:2A:3B:4C:5D:6E',
  proxy: 'proxy.example.org',
  model: 33,
  manufacturer: 'Grandstream',
  isConfigured: true,
  trunks_fxs: [{ linked_extension: '301' }],
  isConnected: false,
}

export const USERS = [
  { id: '1', username: 'a.miller', displayname: 'Anna Miller', default_extension: '300' },
  { id: '2', username: 'c.davis', displayname: 'Carl Davis', default_extension: '301' },
  { id: '3', username: 'guest', displayname: 'Guest', default_extension: 'none' },
]

export type TrunksMockData = {
  trunks?: unknown[]
  gateways?: unknown[]
  liveState?: unknown
  routes?: unknown[]
}

type LegacyTrunk = {
  trunkid: number | string
  tech: string
  name?: string | null
  outcid?: string | null
  provider?: string | null
  disabled?: string | null
  username?: string | null
  details?: Record<string, unknown> | false | null
}

const textOrNull = (value: unknown): string | null =>
  value === undefined || value === null || value === '' ? null : String(value)

export const toV2Trunk = (trunk: LegacyTrunk) => {
  const details = trunk.details || {}

  return {
    id: Number(trunk.trunkid),
    name: trunk.name ?? '',
    technology: trunk.tech.toLowerCase(),
    provider: textOrNull(trunk.provider),
    phone_number: textOrNull(trunk.outcid),
    username: textOrNull(trunk.username ?? details.username),
    sip_server: textOrNull(details.sip_server),
    codecs: String(details.codecs ?? '')
      .split(',')
      .filter(Boolean),
    context: textOrNull(details.context),
    disabled: trunk.disabled === 'on',
  }
}

export const v2Trunks = (trunks: LegacyTrunk[]) => v2({ trunks: trunks.map(toV2Trunk) })

export const v2Providers = (providers: typeof PROVIDERS = PROVIDERS) =>
  v2({
    providers: providers.map((provider) => ({
      provider: provider.provider,
      description: textOrNull(provider.description),
      codecs: String(provider.codecs ?? '')
        .split(',')
        .filter(Boolean),
      sip_server: textOrNull((provider as { sip_server?: string }).sip_server),
    })),
  })

export const v2Codecs = () => v2({ codecs: CODECS.map((codec) => codec.codec) })

type LegacyGatewayModel = ReturnType<typeof model>

export const v2GatewayModels = (models: Record<string, LegacyGatewayModel[]> = GATEWAY_MODELS) =>
  v2({
    models: Object.values(models)
      .flat()
      .map((item) => ({
        id: item.id,
        manufacturer: item.manufacturer,
        model: item.model,
        description: textOrNull(item.description),
        isdn_ports: item.n_isdn_trunks,
        pri_ports: item.n_pri_trunks,
        fxo_ports: item.n_fxo_trunks,
        fxs_ports: item.n_fxs_ext,
      })),
    pbx_address: Object.values(models).flat()[0]?.ipv4_green ?? null,
  })

type LegacyGateway = {
  id: number
  model_id?: number
  model?: number
  name: string
  manufacturer?: string | null
  mac: string
  ipv4?: string
  ipv4_new?: string
  gateway?: string
  ipv4_green?: string
  netmask_green?: string
  trunks_isdn?: { name: number; type?: string }[]
  trunks_pri?: { linked_trunk: number }[]
  trunks_fxo?: { linked_trunk: number; number?: string }[]
  trunks_fxs?: { linked_extension: string | number }[]
}

export const toV2Gateway = (gateway: LegacyGateway) => ({
  id: gateway.id,
  name: gateway.name,
  model_id: Number(gateway.model_id ?? gateway.model),
  manufacturer: textOrNull(gateway.manufacturer),
  mac: gateway.mac.toUpperCase(),
  ip_address: textOrNull(gateway.ipv4_new) ?? textOrNull(gateway.ipv4),
  netmask: textOrNull(gateway.netmask_green),
  network_gateway: textOrNull(gateway.gateway),
  pbx_address: textOrNull(gateway.ipv4_green),
  isdn_ports: (gateway.trunks_isdn ?? []).map((port) => ({
    trunk_id: Number(port.name),
    mode: port.type === 'pmp' ? 'pmp' : 'pp',
  })),
  pri_ports: (gateway.trunks_pri ?? []).map((port) => ({ trunk_id: Number(port.linked_trunk) })),
  fxo_ports: (gateway.trunks_fxo ?? []).map((port) => ({
    trunk_id: Number(port.linked_trunk),
    number: textOrNull(port.number),
  })),
  fxs_ports: (gateway.trunks_fxs ?? []).map((port) => ({
    extension: textOrNull(port.linked_extension),
  })),
})

export const v2Gateways = (gateways: LegacyGateway[]) => v2({ gateways: gateways.map(toV2Gateway) })

type LegacyOutboundRoute = {
  route_id: number | string
  name: string
  trunks?: { trunkid: number | string; name?: string | null }[] | null
}

export const v2OutboundRoutes = (routes: LegacyOutboundRoute[]) =>
  v2({
    routes: routes.map((route) => ({
      id: Number(route.route_id),
      name: route.name,
      trunks: (route.trunks ?? []).map((trunk) => ({
        id: Number(trunk.trunkid),
        name: trunk.name ?? '',
      })),
    })),
  })

export const mockTrunksApi = (mockApi: MockApi, data: TrunksMockData = {}) =>
  mockApi
    .on(
      'GET',
      `${REST_V2}/trunks`,
      v2Trunks((data.trunks ?? [VOIP_TRUNK, BACKUP_TRUNK, GATEWAY_TRUNK]) as LegacyTrunk[]),
    )
    .on('GET', `${REST_V2}/providers`, v2Providers())
    .on('GET', `${REST_V2}/codecs`, v2Codecs())
    .on(
      'GET',
      `${REST_V2}/gateways`,
      v2Gateways((data.gateways ?? [ISDN_GATEWAY, FXS_GATEWAY]) as LegacyGateway[]),
    )
    .on('GET', `${REST_V2}/gateway-models`, v2GatewayModels())
    .on('GET', `${REST_V2}/host-networks`, v2({ networks: [] }))
    .on('GET', `${REST_V2}/users`, v2Users(USERS))
    .on('GET', '/freepbx/rest/dashboard/live/trunks', { json: data.liveState ?? LIVE_STATE })
    .on(
      'GET',
      `${REST_V2}/outbound-routes`,
      v2OutboundRoutes((data.routes ?? OUTBOUND_ROUTES) as LegacyOutboundRoute[]),
    )
