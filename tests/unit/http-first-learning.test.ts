import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, IdentityProvider, IdentityState, SiteConfig } from '../../src/shared/types'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  inspect: vi.fn(),
  inspectWithCf: vi.fn(),
  click: vi.fn(),
  readRecordedRequests: vi.fn()
}))

vi.mock('electron', () => ({ clipboard: { writeText: vi.fn() } }))
vi.mock('../../src/main/session/browser-session', () => ({
  getConfiguredBrowserSession: () => ({ fetch: mocks.fetch }),
  getPartitionForSite: () => 'persist:test',
  getKnownPartitions: () => []
}))
vi.mock('../../src/main/engine/runner-window', () => ({ RunnerWindowManager: vi.fn() }))
vi.mock('../../src/main/engine/cloudflare', () => ({
  isFullPageCfTitle: () => false,
  waitForPageReadyAndClearCF: async () => ({ encounteredCf: false })
}))
vi.mock('../../src/main/engine/dom-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/engine/dom-helpers')>()),
  inspectPage: mocks.inspect,
  inspectPageWithCf: mocks.inspectWithCf,
  clickBySelectorOrText: mocks.click,
  startTransientTextObserver: async () => {},
  isActionTargetMounted: async () => true,
  readRecordedCheckinRequests: mocks.readRecordedRequests,
  extractNewApiUserIdFromWindow: async () => '42'
}))

import {
  CheckinOrchestrator,
  type IdentityCheckerPort
} from '../../src/main/engine/checkin-orchestrator'
import { selectLearnedFastPathFromRequests } from '../../src/main/engine/fast-path-learner'
import type { RunnerWindowManager } from '../../src/main/engine/runner-window'
import { SiteExecutor, type SiteExecutionContext } from '../../src/main/engine/site-executor'
import { AppRepository } from '../../src/main/storage/repository'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.inspect.mockResolvedValue({
    url: 'https://demo.example.com/checkin',
    hasPasswordInput: false,
    hasLoggedInSelector: true,
    bodyText: ''
  })
  mocks.click.mockResolvedValue({ clicked: true, matchedLabel: '签到' })
  mocks.inspectWithCf.mockResolvedValue({
    page: {
      url: 'https://demo.example.com/checkin',
      bodyText: '签到成功',
      observedTexts: ['签到成功']
    },
    cf: { kind: 'none' }
  })
  mocks.readRecordedRequests.mockResolvedValue([])
})

function makeClickSite(overrides: Partial<SiteConfig> = {}): SiteConfig {
  return {
    id: 'site-1',
    name: 'Demo SPA',
    siteUrl: 'https://demo.example.com',
    checkinUrl: 'https://demo.example.com/checkin',
    authType: 'password',
    enabled: true,
    loginRule: { username: 'u' },
    checkinRule: {
      mode: 'click',
      buttonText: '签到',
      successKeywords: ['签到成功'],
      alreadySignedKeywords: ['今日已签']
    },
    createdAt: '',
    updatedAt: '',
    ...overrides
  }
}

