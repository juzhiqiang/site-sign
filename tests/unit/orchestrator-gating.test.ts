import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CheckinOrchestrator,
  type IdentityCheckerPort,
  type SiteRunnerPort
} from '../../src/main/engine/checkin-orchestrator'
import { AppRepository } from '../../src/main/storage/repository'
import { formatLocalDate } from '../../src/shared/date'
import { formatLedgerKey } from '../../src/shared/site-utils'
import type { SecretCipher } from '../../src/main/storage/secrets'
import type { IdentityProvider, IdentityState, SiteRunResult } from '../../src/shared/types'
import type { SiteExecutionContext } from '../../src/main/engine/site-executor'

const mockCipher: SecretCipher = {
  encrypt: (plain) => plain,
  decrypt: (encoded) => encoded
}

const tempDirs: string[] = []
function makeRepo(): AppRepository {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-orch-'))
  tempDirs.push(dir)
  return new AppRepository(dir, mockCipher)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('CheckinOrchestrator pre-flight auth gating', () => {
  it.each([true, false])(
    'keeps other sites moving with a manual verification task (global defer: %s)',
    async (deferCfToManualQueue) => {
      const repo = makeRepo()
      repo.updateSettings({ batchConcurrency: deferCfToManualQueue ? 1 : 2, deferCfToManualQueue })
      const sites = ['manual', 'first', 'second'].map((name) =>
        repo.upsertSite({
          name,
          siteUrl: `https://${name}.example.com`,
          authType: 'password',
          enabled: true,
          loginRule: {},
          checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] },
          challenge: { softTimeoutSeconds: 4, deferToManualQueue: false }
        })
      )
      const states = {
        linuxdo: { provider: 'linuxdo', status: 'unknown' },
        github: { provider: 'github', status: 'unknown' }
      } as const
      let dismissManual!: () => void
      const manualDismissed = new Promise<void>((resolve) => {
        dismissManual = resolve
      })
      const executed: string[] = []
      const orchestrator = new CheckinOrchestrator({
        repo,
        identity: {
          checkProvider: async (provider) => states[provider],
          getStates: () => states,
          markUnauthenticated: (provider) => states[provider]
        },
        runner: {
          executeAutoSite: async (ctx) => {
            const manual = ctx.site.id === sites[0].id
            executed.push(ctx.site.id)
            if (manual && !ctx.deferToManualQueue) {
              ctx.onCfManualRequired(ctx.site, '需要人工验证')
              await manualDismissed
            }
            const now = new Date().toISOString()
            return {
              siteId: ctx.site.id,
              siteName: ctx.site.name,
              authType: ctx.site.authType,
              status: manual ? 'need_manual' : 'success',
              message: '',
              startedAt: now,
              finishedAt: now,
              durationMs: 1,
              logs: []
            }
          }
        },
        emit: () => {}
      })

      const pending = orchestrator.runAll('manual_all')
      let run
      try {
        await vi.waitFor(() => expect(executed).toContain(sites[2].id), { timeout: 500 })
        expect(orchestrator.getActiveRun().cfManualSiteId).toBe(
          deferCfToManualQueue ? undefined : sites[0].id
        )
      } finally {
        dismissManual()
        run = await pending
      }
      expect(run?.results.map((result) => result.status)).toEqual([
        'need_manual',
        'success',
        'success'
      ])
      expect(repo.getRecoveryState()?.manualQueue.map((item) => item.siteId)).toEqual([sites[0].id])
    }
  )

  it('skips linuxdo-dependent sites without running them when Linux.do is logged out, while still running password & github sites', async () => {
    const repo = makeRepo()

    const linuxdoSite = repo.upsertSite({
      name: 'Linux.do 依赖站',
      siteUrl: 'https://ld-site.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    const githubSite = repo.upsertSite({
      name: 'GitHub 依赖站',
      siteUrl: 'https://gh-site.example.com',
      authType: 'github',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    const pwdSite = repo.upsertSite({
      name: '账密独立站',
      siteUrl: 'https://pwd-site.example.com',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'bob', password: 'secret' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] }
    })

    repo.upsertSite({
      name: '手动站点',
      siteUrl: 'https://manual.example.com',
      authType: 'manual',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
    })

    let linuxdoAuthed = false
    const states: Record<IdentityProvider, IdentityState> = {
      linuxdo: { provider: 'linuxdo', status: 'unauthenticated' },
      github: { provider: 'github', status: 'authenticated', username: 'octocat' }
    }

    const identity: IdentityCheckerPort = {
      checkProvider: vi.fn(async (provider: IdentityProvider): Promise<IdentityState> => {
        if (provider === 'linuxdo') {
          states.linuxdo = linuxdoAuthed
            ? { provider: 'linuxdo', status: 'authenticated', username: 'linuxuser' }
            : { provider: 'linuxdo', status: 'unauthenticated', error: 'expired' }
        }
        return { ...states[provider] }
      }),
      getStates: () => ({ linuxdo: { ...states.linuxdo }, github: { ...states.github } }),
      markUnauthenticated: (provider, reason) => {
        states[provider] = { provider, status: 'unauthenticated', error: reason }
        return { ...states[provider] }
      }
    }

    const executedSiteIds: string[] = []
    const runner: SiteRunnerPort = {
      executeAutoSite: vi.fn(async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
        executedSiteIds.push(ctx.site.id)
        const now = new Date().toISOString()
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          authType: ctx.site.authType,
          status: 'success',
          message: '签到成功',
          startedAt: now,
          finishedAt: now,
          durationMs: 100,
          logs: []
        }
      })
    }

    const onAuthExpired = vi.fn()
    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner,
      emit: () => {},
      notifier: {
        onAuthExpired,
        onCfManualRequired: () => {},
        onRunComplete: () => {}
      }
    })

    const run = await orchestrator.runAll('manual_all')
    expect(run).not.toBeNull()

    // linuxdo site MUST NOT have been executed by runner
    expect(executedSiteIds).not.toContain(linuxdoSite.id)
    // github and password sites MUST have executed independently
    expect(executedSiteIds).toHaveLength(2)
    expect(executedSiteIds).toEqual(expect.arrayContaining([githubSite.id, pwdSite.id]))

    const linuxdoRes = run!.results.find((r) => r.siteId === linuxdoSite.id)
    expect(linuxdoRes?.status).toBe('auth_required')
    expect(onAuthExpired).toHaveBeenCalledWith(['linuxdo'], 1)
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toEqual([linuxdoSite.id])

    // Now simulate user logging into Linux.do -> orchestrator offers resume
    linuxdoAuthed = true
    states.linuxdo = { provider: 'linuxdo', status: 'authenticated', username: 'linuxuser' }
    orchestrator.onIdentityUpdated(states)
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual(['linuxdo'])

    const resumeRun = await orchestrator.resumeSkipped('linuxdo')
    expect(resumeRun?.results).toHaveLength(1)
    expect(resumeRun?.results[0].siteId).toBe(linuxdoSite.id)
    expect(resumeRun?.results[0].status).toBe('success')
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toEqual([])
  })

  it('idempotently skips already-done sites in batch run, expands multi-account tasks, and queues need_manual without blocking others', async () => {
    const repo = makeRepo()

    const multiAcctSite = repo.upsertSite({
      name: '多账号站',
      siteUrl: 'https://multi.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
      accounts: [
        {
          id: 'acct-a',
          label: '账号A',
          authType: 'password',
          partition: 'persist:ag-a',
          enabled: true,
          username: 'a',
          password: 'pa'
        },
        {
          id: 'acct-b',
          label: '账号B',
          authType: 'password',
          partition: 'persist:ag-b',
          enabled: true,
          username: 'b',
          password: 'pb'
        }
      ]
    })

    const deferredSite = repo.upsertSite({
      name: '需人工验证站',
      siteUrl: 'https://cf-defer.example.com',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'u', password: 'p' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] },
      challenge: { deferToManualQueue: true }
    })

    const states: Record<IdentityProvider, IdentityState> = {
      linuxdo: { provider: 'linuxdo', status: 'authenticated', username: 'u' },
      github: { provider: 'github', status: 'authenticated', username: 'g' }
    }
    const identity: IdentityCheckerPort = {
      checkProvider: vi.fn(async (p: IdentityProvider) => ({ ...states[p] })),
      getStates: () => states,
      markUnauthenticated: (p: IdentityProvider) => ({ ...states[p] })
    }

    const executedKeys: string[] = []
    const siblingMap: Record<string, string[]> = {}
    const runner: SiteRunnerPort = {
      executeAutoSite: vi.fn(async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
        const key = ctx.account ? `${ctx.site.id}::${ctx.account.id}` : ctx.site.id
        executedKeys.push(key)
        if (ctx.otherAccountPartitions) {
          siblingMap[key] = ctx.otherAccountPartitions
        }
        const now = new Date().toISOString()
        if (ctx.site.id === deferredSite.id) {
          return {
            siteId: ctx.site.id,
            siteName: ctx.site.name,
            authType: ctx.site.authType,
            status: 'need_manual',
            message: '已转入手工待办队列',
            startedAt: now,
            finishedAt: now,
            durationMs: 10,
            logs: [],
            deferredUrl: 'https://cf-defer.example.com/checkin',
            deferredPartition: 'persist:sitesign-browser'
          }
        }
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          accountId: ctx.account?.id,
          accountLabel: ctx.account?.label,
          authType: ctx.account?.authType ?? ctx.site.authType,
          status: 'success',
          message: '签到成功',
          startedAt: now,
          finishedAt: now,
          durationMs: 50,
          logs: []
        }
      })
    }

    const onManualQueueSummary = vi.fn()
    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner,
      emit: () => {},
      notifier: {
        onAuthExpired: () => {},
        onCfManualRequired: () => {},
        onManualQueueSummary,
        onRunComplete: () => {}
      }
    })

    // First batch run: runs both accounts of multiAcctSite (serialized on same host with sibling partitions)
    // and defers deferredSite (disjoint host/partition runs concurrently without blocking)
    const firstRun = await orchestrator.runAll('manual_all')
    expect(firstRun?.results).toHaveLength(3)
    expect(new Set(executedKeys)).toEqual(
      new Set([`${multiAcctSite.id}::acct-a`, `${multiAcctSite.id}::acct-b`, deferredSite.id])
    )
    expect(executedKeys.indexOf(`${multiAcctSite.id}::acct-a`)).toBeLessThan(
      executedKeys.indexOf(`${multiAcctSite.id}::acct-b`)
    )
    expect(siblingMap[`${multiAcctSite.id}::acct-a`]).toEqual(['persist:ag-b'])
    expect(siblingMap[`${multiAcctSite.id}::acct-b`]).toEqual(['persist:ag-a'])
    expect(orchestrator.getActiveRun().manualQueue).toHaveLength(1)
    expect(orchestrator.getActiveRun().manualQueue[0].siteId).toBe(deferredSite.id)
    expect(onManualQueueSummary).toHaveBeenCalledTimes(1)

    // Second batch run same day: idempotently skips the two already-done accounts, only retries deferredSite
    executedKeys.length = 0
    const secondRun = await orchestrator.runAll('manual_all')
    expect(secondRun?.results).toHaveLength(3)
    expect(executedKeys).toEqual([deferredSite.id])
  })

  it('dryRunSite runs with forceVisible=true without persisting sites, ledger, or runs, rejects unsafe URLs, and gates unauthenticated OAuth', async () => {
    const repo = makeRepo()
    const states: Record<IdentityProvider, IdentityState> = {
      linuxdo: { provider: 'linuxdo', status: 'unauthenticated', error: 'expired' },
      github: { provider: 'github', status: 'authenticated', username: 'octocat' }
    }

    const identity: IdentityCheckerPort = {
      checkProvider: vi.fn(async (p: IdentityProvider) => ({ ...states[p] })),
      getStates: () => states,
      markUnauthenticated: (p: IdentityProvider, reason: string) => {
        states[p] = { provider: p, status: 'unauthenticated', error: reason }
        return { ...states[p] }
      }
    }

    const capturedContexts: SiteExecutionContext[] = []
    const runner: SiteRunnerPort = {
      executeAutoSite: vi.fn(async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
        capturedContexts.push(ctx)
        const now = new Date().toISOString()
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          authType: ctx.site.authType,
          status: 'success',
          message: '试运行签到成功',
          startedAt: now,
          finishedAt: now,
          durationMs: 120,
          logs: [{ timestamp: now, level: 'info', phase: 'success', message: '已点击立即签到' }]
        }
      })
    }

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner,
      emit: () => {}
    })

    // 1. Unsafe URL protocol is rejected before execution
    const unsafeRes = await orchestrator.dryRunSite({
      name: '危险协议站',
      siteUrl: 'javascript:alert(1)',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'u', password: 'p' },
      checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
    })
    expect(unsafeRes.status).toBe('failed')
    expect(unsafeRes.message).toContain('http://')
    expect(capturedContexts).toHaveLength(0)

    // 2. Unauthenticated OAuth provider is gated without mutating skippedByProvider
    const gatedRes = await orchestrator.dryRunSite({
      name: '未登录 Linux.do 站',
      siteUrl: 'https://ld-dry.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
    })
    expect(gatedRes.status).toBe('auth_required')
    expect(capturedContexts).toHaveLength(0)
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toEqual([])

    // 3. Valid password site dry-run runs with forceVisible=true and zero persistence side effects
    const okRes = await orchestrator.dryRunSite({
      name: '试运行账密站',
      siteUrl: 'https://pwd-dry.example.com/checkin',
      loginUrl: 'https://pwd-dry.example.com/sign-in',
      checkinUrl: 'https://pwd-dry.example.com/checkin',
      authType: 'password',
      enabled: true,
      loginRule: { username: 'alice', password: 'my-secret' },
      checkinRule: {
        mode: 'click',
        buttonText: '立即签到',
        successKeywords: ['签到成功'],
        alreadySignedKeywords: []
      }
    })
    expect(okRes.status).toBe('success')
    expect(okRes.logs).toHaveLength(1)
    expect(capturedContexts).toHaveLength(1)
    expect(capturedContexts[0].forceVisible).toBe(true)
    expect(capturedContexts[0].password).toBe('my-secret')
    expect(capturedContexts[0].deferToManualQueue).toBe(false)

    // Must not mutate sites.json, daily-status.json, or runs.json
    expect(repo.getSitesRaw()).toHaveLength(0)
    expect(Object.keys(repo.getDailyStatus())).toHaveLength(0)
    expect(repo.getRuns()).toHaveLength(0)
    expect(orchestrator.isRunning()).toBe(false)
  })

  it('runs cross-host and cross-partition batch sites concurrently while serializing same-host sites', async () => {
    const repo = makeRepo()
    repo.updateSettings({ batchConcurrency: 2 })

    const ldSite = repo.upsertSite({
      name: 'Alpha Linux.do',
      siteUrl: 'https://alpha.example.com/checkin',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] }
    })

    const sameHostPwd = repo.upsertSite({
      name: 'Alpha 账密',
      siteUrl: 'https://alpha.example.com/profile',
      authType: 'password',
      sessionScope: 'isolated',
      enabled: true,
      loginRule: { username: 'u', password: 'p' },
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] }
    })

    const ghSite = repo.upsertSite({
      name: 'Beta Linux.do',
      siteUrl: 'https://beta.example.com/checkin',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] }
    })

    const states: Record<IdentityProvider, IdentityState> = {
      linuxdo: { provider: 'linuxdo', status: 'authenticated', username: 'ld' },
      github: { provider: 'github', status: 'authenticated', username: 'gh' }
    }
    const identity: IdentityCheckerPort = {
      checkProvider: vi.fn(async (p: IdentityProvider) => ({ ...states[p] })),
      getStates: () => states,
      markUnauthenticated: (p: IdentityProvider) => ({ ...states[p] })
    }

    const active = new Set<string>()
    let maxParallel = 0
    const overlapped: string[][] = []

    const runner: SiteRunnerPort = {
      executeAutoSite: vi.fn(async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
        for (const other of active) {
          overlapped.push([other, ctx.site.id])
        }
        active.add(ctx.site.id)
        maxParallel = Math.max(maxParallel, active.size)
        await new Promise((r) => setTimeout(r, 45))
        active.delete(ctx.site.id)
        const now = new Date().toISOString()
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          authType: ctx.site.authType,
          status: 'success',
          message: '签到成功',
          startedAt: now,
          finishedAt: now,
          durationMs: 45,
          logs: []
        }
      })
    }

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner,
      emit: () => {}
    })

    const run = await orchestrator.runAll('manual_all')
    expect(run?.results.map((r) => r.siteId)).toEqual([ldSite.id, sameHostPwd.id, ghSite.id])
    expect(maxParallel).toBe(2)
    expect(overlapped.some((pair) => pair.includes(ghSite.id))).toBe(true)
    expect(
      overlapped.some((pair) => pair.includes(ldSite.id) && pair.includes(sameHostPwd.id))
    ).toBe(false)
  })

  it('clears skipped sites after resumeSkipped even when resumed sites end as failed or need_manual, and supports clearSkipped dismiss', async () => {
    const repo = makeRepo()
    const ldOk = repo.upsertSite({
      name: 'LD-成功',
      siteUrl: 'https://ld-ok.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['签到成功'], alreadySignedKeywords: [] }
    })
    const ldFail = repo.upsertSite({
      name: 'LD-失败',
      siteUrl: 'https://ld-fail.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['签到成功'], alreadySignedKeywords: [] }
    })
    const ldManual = repo.upsertSite({
      name: 'LD-人工',
      siteUrl: 'https://ld-manual.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] }
    })

    let ldAuthed = false
    const identity: IdentityCheckerPort = {
      getStates: () => ({
        linuxdo: { provider: 'linuxdo', status: ldAuthed ? 'authenticated' : 'unauthenticated' },
        github: { provider: 'github', status: 'unauthenticated' }
      }),
      checkProvider: vi.fn(async (provider: IdentityProvider): Promise<IdentityState> => ({
        provider,
        status: provider === 'linuxdo' && ldAuthed ? 'authenticated' : 'unauthenticated'
      })),
      markUnauthenticated: vi.fn()
    }
    const runner: SiteRunnerPort = {
      executeAutoSite: vi.fn(async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
        const now = new Date().toISOString()
        const status =
          ctx.site.id === ldOk.id ? 'success' : ctx.site.id === ldFail.id ? 'failed' : 'need_manual'
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          authType: ctx.site.authType,
          status,
          message: status,
          startedAt: now,
          finishedAt: now,
          durationMs: 20,
          logs: []
        }
      })
    }

    const orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner,
      emit: () => {}
    })

    // 1. All 3 Linux.do sites skipped because Linux.do is unauthenticated
    await orchestrator.runAll('manual_all')
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toHaveLength(3)

    // 2. Linux.do recovers -> banner becomes ready
    ldAuthed = true
    orchestrator.onIdentityUpdated({
      linuxdo: { provider: 'linuxdo', status: 'authenticated' },
      github: { provider: 'github', status: 'unauthenticated' }
    })
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual(['linuxdo'])

    // 3. Resume runs all 3 sites (1 success, 1 failed, 1 need_manual) -> none are auth-skipped anymore!
    await orchestrator.resumeSkipped('linuxdo')
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toEqual([])
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual([])
    expect(orchestrator.getActiveRun().manualQueue.map((item) => item.siteId)).toContain(
      ldManual.id
    )

    // 4. Subsequent keep-alive identity update MUST NOT resurrect the resume banner
    orchestrator.onIdentityUpdated({
      linuxdo: { provider: 'linuxdo', status: 'authenticated' },
      github: { provider: 'github', status: 'unauthenticated' }
    })
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual([])

    // 5. Explicit dismiss via clearSkipped clears banner permanently for that provider
    ldAuthed = false
    await orchestrator.runAll('manual_all')
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo.length).toBeGreaterThan(0)
    ldAuthed = true
    orchestrator.onIdentityUpdated({
      linuxdo: { provider: 'linuxdo', status: 'authenticated' },
      github: { provider: 'github', status: 'unauthenticated' }
    })
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual(['linuxdo'])

    orchestrator.clearSkipped('linuxdo')
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toEqual([])
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual([])
    orchestrator.onIdentityUpdated({
      linuxdo: { provider: 'linuxdo', status: 'authenticated' },
      github: { provider: 'github', status: 'unauthenticated' }
    })
    expect(orchestrator.getActiveRun().readyToResumeProviders).toEqual([])
  })

  it('isolates an unexpected task exception as a failed result without aborting the batch', async () => {
    const repo = makeRepo()
    const okSite = repo.upsertSite({
      name: '正常站',
      siteUrl: 'https://ok.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
    })
    const crashSite = repo.upsertSite({
      name: '异常站',
      siteUrl: 'https://crash.example.com',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
    })
    const orchestrator = new CheckinOrchestrator({
      repo,
      identity: {} as IdentityCheckerPort,
      emit: () => {},
      runner: {
        executeAutoSite: async (ctx) => {
          if (ctx.site.id === crashSite.id) throw new Error('写入任务日志失败')
          const now = new Date().toISOString()
          return {
            siteId: ctx.site.id,
            siteName: ctx.site.name,
            authType: ctx.site.authType,
            status: 'success',
            message: '签到成功',
            startedAt: now,
            finishedAt: now,
            durationMs: 5,
            logs: []
          }
        }
      }
    })

    const run = await orchestrator.runAll('manual_all')
    expect(run).not.toBeNull()
    expect(run?.results).toHaveLength(2)
    const crashed = run?.results.find((result) => result.siteId === crashSite.id)
    expect(crashed?.status).toBe('failed')
    expect(crashed?.message).toContain('写入任务日志失败')
    expect(run?.results.find((result) => result.siteId === okSite.id)?.status).toBe('success')
    expect(repo.getRuns()[0]?.id).toBe(run?.id)
    expect(repo.getRecoveryState()?.targets).toEqual([])
    expect(orchestrator.isRunning()).toBe(false)
  })

  it('keeps a site skipped for auto-resume when another account succeeds but a sibling is still auth_required', async () => {
    const repo = makeRepo()
    const site = repo.upsertSite({
      name: '双账号 Linux.do 站',
      siteUrl: 'https://dual-ld.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'visit', successKeywords: [], alreadySignedKeywords: [] },
      accounts: [
        { id: 'a', label: '账号A', authType: 'linuxdo', enabled: true },
        { id: 'b', label: '账号B', authType: 'linuxdo', enabled: true }
      ]
    })
    let authed = false
    const executed: string[] = []
    const identity: IdentityCheckerPort = {
      checkProvider: async (provider) => ({
        provider,
        status: provider === 'linuxdo' && authed ? 'authenticated' : 'unauthenticated'
      }),
      getStates: () => ({
        linuxdo: { provider: 'linuxdo', status: authed ? 'authenticated' : 'unauthenticated' },
        github: { provider: 'github', status: 'unauthenticated' }
      }),
      markUnauthenticated: () => ({ provider: 'linuxdo', status: 'unauthenticated' })
    }
    const runner: SiteRunnerPort = {
      executeAutoSite: async (ctx) => {
        executed.push(ctx.account?.id ?? 'site')
        const now = new Date().toISOString()
        return {
          siteId: ctx.site.id,
          siteName: ctx.site.name,
          accountId: ctx.account?.id,
          accountLabel: ctx.account?.label,
          authType: ctx.account?.authType ?? ctx.site.authType,
          status: 'success',
          message: '签到成功',
          startedAt: now,
          finishedAt: now,
          durationMs: 1,
          logs: []
        }
      }
    }
    const orchestrator = new CheckinOrchestrator({ repo, identity, runner, emit: () => {} })
    const b = site.accounts!.find((account) => account.id === 'b')!

    await orchestrator.runAccount(site.id, b.id)
    expect(executed).toEqual([])
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toContain(site.id)
    expect(repo.getDailyStatus(formatLocalDate())[formatLedgerKey(site.id, b.id)]?.status).toBe(
      'auth_required'
    )

    authed = true
    await orchestrator.runAccount(site.id, 'a')
    expect(executed).toEqual(['a'])
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toContain(site.id)

    const resumed = await orchestrator.resumeSkipped('linuxdo')
    expect(resumed?.results.map((result) => result.accountId)).toEqual(['b'])
    expect(resumed?.results[0].status).toBe('success')
    expect(orchestrator.getActiveRun().skippedByProvider.linuxdo).toEqual([])
  })
})

