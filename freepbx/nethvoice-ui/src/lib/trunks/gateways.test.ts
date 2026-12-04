//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import {
  decodeBase64,
  describeGatewayError,
  filterGateways,
  findGatewayModel,
  formatMacAddress,
  getEmptyGatewayForm,
  getGatewayDisplayName,
  getGatewayForm,
  getGatewayLabel,
  getGatewayServerIssues,
  getGatewayStatus,
  getGatewayTrunkIds,
  getManufacturers,
  getModelLabel,
  getPortNumber,
  getRemovedFxsExtensions,
  hasGatewayLines,
  hasGatewayValidationIssues,
  isIpv4Address,
  isNetmask,
  normalizeMacAddress,
  parseGatewayModels,
  parseGateways,
  parseHostNetworks,
  parseGatewayConfigFile,
  toGatewayCreateRequest,
  toGatewayUpdateRequest,
  validateGatewayForm,
  withModelPorts,
  type GatewayForm,
  type GatewayModel,
} from './gateways'
import type { Trunk } from './trunks'

const rawModel = (
  id: number,
  model: string,
  manufacturer: string,
  description: string | null,
  ports: { isdn?: number; pri?: number; fxo?: number; fxs?: number },
) => ({
  id,
  model,
  manufacturer,
  description,
  isdn_ports: ports.isdn ?? 0,
  pri_ports: ports.pri ?? 0,
  fxo_ports: ports.fxo ?? 0,
  fxs_ports: ports.fxs ?? 0,
})

const rawModels = {
  models: [
    rawModel(17, 'TRI_ISDN_2', 'Patton', 'TRINITY ISDN 2 Porte', { isdn: 2 }),
    rawModel(11, 'TRI_FXO_2', 'Patton', 'TRINITY Analogico 2 Porte FXO', { fxo: 2 }),
    rawModel(33, 'ht802', 'Grandstream', 'HT802 SIP 2 Porte FXS', { fxs: 2 }),
    rawModel(19, 'TRI_PRI_1', 'Patton', 'TRINITY PRI 1 Porta', { pri: 1 }),
  ],
  pbx_address: 'voice.example.org',
}

const models = parseGatewayModels(rawModels)

const modelById = (id: number): GatewayModel => {
  const model = findGatewayModel(models, id)

  if (!model) {
    throw new Error(`missing model ${id}`)
  }
  return model
}

const isdnModel = modelById(17)
const fxoModel = modelById(11)
const priModel = modelById(19)
const fxsModel = modelById(33)

const rawGateways = [
  {
    id: 4,
    name: 'Grandstream-HT802 SIP 2 Porte FXS',
    model_id: 33,
    manufacturer: 'Grandstream',
    mac: '02:2a:3b:4c:5d:6e',
    ip_address: '192.168.10.24',
    netmask: '255.255.255.0',
    network_gateway: '192.168.10.1',
    pbx_address: 'voice.example.org',
    isdn_ports: [],
    pri_ports: [],
    fxo_ports: [],
    fxs_ports: [{ extension: '301' }],
  },
  {
    id: 3,
    name: 'Patton-TRINITY ISDN 2 Porte',
    model_id: 17,
    manufacturer: 'Patton',
    mac: '00:A0:BA:0B:1C:DD',
    ip_address: '192.168.10.20',
    netmask: '255.255.255.0',
    network_gateway: '192.168.10.1',
    pbx_address: 'voice.example.org',
    isdn_ports: [
      { trunk_id: 5, mode: 'pp' },
      { trunk_id: 6, mode: 'pmp' },
    ],
    pri_ports: [],
    fxo_ports: [],
    fxs_ports: [],
  },
]

const gateways = parseGateways(rawGateways)
const [fxsGateway, isdnGateway] = gateways

const filledForm: GatewayForm = {
  manufacturer: 'Patton',
  modelId: '17',
  macAddress: '00:a0:ba:0b:1c:dd',
  ipAddress: '192.168.10.20',
  netmask: '255.255.255.0',
  networkGateway: '192.168.10.1',
  pbxAddress: 'voice.example.org',
  isdnModes: ['pp', 'pmp'],
  fxoNumbers: [],
  fxsExtensions: [],
}

