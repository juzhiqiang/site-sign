import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteConfig, AppSettings } from '../../src/shared/types'
import { SiteExecutor, type SiteExecutionContext } from '../../src/main/engine/site-executor'
import type { RunnerWindowManager } from '../../src/main/engine/runner-window'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  pageFetch: vi.fn(),
  inspect: vi.fn(),
  inspectWithCf: vi.fn(),
  click: vi.fn(),
  loginTrigger: vi.fn(),
  actionMounted: vi.fn(),
  passwordLogin: vi.fn()
}))
vi.mock('electron', () => ({ clipboard: { writeText: vi.fn() } }))
vi.mock('../../src/main/session/browser-session', () => ({
  getConfiguredBrowserSession: () => ({ fetch: mocks.fetch }),
  getPartitionForSite: () => 'persist:test',
  getKnownPartitions: () => []
}))
vi.mock('../../src/main/engine/runner-window', () => ({ RunnerWindowManager: vi.fn() }))
vi.mock('../../src/main/engine/cloudflare', () => ({
  waitForPageReadyAndClearCF: async () => ({ encounteredCf: false })
}))
vi.mock('../../src/main/engine/dom-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/engine/dom-helpers')>()),
  executePageContextFetch: mocks.pageFetch,
  inspectPage: mocks.inspect,
  inspectPageWithCf: mocks.inspectWithCf,
  clickBySelectorOrText: mocks.click,
  hasVisibleLoginTrigger: mocks.loginTrigger,
  startTransientTextObserver: async () => {},
  isActionTargetMounted: mocks.actionMounted
}))
vi.mock('../../src/main/engine/site-login', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/engine/site-login')>()),
  performPasswordLogin: mocks.passwordLogin
}))

function setup(overrides: Partial<SiteConfig> = {}, signal = new AbortController().signal) {
  const site: SiteConfig = {
    id: 'test',
    name: 'test',
    siteUrl: 'https://example.test',
    authType: 'manual',
    enabled: true,
    loginRule: {},
    createdAt: '',
    updatedAt: '',
    rules: { directHttpEnabled: true },
    checkinRule: {
      mode: 'fetch',
      fetchUrl: '/checkin',
      successKeywords: ['签到成功'],
      alreadySignedKeywords: ['今日已签到'],
      failureKeywords: ['失败']
    },
    ...overrides
  }
  const win = { isDestroyed: () => false, webContents: { getURL: () => site.siteUrl } }
  const runner = {
    acquireWindow: vi.fn(() => ({ win })),
    releaseWindow: vi.fn(),
    navigate: vi.fn(async () => {}),
    getActivePopupFor: vi.fn()
  }
  const ctx: SiteExecutionContext = {
    site,
    signal,
    settings: {} as AppSettings,
    onStatus: vi.fn(),
    onLog: vi.fn(),
    onCfManualRequired: vi.fn(),
    onProviderSessionInvalidated: vi.fn()
  }
  return { ctx, runner, executor: new SiteExecutor(runner as unknown as RunnerWindowManager) }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.inspect.mockResolvedValue({
    url: 'https://example.test',
    hasPasswordInput: false,
    hasLoggedInSelector: true,
    bodyText: ''
  })
  mocks.pageFetch.mockResolvedValue({ ok: true, status: 200, bodyText: '{}' })
  mocks.click.mockResolvedValue({ clicked: true })
  mocks.loginTrigger.mockResolvedValue({ found: false })
  mocks.actionMounted.mockResolvedValue(true)
  mocks.inspectWithCf.mockResolvedValue({
    page: { url: 'https://example.test', bodyText: '', observedTexts: [] },
    cf: { kind: 'none' }
  })
})
afterEach(() => vi.useRealTimers())

