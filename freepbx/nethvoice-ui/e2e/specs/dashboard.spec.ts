//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Locator, Page } from '@playwright/test'
import {
  expect,
  mockPermissions,
  REST_V2,
  test,
  v2,
  v2Error,
  type MockApi,
  type MockRequest,
} from '../fixtures/mockApi'
import {
  asV2,
  DASHBOARD_CALLS,
  DASHBOARD_COUNTERS,
  DASHBOARD_PHONES,
  DASHBOARD_SYSTEM,
  GROUPS,
  LIVE_EXTENSIONS,
  LIVE_TRUNKS,
  LIVE_USERS,
  USER_LIMITS,
  v2Counters,
  v2Groups,
  v2UserLimits,
} from './dashboard-data'
import { v2InboundRoutes } from './routes-data'
import { v2Trunks } from './trunks-data'

const extension = (exten: string, name: string, status: string, conversations = {}) => ({
  exten,
  name,
  status,
  conversations,
})

const ctiUser = (mainPresence: string, extensions: { id: string; type: string }[]) => ({
  name: 'Anna Miller',
  username: 'a.miller',
  main_presence: mainPresence,
  endpoints: { mainextension: [], extension: extensions },
})

const EXTENSIONS = {
  '300': extension('300', 'Anna Miller', 'busy', {
    c1: {
      id: 'PJSIP/300-01>PJSIP/301-02',
      linked_id: '1700000000.1',
      duration: 65,
      direction: 'out',
      through_trunk: false,
      through_queue: false,
      counterpart_num: '301',
      counterpart_name: 'Bob Smith',
    },
  }),
  '301': extension('301', 'Bob Smith', 'busy', {
    c2: {
      id: 'PJSIP/301-02>PJSIP/300-01',
      linked_id: '1700000000.1',
      duration: 64,
      direction: 'in',
      through_trunk: false,
      through_queue: false,
      counterpart_num: '300',
      counterpart_name: 'Anna Miller',
    },
  }),
  '302': extension('302', 'Carla Rossi', 'online'),
  '91302': extension('91302', 'Carla Rossi', 'online'),
  '92302': extension('92302', 'Carla Rossi', 'offline'),
  '303': extension('303', 'Dario Bianchi', 'dnd'),
}

const TRUNKS = {
  Provider: {
    name: 'Provider',
    status: 'online',
    registration: 'registered',
    conversations: {
      t1: {
        id: 'PJSIP/Provider-03>PJSIP/302-04',
        duration: 723,
        direction: 'in',
        internal_num: '302',
        internal_name: 'Carla Rossi',
        external_num: '0612345678',
        external_name: '',
        through_queue: true,
      },
    },
  },
}

const USERS = {
  'a.miller': ctiUser('busy', [{ id: '300', type: 'webrtc' }]),
  'b.smith': ctiUser('busy', [{ id: '301', type: 'webrtc' }]),
  'c.rossi': ctiUser('online', [
    { id: '302', type: 'webrtc' },
    { id: '91302', type: 'mobile' },
    { id: '92302', type: 'nethlink' },
  ]),
  'd.bianchi': ctiUser('dnd', [{ id: '303', type: 'physical' }]),
  'e.verdi': ctiUser('offline', []),
}

const FREEPBX_TRUNKS = [
  { trunkid: 1, tech: 'pjsip', name: 'Provider', disabled: 'off' },
  { trunkid: 2, tech: 'pjsip', name: 'Backup', disabled: 'off' },
]

const INBOUND_ROUTES = {
  destinations: {
    'ext-queues,400,1': {
      destination: 'ext-queues,400,1',
      description: '400 Sales',
      name: 'Queues',
    },
  },
  routes: [
    {
      extension: '0612345678',
      cidnum: '',
      description: 'Main number',
      destination: 'ext-queues,400,1',
    },
  ],
}

const CALLS_TODAY = {
  total: 12,
  answered: 9,
  missed: 2,
  invalid: 1,
  calls_by_hour: [0, 0, 0, 0, 0, 0, 0, 0, 1, 4, 2],
}

const HOUR = 3600

const LAST_HOUR = Date.UTC(2026, 10, 18, 11) / 1000

const RANGE_HOURS: Record<string, number> = { '24h': 24, '7d': 168, '15d': 360 }

const QUEUE_CALLS_AT_HOUR: Record<string, Record<number, number>> = {
  '401': { 8: 1, 9: 3, 10: 2.5 },
  '402': { 9: 1 },
}

const QUEUE_NAMES: Record<string, string> = { '401': 'Sales', '402': 'Support' }

type HistoryPoint = { time: number; calls: number | null }

type QueueHistory = { id: string; name: string | null; total: number; series: HistoryPoint[] }

const callsHistory = (range: string, historyStart: number | null = LAST_HOUR - 400 * HOUR) => {
  const hours = RANGE_HOURS[range] ?? 24
  const queues: QueueHistory[] = Object.entries(QUEUE_CALLS_AT_HOUR).map(([id, callsAt]) => {
    const series = Array.from({ length: hours }, (_, index) => {
      const time = LAST_HOUR - (hours - 1 - index) * HOUR

      return {
        time,
        calls:
          historyStart === null || time < historyStart
            ? null
            : (callsAt[new Date(time * 1000).getUTCHours()] ?? 0),
      }
    })

    return {
      id,
      name: QUEUE_NAMES[id] ?? null,
      total: series.reduce((sum, point) => sum + (point.calls ?? 0), 0),
      series,
    }
  })

  return { range, history_start: historyStart, queue_count: 3, queues }
}

const mapPoints = (
  history: ReturnType<typeof callsHistory>,
  map: (point: HistoryPoint) => HistoryPoint,
) => ({
  ...history,
  queues: history.queues.map((queue) => ({ ...queue, series: queue.series.map(map) })),
})

const toWire = (history: ReturnType<typeof callsHistory>) => ({
  ...history,
  series_start: history.queues[0]?.series[0]?.time ?? null,
  queues: history.queues.map((queue) => ({
    ...queue,
    series: queue.series.filter((point) => (point.calls ?? 0) > 0),
  })),
})

const callsResponse =
  (
    history: (range: string) => ReturnType<typeof callsHistory> = callsHistory,
    ranges: string[] = [],
  ) =>
  (request: MockRequest) => {
    const range = request.query.get('range')

    if (range === null) {
      return { json: CALLS_TODAY }
    }
    ranges.push(range)
    return { json: { ...CALLS_TODAY, ...toWire(history(range)) } }
  }

const PHONE_STATUS = {
  provisioned: 116,
  pending: 4,
  unassigned: 2,
  failed: 2,
  unknown: 1,
  total: 125,
}

const SYSTEM = {
  release: '8.10.0',
  uptime_seconds: 14 * 86400 + 6 * 3600 + 12 * 60 + 30,
  load_average: 0.42,
  memory_used_percent: 38.2,
}

const COUNTERS = v2Counters({ users: 5, trunks: 1, inboundRoutes: 6, outboundRoutes: 7 })

const mockDashboard = (mockApi: MockApi) =>
  mockApi
    .on('GET', DASHBOARD_COUNTERS, COUNTERS)
    .on(
      'GET',
      GROUPS,
      v2Groups([
        { id: 1, name: 'Sales' },
        { id: 2, name: 'Support' },
      ]),
    )
    .on('GET', `${REST_V2}/trunks`, v2Trunks(FREEPBX_TRUNKS))
    .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes(INBOUND_ROUTES))
    .on('GET', USER_LIMITS, v2UserLimits(5, null))
    .on('GET', LIVE_EXTENSIONS, asV2('extensions', { json: EXTENSIONS }))
    .on('GET', LIVE_TRUNKS, asV2('trunks', { json: TRUNKS }))
    .on('GET', LIVE_USERS, asV2('users', { json: USERS }))
    .on('GET', DASHBOARD_CALLS, asV2('calls', callsResponse()))
    .on('GET', DASHBOARD_SYSTEM, asV2('system', { json: SYSTEM }))
    .on('GET', DASHBOARD_PHONES, asV2('phones', { json: PHONE_STATUS }))

const LIVE_PATHS = [LIVE_EXTENSIONS, LIVE_TRUNKS, LIVE_USERS]

const counterValue = (page: import('@playwright/test').Page, id: string) =>
  page.getByTestId(`counter-${id}`).getByTestId('counter-value')

const FULL_PERIOD = 'Nov 3, 12:00\u2009–\u2009Nov 18, 11:00'

const LAST_WEEK = 'Nov 11, 12:00\u2009–\u2009Nov 18, 11:00'

const LAST_DAY = 'Nov 17, 12:00\u2009–\u2009Nov 18, 11:00'

const period = (start: string, end: string) => `${start}\u2009–\u2009${end}`

const startingWith = (text: string) => new RegExp(`^${text.replaceAll('\u2009', '\\s')}`)

const utc = (day: number, hour: number) => Date.UTC(2026, 10, day, hour)

const plotX = async (chart: Locator, [start, end]: [number, number], time: number) => {
  const plot = await chart.evaluate((element) => {
    const boxes = Array.from(element.querySelectorAll('path'))
      .filter((path) => /-area$/.test(path.getAttribute('class') ?? ''))
      .map((path) => path.getBoundingClientRect())
    const left = Math.min(...boxes.map((box) => box.left))

    return { left, width: Math.max(...boxes.map((box) => box.right)) - left }
  })

  return plot.left + ((time - start) / (end - start)) * plot.width
}

const dragOnChart = async (
  page: Page,
  chart: Locator,
  domain: [number, number],
  from: number,
  to: number,
) => {
  await chart.scrollIntoViewIfNeeded()
  const box = await chart.boundingBox()
  if (!box) {
    throw new Error('missing chart')
  }
  const y = box.y + box.height / 2
  await page.mouse.move(await plotX(chart, domain, from), y)
  await page.mouse.down()
  await page.mouse.move(await plotX(chart, domain, to), y, { steps: 5 })
}

const cardItem = (page: Page, card: string) =>
  page.getByTestId('dashboard-cards').locator(`> li[data-card="${card}"]`)

const cardOrder = (page: Page) =>
  page
    .getByTestId('dashboard-cards')
    .locator('> li')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-card')))