const trunks: Trunk[] = [5, 6].map((id) => ({
  id,
  name: `Patton_0b1cdd_isdn_${id - 5}`,
  technology: 'pjsip',
  phoneNumber: '',
  username: '',
  provider: '',
  sipServer: '192.168.10.20',
  codecs: [],
  disabled: false,
  context: '',
}))

describe('parseGatewayModels', () => {
  it('should flatten the models keeping the manufacturer order', () => {
    expect(getManufacturers(models)).toEqual(['Patton', 'Grandstream'])
  })

  it('should sort the models of a manufacturer by description', () => {
    expect(models.map((model) => model.id)).toEqual([11, 17, 19, 33])
  })

  it('should map the port counts and the default PBX address', () => {
    expect(fxoModel).toEqual({
      id: 11,
      manufacturer: 'Patton',
      model: 'TRI_FXO_2',
      description: 'TRINITY Analogico 2 Porte FXO',
      isdnPorts: 0,
      priPorts: 0,
      fxoPorts: 2,
      fxsPorts: 0,
      defaultPbxAddress: 'voice.example.org',
    })
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseGatewayModels({ Patton: [{ id: 'x' }] })).toThrow()
    expect(() => parseGatewayModels({ models: [{ ...rawModels.models[0], id: '17' }] })).toThrow()
  })
})

describe('parseGateways', () => {
  it('should map a gateway with FXS ports', () => {
    expect(fxsGateway).toEqual({
      id: 4,
      name: 'Grandstream-HT802 SIP 2 Porte FXS',
      modelId: 33,
      manufacturer: 'Grandstream',
      macAddress: '02:2A:3B:4C:5D:6E',
      ipAddress: '192.168.10.24',
      netmask: '255.255.255.0',
      networkGateway: '192.168.10.1',
      pbxAddress: 'voice.example.org',
      isdnModes: [],
      fxoNumbers: [],
      fxsExtensions: ['301'],
      trunkIds: [],
    })
  })

  it('should collect port modes and trunk identifiers of an ISDN gateway', () => {
    expect(isdnGateway).toMatchObject({
      id: 3,
      modelId: 17,
      isdnModes: ['pp', 'pmp'],
      trunkIds: [5, 6],
    })
  })

  it('should collect the trunks of PRI and FXO ports', () => {
    const [gateway] = parseGateways([
      {
        ...rawGateways[1],
        isdn_ports: [],
        pri_ports: [{ trunk_id: 7 }],
        fxo_ports: [
          { trunk_id: 8, number: '0000000002' },
          { trunk_id: 9, number: null },
        ],
      },
    ])

    expect(gateway.trunkIds).toEqual([7, 8, 9])
    expect(gateway.fxoNumbers).toEqual(['0000000002', ''])
  })

  it('should accept an empty list', () => {
    expect(parseGateways([])).toEqual([])
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseGateways(null)).toThrow()
  })
})

describe('parseHostNetworks', () => {
  it('should accept an empty list and refuse a missing value', () => {
    expect(parseHostNetworks([])).toEqual([])
    expect(() => parseHostNetworks(null)).toThrow()
  })

  it('should read the local networks of the host', () => {
    expect(
      parseHostNetworks([
        {
          network: '192.168.5.0',
          ip: '192.168.5.14',
          netmask: '255.255.255.0',
          gateway: null,
        },
      ]),
    ).toEqual([{ ip: '192.168.5.14', netmask: '255.255.255.0', gateway: '' }])
  })
})

describe('labels', () => {
  it('should label a model with description and code', () => {
    expect(getModelLabel(isdnModel)).toBe('TRINITY ISDN 2 Porte (TRI_ISDN_2)')
  })

  it('should label a gateway with manufacturer and model description', () => {
    expect(getGatewayLabel(isdnGateway, models)).toBe('Patton TRINITY ISDN 2 Porte')
  })

  it('should fall back to the configuration name when the model is unknown', () => {
    expect(getGatewayLabel({ ...isdnGateway, manufacturer: '', modelId: 999 }, models)).toBe(
      'Patton-TRINITY ISDN 2 Porte',
    )
  })

  it('should number the ports from 0 on Patton and from 1 elsewhere', () => {
    expect(getPortNumber('Patton', 0)).toBe(0)
    expect(getPortNumber('Grandstream', 0)).toBe(1)
  })
})