it('persists temporary failures and retries only the due account, never a submitted sibling', async () => {
  const repo = makeRepo()
  const site = repo.upsertSite({
    name: 'test',
    siteUrl: 'https://example.test',
    authType: 'password',
    enabled: true,
    loginRule: {},
    checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] },
    accounts: ['a', 'b'].map((label) => ({ label, enabled: true, authType: 'password' }))
  })
  const calls: string[] = []
  const make = () =>
    new CheckinOrchestrator({
      repo,
      identity: {} as IdentityCheckerPort,
      emit: () => {},
      runner: {
        executeAutoSite: async (ctx) => {
          calls.push(ctx.account!.label)
          const now = new Date().toISOString()
          return {
            siteId: site.id,
            accountId: ctx.account!.id,
            siteName: site.name,
            authType: 'password',
            startedAt: now,
            finishedAt: now,
            status: 'failed',
            message: 'net::ERR_CONNECTION_RESET',
            submitted: ctx.account!.label === 'b',
            durationMs: 1,
            logs: []
          }
        }
      }
    })
  await make().runAll('scheduled')
  const restarted = make()
  expect(await restarted.runDueRecovery()).toBeNull()
  const run = await restarted.runDueRecovery(Date.now() + 31000)
  expect(run?.results).toHaveLength(1)
  expect(calls).toEqual(['a', 'b', 'a'])
  expect(run?.results[0].retryCount).toBe(1)
  const today = run!.date
  const key = site.id + '::' + site.accounts![0].id
  const prev = repo.getDailyStatus(today)[key]
  expect(Date.parse(prev.nextRetryAt!) - Date.parse(prev.updatedAt)).toBeCloseTo(120000, -2)
  repo.setSiteDailyStatus({ ...prev, updatedAt: '2001-01-01T00:00:00Z' }, key)
  const scheduled = await restarted.runAll('scheduled')
  expect(scheduled?.results.some((r) => r.accountId === site.accounts![0].id)).toBe(true)
})

