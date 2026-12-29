import { expect, test, type Page } from '@playwright/test';

test.use({timezoneId: 'Europe/Rome'});

const histogram = {samples: 12, mean_ms: 850, p50_ms: 1000, p95_ms: 2500, approximate: true};
const run = {run_id: '77777777-7777-4777-a777-777777777777',agent_id: 'receptionist',agent_name: 'Receptionist',workflow_version: 11,
  started_at: '2026-10-20 12:00:00',ended_at: '2026-10-20 12:00:20',outcome: 'fallback',
  caller_name: 'Alice Example',caller_number: '+12025550159',called_number: '0721405500',
  error_code: 'provider_http_503',provider: 'openai',adapter: 'realtime',model: 'synthetic-model',
  monitoring_version: 2,trace_status: 'partial',incomplete: false,duration_ms: 20000,
  usage: {response_input_tokens: 12},usage_complete: false,events: [],transcripts: []};
const olderRun = {...run, run_id: '88888888-8888-4888-a888-888888888888', outcome: 'completed', error_code: null,
  caller_name: null, caller_number: null, called_number: null, duration_ms: 1500};
const summary = {coverage:{total_runs:180,instrumented_runs:180,partial_runs:2,incomplete_runs:1},
  outcomes:[{outcome:'completed',count:36},{outcome:'transferred',count:90},{outcome:'fallback',count:40},{outcome:'failed',count:14}],
  trends:[{day:'2026-10-20',outcome:'transferred',count:120},{day:'2026-10-20',outcome:'failed',count:3}],
  latencies:{run_duration:histogram,setup_duration:histogram,first_output:histogram},
  phases:[{id:'provider_sideband',status:'failed',...histogram}],tools:[{id:'pbx.transfer',status:'completed',...histogram}],
  errors:[{phase:'provider_sideband',error_code:'provider_http_503',count:2}]};

type Seen = {summary: URLSearchParams[]; runs: URLSearchParams[]; searches: Record<string, unknown>[]};
async function mock(page: Page, language: string, options: {timezoneUnavailable?: boolean; paged?: boolean; total?: boolean; pagedSearch?: boolean} = {}) {
  page.on('pageerror', error => {throw error;});
  await page.addInitScript(language => {
    localStorage.setItem('secretkey', JSON.stringify({user:'administrator',hash:'synthetic'}));
    localStorage.setItem('preferredLanguage', JSON.stringify(language));
  }, language);
  const seen: Seen = {summary: [], runs: [], searches: []};
  await page.route('**/freepbx/rest/agents/**', async route => {
    const url=new URL(route.request().url()), path=url.pathname.replace('/freepbx/rest/agents','');
    if(path==='/runs/search') {
      expect(route.request().method()).toBe('POST');
      expect(route.request().headers()['x-agents-csrf']).toBe('synthetic-csrf');
      const body = route.request().postDataJSON();
      seen.searches.push(body);
      if (options.pagedSearch && options.total) {
        const currentPage = Number(body.page);
        const pageSize = Number(body.page_size ?? 25);
        const total = 28;
        const count = Math.min(pageSize, Math.max(0, total - (currentPage - 1) * pageSize));
        await route.fulfill({json: {
          items: Array.from({length: count}, (_, i) => ({...olderRun, run_id: `s-${currentPage}-${i}`})),
          has_more: currentPage * pageSize < total,
          total,
          page_size: pageSize,
        }});
        return;
      }
      const query = String(body.query).toLowerCase();
      const matches = [run.caller_number, run.caller_name].some(value => value.toLowerCase().includes(query));
      await route.fulfill({json: options.pagedSearch
        ? {items:Array.from({length:25},(_,i)=>({...olderRun,run_id:'s-'+i})),has_more:true}
        : {items:matches ? [run] : [],has_more:false}});
      return;
    }
    if(path==='/monitoring/summary') {
      seen.summary.push(url.searchParams);
      if(options.timezoneUnavailable && url.searchParams.has('timezone')) {
        await route.fulfill({status:422,json:{error:'monitoring_timezone_unavailable'}});
        return;
      }
    }
    if(path==='/runs') seen.runs.push(url.searchParams);
    const json = path==='/access' ? {csrf:'synthetic-csrf'}
      : path==='/catalog' ? {sip_lab_enabled:false}
      : path==='/profiles' ? {items:[{agent_id:'receptionist',name:'Receptionist'},{agent_id:'sales',name:'Sales'}]}
      : path==='/monitoring/summary' ? (options.paged ? {...summary, coverage:{...summary.coverage, total_runs:28}} : summary)
      : path==='/monitoring/health' ? {stale:false,degraded:true,ari_connected:true,queue_depth:2,oldest_pending_seconds:5,dropped:1,retries:3,last_write_at:'2026-10-20 12:00:00'}
      : path==='/runs' && options.paged ? (url.searchParams.get('page')==='2'
        ? {items:Array.from({length:3},(_,i)=>({...olderRun,run_id:'p2-'+i})),has_more:false}
        : {items:Array.from({length:25},(_,i)=>({...olderRun,run_id:'p1-'+i})),has_more:true,...(options.total ? {total:60,page_size:Number(url.searchParams.get('page_size')||25)} : {})})
      : path==='/runs' ? {items:[run, olderRun],has_more:false}
      : {};
    await route.fulfill({json});
  });
  return seen;
}