describe('getGatewayTrunkIds', () => {
  it('should list the trunks created by every gateway', () => {
    expect(getGatewayTrunkIds(gateways)).toEqual([5, 6])
  })
})

describe('filterGateways', () => {
  it('should match manufacturer, model, IP and MAC address', () => {
    expect(filterGateways(gateways, '', models)).toHaveLength(2)
    expect(filterGateways(gateways, 'patton', models).map((item) => item.id)).toEqual([3])
    expect(filterGateways(gateways, 'ht802', models).map((item) => item.id)).toEqual([4])
    expect(filterGateways(gateways, '10.24', models).map((item) => item.id)).toEqual([4])
    expect(filterGateways(gateways, '0b:1c', models).map((item) => item.id)).toEqual([3])
    expect(filterGateways(gateways, 'nothing', models)).toEqual([])
  })

  it('should match a legacy MAC address saved without separators', () => {
    const legacy = [{ ...isdnGateway, macAddress: '00A0BA0B1CFF' }]

    expect(filterGateways(legacy, '00:A0:BA:0B:1C:FF', models)).toHaveLength(1)
    expect(formatMacAddress('00A0BA0B1CFF')).toBe('00:A0:BA:0B:1C:FF')
    expect(formatMacAddress('not a mac')).toBe('not a mac')
  })
})

describe('getGatewayStatus', () => {
  it('should be unknown without live state', () => {
    expect(getGatewayStatus(isdnGateway, trunks, undefined)).toBe('unknown')
    expect(getGatewayStatus(isdnGateway, undefined, {})).toBe('unknown')
  })

  it('should be unmonitored for a gateway without trunks', () => {
    expect(getGatewayStatus(fxsGateway, trunks, {})).toBe('unmonitored')
    expect(getGatewayStatus(fxsGateway, undefined, undefined)).toBe('unmonitored')
  })

  it('should be unknown when the PBX does not monitor the trunks yet', () => {
    expect(getGatewayStatus(isdnGateway, trunks, {})).toBe('unknown')
    expect(
      getGatewayStatus(isdnGateway, trunks, {
        Patton_0b1cdd_isdn_0: { status: 'unmonitored', registration: 'unmonitored' },
      }),
    ).toBe('unknown')
  })

  it('should be connected when at least one trunk is reachable', () => {
    expect(
      getGatewayStatus(isdnGateway, trunks, {
        Patton_0b1cdd_isdn_0: { status: 'offline', registration: 'unmonitored' },
        Patton_0b1cdd_isdn_1: { status: 'online', registration: 'unmonitored' },
      }),
    ).toBe('connected')
  })

  it('should be disabled when every trunk of the gateway is disabled', () => {
    const disabledTrunks = trunks.map((trunk) => ({ ...trunk, disabled: true }))

    expect(getGatewayStatus(isdnGateway, disabledTrunks, {})).toBe('disabled')
    expect(getGatewayStatus(isdnGateway, disabledTrunks, undefined)).toBe('disabled')
  })

  it('should ignore the disabled trunks when some are still enabled', () => {
    const mixedTrunks = trunks.map((trunk, index) => ({ ...trunk, disabled: index === 0 }))

    expect(
      getGatewayStatus(isdnGateway, mixedTrunks, {
        Patton_0b1cdd_isdn_0: { status: 'online', registration: 'unmonitored' },
        Patton_0b1cdd_isdn_1: { status: 'offline', registration: 'unmonitored' },
      }),
    ).toBe('not_connected')
  })

  it('should be not connected when every trunk is unreachable', () => {
    expect(
      getGatewayStatus(isdnGateway, trunks, {
        Patton_0b1cdd_isdn_0: { status: 'offline', registration: 'unmonitored' },
        Patton_0b1cdd_isdn_1: { status: 'offline', registration: 'unmonitored' },
      }),
    ).toBe('not_connected')
  })
})

