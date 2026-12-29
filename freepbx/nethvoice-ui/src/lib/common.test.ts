//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import {
  abbreviateNumber,
  compareNatural,
  editablePlaceholder,
  focusUnlessFocusedWithin,
  foldText,
  matchesText,
  normalize,
  selectComboboxText,
  paginate,
  stripTrailingPeriod,
} from './common'

describe('stripTrailingPeriod', () => {
  it('should remove the final period of a sentence', () => {
    expect(stripTrailingPeriod('Try again later.')).toBe('Try again later')
  })

  it('should keep a text without a final period', () => {
    expect(stripTrailingPeriod('Extension not found')).toBe('Extension not found')
  })

  it('should keep inner periods and ignore surrounding spaces', () => {
    expect(stripTrailingPeriod(' Error 1.2 occurred. ')).toBe('Error 1.2 occurred')
  })
})

describe('normalize', () => {
  it('should lowercase and replace spaces', () => {
    expect(normalize('Already Exists')).toBe('already_exists')
  })
})

describe('matchesText', () => {
  it('should match everything with an empty filter', () => {
    expect(matchesText('  ', 'anything')).toBe(true)
  })

  it('should match case-insensitively on any value', () => {
    expect(matchesText('MIL', 'Anna Miller', 'a.miller')).toBe(true)
    expect(matchesText('30', 'Anna', 300)).toBe(true)
  })

  it('should not match missing values', () => {
    expect(matchesText('x', null, undefined, 'abc')).toBe(false)
  })

  it('should ignore accents and repeated spaces', () => {
    expect(matchesText('muller', 'Ärger Müller')).toBe(true)
    expect(matchesText('Müller', 'Arger Muller')).toBe(true)
    expect(matchesText('anna  rossi', 'Anna Rossi')).toBe(true)
    expect(matchesText('anna rossi', 'Anna   Rossi')).toBe(true)
  })
})

describe('foldText', () => {
  it('should strip diacritics, collapse spaces and lowercase', () => {
    expect(foldText('  Ärger   Müller ')).toBe('arger muller')
  })
})

describe('paginate', () => {
  it('should return the requested page', () => {
    expect(paginate([1, 2, 3, 4, 5], 2, 2)).toEqual([3, 4])
  })

  it('should return a short last page', () => {
    expect(paginate([1, 2, 3, 4, 5], 3, 2)).toEqual([5])
  })
})

describe('compareNatural', () => {
  it('should sort numbers inside strings by value', () => {
    expect(['302', '91200', '1000', '200'].sort(compareNatural)).toEqual([
      '200',
      '302',
      '1000',
      '91200',
    ])
  })
})

describe('focusUnlessFocusedWithin', () => {
  const setup = () => {
    const outside = document.createElement('button')
    const form = document.createElement('form')
    const first = document.createElement('input')
    const second = document.createElement('input')
    form.append(first, second)
    document.body.replaceChildren(outside, form)
    return { outside, form, first, second }
  }

  it('should focus the target when focus is outside the container', () => {
    const { outside, form, first } = setup()
    outside.focus()

    focusUnlessFocusedWithin(form, first)

    expect(document.activeElement).toBe(first)
  })

  it('should keep focus on a field already focused inside the container', () => {
    const { form, first, second } = setup()
    second.focus()

    focusUnlessFocusedWithin(form, first)

    expect(document.activeElement).toBe(second)
  })
})

describe('abbreviateNumber', () => {
  it('should keep a number below the threshold as it is', () => {
    expect(abbreviateNumber(9999, 'en')).toBe('9999')
  })

  it('should abbreviate a number from the threshold on', () => {
    expect(abbreviateNumber(12_345, 'en')).toBe('12.3K')
    expect(abbreviateNumber(2_000_000, 'en')).toBe('2M')
  })

  it('should follow the locale', () => {
    expect(abbreviateNumber(12_345, 'it')).toBe('12,3K')
    expect(abbreviateNumber(2_500_000, 'it')).toBe('2,5\u00a0Mln')
  })
})

describe('editablePlaceholder', () => {
  it('keeps the placeholder of an editable field', () => {
    expect(editablePlaceholder(false, 'e.g. 3306')).toBe('e.g. 3306')
  })

  it('drops the placeholder of a read-only field', () => {
    expect(editablePlaceholder(true, 'e.g. 3306')).toBe('')
  })
})

describe('selectComboboxText', () => {
  const focusIn = (input: HTMLInputElement) => {
    document.body.append(input)
    input.addEventListener('focusin', selectComboboxText)
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  }

  it('selects the label of the chosen option so that typing replaces it', () => {
    const input = document.createElement('input')
    input.setAttribute('role', 'combobox')
    input.value = 'United Kingdom'
    focusIn(input)

    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'United Kingdom'.length])
    input.remove()
  })

  it('leaves the other inputs alone', () => {
    const input = document.createElement('input')
    input.value = 'text'
    focusIn(input)

    expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4])
    input.remove()
  })
})
