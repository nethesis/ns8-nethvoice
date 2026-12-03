//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { isApiError } from '@/lib/api/errors'

export const AVATAR_KEY = 'accountAvatar'

export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp']

export const PICTURE_MAX_SOURCE_MB = 5

export const PICTURE_SIDE = 256

export const PICTURE_MAX_BYTES = 200 * 1024

const PICTURE_QUALITY = 0.9

export type PictureIssue =
  'account.no_file_selected' | 'account.file_type_not_supported' | 'account.file_too_large'

export const getPictureIssue = (file: File | null): PictureIssue | null => {
  if (!file) {
    return 'account.no_file_selected'
  }
  if (!PICTURE_TYPES.includes(file.type)) {
    return 'account.file_type_not_supported'
  }
  if (file.size > PICTURE_MAX_SOURCE_MB * 1024 * 1024) {
    return 'account.file_too_large'
  }
  return null
}

export const fitWithin = (
  width: number,
  height: number,
  side = PICTURE_SIDE,
): { width: number; height: number } => {
  const scale = Math.min(1, side / width, side / height)

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export class PictureUnreadableError extends Error {
  constructor() {
    super('The picture cannot be read')
    this.name = 'PictureUnreadableError'
  }
}

const encode = (canvas: HTMLCanvasElement, type: string): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, PICTURE_QUALITY))

export const resizePicture = async (file: Blob): Promise<Blob> => {
  let bitmap: ImageBitmap

  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new PictureUnreadableError()
  }
  const size = fitWithin(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')

  if (!context) {
    bitmap.close()
    throw new PictureUnreadableError()
  }
  context.drawImage(bitmap, 0, 0, size.width, size.height)
  bitmap.close()

  const webp = await encode(canvas, 'image/webp')

  if (webp && PICTURE_TYPES.includes(webp.type) && webp.size <= PICTURE_MAX_BYTES) {
    return webp
  }
  context.globalCompositeOperation = 'destination-over'
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, size.width, size.height)
  const jpeg = await encode(canvas, 'image/jpeg')

  if (!jpeg || jpeg.size > PICTURE_MAX_BYTES) {
    throw new PictureUnreadableError()
  }
  return jpeg
}

export const toBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

const AvatarSchema = v.nullable(
  v.object({
    mime: v.picklist(PICTURE_TYPES),
    image: v.pipe(v.string(), v.nonEmpty()),
  }),
)

export const decodeAvatar = (raw: unknown): Blob | null => {
  const avatar = v.parse(AvatarSchema, raw)

  if (!avatar) {
    return null
  }
  const bytes = Uint8Array.from(atob(avatar.image), (character) => character.charCodeAt(0))

  return new Blob([bytes], { type: avatar.mime })
}

export const getAvatar = async (signal?: AbortSignal): Promise<Blob | null> =>
  decodeAvatar(unwrap(await apiV2.GET('/me/avatar', { signal })).avatar)

export const putAvatar = async (picture: Blob): Promise<void> => {
  await apiV2.PUT('/me/avatar', { body: { image: await toBase64(picture) } })
}

export const deleteAvatar = async (): Promise<void> => {
  await apiV2.DELETE('/me/avatar')
}

export const isPictureRefused = (error: unknown): boolean =>
  error instanceof PictureUnreadableError ||
  (isApiError(error) && (error.status === 400 || error.status === 413))
