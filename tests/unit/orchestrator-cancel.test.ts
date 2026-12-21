import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CheckinOrchestrator,
  type IdentityCheckerPort,
  type SiteRunnerPort
} from '../../src/main/engine/checkin-orchestrator'
import { AppRepository } from '../../src/main/storage/repository'
import type { SecretCipher } from '../../src/main/storage/secrets'
import type {
  ActiveRunState,
  IdentityProvider,
  IdentityState,
  LiveProgressEvent,
  SiteRunResult
} from '../../src/shared/types'
import type { SiteExecutionContext } from '../../src/main/engine/site-executor'

const mockCipher: SecretCipher = {
  encrypt: (plain) => plain,
  decrypt: (encoded) => encoded
}

const tempDirs: string[] = []
function makeRepo(): AppRepository {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-cancel-'))
  tempDirs.push(dir)
  return new AppRepository(dir, mockCipher)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeIdentity(): IdentityCheckerPort {
  const states: Record<IdentityProvider, IdentityState> = {
    linuxdo: { provider: 'linuxdo', status: 'authenticated', username: 'u' },
    github: { provider: 'github', status: 'authenticated', username: 'u' }
  }
  return {
    checkProvider: async (provider) => ({ ...states[provider] }),
    getStates: () => ({ linuxdo: { ...states.linuxdo }, github: { ...states.github } }),
    markUnauthenticated: (provider, reason) => ({ provider, status: 'unauthenticated', error: reason })
  }
}

describe('CheckinOrchestrator cancel (stop task)', () => {
  it('flags activeRun.cancelling immediately on cancel, aborts the in-flight site, and clears the flag when the run settles', async () => {
    const repo = makeRepo()
    repo.upsertSite({
      name: '卡住的站',
      siteUrl: 'https://hang.example.com',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'bob', password: 'secret' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    let release!: () => void
    const started = new Promise<void>((resolve) => {
      release = resolve
    })
    const events: LiveProgressEvent[] = []
    const runner: SiteRunnerPort = {
      executeAutoSite: async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
        release()
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener('abort', () => resolve(), { once: true })
        )
        const now = new Date().toISOString()
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          authType: ctx.site.authType,
          status: 'cancelled',
          message: '已取消本次签到',
          startedAt: now,
          finishedAt: now,
          durationMs: 1,
          logs: []
        }
      }
    }

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity: makeIdentity(),
      runner,
      emit: (event) => events.push(event)
    })

    const running = orchestrator.runAll()
    await started
    expect(orchestrator.getActiveRun().running).toBe(true)
    expect(orchestrator.getActiveRun().cancelling).toBeFalsy()

    orchestrator.cancel()
    // Immediate UI feedback: flag is visible before the run has actually unwound
    expect(orchestrator.getActiveRun().cancelling).toBe(true)
    const cancellingStates = events.filter(
      (e): e is Extract<LiveProgressEvent, { type: 'state' }> =>
        e.type === 'state' && (e.activeRun as ActiveRunState).cancelling === true
    )
    expect(cancellingStates.length).toBeGreaterThan(0)

    // A second cancel while stopping must stay idempotent
    orchestrator.cancel()

    await running
    const finished = orchestrator.getActiveRun()
    expect(finished.running).toBe(false)
    expect(finished.cancelling).toBeFalsy()
  })

  it('is a harmless no-op when nothing is running', () => {
    const repo = makeRepo()
    const orchestrator = new CheckinOrchestrator({
      repo,
      identity: makeIdentity(),
      runner: { executeAutoSite: async () => { throw new Error('unreachable') } },
      emit: () => {}
    })
    orchestrator.cancel()
    expect(orchestrator.getActiveRun().cancelling).toBeFalsy()
    expect(orchestrator.getActiveRun().running).toBe(false)
  })

  it('cancels cleanly during Stage-0 OAuth pre-flight without skipping sites or starting site runners', async () => {
    const repo = makeRepo()
    repo.upsertSite({
      name: 'LinuxDo 站点',
      siteUrl: 'https://ld.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    let checkStarted!: () => void
    const started = new Promise<void>((resolve) => {
      checkStarted = resolve
    })
    let executedSites = 0

    const identity: IdentityCheckerPort = {
      checkProvider: async (provider, options) => {
        checkStarted()
        await new Promise<void>((resolve) => {
          if (options?.signal?.aborted) {
            resolve()
            return
          }
          options?.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { provider, status: 'unknown' }
      },
      getStates: () => ({
        linuxdo: { provider: 'linuxdo', status: 'unknown' },
        github: { provider: 'github', status: 'unknown' }
      }),
      markUnauthenticated: (provider, reason) => ({ provider, status: 'unauthenticated', error: reason })
    }

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner: {
        executeAutoSite: async () => {
          executedSites += 1
          throw new Error('should not execute after pre-flight cancel')
        }
      },
      emit: () => {}
    })

    const running = orchestrator.runAll()
    await started
    orchestrator.cancel()
    expect(orchestrator.getActiveRun().cancelling).toBe(true)

    await running
    expect(executedSites).toBe(0)
    const finished = orchestrator.getActiveRun()
    expect(finished.running).toBe(false)
    expect(finished.cancelling).toBeFalsy()
    expect(finished.skippedByProvider.linuxdo).toEqual([])
  })

  it('cancels an active dryRunSite and clears cancelling state afterwards', async () => {
    const repo = makeRepo()
    let startedDryRun!: () => void
    const started = new Promise<void>((resolve) => {
      startedDryRun = resolve
    })

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity: makeIdentity(),
      runner: {
        executeAutoSite: async (ctx) => {
          startedDryRun()
          await new Promise<void>((resolve) =>
            ctx.signal.addEventListener('abort', () => resolve(), { once: true })
          )
          const now = new Date().toISOString()
          return {
            siteId: ctx.site.id,
            siteName: ctx.site.name,
            authType: ctx.site.authType,
            status: 'cancelled',
            message: '已取消本次签到',
            startedAt: now,
            finishedAt: now,
            durationMs: 1,
            logs: []
          }
        }
      },
      emit: () => {}
    })

    const pending = orchestrator.dryRunSite({
      name: '试运行测试',
      siteUrl: 'https://dry.example.com',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'alice', password: 'pw' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    await started
    orchestrator.cancel()
    expect(orchestrator.getActiveRun().cancelling).toBe(true)

    const result = await pending
    expect(result.status).toBe('cancelled')
    expect(orchestrator.getActiveRun().running).toBe(false)
    expect(orchestrator.getActiveRun().cancelling).toBeFalsy()
  })
})
