//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { apiV2 } from '@/lib/api/v2'
import {
  parseSaveValidationErrors,
  saveVisualPlan,
  saveVisualPlanLayout,
  uploadRecording,
  VisualPlanValidationError,
} from './api'

const envelope = (data: unknown) =>
  ({ data: { code: 200, message: 'ok', data }, response: new Response() }) as never

const validation = (errors: unknown[]) =>
  new ApiError({
    status: 400,
    method: 'POST',
    url: '/visual-plan/changes',
    body: { code: 400, message: 'validation failed', data: { type: 'validation_error', errors } },
  })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('parseSaveValidationErrors', () => {
  it('should map the errors of the envelope to the fields of the editor', () => {
    expect(
      parseSaveValidationErrors({
        code: 400,
        message: 'validation failed',
        data: {
          type: 'validation_error',
          errors: [
            { key: 'name', message: 'required', ref: 'new:1', object_type: 'queue' },
            { key: 'is_new', message: 'required', ref: '401', object_type: 'queue' },
            { key: 'changes', message: 'required' },
          ],
        },
      }),
    ).toEqual([
      { ref: 'new:1', type: 'queue', field: 'name', message: 'required' },
      { ref: '401', type: 'queue', field: 'isNew', message: 'required' },
      { ref: '', type: '', field: 'changes', message: 'required' },
    ])
  })

  it('should ignore another body', () => {
    expect(parseSaveValidationErrors({ message: 'Validation failed', errors: [] })).toBeNull()
  })
})

describe('saveVisualPlan', () => {
  const change = { type: 'queue' as const, ref: 'new:1', isNew: true, data: { name: 'Sales' } }

  it('should send the changes with the field names of the REST API v2', async () => {
    const post = vi.spyOn(apiV2, 'POST').mockResolvedValue(envelope({ refs: { 'new:1': '401' } }))

    await expect(saveVisualPlan([change])).resolves.toEqual({ 'new:1': '401' })
    expect(post).toHaveBeenCalledWith('/visual-plan/changes', {
      body: { changes: [{ type: 'queue', ref: 'new:1', is_new: true, data: { name: 'Sales' } }] },
    })
  })

  it('should turn a validation error into the errors of the objects', async () => {
    vi.spyOn(apiV2, 'POST').mockRejectedValue(
      validation([{ key: 'name', message: 'required', ref: 'new:1', object_type: 'queue' }]),
    )

    const error = await saveVisualPlan([change]).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(VisualPlanValidationError)
    expect((error as VisualPlanValidationError).errors).toEqual([
      { ref: 'new:1', type: 'queue', field: 'name', message: 'required' },
    ])
  })

  it('should rethrow any other error', async () => {
    const failure = new ApiError({ status: 403, method: 'POST', url: '/', body: null })
    vi.spyOn(apiV2, 'POST').mockRejectedValue(failure)

    await expect(saveVisualPlan([change])).rejects.toBe(failure)
  })
})

describe('saveVisualPlanLayout', () => {
  it('should replace the layout with rounded positions', async () => {
    const put = vi.spyOn(apiV2, 'PUT').mockResolvedValue(envelope(null))

    await saveVisualPlanLayout('0000000001/', { n1: { x: 1.4, y: -2.6 } })
    expect(put).toHaveBeenCalledWith('/visual-plan/layout', {
      body: { route: '0000000001/', positions: { n1: { x: 1, y: -3 } } },
    })
  })
})

describe('uploadRecording', () => {
  it('should send a form and read the created recording', async () => {
    const post = vi
      .spyOn(apiV2, 'POST')
      .mockResolvedValue(envelope({ recording: { id: 15, name: 'Hello', description: '' } }))

    await expect(uploadRecording(new File(['x'], 'hello.wav'), 'Hello')).resolves.toEqual({
      id: 15,
      name: 'Hello',
      description: '',
    })
    expect(post.mock.calls[0][0]).toBe('/recordings')
  })
})
