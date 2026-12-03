//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { apiV2 } from '@/lib/api/v2'
import { encodeBase64Utf8 } from './base64'
import {
  buildCustomerCardPayload,
  buildCustomerCardPreviewPayload,
  type CustomerCardForm,
  getCustomerCardPreviewQueryError,
  getCardsUsingConnection,
  getCardsUsingTemplate,
  parseCustomerCardPreview,
  parseCustomerCards,
  previewCustomerCard,
  toCustomerCardForm,
  toDuplicatedCustomerCardForm,
  validateCustomerCardForm,
} from './customerCards'

const identityQuery = "select * from phonebook where workphone like '%$NUMBER'"

const rawCards = [
  {
    id: 4,
    name: 'Open invoices',
    query: encodeBase64Utf8('select * from invoices'),
    template: 'invoices_custom',
    dbconn_id: 5,
    profiles: [3, 1],
  },
  {
    id: 1,
    name: 'Identity',
    query: encodeBase64Utf8(identityQuery),
    template: 'identity',
    dbconn_id: 1,
    profiles: [],
  },
  {
    id: 6,
    name: 'Orphan',
    query: encodeBase64Utf8('select 1'),
    template: 'identity',
    dbconn_id: null,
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
      {
        id: '6',
        name: 'Orphan',
        query: 'select 1',
        templateId: 'identity',
        templateName: 'identity',
        dbConnectionId: '',
        profileIds: [],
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
      'Orphan',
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

  it('should send the connection id as a number to the preview endpoint', () => {
    expect(buildCustomerCardPreviewPayload(form())).toEqual({
      dbconn_id: 5,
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
    const payload = { dbconn_id: 5, template: 'invoices_custom', query: encodeBase64Utf8('x') }
    const post = vi.spyOn(apiV2, 'POST').mockResolvedValueOnce({
      data: {
        code: 200,
        message: 'customer card preview',
        data: { html: encodeBase64Utf8('<p>Anna Miller</p>') },
      },
    } as never)

    await expect(previewCustomerCard(payload)).resolves.toBe('<p>Anna Miller</p>')
    expect(post).toHaveBeenCalledWith('/customer-cards/preview', { body: payload })
    post.mockRestore()
  })

  it('should read the database error of a query that cannot be run', () => {
    const failure = (data: unknown) =>
      new ApiError({
        status: 400,
        method: 'POST',
        url: '/freepbx/rest/v2/customer-cards/preview',
        body: { code: 400, message: 'The query cannot be run', data },
      })

    expect(
      getCustomerCardPreviewQueryError(
        failure({ type: 'query_failed', details: { error: ' Unknown column x ' } }),
      ),
    ).toBe('Unknown column x')
    expect(
      getCustomerCardPreviewQueryError(failure({ type: 'validation_error', errors: [] })),
    ).toBeUndefined()
    expect(getCustomerCardPreviewQueryError(new Error('x'))).toBeUndefined()
  })
})
