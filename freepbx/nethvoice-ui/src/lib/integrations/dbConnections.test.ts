//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  buildDbConnectionPayload,
  buildDbConnectionTestPayload,
  type DbConnectionForm,
  getDbConnectionDefaultPort,
  getDbConnectionPort,
  getDbConnectionStatuses,
  getDbConnectionTypeLabel,
  isLocalHost,
  parseDbConnections,
  parseDbConnectionTypes,
  toDbConnectionForm,
  validateDbConnectionForm,
} from './dbConnections'

const rawConnections = [
  {
    id: 1,
    host: 'localhost',
    port: '3306',
    type: 'mysql',
    username: 'ctiuser',
    has_password: true,
    builtin: true,
    pbx_server: true,
    name: 'phonebook',
  },
  {
    id: 5,
    host: 'crm.example.com',
    port: '5432',
    type: 'postgres',
    username: 'reader',
    has_password: true,
    builtin: false,
    pbx_server: false,
    name: 'crm',
  },
  {
    id: 7,
    host: 'erp.example.com',
    port: '1433',
    type: 'mssql:7_4',
    username: 'erp',
    has_password: false,
    builtin: false,
    pbx_server: false,
    name: 'erp',
  },
]

const raw = (id: number, changes: Record<string, unknown> = {}) => ({
  id,
  name: `db${id}`,
  type: 'mysql',
  host: 'db.example.com',
  port: '3306',
  username: 'reader',
  has_password: false,
  builtin: false,
  pbx_server: false,
  ...changes,
})

const connections = () => parseDbConnections(rawConnections)

const form = (changes: Partial<DbConnectionForm> = {}): DbConnectionForm => ({
  name: 'crm',
  type: 'postgres',
  host: 'crm.example.com',
  port: '5432',
  user: 'reader',
  password: 'new-password',
  ...changes,
})

describe('isLocalHost', () => {
  it.each([
    '',
    ' ',
    'localhost',
    'LOCALHOST',
    'db.localhost',
    '127.0.0.1',
    '127.12.0.9',
    '0.0.0.0',
    '169.254.1.1',
    '::1',
    '[::1]',
    ' [::1] ',
    '::',
    '::ffff:127.0.0.1',
    '::FFFF:7F00:1',
    '::127.0.0.1',
    '0:0:0:0:0:ffff:7f00:1',
    'fe80::1',
    'FEBF::1',
  ])('should treat %j as local', (host) => {
    expect(isLocalHost(host)).toBe(true)
  })

  it.each([
    'db.example.com',
    'localhost.example.com',
    '10.0.0.1',
    '128.0.0.1',
    '169.255.0.1',
    '::ffff:10.0.0.1',
    '2001:db8::1',
    'fec0::1',
    '127.0.0.256',
    '0127.0.0.1',
    '1:2:3:4:5:6:7:8:9',
  ])('should not treat %j as local', (host) => {
    expect(isLocalHost(host)).toBe(false)
  })
})

describe('parseDbConnections', () => {
  it('should normalize the connections and flag the built-in ones', () => {
    expect(connections()).toEqual([
      {
        id: '5',
        name: 'crm',
        type: 'postgres',
        host: 'crm.example.com',
        port: '5432',
        user: 'reader',
        hasPassword: true,
        builtIn: false,
        pbxServer: false,
      },
      {
        id: '7',
        name: 'erp',
        type: 'mssql:7_4',
        host: 'erp.example.com',
        port: '1433',
        user: 'erp',
        hasPassword: false,
        builtIn: false,
        pbxServer: false,
      },
      {
        id: '1',
        name: 'phonebook',
        type: 'mysql',
        host: 'localhost',
        port: '3306',
        user: 'ctiuser',
        hasPassword: true,
        builtIn: true,
        pbxServer: true,
      },
    ])
  })

  it('should take the built-in and PBX server flags from the server', () => {
    const parsed = parseDbConnections([
      raw(1, { name: 'contacts', host: '127.0.0.1', builtin: true, pbx_server: true }),
      raw(3, { name: 'lan', host: '192.0.2.5', pbx_server: true }),
      raw(4, { name: 'local', host: 'localhost' }),
    ])

    expect(parsed.map(({ name, builtIn, pbxServer }) => ({ name, builtIn, pbxServer }))).toEqual([
      { name: 'contacts', builtIn: true, pbxServer: true },
      { name: 'lan', builtIn: false, pbxServer: true },
      { name: 'local', builtIn: false, pbxServer: false },
    ])
    expect(Object.keys(parsed[0]!)).not.toContain('pbx_server')
  })

  it('should read the stored password flag and never a password', () => {
    const [connection] = parseDbConnections([raw(2, { has_password: true, password: 'p' })])

    expect(connection?.hasPassword).toBe(true)
    expect(JSON.stringify(connection)).not.toContain('"p"')
  })

  it('should reject a connection without the flags of the server', () => {
    expect(() =>
      parseDbConnections([
        { id: 2, host: 'h', port: '1', type: 'mysql', username: 'u', name: 'n' },
      ]),
    ).toThrow()
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseDbConnections({ id: 1 })).toThrow()
  })
})