describe('address helpers', () => {
  it('should normalize a MAC address to upper case with colons', () => {
    expect(normalizeMacAddress('00:a0:ba:0b:1c:dd')).toBe('00:A0:BA:0B:1C:DD')
    expect(normalizeMacAddress('00-A0-BA-0B-1C-DD')).toBe('00:A0:BA:0B:1C:DD')
    expect(normalizeMacAddress(' 00a0ba0b1cdd ')).toBe('00:A0:BA:0B:1C:DD')
  })

  it('should reject a malformed MAC address', () => {
    expect(normalizeMacAddress('00:a0:ba:0b:1c')).toBe('')
    expect(normalizeMacAddress('zz:a0:ba:0b:1c:dd')).toBe('')
  })

  it('should recognize IPv4 addresses', () => {
    expect(isIpv4Address('192.168.10.20')).toBe(true)
    expect(isIpv4Address('192.168.10.256')).toBe(false)
    expect(isIpv4Address('192.168.10')).toBe(false)
    expect(isIpv4Address('voice.example.org')).toBe(false)
  })

  it('should recognize subnet masks', () => {
    expect(isNetmask('255.255.255.0')).toBe(true)
    expect(isNetmask('255.255.252.0')).toBe(true)
    expect(isNetmask('255.0.255.0')).toBe(false)
    expect(isNetmask('0.0.0.0')).toBe(false)
    expect(isNetmask('192.168.1.1')).toBe(false)
  })
})

describe('gateway form', () => {
  it('should prefill PBX address and network of a new gateway', () => {
    expect(
      getEmptyGatewayForm('voice.example.org', {
        ip: '192.168.5.14',
        netmask: '255.255.255.0',
        gateway: '192.168.5.1',
      }),
    ).toMatchObject({
      manufacturer: '',
      modelId: '',
      pbxAddress: 'voice.example.org',
      netmask: '255.255.255.0',
      networkGateway: '192.168.5.1',
    })
  })

  it('should prefill the form of a configured gateway', () => {
    expect(getGatewayForm(isdnGateway)).toEqual({ ...filledForm, macAddress: '00:A0:BA:0B:1C:DD' })
  })

  it('should size the port settings on the model, keeping the values already set', () => {
    const form = withModelPorts({ ...filledForm, isdnModes: ['pmp'] }, isdnModel)

    expect(form.isdnModes).toEqual(['pmp', 'pp'])
    expect(withModelPorts(form, fxoModel)).toMatchObject({
      isdnModes: [],
      fxoNumbers: ['', ''],
      fxsExtensions: [],
    })
    expect(withModelPorts(form, fxsModel).fxsExtensions).toEqual(['', ''])
    expect(withModelPorts(form, undefined)).toMatchObject({
      isdnModes: [],
      fxoNumbers: [],
      fxsExtensions: [],
    })
  })
})