const grabCard = async (page: Page, card: string) => {
  await cardItem(page, card).evaluate((item) =>
    window.scrollBy(0, item.getBoundingClientRect().top - 120),
  )
  const box = (await cardItem(page, card).boundingBox())!
  const point = { x: box.x + box.width * 0.4, y: box.y + 20 }

  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  return { box, point }
}

const moveOver = async (page: Page, card: string) => {
  const box = (await cardItem(page, card).boundingBox())!

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 })
}

const settledBox = async (page: Page, card: string) => {
  const item = cardItem(page, card)

  await expect.poll(() => item.evaluate((element) => element.getAnimations().length)).toBe(0)
  return (await item.boundingBox())!
}

const expectWholeCard = async (page: Page, card: string, testId: string) => {
  const item = cardItem(page, card)

  await settledBox(page, card)
  const { itemBox, cardBox } = await item.evaluate((element, id) => {
    const box = (target: Element | null) => {
      const { x, y, width, height } = target!.getBoundingClientRect()

      return { x, y, width, height }
    }

    return { itemBox: box(element), cardBox: box(element.querySelector(`[data-testid="${id}"]`)) }
  }, testId)

  expect(cardBox).toEqual(itemBox)
}

test.describe('dashboard', () => {
  test.use({ timezoneId: 'UTC' })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockDashboard(mockApi)
  })

  test('shows counters, subscription and live data', async ({ page, mockApi }) => {
    await page.goto('./dashboard')

    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    await expect(counterValue(page, 'users')).toHaveText('5')
    await expect(counterValue(page, 'groups')).toHaveText('2')
    await expect(counterValue(page, 'physicalPhones')).toHaveText('125')
    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(counterValue(page, 'trunks')).toHaveText('1')
    await expect(counterValue(page, 'inboundRoutes')).toHaveText('6')
    await expect(counterValue(page, 'outboundRoutes')).toHaveText('7')
    await expect(
      page.getByTestId('phone-status-card').getByTestId('breakdown-provisioned'),
    ).toHaveText('116')
    expect(mockApi.callsTo('GET', DASHBOARD_PHONES)).toHaveLength(1)

    await expect(page.getByTestId('subscription-plan')).toHaveText('Enterprise')
    await expect(page.getByTestId('extensions-usage')).toHaveCount(0)
    await expect(page.getByTestId('updated-at')).toContainText('Updated at')

    const presence = page.getByTestId('presence-card')
    await expect(presence.getByTestId('breakdown-online')).toHaveText('1')
    await expect(presence.getByTestId('breakdown-busy')).toHaveText('2')
    await expect(presence.getByTestId('breakdown-dnd')).toHaveText('1')
    await expect(presence.getByTestId('breakdown-offline')).toHaveText('1')

    const devices = page.getByTestId('devices-card')
    await expect(devices.getByTestId('breakdown-webPhone')).toHaveText('3')
    await expect(devices.getByTestId('breakdown-desktopPhone')).toHaveText('0')
    await expect(devices.getByTestId('breakdown-mobileApp')).toHaveText('1')

    const phoneStatus = page.getByTestId('phone-status-card')
    await expect(phoneStatus).toContainText('Phone status')
    await expect(phoneStatus.getByRole('term')).toHaveText([
      'Registered',
      'Pending',
      'Unassigned',
      'Not registered',
    ])
    await expect(phoneStatus.getByTestId('breakdown-provisioned')).toHaveText('116')
    await expect(phoneStatus.getByTestId('breakdown-pending')).toHaveText('4')
    await expect(phoneStatus.getByTestId('breakdown-unassigned')).toHaveText('2')
    await expect(phoneStatus.getByTestId('breakdown-failed')).toHaveText('2')
    await expect(phoneStatus.getByTestId('breakdown-unknown')).toHaveCount(0)
    await expect(
      phoneStatus.getByRole('img', {
        name: 'Registered: 116, Pending: 4, Unassigned: 2, Not registered: 2',
      }),
    ).toBeVisible()
    await expect(page.locator('[data-card]').nth(2)).toHaveAttribute('data-card', 'phoneStatus')

    const callsToday = page.getByTestId('calls-summary-card')
    await expect(callsToday).toContainText('Calls today')
    await expect(callsToday.getByTestId('breakdown-total')).toHaveText('12')
    await expect(callsToday.getByTestId('breakdown-answered')).toHaveText('9')
    await expect(callsToday.getByTestId('breakdown-missed')).toHaveText('2')
    await expect(callsToday.getByTestId('breakdown-invalid')).toHaveText('1')

    const hourlyCard = page.getByTestId('hourly-calls-card')
    await expect(hourlyCard).toContainText('Incoming calls per queue')
    await expect(
      page.getByRole('img', {
        name: `${FULL_PERIOD}: 112.5 calls, busiest hour Wed, Nov 4, 09:00 with 4`,
      }),
    ).toBeVisible()
    const hourlyChart = page.getByTestId('hourly-chart')
    for (const day of ['Nov 4', 'Nov 10', 'Nov 18']) {
      await expect(hourlyChart.locator('svg text', { hasText: day })).toHaveCount(1)
    }
    await expect(hourlyChart.locator('svg text', { hasText: /^\d\d:\d\d$/ })).toHaveCount(0)
    await expect(hourlyChart.locator('svg text', { hasText: /^4$/ })).toHaveCount(1)
    await expect(page.getByTestId('hourly-calls-available-from')).toHaveCount(0)
    await expect(hourlyCard.getByRole('button')).toHaveCount(2)
    await expect(hourlyCard.getByRole('button', { name: /^Period/ })).toContainText('Last 15 days')
    await expect(hourlyCard.getByTestId('hourly-calls-period')).toHaveCount(0)
    await expect(hourlyCard.getByTestId('hourly-chart-legend')).toHaveAccessibleName('Queues')
    await expect(hourlyCard.getByTestId('hourly-chart-legend').getByRole('listitem')).toHaveText([
      /^Sales \(401\)\s*97\.5$/,
      /^Support \(402\)\s*15$/,
    ])
    await expect(hourlyCard.getByRole('table')).toHaveAccessibleName(
      `Calls per queue, ${FULL_PERIOD}`,
    )
    await expect(hourlyCard.getByRole('rowheader')).toHaveText(['Sales (401)', 'Support (402)'])

    const rows = page.getByTestId('call-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('Incoming')
    await expect(rows.nth(0)).toContainText('0612345678')
    await expect(rows.nth(0)).toContainText('Carla Rossi')
    await expect(rows.nth(0)).toContainText(/12:0\d/)
    await expect(rows.nth(1)).toContainText('Internal')
    await expect(rows.nth(1)).toContainText('Anna Miller')
    await expect(rows.nth(1)).toContainText('Bob Smith')

    const callsCard = page.getByTestId('calls-card')
    await expect(callsCard.getByRole('columnheader')).toHaveText([
      'Call type',
      'Source',
      'Destination',
      'Duration',
    ])
    await expect(callsCard.getByRole('navigation', { name: 'Table pagination' })).toBeVisible()
    const queue = rows.nth(0).getByTestId('through-queue')
    await expect(queue).toHaveText('Through a queue')
    await queue.hover()
    await expect(page.getByRole('tooltip', { name: 'Through a queue' })).toBeVisible()
  })

  test('marks the hovered hour of each queue in the hourly chart', async ({ page }) => {
    const warnings: string[] = []
    page.on('console', (message) => {
      if (message.text().includes('Crosshair')) {
        warnings.push(message.text())
      }
    })
    await page.goto('./dashboard')

    const chart = page.getByTestId('hourly-chart')
    await expect(chart.locator('svg text', { hasText: 'Nov 10' })).toHaveCount(1)
    await chart.scrollIntoViewIfNeeded()
    const box = await chart.locator('svg').first().boundingBox()
    await page.mouse.move(box!.x + 10, box!.y + box!.height / 2)
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2, { steps: 10 })

    await expect(chart.locator('svg circle')).toHaveCount(2)
    expect(warnings).toEqual([])
  })

  test('loads the first view in one request and reads the missing parts from their routes', async ({
    page,
    mockApi,
  }) => {
    const overview = `${REST_V2}/dashboard/overview`
    mockApi.on(
      'GET',
      overview,
      v2({
        overview: {
          counters: { users: 9, trunks: 1, inbound_routes: 6, outbound_routes: 7 },
          groups: 4,
          calls: null,
          system: SYSTEM,
          phones: null,
          live_extensions: EXTENSIONS,
          live_trunks: TRUNKS,
          live_users: null,
        },
      }),
    )
    await page.goto('./dashboard')

    await expect(counterValue(page, 'users')).toHaveText('9')
    await expect(counterValue(page, 'groups')).toHaveText('4')
    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(page.getByTestId('calls-summary-card').getByTestId('breakdown-total')).toHaveText(
      '12',
    )
    await expect(
      page.getByTestId('phone-status-card').getByTestId('breakdown-provisioned'),
    ).toHaveText('116')
    await expect(page.getByTestId('presence-card').getByTestId('breakdown-busy')).toHaveText('2')
    expect(mockApi.callsTo('GET', overview)).toHaveLength(1)
    for (const path of [DASHBOARD_COUNTERS, GROUPS, DASHBOARD_SYSTEM, LIVE_EXTENSIONS]) {
      expect(mockApi.callsTo('GET', path), path).toHaveLength(0)
    }
    expect(mockApi.callsTo('GET', LIVE_USERS)).toHaveLength(1)
    expect(mockApi.callsTo('GET', DASHBOARD_PHONES)).toHaveLength(1)
  })

  test('shows the do not disturb status on the dark card', async ({ page }) => {
    await page.goto('./dashboard')

    const presence = page.getByTestId('presence-card')
    await expect(presence.getByTestId('breakdown-dnd')).toHaveText('1')
    const dot = presence
      .getByRole('term')
      .filter({ hasText: 'Do not disturb' })
      .locator('span.rounded-full')
    const dotColor = await dot.evaluate((element) => getComputedStyle(element).backgroundColor)
    const cardColor = await presence.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    )

    expect(dotColor).not.toBe(cardColor)
  })

  test('opens the section of a counter', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('counter-inboundRoutes')
    await expect(card.getByRole('link')).toHaveCount(1)
    await expect(card.getByTestId('counter-title')).toHaveAttribute('tabindex', '-1')
    await card.getByTestId('counter-title').click()
    await expect(page).toHaveURL(/\/pbx\/routes\/inbound$/)
    await page.goBack()

    await page
      .getByTestId('counter-inboundRoutes')
      .getByRole('link', { name: 'Inbound routes: 6' })
      .click()
    await expect(page).toHaveURL(/\/pbx\/routes\/inbound$/)
  })

  test('abbreviates a large counter and shows the full number in a tooltip', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      DASHBOARD_COUNTERS,
      v2Counters({ users: 12345, trunks: 1, inboundRoutes: 6, outboundRoutes: 7 }),
    )
    await page.goto('./dashboard')

    const card = page.getByTestId('counter-users')
    await expect(card.getByTestId('counter-abbreviated')).toHaveText('12.3K')
    await expect(card.getByRole('link', { name: 'Users: 12,345' })).toBeVisible()
    await card.getByTestId('counter-abbreviated').hover()
    await expect(page.getByRole('tooltip')).toHaveText('12,345')
    await expect(counterValue(page, 'groups')).toHaveText('2')
    await expect(page.getByTestId('counter-groups').getByTestId('counter-abbreviated')).toHaveCount(
      0,
    )
  })

  test('shows the system host name, the trunks and the inbound routes', async ({ page }) => {
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { HOSTNAME: 'pbx.example.org' } }),
    )
    await page.goto('./dashboard')

    await expect(page.getByTestId('system-hostname')).toHaveText('pbx.example.org')
    await expect(page.getByTestId('system-release')).toHaveText('NethVoice 8.10.0')
    await expect(page.getByTestId('system-uptime')).toHaveText('14 days 6 hours 12 minutes')
    await expect(page.getByTestId('system-load-memory')).toHaveText('0.42 · 38%')
    await expect(page.getByTestId('system-card').locator('dt')).toHaveText([
      'Hostname',
      'Release',
      'Uptime',
      'Load / memory',
      'Subscription',
    ])

    const trunksCard = page.getByTestId('trunks-card')
    await expect(trunksCard.getByRole('columnheader')).toHaveText(['Name', 'Status'])
    await expect(trunksCard.getByRole('navigation', { name: 'Table pagination' })).toBeVisible()
    const trunkRows = trunksCard.getByTestId('list-row')
    await expect(trunkRows).toHaveCount(2)
    await expect(trunkRows.nth(0)).toContainText('Backup')
    await expect(trunkRows.nth(0)).toContainText('Pending')
    await expect(trunkRows.nth(1)).toContainText('Provider')
    await expect(trunkRows.nth(1)).toContainText('Registered')

    const routesCard = page.getByTestId('inbound-routes-card')
    await expect(routesCard.getByRole('columnheader')).toHaveText(['Route', 'Destination'])
    await expect(routesCard.getByRole('navigation', { name: 'Table pagination' })).toBeVisible()
    const routeRows = routesCard.getByTestId('list-row')
    await expect(routeRows).toHaveCount(1)
    await expect(routeRows.nth(0)).toContainText('0612345678')
    await expect(routeRows.nth(0)).toContainText('Queue: Sales (400)')
  })

  test('paginates the trunks and the inbound routes', async ({ page, mockApi }) => {
    const names = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']

    mockApi
      .on(
        'GET',
        `${REST_V2}/trunks`,
        v2Trunks(
          names.map((name, index) => ({
            trunkid: index + 1,
            tech: 'pjsip',
            name,
            disabled: 'off',
          })),
        ),
      )
      .on(
        'GET',
        `${REST_V2}/inbound-routes`,
        v2InboundRoutes({
          destinations: INBOUND_ROUTES.destinations,
          routes: Array.from({ length: 6 }, (_, index) => ({
            extension: `061234560${index}`,
            cidnum: '',
            description: `Route ${index}`,
            destination: 'ext-queues,400,1',
          })),
        }),
      )

    await page.goto('./dashboard')

    const trunksCard = page.getByTestId('trunks-card')
    const trunkRows = trunksCard.getByTestId('list-row')
    await expect(trunkRows).toHaveCount(5)
    await expect(trunksCard).toContainText('1 - 5 of 7')
    await expect(trunksCard.getByRole('navigation', { name: 'Table pagination' })).toBeVisible()
    await expect(trunksCard.locator('.overflow-y-auto')).toHaveCount(0)

    await trunksCard.getByRole('button', { name: 'Go to next page' }).click()
    await expect(trunkRows).toHaveCount(2)
    await expect(trunkRows.nth(0)).toContainText('A6')
    await expect(trunkRows.nth(1)).toContainText('A7')

    const routesCard = page.getByTestId('inbound-routes-card')
    await expect(routesCard.getByTestId('list-row')).toHaveCount(5)
    await expect(routesCard).toContainText('1 - 5 of 6')
  })

  test('paginates the calls in progress only when they exceed a page', async ({
    page,
    mockApi,
  }) => {
    const conversations = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [
        `t${index}`,
        {
          id: `PJSIP/Provider-1${index}>PJSIP/31${index}-2${index}`,
          duration: 700 - index * 10,
          direction: 'in',
          internal_num: `31${index}`,
          internal_name: `Agent ${index}`,
          external_num: `061234500${index}`,
          external_name: '',
          through_queue: false,
        },
      ]),
    )

    mockApi.on('GET', LIVE_EXTENSIONS, asV2('extensions', { json: {} })).on(
      'GET',
      LIVE_TRUNKS,
      asV2('trunks', {
        json: { Provider: { ...TRUNKS.Provider, conversations } },
      }),
    )

    await page.goto('./dashboard')

    const callsCard = page.getByTestId('calls-card')
    const rows = callsCard.getByTestId('call-row')
    await expect(rows).toHaveCount(5)
    await expect(callsCard).toContainText('1 - 5 of 7')
    await expect(callsCard.getByRole('navigation', { name: 'Table pagination' })).toBeVisible()

    await callsCard.getByRole('button', { name: 'Go to next page' }).click()
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('Agent 5')
    await expect(rows.nth(1)).toContainText('Agent 6')
  })

  test('puts an offline provider before the trunk registration', async ({ page, mockApi }) => {
    mockApi
      .on(
        'GET',
        `${REST_V2}/trunks`,
        v2Trunks([
          ...FREEPBX_TRUNKS,
          { trunkid: 3, tech: 'pjsip', name: 'Fallback', disabled: 'off' },
        ]),
      )
      .on(
        'GET',
        LIVE_TRUNKS,
        asV2('trunks', {
          json: {
            Provider: { ...TRUNKS.Provider, status: 'offline' },
            Backup: {
              name: 'Backup',
              status: 'online',
              registration: 'unregistered',
              conversations: {},
            },
            Fallback: {
              name: 'Fallback',
              status: 'online',
              registration: 'rejected',
              conversations: {},
            },
          },
        }),
      )

    await page.goto('./dashboard')

    const trunkRows = page.getByTestId('trunks-card').getByTestId('list-row')
    await expect(trunkRows.filter({ hasText: 'Provider' })).toContainText('Offline')
    await expect(trunkRows.filter({ hasText: 'Backup' })).toContainText('Not connected')
    await expect(trunkRows.filter({ hasText: 'Fallback' })).toContainText('Rejected')
  })

  test('shows the disabled trunks after the active ones', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      `${REST_V2}/trunks`,
      v2Trunks([{ trunkid: 3, tech: 'pjsip', name: 'Archive', disabled: 'on' }, ...FREEPBX_TRUNKS]),
    )

    await page.goto('./dashboard')

    const trunkRows = page.getByTestId('trunks-card').getByTestId('list-row')
    await expect(trunkRows).toHaveCount(3)
    await expect(trunkRows.nth(2)).toContainText('Archive')
    await expect(trunkRows.nth(2)).toContainText('Disabled')
    await expect(trunkRows.nth(2)).not.toContainText('Pending')
  })

  test('names the routes without a DID and flags missing destinations', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      `${REST_V2}/inbound-routes`,
      v2InboundRoutes({
        destinations: INBOUND_ROUTES.destinations,
        routes: [
          { extension: '', cidnum: '', description: 'Any', destination: 'ext-queues,400,1' },
          { extension: '0698765432', cidnum: '', description: 'Old', destination: 'ivr-99,s,1' },
        ],
      }),
    )

    await page.goto('./dashboard')

    const routeRows = page.getByTestId('inbound-routes-card').getByTestId('list-row')
    await expect(routeRows.nth(0)).toContainText('Any DID')
    await expect(routeRows.nth(0)).toContainText('Queue: Sales (400)')
    await expect(routeRows.nth(1)).toContainText('Invalid destination')
    await expect(routeRows.nth(1)).not.toContainText('ivr-99')
  })

  test('keeps the trunks and the inbound routes when a refresh fails', async ({
    page,
    mockApi,
  }) => {
    await page.clock.install()
    await page.goto('./dashboard')
    const trunkRows = page.getByTestId('trunks-card').getByTestId('list-row')
    await expect(trunkRows).toHaveCount(2)

    mockApi
      .on('GET', `${REST_V2}/trunks`, v2Error(500, 'internal_error'))
      .on('GET', `${REST_V2}/inbound-routes`, v2Error(500, 'internal_error'))
    await page.clock.runFor(61000)

    const trunksCard = page.getByTestId('trunks-card')
    const inboundRoutesCard = page.getByTestId('inbound-routes-card')
    await expect(trunksCard).toContainText('Cannot retrieve the trunks')
    await expect(trunksCard).toContainText(
      'The server could not complete the request (error 500). Try again later.',
    )
    await expect(inboundRoutesCard).toContainText('Cannot retrieve the inbound routes')
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(trunkRows).toHaveCount(2)
    await expect(inboundRoutesCard.getByTestId('list-row')).toHaveCount(1)
  })

  test('shows empty states without trunks and inbound routes', async ({ page, mockApi }) => {
    mockApi
      .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
      .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes({ destinations: [], routes: [] }))

    await page.goto('./dashboard')

    await expect(page.getByText('No trunks configured')).toBeVisible()
    await expect(page.getByText('No inbound routes configured')).toBeVisible()
  })

  test('sends the administrator credentials to the live data routes', async ({ page, mockApi }) => {
    let headers: Record<string, string> = {}

    mockApi.on(
      'GET',
      LIVE_TRUNKS,
      asV2('trunks', (request) => {
        headers = request.headers
        return { json: TRUNKS }
      }),
    )

    await page.goto('./dashboard')
    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')

    expect(headers.user).toBe('admin')
    expect(headers.secretkey).toBe('e2e-secret-key')
  })

  test('shows the community limit', async ({ page, mockApi }) => {
    mockApi.on('GET', USER_LIMITS, v2UserLimits(4, 8))

    await page.goto('./dashboard')

    await expect(page.getByTestId('subscription-plan')).toHaveText('Community')
    await expect(page.getByTestId('extensions-usage')).toHaveText('4/8')
    await expect(page.getByTestId('system-release')).toHaveText('NethVoice 8.10.0')
    await expect(page.getByTestId('system-uptime')).toHaveText('14 days 6 hours 12 minutes')
    await expect(page.getByTestId('system-load-memory')).toHaveText('0.42 · 38%')
    await expect(
      page.getByRole('progressbar', { name: '4 of 8 extensions configured' }),
    ).toBeVisible()
    await expect(page.getByTestId('extensions-limit-reached')).toHaveCount(0)
    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(counterValue(page, 'outboundRoutes')).toHaveText('7')
    await expect(page.getByTestId('dashboard-cards')).toHaveCount(0)
    await expect(page.getByTestId('drag-handle')).toHaveCount(0)
    expect(mockApi.callsTo('GET', DASHBOARD_CALLS)).toHaveLength(0)
    await expect(page.getByTestId('phone-status-card')).toHaveCount(0)
  })

  test('does not report the live users on Community', async ({ page, mockApi }) => {
    mockApi
      .on('GET', USER_LIMITS, v2UserLimits(4, 8))
      .on('GET', LIVE_USERS, asV2('users', { status: 500, json: { message: 'busy' } }))

    await page.goto('./dashboard')

    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
  })

  test('reports the calls of today when they cannot be loaded', async ({ page, mockApi }) => {
    let fail = true
    const respond = callsResponse()

    mockApi.on(
      'GET',
      DASHBOARD_CALLS,
      asV2('calls', (request) =>
        fail && !request.query.has('range')
          ? { status: 500, json: 'An error occurred' }
          : respond(request),
      ),
    )

    await page.goto('./dashboard')

    const card = page.getByTestId('calls-summary-card')
    await expect(card.getByText("Cannot retrieve today's calls")).toBeVisible()
    await expect(card.getByTestId('breakdown-total')).toHaveCount(0)
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(page.getByTestId('hourly-chart')).toBeVisible()

    fail = false
    await card.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByTestId('calls-summary-card').getByTestId('breakdown-total')).toHaveText(
      '12',
    )
  })

  test('reports the calls per hour when they cannot be loaded', async ({ page, mockApi }) => {
    let fail = true
    const respond = callsResponse()

    mockApi.on(
      'GET',
      DASHBOARD_CALLS,
      asV2('calls', (request) =>
        fail && request.query.has('range')
          ? { status: 500, json: 'Prometheus query failed' }
          : respond(request),
      ),
    )

    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    await expect(card).toContainText('Cannot retrieve the incoming calls per queue')
    await expect(card).not.toContainText('Prometheus')
    await expect(card.getByTestId('hourly-calls-unavailable')).toHaveCount(0)
    await expect(card.getByRole('button', { name: /^Period/ })).toHaveCount(0)
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(page.getByTestId('calls-summary-card')).toBeVisible()

    fail = false
    await card.getByRole('button', { name: 'Retry' }).click()

    await expect(card.getByTestId('hourly-chart')).toBeVisible()
    await expect(card.getByRole('button', { name: /^Period/ })).toBeVisible()
    await expect(card).not.toContainText('Cannot retrieve')
  })

  test('reports the phone status when it cannot be loaded', async ({ page, mockApi }) => {
    let fail = true

    mockApi.on(
      'GET',
      DASHBOARD_PHONES,
      asV2('phones', () =>
        fail ? { status: 500, json: 'An error occurred' } : { json: PHONE_STATUS },
      ),
    )

    await page.goto('./dashboard')

    const card = page.getByTestId('phone-status-card')
    await expect(page.getByTestId('dashboard-load-error')).toContainText(
      'Cannot retrieve some counters',
    )
    await expect(card).toContainText('Cannot retrieve the phone status')
    await expect(card.getByTestId('breakdown-provisioned')).toHaveCount(0)
    await expect(counterValue(page, 'physicalPhones')).toHaveCount(0)
    await expect(page.getByTestId('calls-summary-card')).toBeVisible()

    fail = false
    await card.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(
      page.getByTestId('phone-status-card').getByTestId('breakdown-provisioned'),
    ).toHaveText('116')
    await expect(counterValue(page, 'physicalPhones')).toHaveText('125')
  })

  test('replaces the phone status chart with a text without phones', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      DASHBOARD_PHONES,
      asV2('phones', {
        json: { provisioned: 0, pending: 0, unassigned: 0, failed: 0, unknown: 0, total: 0 },
      }),
    )

    await page.goto('./dashboard')

    const phoneStatus = page.getByTestId('phone-status-card')
    await expect(phoneStatus.getByTestId('breakdown-empty')).toHaveText('No physical phones')
    await expect(phoneStatus.getByRole('img')).toHaveCount(0)
    await expect(phoneStatus.getByTestId('breakdown-failed')).toHaveText('0')
  })

  test('reports the system information when it cannot be loaded', async ({ page, mockApi }) => {
    let fail = true

    mockApi.on(
      'GET',
      DASHBOARD_SYSTEM,
      asV2('system', () => (fail ? { status: 500, json: 'An error occurred' } : { json: SYSTEM })),
    )

    await page.goto('./dashboard')

    await expect(page.getByText('Cannot retrieve system information')).toBeVisible()
    await expect(page.getByTestId('system-uptime')).toHaveCount(0)
    await expect(page.getByTestId('system-hostname')).toBeVisible()
    await expect(page.getByTestId('subscription-plan')).toHaveText('Enterprise')

    const subscriptionCalls = mockApi.callsTo('GET', USER_LIMITS).length
    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByTestId('system-uptime')).toHaveText('14 days 6 hours 12 minutes')
    await expect(page.getByText('Cannot retrieve system information')).toHaveCount(0)
    expect(mockApi.callsTo('GET', USER_LIMITS)).toHaveLength(subscriptionCalls)
  })

  test('shows a short uptime and hides an unknown release', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      DASHBOARD_SYSTEM,
      asV2('system', {
        json: { ...SYSTEM, release: null, uptime_seconds: 3600 + 59, memory_used_percent: 100 },
      }),
    )

    await page.goto('./dashboard')

    await expect(page.getByTestId('system-uptime')).toHaveText('1 hour')
    await expect(page.getByTestId('system-load-memory')).toHaveText('0.42 · 100%')
    await expect(page.getByTestId('system-release')).toHaveCount(0)
  })

  test('explains the hourly chart without calls in the period', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      DASHBOARD_CALLS,
      asV2(
        'calls',
        callsResponse((range) =>
          mapPoints(callsHistory(range), (point) => ({ ...point, calls: 0 })),
        ),
      ),
    )

    await page.goto('./dashboard')

    await expect(page.getByTestId('hourly-calls-empty')).toContainText('No calls in this period')
    await expect(page.getByTestId('hourly-calls-empty')).toContainText(
      'Only the calls that enter a queue are counted.',
    )
    await expect(page.getByTestId('hourly-chart')).toHaveCount(0)
  })

  test('explains the hourly chart without queues', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      DASHBOARD_CALLS,
      asV2(
        'calls',
        callsResponse((range) => ({ ...callsHistory(range), queue_count: 0, queues: [] })),
      ),
    )

    await page.goto('./dashboard')

    const empty = page.getByTestId('hourly-calls-no-queues')
    await expect(empty).toContainText('No queues')
    await expect(empty).toContainText('Create a queue to see its incoming calls per hour.')
    await expect(page.getByTestId('hourly-chart')).toHaveCount(0)
    await expect(
      page.getByTestId('hourly-calls-card').getByRole('button', { name: /^Period/ }),
    ).toBeVisible()
  })

  test('always requests the last 15 days and shows the saved period', async ({ page, mockApi }) => {
    const ranges: string[] = []
    mockApi.on('GET', DASHBOARD_CALLS, asV2('calls', callsResponse(callsHistory, ranges)))
    await page.addInitScript(() =>
      localStorage.setItem('preferences-admin', JSON.stringify({ dashboardCallsRange: '24h' })),
    )

    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    await expect(
      card.getByRole('img', {
        name: `${LAST_DAY}: 7.5 calls, busiest hour Wed, Nov 18, 09:00 with 4`,
      }),
    ).toBeVisible()
    expect(ranges).toEqual(['15d'])
    await expect(card.getByRole('button', { name: /^Period/ })).toContainText('Last 24 hours')
  })

  test('chooses the period with the keyboard and remembers it', async ({ page, mockApi }) => {
    const ranges: string[] = []
    mockApi.on('GET', DASHBOARD_CALLS, asV2('calls', callsResponse(callsHistory, ranges)))
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const periodButton = card.getByRole('button', { name: /^Period/ })
    await expect(chart).toHaveAccessibleName(startingWith(`${FULL_PERIOD}:`))

    await periodButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('listbox')).toBeFocused()
    await expect(page.getByRole('option')).toHaveText([
      'Last 24 hours',
      'Last 7 days',
      'Last 15 days',
    ])
    await expect(page.getByRole('option', { name: 'Last 15 days' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const buttonBox = await periodButton.boundingBox()
    const optionBox = await page.getByRole('option', { name: 'Last 24 hours' }).boundingBox()
    expect(optionBox?.y).toBeGreaterThan(buttonBox?.y ?? Infinity)
    expect(optionBox?.y).toBeLessThan((buttonBox?.y ?? 0) + 100)
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')

    await expect(
      chart.and(
        page.getByRole('img', {
          name: `${LAST_WEEK}: 52.5 calls, busiest hour Thu, Nov 12, 09:00 with 4`,
        }),
      ),
    ).toBeVisible()
    await expect(periodButton).toContainText('Last 7 days')
    await expect(chart.locator('svg text', { hasText: 'Nov 12' })).toHaveCount(1)
    await expect(chart.locator('svg text', { hasText: 'Nov 10' })).toHaveCount(0)
    await expect(card.getByTestId('hourly-chart-announcement')).toHaveText(
      startingWith(`${LAST_WEEK}: 52.5 calls`),
    )

    await page.reload()

    await expect(periodButton).toContainText('Last 7 days')
    await expect(chart).toHaveAccessibleName(startingWith(`${LAST_WEEK}:`))
    expect(ranges).toEqual(['15d', '15d'])
  })

  test('zooms inside the chosen period and goes back to it', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const periodButton = card.getByRole('button', { name: /^Period/ })
    const visiblePeriod = card.getByTestId('hourly-calls-period')
    await expect(chart).toBeVisible()
    await periodButton.click()
    await page.getByRole('option', { name: 'Last 7 days' }).click()
    await expect(chart).toHaveAccessibleName(startingWith(`${LAST_WEEK}:`))

    await dragOnChart(page, chart, [utc(11, 12), utc(18, 11)], utc(13, 0), utc(5, 0))
    await page.mouse.up()

    await expect(visiblePeriod).toHaveText(period('Nov 11, 12:00', 'Nov 13, 00:00'))
    await expect(periodButton).toContainText('Custom')

    await periodButton.click()
    await expect(page.getByRole('option', { name: 'Last 7 days' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    const custom = page.getByRole('option', { name: 'Custom' })
    await expect(custom).toHaveAttribute('aria-selected', 'true')
    await expect(custom).toHaveAttribute('aria-disabled', 'true')
    // The list takes the focus on the next frame: an Escape pressed before it is lost.
    await expect(page.getByRole('listbox')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(custom).toBeHidden()

    await chart.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(visiblePeriod).toHaveText(period('Nov 11, 12:00', 'Nov 13, 00:00'))
    await page.keyboard.press('-')
    await page.keyboard.press('-')
    await page.keyboard.press('-')
    await expect(visiblePeriod).toHaveCount(0)
    await expect(periodButton).toContainText('Last 7 days')
    await expect(chart).toHaveAccessibleName(startingWith(`${LAST_WEEK}:`))

    await page.keyboard.press('+')
    await expect(periodButton).toContainText('Custom')
    await card.getByRole('button', { name: 'Reset zoom' }).click()

    await expect(visiblePeriod).toHaveCount(0)
    await expect(periodButton).toContainText('Last 7 days')
    await expect(chart).toHaveAccessibleName(startingWith(`${LAST_WEEK}:`))
    await expect(chart).toBeFocused()

    await page.keyboard.press('+')
    await page.keyboard.press('Escape')
    await expect(visiblePeriod).toHaveCount(0)
    await expect(periodButton).toContainText('Last 7 days')
  })

  test('keeps the period label for screen readers and fits the zoom controls on a phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const periodButton = card.getByRole('button', { name: /^Period/ })
    await expect(chart).toBeVisible()
    const label = (await card.locator('label', { hasText: 'Period' }).boundingBox())!
    expect(label.width * label.height).toBeLessThanOrEqual(1)

    await dragOnChart(page, chart, [utc(3, 12), utc(18, 11)], utc(10, 0), utc(12, 0))
    await page.mouse.up()
    await expect(card.getByTestId('hourly-calls-period')).toBeVisible()

    const cardBox = (await card.boundingBox())!
    for (const item of [
      card.getByTestId('hourly-calls-period'),
      card.getByRole('button', { name: 'Reset zoom' }),
      periodButton,
    ]) {
      const box = (await item.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(cardBox.x)
      expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width)
    }
    const reset = (await card.getByRole('button', { name: 'Reset zoom' }).boundingBox())!
    const periodBox = (await periodButton.boundingBox())!
    const chartBox = (await chart.boundingBox())!
    expect(
      Math.abs(periodBox.y + periodBox.height / 2 - (reset.y + reset.height / 2)),
    ).toBeLessThanOrEqual(2)
    expect(reset.x + reset.width).toBeLessThanOrEqual(periodBox.x)
    expect(periodBox.y + periodBox.height).toBeLessThanOrEqual(chartBox.y)
  })

  test('drops the zoom when a period is chosen', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const periodButton = card.getByRole('button', { name: /^Period/ })
    const visiblePeriod = card.getByTestId('hourly-calls-period')
    await expect(chart).toBeVisible()

    await dragOnChart(page, chart, [utc(3, 12), utc(18, 11)], utc(10, 0), utc(12, 0))
    await page.mouse.up()
    await expect(visiblePeriod).toHaveText(period('Nov 10, 00:00', 'Nov 12, 00:00'))
    await expect(periodButton).toContainText('Custom')

    await periodButton.click()
    await page.getByRole('option', { name: 'Last 15 days' }).click()

    await expect(visiblePeriod).toHaveCount(0)
    await expect(periodButton).toContainText('Last 15 days')
    await expect(chart).toHaveAccessibleName(startingWith(`${FULL_PERIOD}:`))

    await dragOnChart(page, chart, [utc(3, 12), utc(18, 11)], utc(10, 0), utc(12, 0))
    await page.mouse.up()
    await expect(visiblePeriod).toHaveCount(1)
    await periodButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('listbox')).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')

    await expect(visiblePeriod).toHaveCount(0)
    await expect(periodButton).toContainText('Last 24 hours')
    await expect(chart).toHaveAccessibleName(startingWith(`${LAST_DAY}:`))
    await expect(chart.locator('svg text', { hasText: '12:00' })).toHaveCount(1)
  })

  test('zooms into the dragged period and back', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const full: [number, number] = [utc(3, 12), utc(18, 11)]
    await expect(chart).toBeVisible()

    await dragOnChart(page, chart, full, utc(10, 0), utc(12, 0))
    await expect(chart.locator('[class*="plotband-area"]')).toHaveCount(1)
    await page.mouse.up()

    await expect(chart.locator('[class*="plotband-area"]')).toHaveCount(0)
    await expect(card.getByTestId('hourly-calls-period')).toHaveText(
      period('Nov 10, 00:00', 'Nov 12, 00:00'),
    )
    await expect(
      chart.and(
        page.getByRole('img', {
          name: `${period('Nov 10, 00:00', 'Nov 12, 00:00')}: 15 calls, busiest hour Tue, Nov 10, 09:00 with 4`,
        }),
      ),
    ).toBeVisible()
    await expect(chart.locator('svg text', { hasText: 'Nov 11' })).toHaveCount(1)
    await expect(chart.locator('svg text', { hasText: '12:00' })).toHaveCount(2)

    await dragOnChart(page, chart, [utc(10, 0), utc(12, 0)], utc(11, 6), utc(11, 12))
    await page.mouse.up()
    await expect(card.getByTestId('hourly-calls-period')).toHaveText(
      period('Nov 11, 06:00', '12:00'),
    )

    await card.getByRole('button', { name: 'Reset zoom' }).click()

    await expect(card.getByTestId('hourly-calls-period')).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Reset zoom' })).toHaveCount(0)
    await expect(chart).toBeFocused()
    await expect(chart).toHaveAccessibleName(startingWith(`${FULL_PERIOD}:`))
  })

  test('ignores a click, widens a short selection and resets with a double-click', async ({
    page,
  }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const full: [number, number] = [utc(3, 12), utc(18, 11)]
    await expect(chart).toBeVisible()

    await dragOnChart(page, chart, full, utc(10, 0), utc(10, 0))
    await page.mouse.up()
    await expect(card.getByTestId('hourly-calls-period')).toHaveCount(0)

    await dragOnChart(page, chart, full, utc(10, 0), utc(10, 2))
    await page.mouse.up()
    await expect(card.getByTestId('hourly-calls-period')).toHaveCount(0)

    await dragOnChart(page, chart, full, utc(10, 0), utc(11, 0))
    await page.mouse.up()
    await expect(card.getByTestId('hourly-calls-period')).toHaveText(
      period('Nov 10, 00:00', 'Nov 11, 00:00'),
    )

    await dragOnChart(page, chart, [utc(10, 0), utc(11, 0)], utc(10, 12), utc(10, 13))
    await page.mouse.up()
    await expect(card.getByTestId('hourly-calls-period')).toHaveText(
      period('Nov 10, 11:00', '14:00'),
    )

    await chart.dblclick()

    await expect(card.getByTestId('hourly-calls-period')).toHaveCount(0)
    await expect(chart).toHaveAccessibleName(startingWith(`${FULL_PERIOD}:`))
  })

  test('zooms and moves with the keyboard', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const visiblePeriod = card.getByTestId('hourly-calls-period')
    await expect(chart).toBeVisible()
    const hint = card.getByTestId('hourly-chart-hint')
    expect((await hint.boundingBox())?.width).toBeLessThanOrEqual(1)

    await chart.focus()
    expect((await hint.boundingBox())?.width).toBeGreaterThan(1)
    await expect(chart).toHaveAccessibleDescription(
      'Drag across the chart to zoom in, double-click to reset. With the keyboard, press + or - to zoom, the left and right arrows to move, Esc to reset.',
    )
    await page.keyboard.press('ArrowRight')
    await expect(visiblePeriod).toHaveCount(0)

    await page.keyboard.press('+')
    await expect(visiblePeriod).toHaveText(period('Nov 7, 06:00', 'Nov 14, 17:00'))
    await page.keyboard.press('+')
    await page.keyboard.press('+')
    await expect(visiblePeriod).toHaveText(period('Nov 10, 01:00', 'Nov 11, 22:00'))
    await expect(card.getByTestId('hourly-chart-announcement')).toHaveText(
      startingWith(`${period('Nov 10, 01:00', 'Nov 11, 22:00')}: 15 calls`),
    )

    await page.keyboard.press('ArrowRight')
    await expect(visiblePeriod).toHaveText(period('Nov 10, 12:00', 'Nov 12, 09:00'))
    await page.keyboard.press('ArrowLeft')
    await expect(visiblePeriod).toHaveText(period('Nov 10, 01:00', 'Nov 11, 22:00'))

    await page.keyboard.press('-')
    await expect(visiblePeriod).toHaveText(period('Nov 9, 03:00', 'Nov 12, 21:00'))

    await page.keyboard.press('Escape')
    await expect(visiblePeriod).toHaveCount(0)
    await expect(chart).toBeFocused()
  })

  test('keeps the zoom on a refresh while the data still covers part of it', async ({
    page,
    mockApi,
  }) => {
    const ranges: string[] = []
    const shiftedBy = (hours: number) => (range: string) =>
      mapPoints(callsHistory(range), (point) => ({ ...point, time: point.time + hours * HOUR }))
    await page.clock.install()
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const visiblePeriod = card.getByTestId('hourly-calls-period')
    await expect(chart).toBeVisible()
    await chart.focus()
    for (let zoom = 0; zoom < 3; zoom++) {
      await page.keyboard.press('+')
    }
    await expect(visiblePeriod).toHaveText(period('Nov 10, 01:00', 'Nov 11, 22:00'))

    mockApi.on('GET', DASHBOARD_CALLS, asV2('calls', callsResponse(shiftedBy(1), ranges)))
    await page.clock.runFor(6 * 60 * 1000)

    await expect.poll(() => ranges).toEqual(['15d'])
    await expect(visiblePeriod).toHaveText(period('Nov 10, 01:00', 'Nov 11, 22:00'))
    await page.keyboard.press('Escape')
    await expect(chart).toHaveAccessibleName(
      startingWith(`${period('Nov 3, 13:00', 'Nov 18, 12:00')}:`),
    )

    for (let zoom = 0; zoom < 3; zoom++) {
      await page.keyboard.press('+')
    }
    await expect(visiblePeriod).toHaveCount(1)
    mockApi.on('GET', DASHBOARD_CALLS, asV2('calls', callsResponse(shiftedBy(216), ranges)))
    await page.clock.runFor(6 * 60 * 1000)

    await expect.poll(() => ranges).toEqual(['15d', '15d'])
    await expect(visiblePeriod).toHaveCount(0)
    await expect(chart).toHaveAccessibleName(
      startingWith(`${period('Nov 12, 12:00', 'Nov 27, 11:00')}:`),
    )
  })

  test('shows the value of an hour in the tooltip of a zoomed period', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    await expect(chart).toBeVisible()
    await chart.focus()
    for (let zoom = 0; zoom < 3; zoom++) {
      await page.keyboard.press('+')
    }
    await expect(card.getByTestId('hourly-calls-period')).toHaveText(
      period('Nov 10, 01:00', 'Nov 11, 22:00'),
    )
    await chart.scrollIntoViewIfNeeded()
    const box = await chart.boundingBox()
    if (!box) {
      throw new Error('missing chart')
    }

    await page.mouse.move(
      await plotX(chart, [utc(10, 1), utc(11, 22)], utc(11, 9)),
      box.y + box.height / 2,
    )

    await expect(page.getByText('Wed, Nov 11, 09:00')).toBeVisible()
    await expect(page.getByText('Calls: 4', { exact: true })).toBeVisible()
    await expect(page.getByTestId('hourly-chart-tooltip-queues').locator('li')).toHaveText([
      '1 Support (402)',
      '3 Sales (401)',
    ])
    await expect(card.getByTestId('hourly-chart-legend').getByRole('listitem')).toHaveText([
      /^Sales \(401\)\s*13$/,
      /^Support \(402\)\s*2$/,
    ])
  })

  test('explains that no calls have been recorded yet', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      DASHBOARD_CALLS,
      asV2(
        'calls',
        callsResponse((range) => callsHistory(range, null)),
      ),
    )

    await page.goto('./dashboard')

    const empty = page.getByTestId('hourly-calls-no-data')
    await expect(empty).toContainText('No calls yet')
    await expect(empty).toContainText('Calls will appear here after the first one.')
    await expect(page.getByTestId('hourly-chart')).toHaveCount(0)
  })

  test('shows when a partial history starts', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      DASHBOARD_CALLS,
      asV2(
        'calls',
        callsResponse((range) => callsHistory(range, LAST_HOUR - 9 * HOUR)),
      ),
    )

    await page.goto('./dashboard')

    await expect(page.getByTestId('hourly-calls-available-from')).toHaveText(
      'Data available from Nov 18, 2026, 02:00',
    )
    await expect(page.getByTestId('hourly-chart')).toBeVisible()
  })

  test('moves a card with the keyboard and remembers the order', async ({ page }) => {
    await page.goto('./dashboard')

    const cards = page.getByTestId('dashboard-cards').locator('> li')
    await expect(cards.first()).toHaveAttribute('data-card', 'presence')

    const handle = page.getByRole('button', { name: 'Move Devices' })
    await handle.focus()
    await page.keyboard.press('ArrowLeft')

    await expect(cards.first()).toHaveAttribute('data-card', 'devices')
    await expect(cards.nth(1)).toHaveAttribute('data-card', 'presence')
    await expect(page.getByTestId('card-move-status')).toHaveText(
      'Devices moved to position 1 of 8',
    )
    await expect(page.getByRole('button', { name: 'Move Devices' })).toBeFocused()

    await page.getByRole('button', { name: 'Move User presence' }).focus()
    await page.keyboard.press('ArrowDown')

    await expect(cards.nth(4)).toHaveAttribute('data-card', 'presence')
    await expect(page.getByTestId('card-move-status')).toHaveText(
      'User presence moved to position 5 of 8',
    )
    await expect(page.getByRole('button', { name: 'Move User presence' })).toBeFocused()

    await page.keyboard.press('ArrowUp')

    await expect(cards.nth(2)).toHaveAttribute('data-card', 'presence')
    await expect(cards.nth(3)).toHaveAttribute('data-card', 'callsSummary')

    await page.reload()

    await expect(cards.first()).toHaveAttribute('data-card', 'devices')
    await expect(cards.nth(2)).toHaveAttribute('data-card', 'presence')
  })

  test('drags a card by its header and remembers the order', async ({ page }) => {
    await page.goto('./dashboard')
    await expect(page.getByTestId('hourly-chart')).toBeVisible()

    const handleBox = (await cardItem(page, 'devices').getByTestId('drag-handle').boundingBox())!
    const { box } = await grabCard(page, 'devices')
    expect(handleBox.width).toBe(box.width)
    expect(handleBox.height).toBeGreaterThanOrEqual(44)

    await moveOver(page, 'phoneStatus')

    await expect(page.getByTestId('card-placeholder')).toHaveAttribute('data-card', 'devices')
    expect(await cardOrder(page)).toEqual([
      'presence',
      'phoneStatus',
      'devices',
      'callsSummary',
      'calls',
      'hourlyCalls',
      'trunks',
      'inboundRoutes',
    ])
    const dragged = page.getByTestId('dragged-card')
    await expect(dragged.getByTestId('devices-card')).toBeVisible()
    const draggedBox = (await dragged.boundingBox())!
    expect([draggedBox.width, draggedBox.height]).toEqual([box.width, box.height])
    expect((await dragged.getByTestId('devices-card').boundingBox())!.height).toBe(box.height)
    await expect(page.getByTestId('tippy-content')).toHaveCount(0)
    await expectWholeCard(page, 'presence', 'presence-card')
    await expectWholeCard(page, 'phoneStatus', 'phone-status-card')
    await expectWholeCard(page, 'callsSummary', 'calls-summary-card')
    await expect(page.getByTestId('phone-status-card')).toContainText('Registered')

    await page.mouse.up()

    await expect(page.getByTestId('card-placeholder')).toHaveCount(0)
    await expect(page.getByTestId('dragged-card')).toHaveCount(0)
    await expect(cardItem(page, 'devices').getByTestId('devices-card')).toBeVisible()
    await expect(page.getByTestId('card-move-status')).toHaveText(
      'Devices moved to position 3 of 8',
    )
    await expect(cardItem(page, 'devices').getByTestId('drag-handle')).toBeFocused()

    await page.reload()

    await expect(cardItem(page, 'devices')).toBeVisible()
    expect((await cardOrder(page)).slice(0, 3)).toEqual(['presence', 'phoneStatus', 'devices'])
  })

  test('drags a wide card without cutting it or its chart', async ({ page }) => {
    await page.goto('./dashboard')
    await expect(page.getByTestId('hourly-chart')).toBeVisible()
    const chartBox = (await page.getByTestId('hourly-chart').boundingBox())!

    const { box } = await grabCard(page, 'hourlyCalls')
    await moveOver(page, 'calls')

    await expect(page.getByTestId('card-placeholder')).toHaveAttribute('data-card', 'hourlyCalls')
    const dragged = page.getByTestId('dragged-card')
    const draggedBox = (await dragged.boundingBox())!
    const draggedChartBox = (await dragged.getByTestId('hourly-chart').boundingBox())!
    expect([draggedBox.width, draggedBox.height]).toEqual([box.width, box.height])
    expect([draggedChartBox.width, draggedChartBox.height]).toEqual([
      chartBox.width,
      chartBox.height,
    ])
    await expectWholeCard(page, 'calls', 'calls-card')

    await page.mouse.up()

    expect((await cardOrder(page)).slice(4, 6)).toEqual(['hourlyCalls', 'calls'])
  })

  test('keeps the grab point under the pointer when a sliding card is grabbed', async ({
    page,
  }) => {
    await page.goto('./dashboard')
    await expect(page.getByTestId('hourly-chart')).toBeVisible()
    const session = await page.context().newCDPSession(page)
    await session.send('Animation.enable')
    await session.send('Animation.setPlaybackRate', { playbackRate: 0.05 })
    await page.evaluate(() => {
      window.addEventListener(
        'pointerdown',
        (event) => {
          const item = (event.target as Element).closest<HTMLElement>('[data-card]')!
          const { x, y } = item.getBoundingClientRect()

          Object.assign(window, {
            grab: {
              card: item.dataset.card,
              sliding: item.getAnimations().length > 0,
              offset: { x: event.clientX - x, y: event.clientY - y },
            },
          })
        },
        { capture: true },
      )
    })

    await grabCard(page, 'devices')
    await moveOver(page, 'phoneStatus')
    await page.mouse.up()

    const sliding = (await cardItem(page, 'phoneStatus').boundingBox())!
    const point = {
      x: Math.round(sliding.x + sliding.width * 0.4),
      y: Math.round(sliding.y + 20),
    }
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    await page.waitForTimeout(300)
    const pointer = { x: point.x + 30, y: point.y + 20 }
    await page.mouse.move(pointer.x, pointer.y, { steps: 3 })

    const dragged = page.getByTestId('dragged-card')
    await expect(dragged).toBeVisible()
    const grab = await page.evaluate(
      () =>
        (
          window as unknown as {
            grab: {
              card: string
              sliding: boolean
              offset: { x: number; y: number }
            }
          }
        ).grab,
    )
    expect(['phoneStatus', 'devices']).toContain(grab.card)
    expect(grab.sliding).toBe(true)
    await expect(page.getByTestId('card-placeholder')).toHaveAttribute('data-card', grab.card)
    const draggedBox = await dragged.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()

      return { x, y, width, height }
    })
    expect(pointer.x - draggedBox.x).toBeCloseTo(grab.offset.x, 1)
    expect(pointer.y - draggedBox.y).toBeCloseTo(grab.offset.y, 1)

    await session.send('Animation.setPlaybackRate', { playbackRate: 1 })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    const settled = await settledBox(page, grab.card)
    expect([draggedBox.width, draggedBox.height]).toEqual([settled.width, settled.height])
  })

  test('cancels a drag with Escape and ignores a click on the header', async ({ page }) => {
    await page.goto('./dashboard')
    await expect(page.getByTestId('hourly-chart')).toBeVisible()
    const order = await cardOrder(page)

    await grabCard(page, 'presence')
    await moveOver(page, 'callsSummary')
    await expect(page.getByTestId('card-placeholder')).toHaveAttribute('data-card', 'presence')
    await page.keyboard.press('Escape')

    await expect(page.getByTestId('card-placeholder')).toHaveCount(0)
    expect(await cardOrder(page)).toEqual(order)
    await page.mouse.up()
    expect(await cardOrder(page)).toEqual(order)

    const { point } = await grabCard(page, 'presence')
    await page.mouse.move(point.x + 2, point.y + 1)
    await expect(page.getByTestId('card-placeholder')).toHaveCount(0)
    await page.mouse.up()

    expect(await cardOrder(page)).toEqual(order)
    await expect(page.getByTestId('card-move-status')).toHaveText('')
  })

  test('opens the period of the calls per hour without dragging its card', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    await expect(card.getByTestId('hourly-chart')).toBeVisible()
    const periodButton = card.getByRole('button', { name: /^Period/ })
    const buttonBox = (await periodButton.boundingBox())!
    await page.mouse.move(buttonBox.x + 20, buttonBox.y + buttonBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(buttonBox.x + 60, buttonBox.y + buttonBox.height / 2, { steps: 5 })

    await expect(page.getByTestId('card-placeholder')).toHaveCount(0)
    await page.mouse.up()
    await periodButton.click()
    await page.getByRole('option', { name: 'Last 7 days' }).click()

    await expect(periodButton).toContainText('Last 7 days')
    expect((await cardOrder(page)).indexOf('hourlyCalls')).toBe(5)
  })

  test('scrolls the page while a card is dragged near the bottom edge', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 700 })
    await page.goto('./dashboard')
    await expect(page.getByTestId('hourly-chart')).toBeVisible()
    const scrollY = await page.evaluate(() => window.scrollY)

    await grabCard(page, 'presence')
    await page.mouse.move(800, 690, { steps: 10 })

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollY + 200)
    await page.keyboard.press('Escape')
    await page.mouse.up()
  })

  test('warns when the community limit is exceeded', async ({ page, mockApi }) => {
    mockApi.on('GET', USER_LIMITS, v2UserLimits(10, 8))

    await page.goto('./dashboard')

    await expect(page.getByTestId('extensions-usage')).toHaveText('10/8')
    await expect(page.getByTestId('extensions-limit-reached')).toHaveText('Extension limit reached')
    const progress = page.getByRole('progressbar', { name: '10 of 8 extensions configured' })
    await expect(progress).toHaveAttribute('aria-valuenow', '8')
    await expect(progress).toHaveAttribute('aria-valuemax', '8')
  })

  test('shows an empty state when no call is in progress', async ({ page, mockApi }) => {
    mockApi
      .on(
        'GET',
        LIVE_EXTENSIONS,
        asV2('extensions', {
          json: { '300': extension('300', 'Anna Miller', 'online') },
        }),
      )
      .on('GET', LIVE_TRUNKS, asV2('trunks', { json: {} }))

    await page.goto('./dashboard')

    await expect(counterValue(page, 'callsInProgress')).toHaveText('0')
    await expect(page.getByText('No calls in progress')).toBeVisible()
    await expect(page.getByTestId('call-row')).toHaveCount(0)
  })

  test('reports a live data error and retries', async ({ page, mockApi }) => {
    let fail = true

    mockApi.on(
      'GET',
      LIVE_TRUNKS,
      asV2('trunks', () =>
        fail ? { status: 500, json: { message: 'astproxy not ready' } } : { json: TRUNKS },
      ),
    )

    await page.goto('./dashboard')

    const callsCard = page.getByTestId('calls-card')
    await expect(callsCard.getByText('Cannot retrieve live data')).toBeVisible()
    await expect(
      callsCard.getByText(
        'The server could not complete the request (error 500). Try again later.',
      ),
    ).toBeVisible()
    await expect(callsCard.getByTestId('call-row')).toHaveCount(0)
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(page.getByTestId('counter-callsInProgress')).toContainText('Not available')
    await expect(page.getByTestId('presence-card').getByTestId('breakdown-busy')).toHaveText('2')
    await expect(page.getByTestId('devices-card').getByTestId('breakdown-webPhone')).toHaveText('3')
    await expect(counterValue(page, 'users')).toHaveText('5')

    fail = false
    await callsCard.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByText('Cannot retrieve live data')).toHaveCount(0)
    await expect(page.getByTestId('call-row')).toHaveCount(2)
  })

  test('reports a counter error and retries', async ({ page, mockApi }) => {
    let fail = true

    mockApi.on('GET', GROUPS, () =>
      fail ? v2Error(500, 'internal_error') : v2Groups([{ id: 1, name: 'Sales' }]),
    )

    await page.goto('./dashboard')

    await expect(page.getByText('Cannot retrieve some counters')).toBeVisible()
    await expect(counterValue(page, 'groups')).toHaveCount(0)
    await expect(counterValue(page, 'users')).toHaveText('5')
    await expect(counterValue(page, 'trunks')).toHaveText('1')

    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(counterValue(page, 'groups')).toHaveText('1')
    await expect(page.getByText('Cannot retrieve some counters')).toHaveCount(0)
  })

  test('summarizes the unreachable services in one notification', async ({ page, mockApi }) => {
    let fail = true
    const responses: Record<string, unknown> = {
      [DASHBOARD_SYSTEM]: { system: SYSTEM },
      [GROUPS]: { groups: [{ id: 1, name: 'Sales' }] },
    }

    for (const [path, json] of Object.entries(responses)) {
      mockApi.on('GET', path, () =>
        fail
          ? { status: 502, contentType: 'text/html', body: '<html><h1>502 Bad Gateway</h1></html>' }
          : v2(json),
      )
    }

    await page.goto('./dashboard')

    const loadError = page.getByTestId('dashboard-load-error')
    await expect(loadError).toHaveCount(1)
    await expect(loadError).toContainText('Cannot retrieve some dashboard data')
    await expect(loadError).toContainText(
      'Not available: system information and counters. The service is not reachable at the moment. Try again shortly.',
    )
    await expect(page.getByText('Bad Gateway')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(1)

    const usersCalls = mockApi.callsTo('GET', DASHBOARD_COUNTERS).length
    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(loadError).toHaveCount(0)
    expect(mockApi.callsTo('GET', DASHBOARD_COUNTERS)).toHaveLength(usersCalls)
  })

  test('keeps the presence and the trunks when the extensions fail', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      LIVE_EXTENSIONS,
      asV2('extensions', {
        status: 500,
        json: { message: 'busy' },
      }),
    )

    await page.goto('./dashboard')

    await expect(page.getByTestId('presence-card').getByTestId('breakdown-online')).toHaveText('1')
    await expect(page.getByTestId('presence-card')).not.toContainText('Cannot retrieve')
    await expect(page.getByTestId('devices-card')).toContainText('Cannot retrieve live data')
    await expect(page.getByTestId('devices-card').getByTestId('breakdown-webPhone')).toHaveCount(0)
    await expect(page.getByTestId('calls-card')).toContainText('Cannot retrieve live data')
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(
      page.getByTestId('trunks-card').getByTestId('list-row').filter({ hasText: 'Provider' }),
    ).toContainText('Registered')
  })

  test('counts an unknown presence as offline', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      LIVE_USERS,
      asV2('users', {
        json: { ...USERS, 'f.neri': ctiUser('away', []) },
      }),
    )

    await page.goto('./dashboard')

    const presence = page.getByTestId('presence-card')
    await expect(presence.getByTestId('breakdown-offline')).toHaveText('2')
    await expect(page.getByText('Cannot retrieve live data')).toHaveCount(0)
  })

  test('lists only connected calls and keeps internal calls to services', async ({
    page,
    mockApi,
  }) => {
    mockApi
      .on(
        'GET',
        LIVE_EXTENSIONS,
        asV2('extensions', {
          json: {
            ...EXTENSIONS,
            '302': extension('302', 'Carla Rossi', 'busy', {
              c3: {
                id: 'c3',
                linked_id: '2.1',
                duration: 82,
                direction: 'out',
                connected: true,
                counterpart_num: '401',
                counterpart_name: 'Support queue',
              },
            }),
            '303': extension('303', 'Dario Bianchi', 'ringing', {
              c4: {
                id: 'c4',
                linked_id: '3.1',
                duration: 2,
                direction: 'out',
                connected: false,
                counterpart_num: '300',
              },
            }),
          },
        }),
      )
      .on(
        'GET',
        LIVE_TRUNKS,
        asV2('trunks', {
          json: {
            Provider: {
              ...TRUNKS.Provider,
              conversations: {
                t2: {
                  id: 't2',
                  duration: 5,
                  direction: 'in',
                  connected: false,
                  external_num: '0711111111',
                  through_queue: true,
                },
              },
            },
          },
        }),
      )

    await page.goto('./dashboard')

    const rows = page.getByTestId('call-row')
    await expect(rows).toHaveCount(2)
    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(rows.nth(0)).toContainText('Support queue')
    await expect(rows.nth(0)).toContainText(/1:2\d/)
    await expect(page.getByText('0711111111')).toHaveCount(0)
  })

  test('replaces the devices chart with a text without connected devices', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      LIVE_USERS,
      asV2('users', {
        json: { 'e.verdi': ctiUser('offline', []) },
      }),
    )

    await page.goto('./dashboard')

    const devices = page.getByTestId('devices-card')
    await expect(devices.getByTestId('breakdown-empty')).toHaveText('No devices connected')
    await expect(devices.getByRole('img')).toHaveCount(0)
    await expect(devices.getByTestId('breakdown-webPhone')).toHaveText('0')
  })

  test('waits for a slow live response before polling again', async ({ page, mockApi }) => {
    let inFlight = 0
    let maxInFlight = 0

    mockApi.on(
      'GET',
      LIVE_EXTENSIONS,
      asV2('extensions', async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 7000))
        inFlight -= 1
        return { json: EXTENSIONS }
      }),
    )

    await page.goto('./dashboard')

    await expect(page.getByTestId('call-row')).toHaveCount(2, { timeout: 10000 })
    expect(maxInFlight).toBe(1)
  })

  test('refreshes live data on an interval', async ({ page, mockApi }) => {
    await page.clock.install()
    await page.goto('./dashboard')
    await expect(page.getByTestId('call-row')).toHaveCount(2)
    const before = mockApi.callsTo('GET', LIVE_EXTENSIONS).length

    mockApi.on('GET', LIVE_TRUNKS, asV2('trunks', { json: {} }))
    await page.clock.runFor(6000)

    await expect(page.getByTestId('call-row')).toHaveCount(1)
    expect(mockApi.callsTo('GET', LIVE_EXTENSIONS).length).toBeGreaterThan(before)
  })

  test('shows the live data to an administrator with only the dashboard section', async ({
    page,
    mockApi,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'operator', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['dashboard'], 'operator')
    await page.goto('./dashboard')

    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(page.getByTestId('presence-card').getByTestId('breakdown-busy')).toHaveText('2')
    await expect(page.getByTestId('devices-card').getByTestId('breakdown-webPhone')).toHaveText('3')
    await expect(page.getByTestId('call-row')).toHaveCount(2)
    await expect(
      page.getByTestId('trunks-card').getByTestId('list-row').filter({ hasText: 'Provider' }),
    ).toContainText('Registered')
    await expect(page.getByTestId('inbound-routes-card')).toBeVisible()
    await expect(page.getByTestId('dashboard-load-error')).toHaveCount(0)
    await expect(page.getByText('Live data not available')).toHaveCount(0)
    for (const counter of ['users', 'trunks', 'inboundRoutes', 'outboundRoutes']) {
      await expect(page.getByTestId(`counter-${counter}`).getByRole('link')).toHaveCount(0)
    }
    for (const path of LIVE_PATHS) {
      expect(mockApi.callsTo('GET', path).length).toBeGreaterThan(0)
    }
  })

  test('shows the live data to a superadmin with another name', async ({ page, mockApi }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'boss', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['superadmin'], 'boss')
    await page.goto('./dashboard')

    await expect(counterValue(page, 'callsInProgress')).toHaveText('2')
    await expect(page.getByTestId('presence-card').getByTestId('breakdown-online')).toHaveText('1')
    await expect(page.getByTestId('call-row')).toHaveCount(2)
    await expect(page.getByTestId('trunks-card')).toBeVisible()
    await expect(page.getByText('Live data not available')).toHaveCount(0)
    await expect(
      page.getByTestId('counter-trunks').getByRole('link', { name: 'Trunks: 1' }),
    ).toBeVisible()
  })

  test('links the trunks and the inbound routes only to who can open them', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['dashboard', 'routes'])
    await page.goto('./dashboard')

    await expect(page.getByTestId('inbound-routes-card')).toBeVisible()
    await expect(page.getByTestId('presence-card')).toBeVisible()
    await expect(page.getByTestId('trunks-card')).toBeVisible()
    await expect(counterValue(page, 'trunks')).toHaveText('1')
    await expect(page.getByTestId('counter-trunks').getByRole('link')).toHaveCount(0)
    await expect(
      page.getByTestId('counter-inboundRoutes').getByRole('link', { name: 'Inbound routes: 6' }),
    ).toBeVisible()
  })

  test('signs out when the live data route rejects the secret key', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      LIVE_EXTENSIONS,
      asV2('extensions', {
        status: 401,
        json: { error: 'invalid credentials' },
      }),
    )

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Session ended')).toBeVisible()
  })
})