for (const scenario of [{language:'en',width:1440}, {language:'it',width:390}]) {
  test(`monitoring page ${scenario.language} at ${scenario.width}px`, async ({page}) => {
    const en = scenario.language === 'en';
    await page.setViewportSize({width:scenario.width,height:1000});
    const seen = await mock(page, scenario.language);
    await page.goto('./#/activity');
    await expect(page.getByTestId('monitoring-total')).toHaveText('180');
    await expect(page.getByTestId('monitoring-completed')).toHaveText('36');
    await expect(page.getByText(en ? '20% of calls' : '20% delle chiamate')).toBeVisible();
    await expect(page.getByText(en ? '50% of calls' : '50% delle chiamate')).toBeVisible();
    await expect(page.getByText(en ? '30% of calls' : '30% delle chiamate')).toBeVisible();
    // Daily buckets follow the browser time zone, so no UTC note is needed.
    await expect.poll(() => seen.summary.map(params => params.get('timezone'))).toContain('Europe/Rome');
    await expect(page.getByText(/UTC/)).toHaveCount(0);
    const daily = page.getByTestId('daily-outcomes');
    await expect(daily).toContainText(en ? 'Daily outcomes' : 'Esiti giornalieri');
    await expect(daily).toContainText('123');
    const caller = page.getByTestId('run-caller').first();
    await expect(caller).toHaveText('Alice Example (+12025550159)');
    // The name can wrap, but keep the phone number readable on one line.
    expect(await caller.evaluate(async el => {
      await document.fonts.ready;
      const number = document.createRange();
      number.selectNodeContents(el);
      number.setStart(el.firstChild!, el.textContent!.indexOf('('));
      return number.getClientRects().length;
    })).toBe(1);
    await expect(page.getByTestId('run-called').first()).toHaveText('0721405500');
    await expect(page.getByTestId('run-caller').nth(1)).toHaveText('—');
    await expect(page.getByTestId('calls-table')).toContainText(en ? 'The provider replied with HTTP error 503' : 'Il provider ha risposto con errore HTTP 503');
    await expect(page.getByTestId('calls-table')).not.toContainText('provider_http_503');
    // Diagnostics are collapsed until asked for.
    await expect(page.getByText(en ? 'Dropped observations' : 'Misure perse')).toBeHidden();
    await expect(page.getByTestId('monitoring-health-warning')).toContainText(en ? 'Monitoring needs attention' : 'Il monitoraggio richiede attenzione');
    await page.getByRole('button',{name:en ? 'Show diagnostics' : 'Mostra diagnostica'}).click();
    await expect(page.getByText(en ? 'Dropped observations' : 'Misure perse')).toBeVisible();
    await expect(page.getByTestId('diagnostics')).toContainText(en ? 'Calls with partial traces' : 'Chiamate con tracce parziali');
    await expect(page.getByTestId('diagnostics')).toContainText(en ? 'Time to first answer' : 'Tempo alla prima risposta');
    await expect(page.getByTestId('diagnostics')).toContainText(en ? '2.5 s' : '2,5 s');
    // Search terms stay in the request body.
    const search = page.getByPlaceholder(en ? 'Caller name, number, agent or run ID' : 'Nome, numero, agente o ID');
    await search.fill('555');
    await expect.poll(() => seen.searches.map(body => body.query)).toContain('555');
    expect(seen.runs.some(params => params.has('query'))).toBe(false);
    await expect(page.getByTestId('run-caller')).toHaveCount(1);
    await search.fill('nobody');
    await expect(page.getByText(en ? 'No calls found' : 'Nessuna chiamata trovata')).toBeVisible();
    await search.fill('Alice');
    await expect.poll(() => seen.searches.map(body => body.query)).toContain('Alice');
    await expect(page.getByTestId('run-caller')).toHaveText('Alice Example (+12025550159)');
    expect(seen.runs.some(params => params.has('query'))).toBe(false);
    expect(page.url()).not.toContain('Alice');
    await page.getByRole('button',{name:en ? 'Reset filters' : 'Reimposta filtri'}).last().click();
    await expect(page.getByTestId('run-caller')).toHaveCount(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:`/tmp/voice-agent-monitoring-${scenario.language}.png`,fullPage:true});
  });
}