describe('validateGatewayForm', () => {
  it('should accept a complete form', () => {
    const issues = validateGatewayForm(filledForm, { model: isdnModel, existingMacAddresses: [] })

    expect(issues).toEqual({})
    expect(hasGatewayValidationIssues(issues)).toBe(false)
  })

  it('should require every field', () => {
    expect(
      validateGatewayForm(getEmptyGatewayForm(), { model: undefined, existingMacAddresses: [] }),
    ).toEqual({
      manufacturer: 'trunks.physical.manufacturer_required',
      modelId: 'trunks.physical.model_required',
      macAddress: 'trunks.physical.mac_address_required',
      ipAddress: 'trunks.physical.ip_address_required',
      netmask: 'trunks.physical.netmask_required',
      networkGateway: 'trunks.physical.network_gateway_required',
      pbxAddress: 'trunks.physical.pbx_address_required',
    })
  })

  it('should check the format of the addresses', () => {
    expect(
      validateGatewayForm(
        {
          ...filledForm,
          macAddress: '00:a0:ba',
          ipAddress: '192.168.10',
          netmask: '255.0.255.0',
          networkGateway: 'gateway',
          pbxAddress: 'voice example',
        },
        { model: isdnModel, existingMacAddresses: [] },
      ),
    ).toEqual({
      macAddress: 'trunks.physical.mac_address_invalid',
      ipAddress: 'trunks.physical.ip_address_invalid',
      netmask: 'trunks.physical.netmask_invalid',
      networkGateway: 'trunks.physical.ip_address_invalid',
      pbxAddress: 'trunks.physical.pbx_address_invalid',
    })
  })

  it('should accept an IP address as PBX address', () => {
    expect(
      validateGatewayForm(
        { ...filledForm, pbxAddress: '192.168.10.2' },
        { model: isdnModel, existingMacAddresses: [] },
      ),
    ).toEqual({})
  })

  it('should reject the MAC address of another gateway', () => {
    expect(
      validateGatewayForm(filledForm, {
        model: isdnModel,
        existingMacAddresses: ['00:A0:BA:0B:1C:DD'],
      }).macAddress,
    ).toBe('trunks.physical.mac_address_already_used')
    expect(
      validateGatewayForm(filledForm, {
        model: isdnModel,
        existingMacAddresses: ['00A0BA0B1CDD'],
      }).macAddress,
    ).toBe('trunks.physical.mac_address_already_used')
  })

  it('should reject a multicast or empty MAC address', () => {
    const validate = (macAddress: string) =>
      validateGatewayForm(
        { ...filledForm, macAddress },
        { model: isdnModel, existingMacAddresses: [] },
      ).macAddress

    expect(validate('FF:FF:FF:FF:FF:FF')).toBe('trunks.physical.mac_address_not_unicast')
    expect(validate('01:00:5E:00:00:01')).toBe('trunks.physical.mac_address_not_unicast')
    expect(validate('00:00:00:00:00:00')).toBe('trunks.physical.mac_address_not_unicast')
  })

  it('should reject network settings that make the gateway unreachable', () => {
    const validate = (values: Partial<GatewayForm>) =>
      validateGatewayForm(
        { ...filledForm, ...values },
        { model: isdnModel, existingMacAddresses: [] },
      )

    expect(validate({ networkGateway: '10.0.0.1' })).toEqual({
      networkGateway: 'trunks.physical.network_gateway_outside_subnet',
    })
    expect(validate({ networkGateway: '192.168.10.20' })).toEqual({
      networkGateway: 'trunks.physical.network_gateway_same_as_ip',
    })
    expect(validate({ ipAddress: '192.168.10.0' })).toEqual({
      ipAddress: 'trunks.physical.ip_address_not_host',
    })
    expect(validate({ ipAddress: '192.168.10.255' })).toEqual({
      ipAddress: 'trunks.physical.ip_address_not_host',
    })
    expect(validate({ netmask: '255.255.255.255' })).toEqual({
      netmask: 'trunks.physical.netmask_without_hosts',
    })
    expect(
      validate({ ipAddress: '10.1.2.3', netmask: '255.0.0.0', networkGateway: '10.200.0.1' }),
    ).toEqual({})
  })

  it('should reject a numeric PBX address that is not an IPv4 address', () => {
    expect(
      validateGatewayForm(
        { ...filledForm, pbxAddress: '999.1.1.1' },
        { model: isdnModel, existingMacAddresses: [] },
      ).pbxAddress,
    ).toBe('trunks.physical.pbx_address_invalid')
  })

  it('should check the numbers of the analog lines', () => {
    expect(
      validateGatewayForm(
        { ...filledForm, fxoNumbers: ['0000000000', 'line two'] },
        { model: fxoModel, existingMacAddresses: [] },
      ).fxoNumbers,
    ).toEqual({ 1: 'trunks.physical.line_number_invalid' })
  })

  it('should not allow a hole between the assigned FXS ports', () => {
    expect(
      validateGatewayForm(
        { ...filledForm, fxsExtensions: ['', '301'] },
        { model: fxsModel, existingMacAddresses: [] },
      ).fxsExtensions,
    ).toEqual({ 1: 'trunks.physical.fxs_previous_port_required' })
  })

  it('should not allow the same user on two FXS ports', () => {
    expect(
      validateGatewayForm(
        { ...filledForm, fxsExtensions: ['301', '301'] },
        { model: fxsModel, existingMacAddresses: [] },
      ).fxsExtensions,
    ).toEqual({ 1: 'trunks.physical.fxs_user_already_assigned' })
  })

  it('should accept unassigned FXS ports', () => {
    expect(
      validateGatewayForm(
        { ...filledForm, fxsExtensions: ['301', ''] },
        { model: fxsModel, existingMacAddresses: [] },
      ),
    ).toEqual({})
  })
})

