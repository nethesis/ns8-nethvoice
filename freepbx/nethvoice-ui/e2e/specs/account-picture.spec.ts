//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, mockPermissions, test, type MockApi } from '../fixtures/mockApi'

const REST = '/freepbx/rest'

const WEBP = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='

const drawImage = (page: Page, type: string, width: number, height: number) =>
  page.evaluate(
    async ({ type, width, height }) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')!
      context.fillStyle = '#1d4ed8'
      context.fillRect(0, 0, width, height)
      context.fillStyle = '#facc15'
      context.fillRect(0, 0, width / 2, height / 2)
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), type))
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let binary = ''
      bytes.forEach((byte) => (binary += String.fromCharCode(byte)))
      return btoa(binary)
    },
    { type, width, height },
  )

const imageSize = (page: Page, base64: string) =>
  page.evaluate(async (encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes]))
    return { width: bitmap.width, height: bitmap.height }
  }, base64)

const mockPicture = (mockApi: MockApi, initial: Buffer | null = null) => {
  const state = { picture: initial }

  mockApi
    .on('GET', `${REST}/me/avatar`, () =>
      state.picture ? { body: state.picture, contentType: 'image/webp' } : { status: 204 },
    )
    .on('PUT', `${REST}/me/avatar`, (request) => {
      state.picture = Buffer.from((request.body as { image: string }).image, 'base64')
      return { status: 204 }
    })
    .on('DELETE', `${REST}/me/avatar`, () => {
      state.picture = null
      return { status: 204 }
    })
  return state
}

const pictureInput = (page: Page) => page.getByRole('dialog').locator('input[type="file"]')

test.describe('account, profile picture', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['users'], 'alice')
    mockApi
      .on('GET', `${REST}/me/2fa`, { json: { enabled: false } })
      .on('GET', `${REST}/me/password`, { json: { manageable: true, reason: null } })
  })

  test('uploads the picture resized to 256 pixels and shows it in the top bar and in the profile', async ({
    page,
    mockApi,
  }) => {
    const state = mockPicture(mockApi)
    await page.goto('./account')

    const profile = page.getByTestId('profile-picture')
    await expect(page.getByTestId('account-username')).toHaveText('admin')
    await expect(page.getByTestId('account-access')).toHaveText('Limited access')
    await expect(page.getByTestId('account-menu').getByTestId('account-avatar')).toHaveText('A')
    await expect(profile.getByTestId('account-avatar')).toHaveText('A')

    await page.getByRole('button', { name: 'Picture actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Remove picture' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await page.keyboard.press('Escape')

    const source = await drawImage(page, 'image/png', 1024, 512)
    await page.getByRole('button', { name: 'Change picture' }).click()
    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('heading', { name: 'Change picture', exact: true })).toBeVisible()
    await expect(
      drawer.getByText('Supported formats: JPEG, PNG or WebP. Maximum size 5 MB.'),
    ).toBeVisible()
    await pictureInput(page).setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(source, 'base64'),
    })
    await expect(drawer.getByRole('img', { name: 'Preview' })).toBeVisible()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByRole('heading', { name: 'Change picture', exact: true })).toBeHidden()
    const [upload] = mockApi.callsTo('PUT', `${REST}/me/avatar`)
    const sent = (upload.body as { image: string }).image
    expect(Object.keys(upload.body as object)).toEqual(['image'])
    expect(Buffer.from(sent, 'base64').subarray(8, 12).toString()).toBe('WEBP')
    expect(await imageSize(page, sent)).toEqual({ width: 256, height: 128 })
    expect(state.picture?.length).toBeLessThanOrEqual(200 * 1024)

    await expect(page.getByTestId('account-menu').locator('img')).toBeVisible()
    await expect(profile.getByTestId('account-avatar').locator('img')).toBeVisible()
    await page.waitForTimeout(700)
    expect(await page.getByText('Profile picture updated').count()).toBe(0)
    await page.reload()
    await expect(page.getByTestId('account-menu').locator('img')).toBeVisible()
  })

  test('checks the type and the size of the picture before uploading it', async ({
    page,
    mockApi,
  }) => {
    mockPicture(mockApi)
    await page.goto('./account')
    await page.getByRole('button', { name: 'Change picture' }).click()
    const drawer = page.getByRole('dialog')
    const save = drawer.getByRole('button', { name: 'Save' })

    await save.click()
    await expect(drawer.getByText('Select a file to upload')).toBeVisible()
    await expect(pictureInput(page)).toBeFocused()

    await pictureInput(page).setInputFiles({
      name: 'animation.gif',
      mimeType: 'image/gif',
      buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
    })
    await save.click()
    await expect(drawer.getByText('Choose a JPEG, PNG or WebP file')).toBeVisible()

    await pictureInput(page).setInputFiles({
      name: 'huge.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
    })
    await save.click()
    await expect(drawer.getByText('Choose a file of 5 MB or less')).toBeVisible()

    await pictureInput(page).setInputFiles({
      name: 'broken.png',
      mimeType: 'image/png',
      buffer: Buffer.from('not a picture'),
    })
    await save.click()
    await expect(
      drawer.getByText('This picture cannot be read. Choose another JPEG, PNG or WebP file.'),
    ).toBeVisible()
    await expect(pictureInput(page)).toBeFocused()
    expect(mockApi.callsTo('PUT', `${REST}/me/avatar`)).toHaveLength(0)
  })

  test('shows why the server did not save the picture', async ({ page, mockApi }) => {
    mockPicture(mockApi)
    let answer = {
      status: 400,
      json: { code: 'image_invalid', field: 'image', message: 'Invalid picture' },
    }
    mockApi.on('PUT', `${REST}/me/avatar`, () => answer)
    await page.goto('./account')
    const source = await drawImage(page, 'image/jpeg', 300, 300)
    await page.getByRole('button', { name: 'Change picture' }).click()
    const drawer = page.getByRole('dialog')
    await pictureInput(page).setInputFiles({
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(source, 'base64'),
    })

    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(
      drawer.getByText('This picture cannot be read. Choose another JPEG, PNG or WebP file.'),
    ).toBeVisible()

    answer = { status: 500, json: { code: 'x', field: 'image', message: 'Internal server error' } }
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(drawer.getByText('Cannot change picture')).toBeVisible()
    await expect(drawer.getByRole('heading', { name: 'Change picture', exact: true })).toBeVisible()
    await expect(page.getByTestId('account-menu').locator('img')).toHaveCount(0)
  })

  test('removes the picture after the confirmation', async ({ page, mockApi }) => {
    mockPicture(mockApi, Buffer.from(WEBP, 'base64'))
    await page.goto('./account')
    await expect(page.getByTestId('account-menu').locator('img')).toBeVisible()

    await page.getByRole('button', { name: 'Picture actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove picture' }).click()
    const modal = page.getByRole('dialog')
    await expect(modal.getByText('Your profile picture will be removed.')).toBeVisible()
    await modal.getByRole('button', { name: 'Remove' }).click()

    await expect(modal.getByText('Your profile picture will be removed.')).toBeHidden()
    expect(mockApi.callsTo('DELETE', `${REST}/me/avatar`)).toHaveLength(1)
    await expect(page.getByTestId('account-menu').locator('img')).toHaveCount(0)
    await expect(page.getByTestId('account-menu').getByTestId('account-avatar')).toHaveText('A')
    await page.waitForTimeout(700)
    expect(await page.getByText('Profile picture removed').count()).toBe(0)
  })
})