describe('site response confidence and no duplicate submission', () => {
  it('uses only the configured same-origin status GET after an uncertain submission', async () => {
    mocks.fetch.mockResolvedValue(new Response('{"data":{"today":true}}'))
    const { ctx, executor, runner } = setup({
      checkinRule: {
        mode: 'click',
        successKeywords: [],
        alreadySignedKeywords: [],
        statusQuery: { url: '/status', jsonPath: 'data.today', equals: true }
      }
    })
    ctx.recoveryOnly = true
    expect(await executor.executeAutoSite(ctx)).toMatchObject({
      status: 'already_signed',
      verification: 'action_verified'
    })
    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://example.test/status',
      expect.objectContaining({ method: 'GET', redirect: 'error' })
    )
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('never retries a click that throws after dispatch', async () => {
    mocks.click.mockRejectedValueOnce(new Error('net::ERR_CONNECTION_RESET'))
    const { ctx, executor } = setup({
      checkinRule: { mode: 'steps', successKeywords: [], alreadySignedKeywords: [] },
      steps: [{ type: 'click', text: '签到' }]
    })
    expect(await executor.executeAutoSite(ctx)).toMatchObject({
      status: 'interrupted',
      submitted: true
    })
    expect(mocks.click).toHaveBeenCalledTimes(1)
  })
  it.each([
    {
      name: 'logs in before replay when the page only shows a login entry',
      targetMounted: false,
      loggedInSelector: undefined,
      explicitLogin: false,
      expectedLogins: 1
    },
    {
      name: 'uses the current session when the recorded target is visible',
      targetMounted: true,
      loggedInSelector: undefined,
      explicitLogin: false,
      expectedLogins: 0
    },
    {
      name: 'honors the configured signed-in marker',
      targetMounted: false,
      loggedInSelector: '#user-menu',
      explicitLogin: false,
      expectedLogins: 0
    },
    {
      name: 'leaves login to the explicit Recipe step',
      targetMounted: false,
      loggedInSelector: undefined,
      explicitLogin: true,
      expectedLogins: 1
    }
  ])('$name', async ({ targetMounted, loggedInSelector, explicitLogin, expectedLogins }) => {
    let loggedIn = targetMounted || Boolean(loggedInSelector)
    mocks.loginTrigger.mockResolvedValue({ found: true, label: '登录' })
    mocks.actionMounted.mockResolvedValue(targetMounted)
    mocks.passwordLogin.mockImplementation(async () => {
      loggedIn = true
      return 'ok'
    })
    mocks.click.mockImplementation(async () => ({ clicked: loggedIn }))
    mocks.inspect.mockImplementation(async () => ({
      url: 'https://example.test',
      hasPasswordInput: false,
      hasLoggedInSelector: Boolean(loggedInSelector),
      bodyText: loggedIn && mocks.click.mock.calls.length ? '签到成功' : ''
    }))
    const { ctx, executor } = setup({
      authType: 'password',
      loginRule: { loggedInSelector },
      checkinRule: { mode: 'steps', successKeywords: ['签到成功'], alreadySignedKeywords: [] },
      steps: [
        ...(explicitLogin ? [{ type: 'login' as const }] : []),
        { type: 'click', selector: '#checkin' }
      ]
    })

    expect(await executor.executeAutoSite(ctx)).toMatchObject({ status: 'success' })
    expect(mocks.passwordLogin).toHaveBeenCalledTimes(expectedLogins)
    expect(mocks.click).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      '#checkin',
      undefined,
      expect.objectContaining({ strict: true })
    )
    if (explicitLogin || loggedInSelector) expect(mocks.loginTrigger).not.toHaveBeenCalled()
  })

  it('only queries read-only balance when reconciling a restarted submission', async () => {
    const { ctx, executor, runner } = setup({
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: '/balance',
        jsonPath: 'balance',
        requirePositiveDelta: true
      }
    })
    Object.assign(ctx, { recoveryOnly: true, recoveryBalanceBefore: 2 })
    mocks.fetch.mockResolvedValueOnce(new Response('{"balance":3}'))
    expect(await executor.executeAutoSite(ctx)).toMatchObject({
      status: 'interrupted',
      balance: { before: 2, after: 3 },
      verification: 'passive_unverified'
    })
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch.mock.calls[0][0]).toBe('https://example.test/balance')
    expect(mocks.fetch.mock.calls[0][1].method).toBe('GET')
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('does not submit or open a browser when a restarted result cannot be verified', async () => {
    const { ctx, executor, runner } = setup()
    Object.assign(ctx, { recoveryOnly: true })
    expect((await executor.executeAutoSite(ctx)).status).toBe('interrupted')
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('prioritizes explicit business failure even in a challenge-status response', async () => {
    mocks.fetch.mockResolvedValue(
      new Response('{"success":false,"message":"失败 签到成功"}', { status: 403 })
    )
    const { ctx, executor, runner } = setup()
    expect((await executor.executeAutoSite(ctx)).status).toBe('failed')
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it.each([undefined, 2])(
    'keeps an unknown POST unverified without a positive delta (%s)',
    async (before) => {
      mocks.fetch
        .mockResolvedValueOnce(new Response(JSON.stringify({ balance: before })))
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(new Response('{"balance":2}'))
      const { ctx, executor, runner } = setup({
        verify: {
          enabled: true,
          mode: 'fetch_json',
          url: '/balance',
          jsonPath: 'balance',
          requirePositiveDelta: true
        }
      })
      expect(await executor.executeAutoSite(ctx)).toMatchObject({
        status: 'unverified',
        verification: 'passive_unverified'
      })
      expect(mocks.fetch.mock.calls.map((call) => call[1].method)).toEqual(['GET', 'POST', 'GET'])
      expect(runner.acquireWindow).not.toHaveBeenCalled()
    }
  )
  it('does not use a POST balance endpoint to reconcile an unknown submission', async () => {
    mocks.fetch
      .mockResolvedValueOnce(new Response('{"balance":2}'))
      .mockRejectedValueOnce(new Error('lost'))
    const { ctx, executor } = setup({
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: '/balance',
        method: 'POST',
        jsonPath: 'balance'
      }
    })
    expect((await executor.executeAutoSite(ctx)).status).toBe('unverified')
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
  })
  it('keeps business-confirmed sign-in when the balance lookup is rejected', async () => {
    mocks.fetch
      .mockResolvedValueOnce(new Response('{"balance":2}'))
      .mockResolvedValueOnce(new Response('{"success":true}'))
      .mockResolvedValueOnce(new Response('{"success":false,"balance":3}'))
    const { ctx, executor } = setup({
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: '/balance',
        jsonPath: 'balance',
        requirePositiveDelta: true
      }
    })
    expect(await executor.executeAutoSite(ctx)).toMatchObject({
      status: 'success',
      balance: { before: 2 },
      verification: 'action_verified'
    })
  })
  it.each([undefined, 2])(
    'keeps confirmed success when the post-check balance is unavailable (%s)',
    async (before) => {
      mocks.fetch
        .mockResolvedValueOnce(new Response(JSON.stringify({ balance: before })))
        .mockResolvedValueOnce(new Response('{"success":true}'))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ balance: before === undefined ? 3 : undefined }))
        )
      const { ctx, executor } = setup({
        verify: {
          enabled: true,
          mode: 'fetch_json',
          url: '/balance',
          jsonPath: 'balance',
          requirePositiveDelta: true
        }
      })
      expect(await executor.executeAutoSite(ctx)).toMatchObject({
        status: 'success',
        verification: 'action_verified'
      })
    }
  )
  it('bounds response-body consumption for a sent direct POST', async () => {
    vi.useFakeTimers()
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: () => new Promise(() => {})
    })
    const { ctx, executor, runner } = setup()
    const pending = executor.executeAutoSite(ctx)
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await pending).status).toBe('unverified')
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('applies JSON assertions to direct and browser responses consistently', async () => {
    vi.useFakeTimers()
    const checkinRule: SiteConfig['checkinRule'] = {
      mode: 'fetch',
      fetchUrl: '/checkin',
      successKeywords: [],
      alreadySignedKeywords: [],
      responseAssertion: { jsonPath: 'data.done', equals: true }
    }
    mocks.fetch.mockResolvedValue(new Response('{"data":{"done":true}}'))
    const direct = setup({ checkinRule })
    expect((await direct.executor.executeAutoSite(direct.ctx)).status).toBe('success')
    mocks.pageFetch.mockResolvedValue({ ok: true, status: 200, bodyText: '{"data":{"done":true}}' })
    const browser = setup({ rules: {}, checkinRule })
    const pending = browser.executor.executeAutoSite(browser.ctx)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await pending).status).toBe('success')
  })
  it('keeps an empty Recipe unverified even if an unrelated balance increases', async () => {
    vi.useFakeTimers()
    mocks.pageFetch
      .mockResolvedValueOnce({ ok: true, status: 200, bodyText: '{"balance":2}' })
      .mockResolvedValueOnce({ ok: true, status: 200, bodyText: '{"balance":3}' })
    const { ctx, executor } = setup({
      rules: {},
      steps: [],
      checkinRule: { mode: 'steps', successKeywords: [], alreadySignedKeywords: [] },
      verify: { enabled: true, mode: 'fetch_json', url: '/balance', jsonPath: 'balance' }
    })
    const pending = executor.executeAutoSite(ctx)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await pending).status).toBe('unverified')
    expect(mocks.pageFetch).toHaveBeenCalledTimes(1)
  })
  it('prioritizes JSON success:false in a newly observed click result', async () => {
    vi.useFakeTimers()
    mocks.inspectWithCf.mockResolvedValue({
      page: {
        url: 'https://example.test',
        bodyText: '{"success":false,"message":"签到成功"}',
        observedTexts: ['{"success":false,"message":"签到成功"}']
      },
      cf: { kind: 'none' }
    })
    const { ctx, executor } = setup({
      rules: {},
      checkinRule: { mode: 'click', successKeywords: ['签到成功'], alreadySignedKeywords: [] }
    })
    const pending = executor.executeAutoSite(ctx)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await pending).status).toBe('failed')
    expect(mocks.click).toHaveBeenCalledTimes(1)
  })
  it.each([undefined, '签到成功'])(
    'does not confirm a click without fresh evidence (%s)',
    async (keyword) => {
      vi.useFakeTimers()
      mocks.inspect.mockResolvedValue({
        url: 'https://example.test',
        bodyText: '签到成功',
        hasPasswordInput: false
      })
      mocks.inspectWithCf.mockResolvedValue({
        page: { url: 'https://example.test', bodyText: '签到成功', observedTexts: [] },
        cf: { kind: 'none' }
      })
      const { ctx, executor } = setup({
        rules: {},
        checkinRule: {
          mode: 'click',
          successKeywords: keyword ? [keyword] : [],
          alreadySignedKeywords: []
        }
      })
      const pending = executor.executeAutoSite(ctx)
      await vi.advanceTimersByTimeAsync(12_000)
      expect(await pending).toMatchObject({
        status: 'unverified',
        verification: 'passive_unverified'
      })
      expect(mocks.click).toHaveBeenCalledTimes(1)
    }
  )
  it('preserves safe browser fallback for a read-only GET challenge', async () => {
    vi.useFakeTimers()
    mocks.fetch.mockResolvedValue(new Response('challenge', { status: 403 }))
    mocks.pageFetch.mockResolvedValue({ ok: true, status: 200, bodyText: '{"success":true}' })
    const { ctx, executor, runner } = setup({
      checkinRule: {
        mode: 'fetch',
        fetchUrl: '/checkin',
        fetchMethod: 'GET',
        successKeywords: [],
        alreadySignedKeywords: []
      }
    })
    const pending = executor.executeAutoSite(ctx)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await pending).status).toBe('success')
    expect(runner.acquireWindow).toHaveBeenCalledTimes(1)
  })
  it.each(['{}', '{"message":"pending"}'])(
    'keeps unknown HTTP 200 POST results out of the browser (%s)',
    async (body) => {
      mocks.fetch.mockResolvedValue(new Response(body))
      const { ctx, executor, runner } = setup()
      expect(await executor.executeAutoSite(ctx)).toMatchObject({
        status: 'unverified',
        verification: 'passive_unverified'
      })
      expect(mocks.fetch).toHaveBeenCalledTimes(1)
      expect(runner.acquireWindow).not.toHaveBeenCalled()
    }
  )
  it.each([
    new Error('connection lost'),
    new Response('challenge', { status: 403 }),
    new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } })
  ])('never blindly repeats a sent POST after an unknown response', async (response) => {
    if (response instanceof Error) mocks.fetch.mockRejectedValue(response)
    else mocks.fetch.mockResolvedValue(response)
    const { ctx, executor, runner } = setup()
    expect((await executor.executeAutoSite(ctx)).status).toBe('unverified')
    expect(runner.acquireWindow).not.toHaveBeenCalled()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })
  it('prioritizes JSON failure and failed keywords over positive evidence', async () => {
    mocks.fetch.mockResolvedValue(
      new Response('{"success":false,"message":"失败 签到成功 今日已签到"}')
    )
    const { ctx, executor } = setup()
    expect((await executor.executeAutoSite(ctx)).status).toBe('failed')
  })
  it('records the current balance after an unknown POST without turning it into sign-in proof', async () => {
    mocks.fetch
      .mockResolvedValueOnce(new Response('{"balance":2}'))
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(new Response('{"balance":3}'))
    const { ctx, executor, runner } = setup({
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: '/balance',
        jsonPath: 'balance',
        requirePositiveDelta: true
      }
    })
    expect(await executor.executeAutoSite(ctx)).toMatchObject({
      status: 'unverified',
      balance: { after: 3 },
      verification: 'passive_unverified'
    })
    expect(mocks.fetch.mock.calls.map((call) => call[1].method)).toEqual(['GET', 'POST', 'GET'])
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('keeps a successful check-in when the current balance is unchanged or lower', async () => {
    for (const after of [317.14, 316.5]) {
      mocks.fetch
        .mockResolvedValueOnce(new Response('{"balance":317.14}'))
        .mockResolvedValueOnce(new Response('{"success":true}'))
        .mockResolvedValueOnce(new Response(JSON.stringify({ balance: after })))
      const { ctx, executor } = setup({
        verify: {
          enabled: true,
          mode: 'fetch_json',
          url: '/balance',
          jsonPath: 'balance',
          requirePositiveDelta: true
        }
      })
      expect(await executor.executeAutoSite(ctx)).toMatchObject({
        status: 'success',
        balance: { after },
        verification: 'action_verified'
      })
      mocks.fetch.mockReset()
    }
  })
  it('does not submit after cancellation during the baseline request', async () => {
    const controller = new AbortController()
    mocks.fetch.mockImplementationOnce(async () => {
      controller.abort()
      return new Response('{"balance":2}')
    })
    const { ctx, executor, runner } = setup(
      {
        verify: {
          enabled: true,
          mode: 'fetch_json',
          url: '/balance',
          jsonPath: 'balance'
        }
      },
      controller.signal
    )
    expect((await executor.executeAutoSite(ctx)).status).toBe('cancelled')
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('does not acquire a window or submit when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const { ctx, executor, runner } = setup({}, controller.signal)
    expect((await executor.executeAutoSite(ctx)).status).toBe('cancelled')
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('marks a cancelled in-flight POST as interrupted and does not issue a status query', async () => {
    const controller = new AbortController()
    let requestSignal: AbortSignal | undefined
    mocks.fetch.mockImplementationOnce((_url, options) => {
      requestSignal = options.signal
      controller.abort()
      return new Promise(() => {})
    })
    const { ctx, executor, runner } = setup({}, controller.signal)
    expect((await executor.executeAutoSite(ctx)).status).toBe('interrupted')
    expect(requestSignal?.aborted).toBe(true)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(runner.acquireWindow).not.toHaveBeenCalled()
  })
  it('enforces a default 30s deadline even when the direct transport stalls', async () => {
    vi.useFakeTimers()
    let requestSignal: AbortSignal | undefined
    mocks.fetch.mockImplementation((_url, options) => {
      requestSignal = options.signal
      return new Promise(() => {})
    })
    const { ctx, executor } = setup()
    const pending = executor.executeAutoSite(ctx)
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await pending).status).toBe('unverified')
    expect(requestSignal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('uses the same business predicate in the browser and handles empty Recipe mode', async () => {
    vi.useFakeTimers()
    mocks.pageFetch.mockResolvedValue({ ok: true, status: 200, bodyText: '{}' })
    const { ctx, executor } = setup({ rules: { directHttpEnabled: false } })
    const pending = executor.executeAutoSite(ctx)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await pending).toMatchObject({
      status: 'unverified',
      verification: 'passive_unverified'
    })
    const empty = setup({
      rules: {},
      checkinRule: { mode: 'steps', successKeywords: [], alreadySignedKeywords: [] },
      steps: []
    })
    const emptyPending = empty.executor.executeAutoSite(empty.ctx)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await emptyPending).status).toBe('unverified')
  })
})

