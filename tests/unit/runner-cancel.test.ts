import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AppSettings, SiteConfig } from '../../src/shared/types'

const mocks = vi.hoisted(() => ({
  inspect: vi.fn(),
  click: vi.fn(),
  pageFetch: vi.fn(),
  waitForCf: vi.fn(async (..._args: unknown[]) => ({ encounteredCf: false, requiredManual: false }))
}))

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  clipboard: { writeText: vi.fn() }
}))

vi.mock('../../src/main/session/browser-session', () => ({
  getConfiguredBrowserSession: () => ({}),
  getPartitionForSite: () => 'persist:test',
  getKnownPartitions: () => [],
  SHARED_BROWSER_PARTITION: 'persist:sitesign-browser'
}))

vi.mock('../../src/main/utils/app-icon', () => ({
  applyWindowIcon: vi.fn(),
  createAppWindowIcon: vi.fn(() => undefined)
}))

vi.mock('../../src/main/engine/cloudflare', () => ({
  attachCfHeaderTracker: vi.fn(),
  clearHeaderSignal: vi.fn(),
  isFullPageCfTitle: vi.fn(() => false),
  waitForPageReadyAndClearCF: (...args: unknown[]) => mocks.waitForCf(...args)
}))

vi.mock('../../src/main/engine/dom-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/engine/dom-helpers')>()),
  inspectPage: (...args: unknown[]) => mocks.inspect(...args),
  clickBySelectorOrText: (...args: unknown[]) => mocks.click(...args),
  executePageContextFetch: (...args: unknown[]) => mocks.pageFetch(...args)
}))

import { RunnerWindowManager } from '../../src/main/engine/runner-window'
import { SiteExecutor, type SiteExecutionContext } from '../../src/main/engine/site-executor'

function makeFakeWin(loadURLImpl: (url: string) => Promise<void>) {
  const stop = vi.fn()
  const destroy = vi.fn()
  const loadURL = vi.fn(loadURLImpl)
  const win = {
    isDestroyed: () => false,
    destroy,
    loadURL,
    webContents: {
      id: 1,
      stop,
      getURL: () => 'https://hang.example.com',
      getTitle: () => ''
    }
  } as unknown as BrowserWindow
  return { win, stop, loadURL, destroy }
}