test.describe('dashboard in Italian on a phone', () => {
  test.use({ timezoneId: 'UTC', locale: 'it-IT', viewport: { width: 390, height: 844 } })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockDashboard(mockApi)
  })

  test('shows every period on one line', async ({ page }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const periodButton = card.getByRole('button', { name: /^Periodo/ })
    await periodButton.scrollIntoViewIfNeeded()
    await expect(periodButton).toContainText('Ultimi 15 giorni')

    for (const [width, compact] of [
      [1440, false],
      [1440, true],
      [390, false],
      [390, true],
    ] as const) {
      await page.evaluate((on) => document.documentElement.classList.toggle('compact', on), compact)
      await page.setViewportSize({ width, height: 844 })
      await periodButton.scrollIntoViewIfNeeded()
      await expect(periodButton).toContainText('Ultimi 15 giorni')
      const longest = (await periodButton.boundingBox())!
      const cardBox = (await card.boundingBox())!
      expect(longest.x + longest.width).toBeLessThanOrEqual(cardBox.x + cardBox.width)

      await periodButton.click()
      await page.getByRole('option', { name: 'Ultime 24 ore' }).click()
      await expect(periodButton).toContainText('Ultime 24 ore')
      expect((await periodButton.boundingBox())!.height).toBe(longest.height)

      await periodButton.click()
      await page.getByRole('option', { name: 'Ultimi 15 giorni' }).click()
    }
  })

  test('keeps the zoom reset on the left of the period on one line, then wraps them on a narrower phone', async ({
    page,
  }) => {
    await page.goto('./dashboard')

    const card = page.getByTestId('hourly-calls-card')
    const chart = card.getByTestId('hourly-chart')
    const periodButton = card.getByRole('button', { name: /^Periodo/ })
    const shown = card.getByTestId('hourly-calls-period')
    const reset = card.getByRole('button', { name: 'Reimposta zoom' })
    const fontSize = (item: Locator) =>
      item.evaluate((element) => getComputedStyle(element).fontSize)
    await expect(chart).toBeVisible()

    await dragOnChart(page, chart, [utc(3, 12), utc(18, 11)], utc(10, 0), utc(12, 0))
    await page.mouse.up()
    await expect(shown).toHaveText(period('10/11, 00:00', '12/11, 00:00'))
    await expect(periodButton).toContainText('Personalizzato')
    expect(await fontSize(periodButton)).toBe(await fontSize(reset))

    const middle = (box: { y: number; height: number }) => box.y + box.height / 2
    const periodBox = (await periodButton.boundingBox())!
    const resetBox = (await reset.boundingBox())!
    expect(Math.abs(middle(periodBox) - middle(resetBox))).toBeLessThanOrEqual(2)
    expect(resetBox.x + resetBox.width).toBeLessThanOrEqual(periodBox.x)
    expect(resetBox.y + resetBox.height).toBeLessThanOrEqual((await shown.boundingBox())!.y)

    await page.setViewportSize({ width: 320, height: 844 })
    await expect
      .poll(async () => (await periodButton.boundingBox())!.y)
      .toBeGreaterThan((await reset.boundingBox())!.y + 10)
    const cardBox = (await card.boundingBox())!
    for (const item of [shown, reset, periodButton]) {
      const box = (await item.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(cardBox.x)
      expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width)
    }
  })
})