test('every filter reaches the API', async ({page}) => {
  const seen = await mock(page, 'en');
  await page.goto('./#/activity');
  await expect(page.getByTestId('monitoring-total')).toHaveText('180');
  await page.getByRole('button',{name:'Open filter Outcome'}).click();
  await page.getByRole('checkbox',{name:'Transferred'}).check();
  await page.getByRole('checkbox',{name:'Fallback'}).check();
  await page.keyboard.press('Escape');
  await expect.poll(()=>seen.runs.map(params => params.get('outcome'))).toContain('transferred,fallback');
  await page.getByRole('button',{name:'Open filter Agent'}).click();
  await page.getByRole('checkbox',{name:'Sales'}).check();
  await page.keyboard.press('Escape');
  await expect.poll(()=>seen.runs.map(params => params.get('agent_id'))).toContain('sales');
  await expect.poll(()=>seen.summary.map(params => params.get('agent_id'))).toContain('sales');
  await page.getByRole('button',{name:'Open filter Voice provider'}).click();
  await expect(page.getByRole('checkbox',{name:'Grok'})).toHaveCount(0);
  await page.getByRole('checkbox',{name:'OpenAI'}).check();
  await page.keyboard.press('Escape');
  await expect.poll(()=>seen.runs.map(params => params.get('provider'))).toContain('openai');
  await expect.poll(()=>seen.summary.map(params => params.get('provider'))).toContain('openai');
  await page.getByRole('button',{name:'Open filter Period'}).click();
  await page.getByRole('radio',{name:'Last 7 days'}).check();
  await page.keyboard.press('Escape');
  await expect.poll(()=>seen.summary.filter(params => params.get('from')).length).toBeGreaterThan(0);
  const from = new Date(seen.summary.filter(params => params.get('from')).at(-1)!.get('from')!);
  expect(Math.round((Date.now() - from.getTime()) / 86400000)).toBe(7);
  expect(seen.runs.some(params => params.get('from'))).toBe(true);
  await page.getByRole('button',{name:'Reset filters'}).first().click();
  await expect(page.getByRole('button',{name:'Reset filters'}).first()).toBeDisabled();
});

