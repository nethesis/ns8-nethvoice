//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import {
  decodeAvatar,
  fitWithin,
  getPictureIssue,
  isPictureRefused,
  PICTURE_MAX_SOURCE_MB,
  PictureUnreadableError,
  toBase64,
} from './avatar'

const file = (type: string, size = 10) => new File([new Uint8Array(size)], 'picture', { type })

const apiError = (status: number) =>
  new ApiError({ status, method: 'PUT', url: '/freepbx/rest/v2/me/avatar', body: {} })

describe('profile picture', () => {
  it('accepts only JPEG, PNG and WebP files up to the size limit', () => {
    expect(getPictureIssue(null)).toBe('account.no_file_selected')
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(getPictureIssue(file(type))).toBeNull()
    }
    for (const type of ['image/gif', 'image/svg+xml', 'text/html', '']) {
      expect(getPictureIssue(file(type))).toBe('account.file_type_not_supported')
    }
    const limit = PICTURE_MAX_SOURCE_MB * 1024 * 1024
    expect(getPictureIssue(file('image/png', limit))).toBeNull()
    expect(getPictureIssue(file('image/png', limit + 1))).toBe('account.file_too_large')
  })

  it('fits the picture in a square of 256 pixels without enlarging it', () => {
    expect(fitWithin(1024, 512)).toEqual({ width: 256, height: 128 })
    expect(fitWithin(300, 3000)).toEqual({ width: 26, height: 256 })
    expect(fitWithin(256, 256)).toEqual({ width: 256, height: 256 })
    expect(fitWithin(40, 20)).toEqual({ width: 40, height: 20 })
    expect(fitWithin(10000, 1)).toEqual({ width: 256, height: 1 })
  })

  it('sends the picture in base64', async () => {
    const bytes = new Uint8Array(70000).map((_, index) => index % 256)
    const encoded = await toBase64(new Blob([bytes]))

    expect(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))).toEqual(bytes)
  })

  it('reads the picture from the envelope of v2', async () => {
    const image = btoa(String.fromCharCode(137, 80, 78, 71, 0, 255))
    const picture = decodeAvatar({ mime: 'image/png', image })

    expect(picture?.type).toBe('image/png')
    expect(await toBase64(picture!)).toBe(image)
    expect(decodeAvatar(null)).toBeNull()
    expect(() => decodeAvatar({ mime: 'image/svg+xml', image: 'PHN2Zz4=' })).toThrow()
  })

  it('tells a refused picture from other failures', () => {
    expect(isPictureRefused(new PictureUnreadableError())).toBe(true)
    expect(isPictureRefused(apiError(400))).toBe(true)
    expect(isPictureRefused(apiError(413))).toBe(true)
    expect(isPictureRefused(apiError(403))).toBe(false)
    expect(isPictureRefused(apiError(500))).toBe(false)
    expect(isPictureRefused(new TypeError('Failed to fetch'))).toBe(false)
  })
})
