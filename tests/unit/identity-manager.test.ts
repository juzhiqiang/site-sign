import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const mockState = vi.hoisted(() => ({
  cookiesByPartition: new Map<string, Array<{ name: string; value: string }>>(),
  fetchByPartition: new Map<string, (...args: unknown[]) => unknown>(),
  waitForCfMock: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: vi.fn()
}))

vi.mock('../../src/main/session/browser-session', () => ({
  getPartitionForProvider: (provider: 'linuxdo' | 'github') =>
    provider === 'linuxdo' ? 'persist:sitesign-linuxdo' : 'persist:sitesign-github',
  getConfiguredBrowserSession: (partition: string) => ({
    cookies: {
      get: vi.fn(async (filter?: { name?: string }) => {
        const list = mockState.cookiesByPartition.get(partition) ?? []
        if (filter?.name) {
          return list.filter((c) => c.name === filter.name)
        }
        return list
      })
    },
    fetch: (...args: unknown[]) => {
      const fn = mockState.fetchByPartition.get(partition)
      if (!fn) throw new Error(`No mock fetch configured for ${partition}`)
      return fn(...args)
    }
  })
}))

vi.mock('../../src/main/engine/cloudflare', () => ({
  attachCfHeaderTracker: vi.fn(),
  isFullPageCfTitle: vi.fn(() => false),
  waitForPageReadyAndClearCF: (...args: unknown[]) => mockState.waitForCfMock(...args)
}))

vi.mock('../../src/main/utils/app-icon', () => ({
  applyWindowIcon: vi.fn(),
  createAppWindowIcon: vi.fn(() => undefined)
}))

import {
  computeIdentityCheckTimeoutMs,
  IdentityManager
} from '../../src/main/session/identity-manager'
import type { RunnerWindowManager, WindowLease } from '../../src/main/engine/runner-window'

function makeResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): {
  status: number
  headers: { get: (name: string) => string | null }
  json: () => Promise<unknown>
  text: () => Promise<string>
} {
  const normalized = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    status,
    headers: {
      get: (name: string) => normalized.get(name.toLowerCase()) ?? null
    },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  }
}

function makeFakeRunner(execResult: unknown = { authenticated: true, username: 'ld_user', httpStatus: 200 }) {
  const executeJavaScript = vi.fn(async () => execResult)
  const fakeWin = {
    isDestroyed: () => false,
    webContents: { executeJavaScript }
  } as unknown as BrowserWindow

  const acquireWindow = vi.fn(
    (partition: string, _visible?: boolean): WindowLease => ({
      id: 'lease-1',
      partition,
      win: fakeWin
    })
  )
  const navigate = vi.fn(async () => {})
  const releaseWindow = vi.fn()

  return {
    runner: {
      acquireWindow,
      navigate,
      releaseWindow
    } as unknown as RunnerWindowManager,
    acquireWindow,
    navigate,
    releaseWindow,
    executeJavaScript,
    fakeWin
  }
}