describe('RunnerWindowManager.navigate abort handling', () => {
  it('aborts immediately when signal fires during a hanging loadURL and calls webContents.stop()', async () => {
    const manager = new RunnerWindowManager()
    const { win, stop } = makeFakeWin(() => new Promise<void>(() => {}))
    const controller = new AbortController()

    const navPromise = manager.navigate(win, 'https://hang.example.com', 30_000, controller.signal)
    controller.abort()

    await expect(navPromise).rejects.toThrow('CANCELLED')
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('rejects with CANCELLED instead of swallowing ERR_ABORTED when stop() aborts loadURL', async () => {
    const manager = new RunnerWindowManager()
    let rejectLoad!: (err: Error) => void
    const { win, stop } = makeFakeWin(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectLoad = reject
        })
    )
    stop.mockImplementation(() => {
      rejectLoad(new Error('ERR_ABORTED (-3) loading https://hang.example.com'))
    })

    const controller = new AbortController()
    const navPromise = manager.navigate(win, 'https://hang.example.com', 30_000, controller.signal)
    controller.abort()

    await expect(navPromise).rejects.toThrow('CANCELLED')
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('rejects immediately without starting loadURL when signal is already aborted', async () => {
    const manager = new RunnerWindowManager()
    const { win, loadURL } = makeFakeWin(async () => {})
    const controller = new AbortController()
    controller.abort()

    await expect(
      manager.navigate(win, 'https://hang.example.com', 30_000, controller.signal)
    ).rejects.toThrow('CANCELLED')
    expect(loadURL).not.toHaveBeenCalled()
  })
})

describe('SiteExecutor immediate abort unwinding', () => {
  it.each(['cancelled', 'failed'] as const)('releases a hung window with status %s', async (status) => {
    mocks.inspect.mockReset().mockImplementation(() => new Promise(() => {}))

    const { win, stop, destroy } = makeFakeWin(async () => {})
    const releaseWindow = vi.fn()
    const runner = {
      acquireWindow: vi.fn(() => ({ id: 'lease-1', partition: 'persist:test', win })),
      releaseWindow,
      navigate: vi.fn(async () => {}),
      getActivePopupFor: vi.fn(() => undefined)
    } as unknown as RunnerWindowManager

    const site: SiteConfig = {
      id: 's-hang',
      name: '卡死站点',
      siteUrl: 'https://hang.example.com',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'u' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
      createdAt: '',
      updatedAt: ''
    }

    const controller = new AbortController()
    const onStatus = vi.fn()
    const ctx: SiteExecutionContext = {
      site,
      password: 'pw',
      settings: {} as AppSettings,
      signal: controller.signal,
      onStatus,
      onLog: vi.fn(),
      onCfManualRequired: vi.fn(),
      onProviderSessionInvalidated: vi.fn()
    }

    const executor = new SiteExecutor(runner)
    vi.useFakeTimers()
    const pending = executor.executeAutoSite(ctx)

    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.inspect).toHaveBeenCalledTimes(1)
      if (status === 'cancelled') {
        controller.abort()
        await vi.advanceTimersByTimeAsync(0)
      } else {
        await vi.advanceTimersByTimeAsync(90_000)
      }
      expect(releaseWindow).toHaveBeenCalledTimes(1)
      expect((await pending).status).toBe(status)
      expect(stop).toHaveBeenCalledTimes(1)
      expect(destroy).toHaveBeenCalledTimes(status === 'failed' ? 1 : 0)
    } finally {
      controller.abort()
      await pending
      vi.useRealTimers()
    }
  })

  it('marks a click that never returns as interrupted and keeps recovery from submitting again', async () => {
    mocks.inspect.mockResolvedValue({
      url: 'https://hang.example.com',
      bodyText: '',
      hasPasswordInput: false,
      hasLoggedInSelector: true
    })
    mocks.click.mockImplementation(() => new Promise(() => {}))
    mocks.pageFetch.mockResolvedValue({ ok: true, status: 200, bodyText: '{"balance":2}' })

    const { win, stop, destroy } = makeFakeWin(async () => {})
    const releaseWindow = vi.fn()
    const runner = {
      acquireWindow: vi.fn(() => ({ id: 'lease-1', partition: 'persist:test', win })),
      releaseWindow,
      navigate: vi.fn(async () => {}),
      getActivePopupFor: vi.fn(() => undefined)
    } as unknown as RunnerWindowManager
    const site: SiteConfig = {
      id: 's-click-hang',
      name: '点击卡死站点',
      siteUrl: 'https://hang.example.com',
      authType: 'manual',
      enabled: true,
      loginRule: {},
      checkinRule: {
        mode: 'click',
        buttonText: '签到',
        successKeywords: ['成功'],
        alreadySignedKeywords: []
      },
      verify: {
        enabled: true,
        mode: 'fetch_json',
        url: '/balance',
        jsonPath: 'balance',
        requirePositiveDelta: true
      },
      createdAt: '',
      updatedAt: ''
    }
    const controller = new AbortController()
    const ctx: SiteExecutionContext = {
      site,
      settings: {} as AppSettings,
      signal: controller.signal,
      onStatus: vi.fn(),
      onLog: vi.fn(),
      onCfManualRequired: vi.fn(),
      onProviderSessionInvalidated: vi.fn()
    }

    vi.useFakeTimers()
    try {
      const executor = new SiteExecutor(runner)
      const pending = executor.executeAutoSite(ctx)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(mocks.click).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(90_000)
      await expect(pending).resolves.toMatchObject({
        status: 'interrupted',
        deferredUrl: site.siteUrl,
        verification: 'passive_unverified',
        balance: { before: 2 }
      })
      expect(stop).toHaveBeenCalledTimes(1)
      expect(destroy).toHaveBeenCalledTimes(1)
      expect(releaseWindow).toHaveBeenCalledTimes(1)

      const recovery = await new SiteExecutor(runner).executeAutoSite({
        ...ctx,
        recoveryOnly: true
      })
      expect(recovery.status).toBe('interrupted')
      expect(mocks.click).toHaveBeenCalledTimes(1)
      expect(runner.acquireWindow).toHaveBeenCalledTimes(1)
    } finally {
      controller.abort()
      vi.useRealTimers()
    }
  })
})
