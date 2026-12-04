//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { getCountryLabel, getLanguageLabel, parsePbxCountries, parsePbxLanguages } from './system'

describe('parsePbxLanguages', () => {
  it('should list languages and pick the default one', () => {
    expect(parsePbxLanguages({ language: 'en', languages: ['it', 'en'] })).toEqual({
      languages: ['it', 'en'],
      defaultLanguage: 'en',
    })
  })

  it('should return an empty default when it is not an available language', () => {
    expect(parsePbxLanguages({ language: null, languages: ['it'] }).defaultLanguage).toBe('')
    expect(parsePbxLanguages({ language: 'de', languages: ['it'] }).defaultLanguage).toBe('')
  })

  it('should reject an unexpected shape', () => {
    expect(() => parsePbxLanguages({ it: { default: true } })).toThrow()
  })
})

describe('parsePbxCountries', () => {
  it('should list the countries of the outbound route templates', () => {
    expect(
      parsePbxCountries({
        templates: [
          { locale: 'it', routes: ['national_it'] },
          { locale: 'en', routes: [] },
        ],
        trunks: [],
      }),
    ).toEqual(['it', 'en'])
  })

  it('should reject the legacy list', () => {
    expect(() => parsePbxCountries(['it', 'en'])).toThrow()
  })
})

describe('getCountryLabel', () => {
  it('should name the country of a dial plan locale', () => {
    expect(getCountryLabel('it', 'en')).toBe('Italy')
    expect(getCountryLabel('de', 'it')).toBe('Germania')
  })

  it('should map the English dial plan to the United Kingdom', () => {
    expect(getCountryLabel('en', 'en')).toBe('United Kingdom')
  })

  it('should fall back to the locale code', () => {
    expect(getCountryLabel('not-a-region', 'en')).toBe('not-a-region')
  })
})

describe('getLanguageLabel', () => {
  it('should name each language in the language itself', () => {
    expect(getLanguageLabel('it')).toBe('Italiano')
    expect(getLanguageLabel('en')).toBe('English')
  })
})