describe('IdentityManager Linux.do health check & silent keep-alive', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.cookiesByPartition.clear()
    mockState.fetchByPartition.clear()
    mockState.waitForCfMock.mockResolvedValue({ encounteredCf: true, requiredManual: false })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does NOT abort checkProvider("linuxdo") at 30s while Stage-2 Cloudflare resolution is still within configured CF budget', async () => {
    vi.useFakeTimers()
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Just a moment...</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )

    // Simulate Cloudflare taking 35s (exceeding the legacy 30s hard timeout, well within cfAutoWait + cfManualTimeout)
    mockState.waitForCfMock.mockImplementation(
      (_win: unknown, opts: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({ encounteredCf: true, requiredManual: true })
          }, 35_000)
          opts.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              reject(new Error('CANCELLED'))
            },
            { once: true }
          )
        })
    )

    const { runner } = makeFakeRunner({ authenticated: true, username: 'alice', httpStatus: 200 })
    const manager = new IdentityManager(runner, vi.fn())

    const pending = manager.checkProvider('linuxdo', {
      force: true,
      cfAutoWaitSeconds: 12,
      cfManualTimeoutSeconds: 180
    })

    await vi.advanceTimersByTimeAsync(36_000)
    const state = await pending

    expect(state.status).toBe('authenticated')
    expect(state.username).toBe('alice')
  })

  it('recovers Linux.do silent keep-alive via hidden non-popup window when ses.fetch hits HTTP 403 Cloudflare challenge', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Just a moment...</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )
    mockState.waitForCfMock.mockResolvedValue({ encounteredCf: true, requiredManual: false })

    const { runner, acquireWindow, navigate, releaseWindow } = makeFakeRunner({
      authenticated: true,
      username: 'ld_keeper',
      httpStatus: 200
    })
    const onAttention = vi.fn()
    const manager = new IdentityManager(runner, vi.fn(), onAttention)

    await manager.probeSilentKeepAlive()

    expect(acquireWindow).toHaveBeenCalledWith('persist:sitesign-linuxdo', false)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(mockState.waitForCfMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        deferToManualQueue: true,
        alwaysShowWindow: false
      })
    )
    expect(onAttention).not.toHaveBeenCalled()
    expect(releaseWindow).toHaveBeenCalledWith(expect.anything(), false)

    const state = manager.getState('linuxdo')
    expect(state.status).toBe('authenticated')
    expect(state.username).toBe('ld_keeper')
  })

  it('keeps state quiet without marking logged out if silent keep-alive hits interactive Turnstile (deferredToManualQueue)', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Turnstile</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )
    mockState.waitForCfMock.mockResolvedValue({
      encounteredCf: true,
      requiredManual: true,
      deferredToManualQueue: true,
      deferredReason: '检测到 Cloudflare Turnstile'
    })

    const { runner, executeJavaScript } = makeFakeRunner()
    const manager = new IdentityManager(runner, vi.fn())

    await manager.probeSilentKeepAlive()

    expect(executeJavaScript).not.toHaveBeenCalled()
    expect(manager.getState('linuxdo').status).toBe('unknown')
  })

  it('skips hidden-window fallback during silent keep-alive when a check-in run is active', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Just a moment...</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )

    const { runner, acquireWindow } = makeFakeRunner()
    const manager = new IdentityManager(runner, vi.fn())
    manager.startKeepAlive(() => 30, {
      canUseBackgroundWindow: () => false,
      initialDelayMs: 0
    })

    try {
      await manager.probeSilentKeepAlive()
      expect(acquireWindow).not.toHaveBeenCalled()
    } finally {
      manager.stopKeepAlive()
    }
  })

  it('forwards CF timeout options through checkAll to checkProvider', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Just a moment...</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )
    mockState.fetchByPartition.set(
      'persist:sitesign-github',
      vi.fn(async () =>
        makeResponse(200, '<meta name="user-login" content="octocat">', {
          'content-type': 'text/html'
        })
      )
    )

    const { runner } = makeFakeRunner({ authenticated: true, username: 'ld_ok', httpStatus: 200 })
    const manager = new IdentityManager(runner, vi.fn())

    const states = await manager.checkAll(true, {
      cfAutoWaitSeconds: 25,
      cfManualTimeoutSeconds: 240,
      autoHideAfterCf: false
    })

    expect(states.linuxdo.status).toBe('authenticated')
    expect(states.github.status).toBe('authenticated')
    expect(mockState.waitForCfMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        autoWaitSeconds: 25,
        manualTimeoutSeconds: 240,
        autoHideAfterCf: false
      })
    )
  })

  it('computes outer timeout budget larger than Stage-1 + full CF auto/manual wait window', () => {
    expect(computeIdentityCheckTimeoutMs()).toBe((12 + 180) * 1000 + 45_000)
    expect(
      computeIdentityCheckTimeoutMs({ cfAutoWaitSeconds: 20, cfManualTimeoutSeconds: 120 })
    ).toBe((20 + 120) * 1000 + 45_000)
    expect(
      computeIdentityCheckTimeoutMs({ cfAutoWaitSeconds: 2, cfManualTimeoutSeconds: 5 })
    ).toBe((10 + 30) * 1000 + 45_000)
  })

  it('marks Linux.do unauthenticated without opening a window when silent keep-alive receives HTTP 404 JSON', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'expired' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(404, { errors: ['Not logged in'] }, { 'content-type': 'application/json' })
      )
    )

    const { runner, acquireWindow } = makeFakeRunner()
    const manager = new IdentityManager(runner, vi.fn())

    await manager.probeSilentKeepAlive()

    expect(acquireWindow).not.toHaveBeenCalled()
    expect(manager.getState('linuxdo').status).toBe('unauthenticated')
  })

  it('distinguishes genuine logout (HTTP 404) from lingering CF block (HTTP 403) inside silent keep-alive window', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Just a moment...</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )

    // Case A: CF still blocking inside page (403) -> stay quiet, do not falsely log out
    const blockedRunner = makeFakeRunner({ authenticated: false, httpStatus: 403 })
    const managerBlocked = new IdentityManager(blockedRunner.runner, vi.fn())
    await managerBlocked.probeSilentKeepAlive()
    expect(managerBlocked.getState('linuxdo').status).toBe('unknown')

    // Case B: CF cleared and Discourse returned 404 -> genuine logout
    const loggedOutRunner = makeFakeRunner({ authenticated: false, httpStatus: 404 })
    const managerLoggedOut = new IdentityManager(loggedOutRunner.runner, vi.fn())
    await managerLoggedOut.probeSilentKeepAlive()
    expect(managerLoggedOut.getState('linuxdo').status).toBe('unauthenticated')
  })

  it('reports Cloudflare-specific error when Stage-2 checkLinuxDo still gets HTTP 403', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
    mockState.fetchByPartition.set(
      'persist:sitesign-linuxdo',
      vi.fn(async () =>
        makeResponse(403, '<html>Challenge</html>', {
          'content-type': 'text/html',
          'cf-mitigated': 'challenge'
        })
      )
    )

    const { runner } = makeFakeRunner({ authenticated: false, httpStatus: 403 })
    const manager = new IdentityManager(runner, vi.fn())
    const state = await manager.checkProvider('linuxdo', { force: true })

    expect(state.status).toBe('unauthenticated')
    expect(state.error).toContain('Cloudflare')
  })

  it('runs initial startup silent keep-alive after initialDelayMs and stops cleanly', async () => {
    vi.useFakeTimers()
    const prevE2e = process.env.SITESIGN_E2E
    delete process.env.SITESIGN_E2E

    try {
      mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])
      mockState.fetchByPartition.set(
        'persist:sitesign-linuxdo',
        vi.fn(async () =>
          makeResponse(
            200,
            { current_user: { username: 'startup_user' } },
            { 'content-type': 'application/json' }
          )
        )
      )

      const { runner } = makeFakeRunner()
      const manager = new IdentityManager(runner, vi.fn())
      manager.startKeepAlive(() => 30, { initialDelayMs: 5_000 })

      await vi.advanceTimersByTimeAsync(5_100)
      expect(manager.getState('linuxdo').status).toBe('authenticated')
      expect(manager.getState('linuxdo').username).toBe('startup_user')
      manager.stopKeepAlive()
    } finally {
      if (prevE2e !== undefined) {
        process.env.SITESIGN_E2E = prevE2e
      }
    }
  })

  it('skips silent keep-alive for a provider while active checkProvider is already in flight', async () => {
    mockState.cookiesByPartition.set('persist:sitesign-linuxdo', [{ name: '_t', value: 'token' }])

    let releaseStage1!: () => void
    const stage1Gate = new Promise<void>((resolve) => {
      releaseStage1 = resolve
    })
    const ldFetch = vi.fn(async () => {
      await stage1Gate
      return makeResponse(
        200,
        { current_user: { username: 'active_user' } },
        { 'content-type': 'application/json' }
      )
    })
    mockState.fetchByPartition.set('persist:sitesign-linuxdo', ldFetch)

    const { runner } = makeFakeRunner()
    const manager = new IdentityManager(runner, vi.fn())

    const activeCheck = manager.checkProvider('linuxdo', { force: true })
    await Promise.resolve()
    // Calling probeSilentKeepAlive while checkProvider is in flight must not trigger a second Linux.do fetch
    await manager.probeSilentKeepAlive()
    expect(ldFetch).toHaveBeenCalledTimes(1)

    releaseStage1()
    const state = await activeCheck
    expect(state.status).toBe('authenticated')
    expect(state.username).toBe('active_user')
  })
})
