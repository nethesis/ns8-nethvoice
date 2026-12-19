//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, test, v2 } from '../fixtures/mockApi'
import { AGENTS_CSRF, AGENTS_PATH, agentsError, runList } from './agents-data'
import {
  CALLED,
  CALLER,
  COMPLETED_RUN,
  DETAIL_RUN,
  FALLBACK_RUN,
  RUN_ID,
  mockActivity,
  mockRun,
} from './agents-activity-data'

test.use({ timezoneId: 'Europe/Rome' })

const SEARCH_PLACEHOLDER = 'Filter by number, agent or ID'

const SUMMARY_PAGED = {
  coverage: { total_runs: 28, instrumented_runs: 28, partial_runs: 0, incomplete_runs: 0 },
  outcomes: [{ outcome: 'completed', count: 28 }],
  trends: [],
  latencies: {},
  phases: [],
  tools: [],
  errors: [],
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

const openFilter = (page: Page, name: string) =>
  page.getByRole('button', { name: `Open filter ${name}` }).click()

test.describe('voice agents activity', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('shows counters, calls, daily outcomes and diagnostics', async ({ page, mockApi }) => {
    const seen = mockActivity(mockApi)
    await page.goto('./agents/activity')

    await expect(page.getByTestId('monitoring-total')).toHaveText('180')
    await expect(page.getByTestId('monitoring-completed')).toHaveText('36')
    await expect(page.getByText('20% of calls')).toBeVisible()
    await expect(page.getByText('50% of calls')).toBeVisible()
    await expect
      .poll(() => seen.summary.map((params) => params.get('timezone')))
      .toContain('Europe/Rome')
    await expect(page.getByText(/UTC/)).toHaveCount(0)
    await expect(page.getByTestId('daily-outcomes')).toContainText('123')

    await expect(page.getByTestId('run-caller').first()).toHaveText(CALLER)
    await expect(page.getByTestId('run-called').first()).toHaveText(CALLED)
    await expect(page.getByTestId('run-caller').nth(1)).toHaveText('—')
    await expect(page.getByTestId('calls-table')).toContainText(
      'The provider replied with HTTP error 503',
    )
    await expect(page.getByTestId('calls-table')).not.toContainText('provider_http_503')

    await expect(page.getByText('Dropped observations')).toBeHidden()
    await expect(page.getByTestId('monitoring-health-warning')).toContainText(
      'Monitoring needs attention',
    )
    await page.getByRole('button', { name: 'Show diagnostics' }).click()
    await expect(page.getByText('Dropped observations')).toBeVisible()
    await expect(page.getByTestId('diagnostics')).toContainText('Calls with partial traces')
    await expect(page.getByTestId('diagnostics')).toContainText('Time to first answer')
    await expect(page.getByTestId('diagnostics')).toContainText('2.5 s')
    await expect(page.getByTestId('diagnostics')).toContainText('Transfer')
  })

  test('searches phone numbers in the request body with the CSRF token', async ({
    page,
    mockApi,
  }) => {
    const seen = mockActivity(mockApi)
    await page.goto('./agents/activity')
    await expect(page.getByTestId('run-caller')).toHaveCount(2)

    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('333')
    await expect.poll(() => seen.searches.map((body) => body.query)).toContain('333')
    expect(seen.runs.some((params) => params.has('query'))).toBe(false)
    expect(seen.searchCsrf).toContain(AGENTS_CSRF)
    await expect(page.getByTestId('run-caller')).toHaveCount(1)

    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('nobody')
    await expect(page.getByText('No calls found')).toBeVisible()
    await page.getByRole('button', { name: 'Reset filters' }).last().click()
    await expect(page.getByTestId('run-caller')).toHaveCount(2)
  })

  test('sends every filter to the API', async ({ page, mockApi }) => {
    const seen = mockActivity(mockApi)
    await page.goto('./agents/activity')
    await expect(page.getByTestId('monitoring-total')).toHaveText('180')

    await openFilter(page, 'Outcome')
    await page.getByRole('checkbox', { name: 'Transferred' }).check()
    await page.getByRole('checkbox', { name: 'Fallback' }).check()
    await page.keyboard.press('Escape')
    await expect
      .poll(() => seen.runs.map((params) => params.get('outcome')))
      .toContain('transferred,fallback')

    await openFilter(page, 'Agent')
    await page.getByRole('checkbox', { name: 'Sales' }).check()
    await page.keyboard.press('Escape')
    await expect.poll(() => seen.runs.map((params) => params.get('agent_id'))).toContain('sales')
    await expect.poll(() => seen.summary.map((params) => params.get('agent_id'))).toContain('sales')

    await openFilter(page, 'Voice provider')
    await expect(page.getByRole('checkbox', { name: 'Grok' })).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'OpenAI' }).check()
    await page.keyboard.press('Escape')
    await expect.poll(() => seen.runs.map((params) => params.get('provider'))).toContain('openai')

    await openFilter(page, 'Period')
    await page.getByRole('radio', { name: 'Last 7 days' }).check()
    await page.keyboard.press('Escape')
    await expect
      .poll(() => seen.summary.filter((params) => params.get('from')).length)
      .toBeGreaterThan(0)
    const from = new Date(
      seen.summary
        .filter((params) => params.get('from'))
        .at(-1)
        ?.get('from') ?? '',
    )
    expect(Math.round((Date.now() - from.getTime()) / 86_400_000)).toBe(7)

    await page.getByRole('button', { name: 'Reset filters' }).first().click()
    await expect(page.getByRole('button', { name: 'Reset filters' }).first()).toBeDisabled()
  })

  test('validates a custom date range', async ({ page, mockApi }) => {
    mockActivity(mockApi)
    await page.goto('./agents/activity')
    await expect(page.getByTestId('monitoring-total')).toHaveText('180')

    await openFilter(page, 'Period')
    await page.getByRole('radio', { name: 'Custom dates' }).check()
    await page.keyboard.press('Escape')
    await expect(page.getByText('Choose a valid date range')).toBeVisible()
    await page.getByLabel('From').fill('2026-10-20')
    await page.getByLabel('Through').fill('2026-10-10')
    await expect(page.getByText('Choose a valid date range')).toBeVisible()
    await page.getByLabel('Through').fill('2026-10-21')
    await expect(page.getByText('Choose a valid date range')).toHaveCount(0)
  })

  test('filters by the agent of the address', async ({ page, mockApi }) => {
    const seen = mockActivity(mockApi)
    await page.goto('./agents/activity?agent_id=sales')

    await expect.poll(() => seen.runs.map((params) => params.get('agent_id'))).toContain('sales')
    await expect(page.getByRole('button', { name: 'Reset filters' }).first()).toBeEnabled()
  })

  test('pages the calls with the total of the pagination', async ({ page, mockApi }) => {
    const seen = mockActivity(mockApi, {
      summary: { ...SUMMARY_PAGED },
      runsPage: (request) =>
        request.query.get('page') === '2'
          ? v2(
              runList(
                Array.from({ length: 3 }, (_, i) => ({ ...COMPLETED_RUN, run_id: `p2-${i}` })),
                28,
                2,
              ),
            )
          : v2(
              runList(
                Array.from({ length: 25 }, (_, i) => ({ ...COMPLETED_RUN, run_id: `p1-${i}` })),
                28,
              ),
            ),
    })
    await page.goto('./agents/activity')

    const pagination = page.getByTestId('calls-pagination')
    await expect(pagination).toContainText('1 - 25 of 28')
    await pagination.getByRole('button', { name: '2', exact: true }).click()
    await expect(pagination).toContainText('26 - 28 of 28')
    expect(seen.runs.at(-1)?.get('page')).toBe('2')
    expect(seen.runs.at(-1)?.has('page_size')).toBe(false)
  })

  test('pages a search with the total of its pagination', async ({ page, mockApi }) => {
    const seen = mockActivity(mockApi, {
      search: (body) =>
        v2(
          runList(
            Array.from({ length: body.page === 2 ? 5 : 25 }, (_, i) => ({
              ...COMPLETED_RUN,
              run_id: `s-${body.page}-${i}`,
            })),
            30,
            Number(body.page),
          ),
        ),
    })
    await page.goto('./agents/activity')
    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('Receptionist')

    const pagination = page.getByTestId('calls-pagination')
    await expect(pagination).toContainText('1 - 25 of 30')
    await pagination.getByRole('button', { name: '2', exact: true }).click()
    await expect(pagination).toContainText('26 - 30 of 30')
    expect(seen.searches.at(-1)).toMatchObject({ query: 'Receptionist', page: 2 })
  })

  test('shows an empty state without calls', async ({ page, mockApi }) => {
    mockActivity(mockApi, { runs: [] })
    await page.goto('./agents/activity')

    await expect(page.getByText('No calls yet')).toBeVisible()
    await expect(page.getByText('No calls found')).toHaveCount(0)
    await expect(page.getByText('Try changing')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(2)
    await expect(page.getByTestId('calls-table')).toHaveCount(0)

    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('nobody')
    await expect(page.getByText('No calls found')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(3)
  })

  test('shows load errors rather than zero counts', async ({ page, mockApi }) => {
    mockActivity(mockApi, {
      summary: () => agentsError(503, 'request_failed'),
      health: { stale: true, observed_at: null },
    })
    await page.goto('./agents/activity')

    await expect(page.getByTestId('monitoring-request-error')).toBeVisible()
    await expect(page.getByTestId('monitoring-health-warning')).toContainText(
      'has not reported its status',
    )
    await expect(page.getByTestId('monitoring-total')).toHaveCount(0)
    await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
    await expect(page.getByText('The status of the agent service is not available.')).toBeVisible()
  })

  test('opens a call and goes back to the activity', async ({ page, mockApi }) => {
    mockActivity(mockApi)
    mockRun(mockApi, () => ({ ...FALLBACK_RUN }))
    await page.goto('./agents/activity')

    await page
      .getByTestId('calls-table')
      .getByRole('button', { name: /Details/ })
      .first()
      .click()
    await expect(page).toHaveURL(new RegExp(`/agents/activity/${RUN_ID}$`))
    await expect(page.getByRole('heading', { name: 'Call details' })).toBeVisible()

    await page.getByRole('link', { name: 'Activity', exact: true }).click()
    await expect(page).toHaveURL(/\/agents\/activity$/)
    await expect(page.getByTestId('monitoring-total')).toHaveText('180')
  })

  for (const width of [1440, 390]) {
    test(`fits a ${width}px wide screen`, async ({ page, mockApi }) => {
      await page.setViewportSize({ width, height: 1000 })
      mockActivity(mockApi)
      await page.goto('./agents/activity')
      await expect(page.getByTestId('monitoring-total')).toHaveText('180')

      expect(await noHorizontalScroll(page)).toBe(true)
    })
  }
})