test('daily outcomes fall back to UTC when the server cannot use the time zone', async ({page}) => {
  const seen = await mock(page, 'en', {timezoneUnavailable: true});
  await page.goto('./#/activity');
  await expect(page.getByTestId('monitoring-total')).toHaveText('180');
  await expect(page.getByText('Days are grouped in UTC, because the server cannot use the time zone of your browser.')).toBeVisible();
  expect(seen.summary.some(params => !params.has('timezone'))).toBe(true);
  await expect(page.getByTestId('monitoring-request-error')).toHaveCount(0);
});

test('recovered delivery history stays in diagnostics', async ({page}) => {
  await mock(page, 'en');
  await page.route('**/monitoring/health', route=>route.fulfill({json:{
    stale:false, degraded:false, ari_connected:true, spool_writable:true, historical_delivery_warning:true,
  }}));
  await page.goto('./#/activity');
  await expect(page.getByTestId('monitoring-total')).toHaveText('180');
  await expect(page.getByTestId('monitoring-health-warning')).toHaveCount(0);
  await page.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await expect(page.getByTestId('diagnostics')).toContainText('Previous monitoring warning');
  await expect(page.getByTestId('diagnostics')).toContainText('The effect on call history is unknown.');
});

test('unavailable metrics show errors rather than fabricated zero counts', async ({page}) => {
  await page.addInitScript(()=> {
    localStorage.setItem('secretkey',JSON.stringify({user:'administrator',hash:'synthetic'}));
    localStorage.setItem('preferredLanguage', JSON.stringify('en'));
  });
  await page.route('**/freepbx/rest/agents/**', async route=> {
    const path=new URL(route.request().url()).pathname;
    if(path.endsWith('/summary')) await route.fulfill({status:503,json:{error:'request_failed'}});
    else await route.fulfill({json:path.endsWith('/access')?{csrf:'synthetic'}:path.endsWith('/health')?{stale:true,observed_at:null}:{items:[],has_more:false}});
  });
  await page.goto('./#/activity');
  await expect(page.getByTestId('monitoring-request-error')).toBeVisible();
  await expect(page.getByTestId('monitoring-health-warning')).toContainText('has not reported its status');
  await expect(page.getByTestId('monitoring-total')).toHaveCount(0);
  await page.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await expect(page.getByText('The status of the agent service is not available.',{exact:false})).toBeVisible();
});

for (const language of ['en', 'it']) {
  test(`calls pagination uses the Nebula paginator with the summary total (${language})`, async ({page}) => {
    const en = language === 'en';
    const seen = await mock(page, language, {paged: true});
    await page.goto('./#/activity');
    const pagination = page.getByTestId('calls-pagination');
    // The summary counts 28 calls for the same filters.
    await expect(pagination).toContainText(en ? '1 - 25 of 28' : '1 - 25 di 28');
    await pagination.getByRole('button', {name: '2', exact: true}).click();
    await expect(pagination).toContainText(en ? '26 - 28 of 28' : '26 - 28 di 28');
    await expect.poll(() => seen.runs.at(-1)!.get('page')).toBe('2');
    expect(seen.runs.at(-1)!.has('page_size')).toBe(false);
  });
}

test('calls pagination offers page sizes when the API returns a total', async ({page}) => {
  const seen = await mock(page, 'en', {paged: true, total: true});
  await page.goto('./#/activity');
  const pagination = page.getByTestId('calls-pagination');
  await expect(pagination).toContainText('1 - 25 of 60');
  await pagination.getByLabel('Show').getByRole('button').click();
  await page.getByRole('option', {name: '50', exact: true}).click();
  await expect.poll(() => seen.runs.at(-1)?.get('page_size')).toBe('50');
});

