//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { inboundRouteKeyFromQuery, inboundRouteQuery } from '@/lib/visualplan/model'
import { leaveEditor } from '@/lib/visualplan/navigation'

const fakeRouter = () => ({
  back: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  resolve: vi.fn(() => ({ fullPath: '/routes/inbound' })),
})

describe('leaveEditor', () => {
  it('goes back when the previous page is the destination', () => {
    const router = fakeRouter()

    leaveEditor(router as never, { name: 'routes-inbound' }, 'replace', '/routes/inbound')

    expect(router.back).toHaveBeenCalledOnce()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('replaces the editor when the page was opened directly', () => {
    const router = fakeRouter()

    leaveEditor(router as never, { name: 'routes-inbound' }, 'replace', null)

    expect(router.replace).toHaveBeenCalledWith({ name: 'routes-inbound' })
    expect(router.back).not.toHaveBeenCalled()
  })

  it('pushes another destination when asked to', () => {
    const router = fakeRouter()

    leaveEditor(router as never, '/dashboard', 'push', '/users')

    expect(router.push).toHaveBeenCalledWith('/dashboard')
  })
})

describe('inbound route query', () => {
  it('drops the separator of a route without caller number', () => {
    expect(inboundRouteQuery('7777/')).toBe('7777')
    expect(inboundRouteQuery('7777/345')).toBe('7777/345')
    expect(inboundRouteQuery('/')).toBe('/')
    expect(inboundRouteQuery('/345')).toBe('/345')
  })

  it('reads both forms of the query', () => {
    expect(inboundRouteKeyFromQuery('7777')).toBe('7777/')
    expect(inboundRouteKeyFromQuery('7777/')).toBe('7777/')
    expect(inboundRouteKeyFromQuery('7777/345')).toBe('7777/345')
    expect(inboundRouteKeyFromQuery('/')).toBe('/')
  })
})