describe('toGatewayCreateRequest', () => {
  it('should build the payload of an ISDN gateway', () => {
    expect(toGatewayCreateRequest(filledForm, isdnModel)).toEqual({
      model_id: 17,
      mac: '00:A0:BA:0B:1C:DD',
      ip_address: '192.168.10.20',
      netmask: '255.255.255.0',
      network_gateway: '192.168.10.1',
      pbx_address: 'voice.example.org',
      isdn_ports: [{ mode: 'pp' }, { mode: 'pmp' }],
      fxo_ports: [],
      fxs_ports: [],
    })
  })

  it('should leave the PRI ports and the name to the server', () => {
    const request = toGatewayCreateRequest({ ...filledForm, isdnModes: [] }, priModel)

    expect(request).not.toHaveProperty('trunks_pri')
    expect(request).not.toHaveProperty('name')
  })

  it('should send the numbers of the FXO lines', () => {
    expect(
      toGatewayCreateRequest({ ...filledForm, fxoNumbers: [' 0000000002 ', ''] }, fxoModel)
        .fxo_ports,
    ).toEqual([{ number: '0000000002' }, { number: '' }])
  })

  it('should send only the FXS ports that have a user', () => {
    expect(
      toGatewayCreateRequest({ ...filledForm, fxsExtensions: ['301', ''] }, fxsModel).fxs_ports,
    ).toEqual([{ extension: '301' }])
  })

  it('should ignore port settings left from another model', () => {
    const request = toGatewayCreateRequest(
      { ...filledForm, isdnModes: ['pp', 'pp', 'pmp', 'pmp'] },
      isdnModel,
    )

    expect(request.isdn_ports).toHaveLength(2)
  })
})

describe('toGatewayUpdateRequest', () => {
  it('should not send the model, which cannot change', () => {
    expect(toGatewayUpdateRequest(filledForm, isdnModel)).toEqual({
      mac: '00:A0:BA:0B:1C:DD',
      ip_address: '192.168.10.20',
      netmask: '255.255.255.0',
      network_gateway: '192.168.10.1',
      pbx_address: 'voice.example.org',
      isdn_ports: [{ mode: 'pp' }, { mode: 'pmp' }],
      fxo_ports: [],
      fxs_ports: [],
    })
  })
})

describe('configuration file', () => {
  it('should use the file name chosen by the server and decode the content', () => {
    const parsed = parseGatewayConfigFile({
      filename: 'Grandstream-HT802.xml',
      content_type: 'application/octet-stream',
      content: btoa('cli version 4.00'),
    })

    expect(parsed.fileName).toBe('Grandstream-HT802.xml')
    expect(parsed.file.size).toBe('cli version 4.00'.length)
    expect(parsed.file.type).toBe('application/octet-stream')
  })

  it('should decode the file content', () => {
    expect(new TextDecoder().decode(decodeBase64(btoa('cli version 4.00')))).toBe(
      'cli version 4.00',
    )
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseGatewayConfigFile(btoa('cli version 4.00'))).toThrow()
  })
})