test('a search without a total keeps Previous and Next', async ({page}) => {
  await mock(page, 'en', {paged: true, pagedSearch: true});
  await page.goto('./#/activity');
  await page.getByPlaceholder('Caller name, number, agent or run ID').fill('Receptionist');
  const pagination = page.getByTestId('calls-pagination');
  await expect(pagination).toContainText('Calls 1–25');
  await expect(pagination.getByRole('button', {name: 'Next', exact: true})).toBeEnabled();
});

test('search pagination uses the filtered total and keeps page size in the request body', async ({page}) => {
  const seen = await mock(page, 'en', {pagedSearch: true, total: true});
  await page.goto('./#/activity');
  const search = '333';
  await page.getByPlaceholder('Caller name, number, agent or run ID').fill(search);
  const pagination = page.getByTestId('calls-pagination');
  await expect(pagination).toContainText('1 - 25 of 28');
  await pagination.getByRole('button', {name: '2', exact: true}).click();
  await expect(pagination).toContainText('26 - 28 of 28');
  expect(seen.searches.at(-1)).toMatchObject({query: search, page: 2});
  await pagination.getByLabel('Show').getByRole('button').click();
  await page.getByRole('option', {name: '10', exact: true}).click();
  await expect(pagination).toContainText('1 - 10 of 28');
  expect(seen.searches.at(-1)).toMatchObject({query: search, page: 1, page_size: '10'});
  expect(seen.runs.every(params => !params.has('query'))).toBe(true);
});

test('counter values sit on the right of their title', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 1000});
  await mock(page, 'it');
  await page.goto('./#/activity');
  const values = ['total', 'completed', 'transferred', 'failures'].map(id => page.getByTestId('monitoring-' + id));
  await expect(values[3]).toBeVisible();
  // As in My Nethesis, each value sits on the right of its title.
  for (const value of values) {
    const box = (await value.boundingBox())!;
    const card = (await value.locator('xpath=ancestor::div[contains(@class,"rounded")][1]').boundingBox())!;
    expect(card.x + card.width - (box.x + box.width)).toBeLessThan(40);
  }
  await page.screenshot({path: '/tmp/voice-agent-monitoring-cards-it.png'});
});

for (const back of ['Back button', 'browser history']) {
  test(`returning from call details keeps the list as it was (${back})`, async ({page}) => {
    await page.setViewportSize({width: 1440, height: 700});
    const seen = await mock(page, 'en');
    await page.route('**/freepbx/rest/agents/runs/search', async route => {
      const body = route.request().postDataJSON();
      seen.searches.push(body);
      await route.fulfill({json: {total: 60, page_size: 25, has_more: true,
        items: Array.from({length: 25}, (_, i) => ({...run, run_id: `s-${body.page}-${i}`}))}});
    });
    await page.route(/\/runs\/s-[^/]+$/, route => route.fulfill({json: {...run, run_id: 's-2-15'}}));
    await page.route(/\/runs\/s-[^/]+\/trace/, route => route.fulfill({json: {items: [], next_cursor: null}}));
    await page.goto('./#/activity');
    await page.getByRole('button', {name: 'Open filter Agent'}).click();
    await page.getByRole('checkbox', {name: 'Receptionist'}).check();
    await page.keyboard.press('Escape');
    const search = page.getByPlaceholder('Caller name, number, agent or run ID');
    await search.fill('555');
    const pagination = page.getByTestId('calls-pagination');
    await expect(pagination).toContainText('1 - 25 of 60');
    await pagination.getByRole('button', {name: '2', exact: true}).click();
    await expect(pagination).toContainText('26 - 50 of 60');

    const row = page.locator('[data-run-id="s-2-15"]');
    const other = page.locator('[data-run-id="s-2-14"]');
    const color = (target: typeof row) => target.evaluate(el => getComputedStyle(el).backgroundColor);
    const plain = await color(other);
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    await expect.poll(() => color(row)).not.toBe(plain);
    await page.waitForTimeout(300);
    const hover = await color(row);
    const top = (await row.boundingBox())!.y;
    await row.getByRole('button', {name: 'Details'}).click();
    await expect(page.getByRole('heading', {name: 'Call details'})).toBeVisible();
    await expect(page.getByTestId('run-summary')).toBeVisible();
    if (back === 'Back button') await page.getByRole('button', {name: 'Back', exact: true}).click();
    else await page.goBack();

    await expect(search).toHaveValue('555');
    await expect(pagination).toContainText('26 - 50 of 60');
    await expect.poll(async () => Math.abs((await row.boundingBox())!.y - top)).toBeLessThan(2);
    expect(seen.searches.at(-1)).toMatchObject({query: '555', page: 2, agent_id: 'receptionist'});
    expect(seen.summary.at(-1)!.get('agent_id')).toBe('receptionist');
    expect(page.url()).not.toContain('555');
    // The opened call has the hover color until the mouse moves over the calls.
    await page.waitForTimeout(500);
    expect(await color(row)).toBe(hover);
    // A mouse left still over another row does not highlight that one too.
    const colors = await page.locator('[data-run-id]').evaluateAll(rows => rows.map(el => getComputedStyle(el).backgroundColor));
    expect(colors.filter(value => value === hover)).toHaveLength(1);
    await other.hover();
    await expect.poll(() => color(row)).toBe(plain);
    await expect.poll(() => color(other)).toBe(hover);

    // Any other way into Monitoring starts from the full list.
    await page.route('**/freepbx/rest/agents/trunks', route => route.fulfill({json: {items: []}}));
    await page.locator('#main-sidebar a[href="#/trunks"]').click();
    await expect(search).toHaveCount(0);
    await page.locator('#main-sidebar a[href="#/activity"]').click();
    await expect(search).toHaveValue('');
  });
}