describe('database types', () => {
  it('should list the types keeping the server order', () => {
    const types = [
      { id: 'mysql', label: 'MySQL' },
      { id: 'mssql:7_4', label: 'SQL Server 2012/2014' },
    ]

    expect(parseDbConnectionTypes(types)).toEqual(types)
    expect(parseDbConnectionTypes([])).toEqual([])
    expect(() => parseDbConnectionTypes({ mysql: 'MySQL' })).toThrow()
  })

  it('should label a type and fall back to its id', () => {
    const types = [{ id: 'mysql', label: 'MySQL' }]

    expect(getDbConnectionTypeLabel('mysql', types)).toBe('MySQL')
    expect(getDbConnectionTypeLabel('oracle', types)).toBe('oracle')
  })

  it('should suggest the default port of each engine', () => {
    expect(getDbConnectionDefaultPort('mysql')).toBe('3306')
    expect(getDbConnectionDefaultPort('postgres')).toBe('5432')
    expect(getDbConnectionDefaultPort('mssql:7_3_A')).toBe('1433')
    expect(getDbConnectionDefaultPort('oracle')).toBe('')
  })
})

describe('validateDbConnectionForm', () => {
  it('should accept a complete connection', () => {
    expect(validateDbConnectionForm(form())).toEqual({})
  })

  it('should require every field of a new connection except the port', () => {
    expect(
      validateDbConnectionForm({ name: '', type: '', host: '', port: '', user: '', password: '' }),
    ).toEqual({
      name: 'integrations.cards.database_name_required',
      type: 'integrations.cards.database_type_required',
      host: 'integrations.cards.database_address_required',
      user: 'integrations.cards.database_username_required',
      password: 'integrations.password_required',
    })
  })

  it('should accept an empty port and reject a port out of range', () => {
    expect(validateDbConnectionForm(form({ port: ' ' }))).toEqual({})
    expect(validateDbConnectionForm(form({ port: '65536' }))).toEqual({
      port: 'integrations.port_invalid',
    })
    expect(validateDbConnectionForm(form({ port: '54a' }))).toEqual({
      port: 'integrations.port_invalid',
    })
  })

  it('should use the default port of the type when the port is empty', () => {
    expect(getDbConnectionPort(form({ port: '' }))).toBe('5432')
    expect(getDbConnectionPort(form({ port: ' 6432 ' }))).toBe('6432')
  })

  it('should keep the stored password when the empty port means the stored one', () => {
    expect(validateDbConnectionForm(form({ password: '', port: '' }), connections()[0])).toEqual({})
  })

  it('should keep the stored password when editing', () => {
    expect(validateDbConnectionForm(form({ password: '' }), connections()[0])).toEqual({})
  })

  it('should require the password again for a different server', () => {
    const issues = { password: 'integrations.password_required' }

    expect(
      validateDbConnectionForm(form({ password: '', host: 'other' }), connections()[0]),
    ).toEqual(issues)
    expect(
      validateDbConnectionForm(form({ password: '', port: '5433' }), connections()[0]),
    ).toEqual(issues)
    expect(
      validateDbConnectionForm(form({ password: '', type: 'mysql' }), connections()[0]),
    ).toEqual(issues)
    expect(
      validateDbConnectionForm(form({ password: '', host: ' crm.example.com ' }), connections()[0]),
    ).toEqual({})
  })

  it('should edit a connection without a stored password without asking for one', () => {
    const erp = connections()[1]!

    expect(validateDbConnectionForm({ ...toDbConnectionForm(erp), name: 'erp2' }, erp)).toEqual({})
    expect(
      validateDbConnectionForm({ ...toDbConnectionForm(erp), host: 'erp2.example.com' }, erp),
    ).toEqual({})
  })

  it('should limit each field to what the database stores', () => {
    expect(
      validateDbConnectionForm(
        form({
          name: 'n'.repeat(64),
          host: 'h'.repeat(128),
          user: 'u'.repeat(64),
          password: 'è'.repeat(64),
        }),
      ),
    ).toEqual({})
    expect(
      validateDbConnectionForm(
        form({
          name: 'n'.repeat(65),
          host: 'h'.repeat(129),
          user: 'u'.repeat(65),
          password: 'p'.repeat(65),
        }),
      ),
    ).toEqual({
      name: 'integrations.cards.database_value_too_long',
      host: 'integrations.cards.database_value_too_long',
      user: 'integrations.cards.database_value_too_long',
      password: 'integrations.cards.database_value_too_long',
    })
    expect(validateDbConnectionForm(form({ password: 'pass\u{1F511}' }))).toEqual({
      password: 'integrations.cards.database_value_invalid_characters',
    })
  })

  it('should reject a connection with the same server, user and database as another one', () => {
    const others = connections()

    expect(validateDbConnectionForm(form({ name: 'CRM ', port: '' }), undefined, others)).toEqual({
      name: 'integrations.cards.database_connection_duplicate',
    })
    expect(
      Object.keys(
        validateDbConnectionForm(form({ user: 'READER', password: '' }), undefined, others),
      ),
    ).toEqual(['name', 'password'])
    expect(validateDbConnectionForm(form({ user: 'writer' }), undefined, others)).toEqual({})
    expect(validateDbConnectionForm(form({ port: '5433' }), undefined, others)).toEqual({})
  })
})

