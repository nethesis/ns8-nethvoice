//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api/client'
import { encodeBase64Utf8 } from './base64'
import {
  buildCustomerCardPayload,
  buildCustomerCardPreviewPayload,
  type CustomerCardForm,
  getCardsUsingConnection,
  getCardsUsingTemplate,
  parseCustomerCardPreview,
  parseCustomerCards,
  previewCustomerCard,
  toCustomerCardForm,
  toDuplicatedCustomerCardForm,
  validateCustomerCardForm,
} from './customerCards'

vi.mock('@/lib/api/v2', () => ({ apiV2: {}, unwrap: vi.fn() }))

vi.mock('@/lib/api/client', () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), use: vi.fn() },
  configureApiClient: vi.fn(),
}))

const identityQuery = "select * from phonebook where workphone like '%$NUMBER'"

const rawCards = [
  {
    id: 4,
    name: 'Open invoices',
    creation: '2026-02-01 10:00:00',
    query: encodeBase64Utf8('select * from invoices'),
    template: { name: 'invoices', custom: true },
    dbconn_id: 5,
    permission_id: 31,
    profiles: [3, '1'],
  },
  {
    id: 1,
    name: 'Identity',
    query: encodeBase64Utf8(identityQuery),
    template: { name: 'identity', custom: false },
    dbconn_id: 1,
    permission_id: null,
    profiles: [],
  },
]

const cards = () => parseCustomerCards(rawCards)

const form = (changes: Partial<CustomerCardForm> = {}): CustomerCardForm => ({
  name: 'Open invoices',
  dbConnectionId: '5',
  templateId: 'invoices_custom',
  profileIds: ['3', '1'],
  query: 'select * from invoices',
  ...changes,
})

describe('parseCustomerCards', () => {
  it('should decode the query, resolve the template file and sort by name', () => {
    expect(cards()).toEqual([
      {
        id: '1',
        name: 'Identity',
        query: identityQuery,
        templateId: 'identity',
        templateName: 'identity',
        dbConnectionId: '1',
        profileIds: [],
      },
      {
        id: '4',
        name: 'Open invoices',
        query: 'select * from invoices',
        templateId: 'invoices_custom',
        templateName: 'invoices',
        dbConnectionId: '5',
        profileIds: ['3', '1'],
      },
    ])
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseCustomerCards([{ id: 1, name: 'Identity' }])).toThrow()
  })
})

describe('dependencies', () => {
  it('should find the cards that use a connection or a template', () => {
    expect(getCardsUsingConnection(cards(), '5').map((card) => card.name)).toEqual([
      'Open invoices',
    ])
    expect(getCardsUsingConnection(cards(), '9')).toEqual([])
    expect(getCardsUsingTemplate(cards(), 'identity').map((card) => card.name)).toEqual([
      'Identity',
    ])
    expect(getCardsUsingTemplate(cards(), 'invoices')).toEqual([])
  })
})