// 25 calls found by a search, after `added` newer ones.
const found = (added: number) => Array.from({length: 25}, (_, i) => ({...run, run_id: i < added ? `new-${i}` : `s-${i - added}`}));
async function openFoundCall(page: Page, id: string) {
  await page.route(/\/runs\/s-[^/]+$/, route => route.fulfill({json: {...run, run_id: id}}));
  await page.route(/\/runs\/s-[^/]+\/trace/, route => route.fulfill({json: {items: [], next_cursor: null}}));
  await page.goto('./#/activity');
  await page.getByPlaceholder('Caller name, number, agent or run ID').fill('555');
  const row = page.locator(`[data-run-id="${id}"]`);
  await row.scrollIntoViewIfNeeded();
  const top = (await row.boundingBox())!.y;
  await row.getByRole('button', {name: 'Details'}).click();
  await expect(page.getByTestId('run-summary')).toBeVisible();
  return {row, top};
}

test('another account does not get the search of the previous one', async ({page}) => {
  const seen = await mock(page, 'en');
  const users: string[] = [];
  await page.route('**/freepbx/rest/agents/runs/search', async route => {
    users.push(route.request().headers()['user']);
    seen.searches.push(route.request().postDataJSON());
    await route.fulfill({json: {total: 25, page_size: 25, has_more: false, items: found(0)}});
  });
  await openFoundCall(page, 's-10');
  await page.evaluate(() => {
    localStorage.setItem('secretkey', JSON.stringify({user: 'second', hash: 'synthetic'}));
    window.dispatchEvent(new StorageEvent('storage', {key: 'secretkey'}));
  });
  await expect(page.getByTestId('run-summary')).toBeVisible();
  const lists = seen.runs.length;
  await page.getByRole('button', {name: 'Back', exact: true}).click();
  await expect(page.getByPlaceholder('Caller name, number, agent or run ID')).toHaveValue('');
  await expect.poll(() => seen.runs.length).toBeGreaterThan(lists);
  await expect(page.getByTestId('run-caller').first()).toBeVisible();
  expect(new Set(users)).toEqual(new Set(['administrator']));
});

