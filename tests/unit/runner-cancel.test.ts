import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AppSettings, SiteConfig } from '../../src/shared/types'

const mocks = vi.hoisted(() => ({
  inspect: vi.fn(),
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
  inspectPage: (...args: unknown[]) => mocks.inspect(...args)
}))

import { RunnerWindowManager } from '../../src/main/engine/runner-window'
import { SiteExecutor, type SiteExecutionContext } from '../../src/main/engine/site-executor'

function makeFakeWin(loadURLImpl: (url: string) => Promise<void>) {
  const stop = vi.fn()
  const loadURL = vi.fn(loadURLImpl)
  const win = {
    isDestroyed: () => false,
    loadURL,
    webContents: {
      id: 1,
      stop,
      getURL: () => 'https://hang.example.com',
      getTitle: () => ''
    }
  } as unknown as BrowserWindow
  return { win, stop, loadURL }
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
  it('unwinds immediately and releases window when aborted during a hanging inspectPage', async () => {
    mocks.inspect.mockImplementation(() => new Promise(() => {}))

    const { win, stop } = makeFakeWin(async () => {})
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
    const pending = executor.executeAutoSite(ctx)

    // Wait a tick so execution enters the hanging inspectPage call
    await vi.waitFor(() => expect(mocks.inspect).toHaveBeenCalledTimes(1))
    controller.abort()

    const res = await pending
    expect(res.status).toBe('cancelled')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(releaseWindow).toHaveBeenCalledTimes(1)
  })
})