it('resumes once after OAuth recovery and respects disabled scheduling, day rollover and cancellation', async () => {
  const repo = makeRepo()
  const site = repo.upsertSite({
    name: 'OAuth',
    siteUrl: 'https://example.test',
    authType: 'linuxdo',
    enabled: true,
    loginRule: {},
    checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
  })
  const executeAutoSite = vi.fn(async (ctx: SiteExecutionContext): Promise<SiteRunResult> => {
    const now = new Date().toISOString()
    return {
      siteId: ctx.site.id,
      siteName: site.name,
      authType: site.authType,
      status: 'auth_required',
      message: 'expired again',
      startedAt: now,
      finishedAt: now,
      durationMs: 0,
      logs: []
    }
  })
  let authed = false
  const state = (provider: IdentityProvider): IdentityState => ({
    provider,
    status: authed ? 'authenticated' : 'unauthenticated'
  })
  const create = () =>
    new CheckinOrchestrator({
      repo,
      runner: { executeAutoSite },
      emit: () => {},
      identity: {
        getStates: () => ({ linuxdo: state('linuxdo'), github: state('github') }),
        checkProvider: async (p) => state(p),
        markUnauthenticated: state
      }
    })
  const batch = await create().runAll('scheduled')
  const entry = repo.getDailyStatus(batch!.date)[site.id]
  expect(entry).toMatchObject({ recoveryReason: 'identity', scheduledOrigin: true })
  authed = true
  expect(await create().runDueRecovery()).toBeNull()
  repo.updateSettings({ autoResumeIdentity: true, scheduleEnabled: false })
  expect(await create().runDueRecovery()).toBeNull()
  repo.updateSettings({ scheduleEnabled: true })
  expect((await create().runDueRecovery())?.trigger).toBe('auto_retry')
  expect(repo.getDailyStatus(batch!.date)[site.id].identityRetried).toBe(true)
  expect(await create().runDueRecovery()).toBeNull()
  repo.setSiteDailyStatus({ ...entry, identityRetried: false })
  const cancelled = create()
  const pending = cancelled.runDueRecovery()
  cancelled.cancel()
  await pending
  expect(await create().runDueRecovery()).toBeNull()
  repo.setSiteDailyStatus(entry)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(Date.now() + 86400000)
    expect(await create().runDueRecovery()).toBeNull()
  } finally {
    vi.useRealTimers()
  }
  expect(executeAutoSite).toHaveBeenCalledTimes(1)
})