test('a session that resumes for the same account keeps the list', async ({page}) => {
  await mock(page, 'en');
  await page.route('**/freepbx/rest/agents/runs/search', route => route.fulfill({json: {total: 25, page_size: 25, has_more: false, items: found(0)}}));
  await openFoundCall(page, 's-10');
  await page.evaluate(() => {
    localStorage.setItem('secretkey', JSON.stringify({user: 'administrator', hash: 'renewed'}));
    window.dispatchEvent(new StorageEvent('storage', {key: 'secretkey'}));
  });
  await expect(page.getByTestId('run-summary')).toBeVisible();
  await page.getByRole('button', {name: 'Back', exact: true}).click();
  await expect(page.getByPlaceholder('Caller name, number, agent or run ID')).toHaveValue('555');
});

for (const scrolls of [false, true]) {
  test(`newer calls from a delayed refresh ${scrolls ? 'do not undo a scroll of the user' : 'keep the opened call in place'}`, async ({page}) => {
    await page.setViewportSize({width: 1440, height: 700});
    await page.clock.install();
    await mock(page, 'en');
    let added = 0;
    let release = () => {};
    let held = Promise.resolve();
    await page.route('**/freepbx/rest/agents/runs/search', async route => {
      const items = found(added);
      await held;
      await route.fulfill({json: {total: 40, page_size: 25, has_more: true, items}});
    });
    const {row, top} = await openFoundCall(page, 's-1');
    // The cached calls are stale after 10 seconds: Back shows them and asks again.
    await page.clock.fastForward(11000);
    added = 5;
    held = new Promise(resolve => {release = resolve;});
    const asked = page.waitForRequest('**/runs/search');
    await page.getByRole('button', {name: 'Back', exact: true}).click();
    await asked;
    const offset = async () => Math.abs((await row.boundingBox())!.y - top);
    await expect.poll(offset).toBeLessThan(2);
    if (scrolls) {
      await page.mouse.wheel(0, 300);
      await expect.poll(offset).toBeGreaterThan(200);
    }
    await page.waitForTimeout(300);
    const position = await page.evaluate(() => window.scrollY);
    release();
    await expect(page.locator('[data-run-id="new-0"]')).toHaveCount(1);
    await page.waitForTimeout(300);
    if (scrolls) expect(await offset()).toBeGreaterThan(200);
    else expect(await offset()).toBeLessThan(2);
    if (!scrolls) expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(position + 200);
  });
}