test.describe('voice agent call details', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  for (const width of [1440, 390]) {
    test(`shows a fallback call at ${width}px`, async ({ page, mockApi }) => {
      await page.setViewportSize({ width, height: 1000 })
      mockActivity(mockApi)
      mockRun(mockApi, () => ({ ...DETAIL_RUN }))
      await page.goto(`./agents/activity/${RUN_ID}`)

      await expect(page.getByRole('heading', { name: 'Call details' })).toBeVisible()
      const notice = page.getByTestId('run-outcome-notice')
      await expect(notice).toContainText('Sent to fallback destination')
      await expect(notice).toContainText(
        'The provider was not reachable. The call went to the fallback destination of the route.',
      )
      await expect(page.getByText('Error code: provider_unavailable')).toBeHidden()
      await notice.getByRole('button', { name: 'Show details' }).click()
      await expect(page.getByText('Error code: provider_unavailable')).toBeVisible()

      const summary = page.getByTestId('run-summary')
      await expect(summary).toContainText(CALLER)
      await expect(summary).toContainText(CALLED)
      await expect(summary).toContainText('20 Oct 2026, 14:00:00')
      await expect(summary.getByRole('link', { name: /Open call record/ })).toHaveAttribute(
        'href',
        /display=cdr/,
      )
      await expect(summary.getByRole('link', { name: 'Receptionist' })).toHaveAttribute(
        'href',
        /\/agents\/agents\/receptionist$/,
      )

      const warnings = page.getByTestId('run-provider-warning')
      await expect(warnings.nth(0)).toContainText(
        'The provider dropped some caller audio because it arrived too fast',
      )
      await expect(warnings.nth(1)).toContainText('Audio playback warning')
      await expect(page.getByRole('textbox', { name: 'Call transcription' })).toHaveValue(
        /I would like to talk to sales/,
      )

      await expect(page.getByTestId('trace-timeline')).toBeHidden()
      await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
      const timeline = page.getByTestId('trace-timeline')
      await expect(page.getByTestId('trace-partial')).toBeVisible()
      await expect(timeline).toContainText('Provider warning')
      await expect(timeline).toContainText('Consultation announced to caller')
      await expect(timeline).toContainText('Caller on hold')
      await expect(timeline).not.toContainText('consultation_announced')
      await expect(timeline).not.toContainText('503')

      await timeline.locator('button[aria-expanded="false"]').first().click()
      await expect(timeline).toContainText('503')
      await timeline.locator('button[aria-expanded="true"]').first().click()
      await expect(timeline).not.toContainText('503')

      await expect(page.getByTestId('trace-usage')).toContainText('39,148')
      await expect(page.getByTestId('run-diagnostics')).toContainText('1.5 s')
      expect(await noHorizontalScroll(page)).toBe(true)
    })
  }

  test('follows the backend outcome after a refresh', async ({ page, mockApi }) => {
    let run: Record<string, unknown> = {
      ...DETAIL_RUN,
      outcome: 'failed',
      error_code: 'destination_denied',
      transcripts: [],
      call_record_url: null,
      caller_number: null,
      called_number: null,
    }
    mockActivity(mockApi)
    mockRun(mockApi, () => run, [])
    await page.goto(`./agents/activity/${RUN_ID}`)

    await expect(page.getByTestId('run-outcome-notice')).toContainText('Call failed')
    await expect(page.getByTestId('run-outcome-notice')).toContainText(
      'The destination is not permitted for this agent.',
    )
    await expect(page.getByTestId('run-summary')).toContainText('—')
    await expect(page.getByTestId('run-transcription')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /Open call record/ })).toHaveCount(0)

    run = { ...run, outcome: 'completed', error_code: null }
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.getByTestId('run-outcome-notice')).toHaveCount(0)
    await expect(page.getByTestId('run-summary')).toContainText('Completed')
  })

  test('treats a malformed call ID as a missing call', async ({ page, mockApi }) => {
    mockActivity(mockApi)
    mockApi.on('GET', `${AGENTS_PATH}/runs/:id`, agentsError(422, 'invalid_identifier'))
    await page.goto('./agents/activity/run_doesnotexist')

    await expect(page.getByRole('heading', { name: 'Call details' })).toBeVisible()
    await expect(page.getByText(/^Not found/)).toBeVisible()
    await expect(page.getByText(/^Request failed/)).toHaveCount(0)
  })

  test('shows a load error for a missing call', async ({ page, mockApi }) => {
    mockActivity(mockApi)
    mockApi.on('GET', `${AGENTS_PATH}/runs/:id`, agentsError(404, 'run_not_found'))
    await page.goto(`./agents/activity/${RUN_ID}`)

    await expect(page.getByRole('heading', { name: 'Call details' })).toBeVisible()
    await expect(page.getByTestId('run-summary')).toHaveCount(0)
    await expect(page.getByText(/^Not found/)).toBeVisible()
  })

  test.describe('in the dark theme', () => {
    test.use({ colorScheme: 'dark' })

    test('renders the call details', async ({ page, mockApi }) => {
      mockActivity(mockApi)
      mockRun(mockApi, () => ({ ...DETAIL_RUN }))
      await page.goto(`./agents/activity/${RUN_ID}`)

      await expect(page.getByTestId('run-summary')).toBeVisible()
      await expect(page.locator('html')).toHaveClass(/dark/)
    })
  })
})

test.describe('voice agents activity in Italian', () => {
  test.use({ locale: 'it-IT' })

  for (const width of [1440, 390]) {
    test(`shows the whole search placeholder at ${width}px`, async ({
      page,
      mockApi,
      signedIn,
    }) => {
      void signedIn
      await page.setViewportSize({ width, height: 1000 })
      mockActivity(mockApi)
      await page.goto('./agents/activity')

      const search = page.getByRole('textbox', {
        name: 'Filtra per numero, agente o ID esecuzione',
      })
      await expect(search).toBeVisible()
      const spare = await search.evaluate(async (element: HTMLInputElement) => {
        const style = getComputedStyle(element)
        const font = getComputedStyle(element, '::placeholder').font
        await document.fonts.load(font, element.placeholder)
        const context = document.createElement('canvas').getContext('2d')!
        context.font = font
        const room =
          element.getBoundingClientRect().width -
          parseFloat(style.borderLeftWidth) -
          parseFloat(style.borderRightWidth) -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight)
        return room - context.measureText(element.placeholder).width
      })
      expect(spare).toBeGreaterThanOrEqual(0)
    })
  }
})