test.describe('dashboard on a touch screen', () => {
  test.use({ timezoneId: 'UTC', hasTouch: true })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockDashboard(mockApi)
  })

  const touch = async (
    page: Page,
    points: { x: number; y: number }[],
    hold: () => Promise<void> = async () => {},
  ) => {
    const session = await page.context().newCDPSession(page)
    const [first, ...rest] = points

    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [first],
    })
    await hold()
    for (const point of rest) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  const path = (from: { x: number; y: number }, to: { x: number; y: number }) =>
    Array.from({ length: 11 }, (_, step) => ({
      x: from.x + ((to.x - from.x) * step) / 10,
      y: from.y + ((to.y - from.y) * step) / 10,
    }))

  test('drags a card after a long press but not after a swipe', async ({ page }) => {
    await page.goto('./dashboard')
    await expect(page.getByTestId('hourly-chart')).toBeVisible()
    const order = await cardOrder(page)
    const moved = ['devices', 'presence', ...order.slice(2)]
    const devices = (await cardItem(page, 'devices').boundingBox())!
    const presence = (await cardItem(page, 'presence').boundingBox())!
    const from = { x: devices.x + devices.width / 2, y: devices.y + 20 }
    const to = { x: presence.x + presence.width / 2, y: presence.y + presence.height / 2 }
    const placeholder = page.getByTestId('card-placeholder')

    await touch(page, path(from, to), () =>
      expect(placeholder).toHaveAttribute('data-card', 'devices'),
    )

    await expect.poll(() => cardOrder(page)).toEqual(moved)
    await expect(placeholder).toHaveCount(0)

    const first = await settledBox(page, 'devices')
    const swipeStart = { x: first.x + first.width / 2, y: first.y + 20 }

    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await touch(page, path(swipeStart, { x: swipeStart.x, y: swipeStart.y - 300 }))

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(placeholder).toHaveCount(0)
    expect(await cardOrder(page)).toEqual(moved)
  })
})