describe('payloads', () => {
  it('should never copy the stored password into the form', () => {
    expect(toDbConnectionForm(connections()[0])).toEqual(form({ password: '' }))
  })

  it('should save and test the default port when the port is empty', () => {
    expect(buildDbConnectionPayload(form({ port: '' })).port).toBe('5432')
    expect(buildDbConnectionTestPayload(form({ port: '' })).port).toBe('5432')
  })

  it('should omit an unchanged password from the saved fields', () => {
    expect(buildDbConnectionPayload(form({ password: '', host: ' crm.example.com ' }))).toEqual({
      type: 'postgres',
      name: 'crm',
      host: 'crm.example.com',
      port: '5432',
      username: 'reader',
    })
    expect(buildDbConnectionPayload(form()).password).toBe('new-password')
  })

  it('should test with the stored password of the connection when it was not changed', () => {
    expect(buildDbConnectionTestPayload(form({ password: '' }), connections()[0])).toEqual({
      type: 'postgres',
      name: 'crm',
      host: 'crm.example.com',
      port: '5432',
      username: 'reader',
      password: '',
      id: 5,
    })
  })

  it('should test with the typed password', () => {
    expect(buildDbConnectionTestPayload(form(), connections()[0])).toEqual({
      type: 'postgres',
      name: 'crm',
      host: 'crm.example.com',
      port: '5432',
      username: 'reader',
      password: 'new-password',
    })
    expect(buildDbConnectionTestPayload(form()).id).toBeUndefined()
  })
})

describe('getDbConnectionStatuses', () => {
  it('should test each stored connection with its stored password', async () => {
    const post = vi.spyOn(apiV2, 'POST').mockImplementation((async (
      _path: string,
      options: { body: { id: number } },
    ) => {
      if (options.body.id === 7) {
        throw new Error('Cannot reach the CTI server')
      }
      return {
        data: { code: 200, message: 'tested', data: { connected: options.body.id === 1 } },
      }
    }) as never)

    expect(await getDbConnectionStatuses(connections())).toEqual({
      '1': 'connected',
      '5': 'notConnected',
      '7': 'unknown',
    })
    expect(post).toHaveBeenCalledWith('/db-connections/test', {
      body: {
        type: 'mysql',
        name: 'phonebook',
        host: 'localhost',
        port: '3306',
        username: 'ctiuser',
        password: '',
        id: 1,
      },
    })
    post.mockRestore()
  })
})
