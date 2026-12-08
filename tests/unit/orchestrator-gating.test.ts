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
    expect(executedSiteIds).toEqual([githubSite.id, pwdSite.id])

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

    // First batch run: runs both accounts of multiAcctSite (with sibling partitions!) and defers deferredSite
    const firstRun = await orchestrator.runAll('manual_all')
    expect(firstRun?.results).toHaveLength(3)
    expect(executedKeys).toEqual([
      `${multiAcctSite.id}::acct-a`,
      `${multiAcctSite.id}::acct-b`,
      deferredSite.id
    ])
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
})