describe('getGatewayServerIssues', () => {
  const invalid = (errors: { key: string; message: string }[]) =>
    new ApiError({
      status: 400,
      method: 'POST',
      url: '/freepbx/rest/v2/gateways',
      body: { code: 400, message: 'validation failed', data: { type: 'validation_error', errors } },
    })

  it('should put the field errors of the server on the fields of the form', () => {
    expect(
      getGatewayServerIssues(
        invalid([
          { key: 'mac', message: 'already_exists' },
          { key: 'network_gateway', message: 'invalid_format' },
          { key: 'fxo_ports.1.number', message: 'invalid_format' },
          { key: 'fxs_ports.0.extension', message: 'not_found' },
          { key: 'fxs_ports.2.extension', message: 'already_exists' },
        ]),
      ),
    ).toEqual({
      macAddress: 'trunks.physical.mac_address_already_used',
      networkGateway: 'trunks.physical.ip_address_invalid',
      fxoNumbers: { 1: 'trunks.physical.line_number_invalid' },
      fxsExtensions: {
        0: 'trunks.physical.fxs_user_not_found',
        2: 'trunks.physical.fxs_user_already_assigned',
      },
    })
  })

  it('should ignore the errors that belong to no field', () => {
    expect(
      getGatewayServerIssues(invalid([{ key: 'isdn_ports', message: 'invalid_format' }])),
    ).toEqual({})
    expect(getGatewayServerIssues(new Error('network'))).toEqual({})
  })
})

describe('describeGatewayError', () => {
  const apiError = (status: number, body: unknown) =>
    new ApiError({ status, method: 'POST', url: '/freepbx/rest/v2/gateways', body })

  it('should read the message of the envelope', () => {
    expect(
      describeGatewayError(
        apiError(404, {
          code: 404,
          message: 'gateway not found',
          data: { type: 'gateway_not_found' },
        }),
      ),
    ).toBe('gateway not found')
  })

  it('should not show the message of a server error', () => {
    expect(
      describeGatewayError(
        apiError(500, {
          code: 500,
          message: 'cannot save the gateway',
          data: { type: 'internal_error' },
        }),
      ),
    ).toBe('')
    expect(describeGatewayError(apiError(500, '<b>Fatal error</b>: Uncaught PDOException'))).toBe(
      '',
    )
  })

  it('should be empty for other errors', () => {
    expect(describeGatewayError(apiError(400, null))).toBe('')
    expect(describeGatewayError(new Error('network'))).toBe('')
  })
})

describe('getRemovedFxsExtensions', () => {
  it('lists the users whose FXS port is cleared or reassigned', () => {
    expect(getRemovedFxsExtensions(['201', '202', '203'], ['201', '204', ''])).toEqual([
      '202',
      '203',
    ])
    expect(getRemovedFxsExtensions(['201', '202'], ['202', '201'])).toEqual(['201', '202'])
    expect(getRemovedFxsExtensions(['201'], ['201', '202'])).toEqual([])
    expect(getRemovedFxsExtensions(['', ''], ['201', ''])).toEqual([])
    expect(getRemovedFxsExtensions(['201', '202'], ['201'])).toEqual(['202'])
  })
})

describe('getGatewayDisplayName', () => {
  it('separates the manufacturer from the model in the saved name', () => {
    expect(
      getGatewayDisplayName({ name: 'Patton-TRINITY PRI 1 Port', manufacturer: 'Patton' }),
    ).toBe('Patton TRINITY PRI 1 Port')
  })

  it('keeps a name that does not start with the manufacturer', () => {
    expect(getGatewayDisplayName({ name: 'Office gateway', manufacturer: 'Patton' })).toBe(
      'Office gateway',
    )
  })

  it('falls back to the manufacturer without a name', () => {
    expect(getGatewayDisplayName({ name: '', manufacturer: 'Grandstream' })).toBe('Grandstream')
  })
})

describe('hasGatewayLines', () => {
  it('tells apart the gateways with only FXS ports', () => {
    expect(hasGatewayLines({ isdnModes: [], fxoNumbers: [], trunkIds: [] })).toBe(false)
    expect(hasGatewayLines({ isdnModes: ['pmp'], fxoNumbers: [], trunkIds: [] })).toBe(true)
    expect(hasGatewayLines({ isdnModes: [], fxoNumbers: ['0212345678'], trunkIds: [] })).toBe(true)
    expect(hasGatewayLines({ isdnModes: [], fxoNumbers: [], trunkIds: [7] })).toBe(true)
  })
})