it.each([
  'https://other.test/coins',
  'https://user:pass@example.test/status',
  '/api/../checkin#fragment'
])('never replays an unsafe GET during recovery (%s)', async (url) => {
  const { ctx, executor } = setup({
    checkinRule: {
      mode: 'fetch',
      fetchMethod: 'GET',
      fetchUrl: '/checkin',
      successKeywords: [],
      alreadySignedKeywords: [],
      statusQuery: { url, jsonPath: 'data.today', equals: true }
    },
    verify: { enabled: true, mode: 'fetch_json', url, extractNewApiUserHeader: true }
  })
  ctx.recoveryOnly = true
  ctx.cachedNewApiUserId = 'local'
  ctx.recoveryBalanceBefore = 10
  expect((await executor.executeAutoSite(ctx)).status).toBe('interrupted')
  expect(mocks.fetch).not.toHaveBeenCalled()
})
it.each([false, true])(
  'checks status before trial and only confirms a new submission (already signed %s)',
  async (done) => {
    mocks.fetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ today: done })))
      .mockResolvedValueOnce(new Response('{"today":true}'))
    const { ctx, executor } = setup({
      trial: { state: 'pending', date: '2026-12-01', steps: [{ type: 'click', text: '签到' }] },
      checkinRule: {
        mode: 'steps',
        successKeywords: [],
        alreadySignedKeywords: [],
        statusQuery: { url: '/status', jsonPath: 'today', equals: true }
      },
      steps: [{ type: 'click', text: '签到' }]
    })
    expect(await executor.executeAutoSite(ctx)).toMatchObject({
      status: done ? 'already_signed' : 'success',
      submitted: !done,
      verification: 'action_verified'
    })
    expect(mocks.click).toHaveBeenCalledTimes(done ? 0 : 1)
  }
)