test('leaving a call while the session is expired drops the saved list', async ({page}) => {
  await mock(page, 'en');
  await page.route('**/freepbx/rest/agents/runs/search', route => route.fulfill({json: {total: 25, page_size: 25, has_more: false, items: found(0)}}));
  await page.route('**/freepbx/rest/agents/trunks', route => route.fulfill({json: {items: []}}));
  await openFoundCall(page, 's-10');
  const session = (key: string | null) => page.evaluate(key => {
    if (key) localStorage.setItem('secretkey', key);
    else localStorage.removeItem('secretkey');
    window.dispatchEvent(new StorageEvent('storage', {key: 'secretkey'}));
  }, key);
  await session(null);
  await expect(page.getByText('Administrator login required')).toBeVisible();
  await page.locator('#main-sidebar a[href="#/trunks"]').click();
  await expect(page).toHaveURL(/#\/trunks$/);
  await session(JSON.stringify({user: 'administrator', hash: 'renewed'}));
  await expect(page.getByText('Administrator login required')).toHaveCount(0);
  await page.locator('#main-sidebar a[href="#/activity"]').click();
  await expect(page.getByPlaceholder('Caller name, number, agent or run ID')).toHaveValue('');
});

test('a relative period restarts from now after a long time in the details', async ({page}) => {
  await page.clock.install();
  const seen = await mock(page, 'en');
  await page.route('**/freepbx/rest/agents/runs/search', route => route.fulfill({json: {total: 25, page_size: 25, has_more: false, items: found(0)}}));
  await page.goto('./#/activity');
  await page.getByRole('button', {name: 'Open filter Period'}).click();
  await page.getByRole('radio', {name: 'Last 24 hours'}).check();
  await page.keyboard.press('Escape');
  await page.route(/\/runs\/7[^/]+$/, route => route.fulfill({json: run}));
  await page.route(/\/runs\/7[^/]+\/trace/, route => route.fulfill({json: {items: [], next_cursor: null}}));
  const from = () => Date.parse(seen.summary.at(-1)!.get('from') || '');
  await expect.poll(from).toBeGreaterThan(0);
  const before = from();
  await page.getByRole('button', {name: 'Details'}).first().click();
  await expect(page.getByTestId('run-summary')).toBeVisible();
  await page.clock.fastForward(16 * 3600000);
  await page.getByRole('button', {name: 'Back', exact: true}).click();
  await expect.poll(() => (from() - before) / 3600000).toBe(16);
});

test('a page that no longer exists goes back to the first one', async ({page}) => {
  const seen = await mock(page, 'en');
  let total = 30;
  await page.route('**/freepbx/rest/agents/runs/search', async route => {
    const body = route.request().postDataJSON();
    seen.searches.push(body);
    const start = (body.page - 1) * 25;
    const items = Array.from({length: Math.max(0, Math.min(25, total - start))}, (_, i) => ({...run, run_id: `s-${start + i}`}));
    await route.fulfill({json: {total, page_size: 25, has_more: false, items}});
  });
  await page.route(/\/runs\/s-[^/]+$/, route => route.fulfill({json: {...run, run_id: 's-27'}}));
  await page.route(/\/runs\/s-[^/]+\/trace/, route => route.fulfill({json: {items: [], next_cursor: null}}));
  await page.clock.install();
  await page.goto('./#/activity');
  const search = page.getByPlaceholder('Caller name, number, agent or run ID');
  await search.fill('555');
  const pagination = page.getByTestId('calls-pagination');
  await expect(pagination).toContainText('1 - 25 of 30');
  await pagination.getByRole('button', {name: '2', exact: true}).click();
  await page.locator('[data-run-id="s-27"]').getByRole('button', {name: 'Details'}).click();
  await expect(page.getByTestId('run-summary')).toBeVisible();
  total = 20;
  await page.clock.fastForward(11000);
  await page.getByRole('button', {name: 'Back', exact: true}).click();
  await expect(pagination).toContainText('1 - 20 of 20');
  await expect(page.getByTestId('run-caller')).toHaveCount(20);
  await expect(search).toHaveValue('555');
});

test('opening a call before the typed search starts goes back to its first page', async ({page}) => {
  const seen = await mock(page, 'en', {paged: true, total: true, pagedSearch: true});
  await page.route(/\/runs\/p2-[^/]+$/, route => route.fulfill({json: {...run, run_id: 'p2-0'}}));
  await page.route(/\/runs\/p2-[^/]+\/trace/, route => route.fulfill({json: {items: [], next_cursor: null}}));
  await page.goto('./#/activity');
  const pagination = page.getByTestId('calls-pagination');
  await pagination.getByRole('button', {name: '2', exact: true}).click();
  await expect(page.locator('[data-run-id="p2-0"]')).toBeVisible();
  // Type and open the call in the same task, before the search starts.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="run-search"]')!;
    input.value = '555';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    document.querySelector<HTMLButtonElement>('[data-run-id="p2-0"] button')!.click();
  });
  await expect(page.getByTestId('run-summary')).toBeVisible();
  await page.getByRole('button', {name: 'Back', exact: true}).click();
  await expect(page.getByPlaceholder('Caller name, number, agent or run ID')).toHaveValue('555');
  await expect.poll(() => seen.searches.at(-1)).toMatchObject({query: '555', page: 1});
  expect(seen.searches.every(body => body.page === 1)).toBe(true);
});