describe('validateCustomerCardForm', () => {
  it('should accept a complete card', () => {
    expect(validateCustomerCardForm(form(), [])).toEqual({})
  })

  it('should reject the name of another card, ignoring case and spaces', () => {
    expect(validateCustomerCardForm(form({ name: ' identity ' }), cards())).toEqual({
      name: 'integrations.cards.card_name_in_use',
    })
    expect(validateCustomerCardForm(form({ name: 'identity!' }), cards())).toEqual({})
    expect(validateCustomerCardForm(form({ name: 'Identity card' }), cards())).toEqual({})
  })

  it('should accept names in any script that differ only outside Latin letters', () => {
    const others = cards().map((card) => ({ ...card, name: 'Клиенты' }))

    expect(validateCustomerCardForm(form({ name: 'Заказы' }), others)).toEqual({})
  })

  it('should limit the name to what the database stores', () => {
    expect(validateCustomerCardForm(form({ name: 'è'.repeat(128) }), [])).toEqual({})
    expect(validateCustomerCardForm(form({ name: 'a'.repeat(129) }), [])).toEqual({
      name: 'integrations.cards.card_name_too_long',
    })
    expect(validateCustomerCardForm(form({ name: '\u{1F4DE} CRM' }), [])).toEqual({
      name: 'integrations.cards.card_name_invalid_characters',
    })
  })

  it('should report a name in use before the other fields', () => {
    expect(
      Object.keys(validateCustomerCardForm(form({ name: 'Identity', query: ' ' }), cards())),
    ).toEqual(['name', 'query'])
  })

  it('should require every field, profiles included', () => {
    expect(
      validateCustomerCardForm(
        {
          name: '',
          dbConnectionId: '',
          templateId: '',
          profileIds: [],
          query: ' ',
        },
        cards(),
      ),
    ).toEqual({
      name: 'integrations.cards.card_name_required',
      dbConnectionId: 'integrations.cards.card_database_required',
      templateId: 'integrations.cards.card_template_required',
      profileIds: 'integrations.profiles_required',
      query: 'integrations.query_required',
    })
  })
})

describe('payloads', () => {
  it('should build the body of a card', () => {
    expect(buildCustomerCardPayload(form({ name: ' Open invoices ' }))).toEqual({
      name: 'Open invoices',
      query: encodeBase64Utf8('select * from invoices'),
      template: 'invoices_custom',
      dbconn_id: 5,
      profiles: [1, 3],
    })
  })

  it('should send a locked query exactly as stored', () => {
    const stored = form({ query: '  select * from invoices\n' })

    expect(buildCustomerCardPayload(stored, true).query).toBe(
      encodeBase64Utf8('  select * from invoices\n'),
    )
    expect(buildCustomerCardPayload(stored).query).toBe(encodeBase64Utf8('select * from invoices'))
  })

  it('should send the connection id as a string to the preview endpoint', () => {
    expect(buildCustomerCardPreviewPayload(form())).toEqual({
      dbconn_id: '5',
      template: 'invoices_custom',
      query: encodeBase64Utf8('select * from invoices'),
    })
  })

  it('should replace the caller number placeholder with the test number', () => {
    expect(
      buildCustomerCardPreviewPayload(
        form({ query: "select * from c where a like '%$NUMBER' or b = '$NUMBER'" }),
        ' 0721405516 ',
      ).query,
    ).toBe(encodeBase64Utf8("select * from c where a like '%0721405516' or b = '0721405516'"))
    expect(buildCustomerCardPreviewPayload(form({ query: "a = '$NUMBER'" }), ' ').query).toBe(
      encodeBase64Utf8("a = '$NUMBER'"),
    )
  })

  it('should fill the form from a card', () => {
    expect(toCustomerCardForm(cards()[1])).toEqual(form())
  })

  it('should copy every field of a duplicated card with the new name', () => {
    expect(toDuplicatedCustomerCardForm(cards()[1], 'Open invoices (copy)')).toEqual(
      form({ name: 'Open invoices (copy)' }),
    )
  })

  it('should decode the rendered preview', () => {
    expect(parseCustomerCardPreview({ html: encodeBase64Utf8('<p>Anna Miller</p>') })).toBe(
      '<p>Anna Miller</p>',
    )
    expect(() => parseCustomerCardPreview({})).toThrow()
  })

  it('should ask the preview to the PBX REST API', async () => {
    const payload = { dbconn_id: '5', template: 'invoices_custom', query: encodeBase64Utf8('x') }
    vi.mocked(api.POST).mockResolvedValueOnce({
      data: { html: encodeBase64Utf8('<p>Anna Miller</p>') },
    } as never)

    await expect(previewCustomerCard(payload)).resolves.toBe('<p>Anna Miller</p>')
    expect(vi.mocked(api.POST)).toHaveBeenCalledWith('/cti/customer_card/preview', {
      body: payload,
    })
  })
})