it('preserves the original balance through an inconclusive read-only check', async () => {
  const { ctx, executor } = setup({
    verify: { enabled: true, mode: 'fetch_json', url: '/balance', jsonPath: 'balance' }
  })
  ctx.recoveryOnly = true
  ctx.recoveryBalanceBefore = 4
  mocks.fetch.mockResolvedValue(new Response('{"balance":4}'))
  expect(await executor.executeAutoSite(ctx)).toMatchObject({
    status: 'interrupted',
    balance: { before: 4 }
  })
  expect(mocks.fetch).toHaveBeenCalledWith(
    'https://example.test/balance',
    expect.objectContaining({ method: 'GET', redirect: 'error' })
  )
})
it('does not poll for balance movement after an unknown response', async () => {
  vi.useFakeTimers()
  const { ctx, executor } = setup({
    verify: {
      enabled: true,
      mode: 'fetch_json',
      url: '/balance',
      jsonPath: 'balance',
      requirePositiveDelta: true
    }
  })
  mocks.fetch
    .mockResolvedValueOnce(new Response('{"balance":3}'))
    .mockRejectedValueOnce(new Error('connection reset'))
    .mockResolvedValueOnce(new Response('{"balance":3}'))
    .mockResolvedValueOnce(new Response('{"balance":4}'))
  const pending = executor.executeAutoSite(ctx)
  await vi.advanceTimersByTimeAsync(1700)
  expect(await pending).toMatchObject({
    status: 'unverified',
    balance: { after: 3, delta: 0 },
    verification: 'passive_unverified'
  })
  expect(mocks.fetch.mock.calls.map((args) => args[1].method)).toEqual(['GET', 'POST', 'GET'])
})