describe('HTTP-First Shadow Protocol Learner & Self-Healing Fallback', () => {
  it('learns safe same-origin POST check-in endpoints and rejects captcha/turnstile or cross-origin requests', () => {
    const site = makeClickSite()
    const learned = selectLearnedFastPathFromRequests(site, [
      {
        url: 'https://analytics.other.com/track',
        method: 'POST',
        status: 200,
        contentType: 'application/json',
        bodyText: '{"success":true,"message":"签到成功"}'
      },
      {
        url: 'https://demo.example.com/api/checkin-cf',
        method: 'POST',
        requestBody: '{"cf-turnstile-response":"tok123"}',
        status: 200,
        contentType: 'application/json',
        bodyText: '{"success":true,"message":"签到成功"}'
      },
      {
        url: 'https://demo.example.com/api/user/checkin',
        method: 'POST',
        requestContentType: 'application/json',
        hasNewApiUserHeader: true,
        status: 200,
        contentType: 'application/json',
        bodyText: '{"success":true,"message":"签到成功"}'
      }
    ])

    expect(learned).toMatchObject({
      url: 'https://demo.example.com/api/user/checkin',
      method: 'POST',
      extractNewApiUserHeader: true
    })
  })

  it('executes a click-mode site via learnedFastPath without acquiring a BrowserWindow', async () => {
    mocks.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, message: '签到成功' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )

    const win = { isDestroyed: () => false, webContents: { getURL: () => 'https://demo.example.com' } }
    const runner = {
      acquireWindow: vi.fn(() => ({ id: 'l1', partition: 'persist:test', win })),
      releaseWindow: vi.fn(),
      navigate: vi.fn(async () => {}),
      getActivePopupFor: vi.fn()
    } as unknown as RunnerWindowManager

    const executor = new SiteExecutor(runner)
    const ctx: SiteExecutionContext = {
      site: makeClickSite(),
      settings: {} as AppSettings,
      signal: new AbortController().signal,
      cachedNewApiUserId: '42',
      learnedFastPath: {
        url: 'https://demo.example.com/api/user/checkin',
        method: 'POST',
        extractNewApiUserHeader: true,
        learnedAt: new Date().toISOString()
      },
      onStatus: vi.fn(),
      onLog: vi.fn(),
      onCfManualRequired: vi.fn(),
      onProviderSessionInvalidated: vi.fn()
    }

    const res = await executor.executeAutoSite(ctx)
    expect(res.status).toBe('success')
    expect(runner.acquireWindow).not.toHaveBeenCalled()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('invalidates learnedFastPath and falls back to BrowserWindow when learned endpoint returns HTTP 401/403 challenge', async () => {
    mocks.fetch.mockResolvedValueOnce(
      new Response('<html>Just a moment</html>', {
        status: 403,
        headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }
      })
    )

    const win = {
      isDestroyed: () => false,
      webContents: { getURL: () => 'https://demo.example.com/checkin', getTitle: () => 'Demo' }
    }
    const runner = {
      acquireWindow: vi.fn(() => ({ id: 'l1', partition: 'persist:test', win })),
      releaseWindow: vi.fn(),
      navigate: vi.fn(async () => {}),
      getActivePopupFor: vi.fn()
    } as unknown as RunnerWindowManager

    const onInvalidated = vi.fn()
    const executor = new SiteExecutor(runner)
    const ctx: SiteExecutionContext = {
      site: makeClickSite(),
      settings: {} as AppSettings,
      signal: new AbortController().signal,
      learnedFastPath: {
        url: 'https://demo.example.com/api/user/checkin',
        method: 'POST',
        learnedAt: new Date().toISOString()
      },
      onLearnedFastPathInvalidated: onInvalidated,
      onStatus: vi.fn(),
      onLog: vi.fn(),
      onCfManualRequired: vi.fn(),
      onProviderSessionInvalidated: vi.fn()
    }

    const res = await executor.executeAutoSite(ctx)
    expect(onInvalidated).toHaveBeenCalledTimes(1)
    expect(runner.acquireWindow).toHaveBeenCalledTimes(1)
    expect(res.status).toBe('success')
  })

  it('runs an independent browser task while OAuth pre-flight is still pending with one browser slot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-lazy-gate-'))
    tempDirs.push(dir)
    const repo = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    repo.updateSettings({ batchConcurrency: 1 })

    const ldSite = repo.upsertSite({
      name: 'LD站',
      siteUrl: 'https://ld.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] }
    })
    const pwdSite = repo.upsertSite({
      name: '密码站',
      siteUrl: 'https://pwd.example.com',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'u', password: 'p' },
      checkinRule: {
        mode: 'click',
        successKeywords: ['成功'],
        alreadySignedKeywords: []
      }
    })

    let releasePreflight!: () => void
    const preflightGate = new Promise<void>((resolve) => {
      releasePreflight = resolve
    })
    let pwdCompletedWhilePreflightBlocked = false

    const identity: IdentityCheckerPort = {
      checkProvider: async (provider: IdentityProvider): Promise<IdentityState> => {
        await preflightGate
        return { provider, status: 'authenticated', username: 'u' }
      },
      getStates: () => ({
        linuxdo: { provider: 'linuxdo', status: 'unknown' },
        github: { provider: 'github', status: 'unknown' }
      }),
      markUnauthenticated: (provider, reason) => ({
        provider,
        status: 'unauthenticated',
        error: reason
      })
    }

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner: {
        executeAutoSite: async (ctx) => {
          if (ctx.site.id === pwdSite.id) {
            pwdCompletedWhilePreflightBlocked = true
            releasePreflight()
          }
          const now = new Date().toISOString()
          return {
            siteId: ctx.site.id,
            siteName: ctx.site.name,
            authType: ctx.site.authType,
            status: 'success',
            message: 'ok',
            startedAt: now,
            finishedAt: now,
            durationMs: 5,
            logs: []
          }
        }
      },
      emit: () => {}
    })

    const pending = orchestrator.runAll()
    let run
    try {
      await vi.waitFor(() => expect(pwdCompletedWhilePreflightBlocked).toBe(true), { timeout: 500 })
    } finally {
      releasePreflight()
      run = await pending
    }
    expect(pwdCompletedWhilePreflightBlocked).toBe(true)
    expect(run?.results.map((r) => r.siteId).sort()).toEqual([ldSite.id, pwdSite.id].sort())
  })
})