it('retains the pre-submit balance for read-only verification when cancelling a direct request', async () => {
  const controller = new AbortController()
  const { ctx, executor } = setup(
    { verify: { enabled: true, mode: 'fetch_json', url: '/balance', jsonPath: 'balance' } },
    controller.signal
  )
  mocks.fetch
    .mockResolvedValueOnce(new Response('{"balance":4}'))
    .mockImplementationOnce(async () => {
      controller.abort()
      throw new Error('cancel')
    })
  expect(await executor.executeAutoSite(ctx)).toMatchObject({
    status: 'interrupted',
    submitted: true,
    balance: { before: 4 }
  })
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
})

it.each([
  { url: 'https://example.test/login', hasPasswordInput: true },
  { url: 'https://other.test/', hasPasswordInput: false }
])('hands expired or redirected guided sessions to the user without clicking %o', async (page) => {
  mocks.inspect.mockResolvedValue({ ...page, hasLoggedInSelector: false, bodyText: '' })
  const { ctx, executor } = setup({
    authType: 'session',
    steps: [{ type: 'click', text: '签到' }],
    checkinRule: { mode: 'steps', successKeywords: [], alreadySignedKeywords: [] }
  })
  expect(await executor.executeAutoSite(ctx)).toMatchObject({
    status: 'need_manual',
    submitted: false
  })
  expect(mocks.click).not.toHaveBeenCalled()
  expect(mocks.passwordLogin).not.toHaveBeenCalled()
})
