import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRepository } from '../../src/main/storage/repository'
import { CheckinOrchestrator } from '../../src/main/engine/checkin-orchestrator'
import { formatLedgerKey } from '../../src/shared/site-utils'
import { formatLocalDate } from '../../src/shared/date'
import type { IdentityProvider, IdentityState } from '../../src/shared/types'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
describe('account-level batch and recovery', () => {
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-orchestrator-review-'))
    dirs.push(dir)
    const repo = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    const site = repo.upsertSite({
      name: '恢复测试',
      siteUrl: 'https://recovery.test',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: {
        mode: 'fetch',
        fetchUrl: '/checkin',
        successKeywords: [],
        alreadySignedKeywords: []
      }
    })
    const execute = vi.fn(async (ctx) => ({
      siteId: ctx.site.id,
      siteName: ctx.site.name,
      authType: ctx.site.authType,
      status: ctx.recoveryOnly ? ('interrupted' as const) : ('success' as const),
      message: 'result',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1,
      logs: []
    }))
    const orchestrator = new CheckinOrchestrator({
      repo,
      runner: { executeAutoSite: execute },
      identity: {
        getStates: () => ({
          linuxdo: { provider: 'linuxdo', status: 'unknown' },
          github: { provider: 'github', status: 'unknown' }
        }),
        checkProvider: async (provider) => ({ provider, status: 'unknown' }),
        markUnauthenticated: (provider) => ({ provider, status: 'unauthenticated' })
      },
      emit: () => {}
    })
    return { repo, site, execute, orchestrator }
  }
  it('locks the scheduler throughout workflow testing and releases on cancellation', async () => {
    const { orchestrator, site, execute } = setup()
    const run = orchestrator.withWorkflowDebug(
      site,
      async (signal) =>
        new Promise<string>((resolve) => signal.addEventListener('abort', () => resolve('stopped')))
    )
    expect(orchestrator.isRunning()).toBe(true)
    await expect(orchestrator.runAll('scheduled')).resolves.toBeNull()
    expect(execute).not.toHaveBeenCalled()
    orchestrator.cancel()
    await expect(run).resolves.toBe('stopped')
    expect(orchestrator.isRunning()).toBe(false)
  })
  it('schedules manual accounts only when custom workflows are enabled', async () => {
    const { orchestrator, site, repo, execute } = setup()
    const input = {
      ...site,
      loginRule: {},
      authType: 'manual' as const,
      checkinRule: { ...site.checkinRule, mode: 'manual' as const },
      accounts: ['a', 'b'].map((id) => ({
        id,
        label: id,
        enabled: true,
        authType: 'manual' as const
      }))
    }
    repo.upsertSite(input)
    repo.saveWorkflows(site.id, 'b', {
      mode: 'custom',
      login: [],
      balance: [],
      checkin: [{ id: 'a', action: 'success', selector: '#ok', name: '确认结果', text: '成功' }]
    })
    const record = await orchestrator.runAll('scheduled')
    expect(execute.mock.calls.map(([ctx]) => ctx.account.id)).toEqual(['b'])
    expect(record?.autoTargets).toEqual([formatLedgerKey(site.id, 'b')])
    await repo.flushAsync()
  })
  it('holds a declared workflow rejection for scheduled runs while allowing an explicit retry', async () => {
    const { orchestrator, site, repo, execute } = setup()
    repo.saveWorkflows(site.id, undefined, {
      mode: 'custom',
      login: [],
      balance: [],
      checkin: [{ id: 'ok', action: 'success', selector: '#ok', name: '确认', text: '成功' }]
    })
    repo.setSiteDailyStatus({
      date: formatLocalDate(),
      siteId: site.id,
      status: 'failed',
      message: '拒绝领取',
      submitted: true,
      businessRejected: true,
      updatedAt: new Date().toISOString()
    })
    expect(await orchestrator.runAll('scheduled')).toBeNull()
    expect(execute).not.toHaveBeenCalled()
    await orchestrator.runSingle(site.id)
    expect(execute.mock.calls[0][0].recoveryOnly).toBe(false)
    await repo.flushAsync()
  })
  it('does not automatically repeat a failed locator until the rule changes', async () => {
    const { repo, site, execute, orchestrator } = setup()
    const date = formatLocalDate()
    repo.setSiteDailyStatus({
      siteId: site.id,
      date,
      updatedAt: new Date().toISOString(),
      status: 'failed',
      message: '未找到点击目标',
      recoveryReason: 'rule',
      submitted: false
    })
    expect(await orchestrator.runAll('catchup')).toBeNull()
    expect(execute).not.toHaveBeenCalled()
    await orchestrator.runSingle(site.id)
    expect(execute).toHaveBeenCalledOnce()
  })
  it('isolates a guided draft and schedules one next-day attempt before explicit activation', async () => {
    const { repo, execute, orchestrator } = setup()
    const draft = repo.upsertSite({
      name: '演示站',
      siteUrl: 'https://lesson.test',
      authType: 'session',
      enabled: true,
      autoCheckin: false,
      loginRule: {},
      checkinRule: { mode: 'manual', successKeywords: ['已领取'], alreadySignedKeywords: [] }
    })
    expect(draft.sessionScope).toBe('isolated')
    const request = {
      ...draft,
      loginRule: {},
      steps: [{ type: 'click' as const, text: '签到' }],
      trialRequest: { action: 'stage' as const }
    }
    expect(() => repo.upsertSite({ ...request, checkinUrl: 'https://other.test/' })).toThrow()
    const staged = repo.upsertSite({ ...request, checkinUrl: 'https://lesson.test/claim' })
    expect(staged.autoCheckin).not.toBe(false)
    await orchestrator.runAll('scheduled')
    expect(execute.mock.calls.some(([ctx]) => ctx.site.id === draft.id)).toBe(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 86400000)
      execute.mockImplementation(async (ctx) => ({
        siteId: ctx.site.id,
        siteName: ctx.site.name,
        authType: ctx.site.authType,
        submitted: true,
        status: 'success' as const,
        verification: 'action_verified' as const,
        message: 'ok',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 1,
        logs: []
      }))
      await orchestrator.runAll('scheduled')
      const verified = repo.getSitesForRenderer().find((s) => s.id === draft.id)!
      expect(verified.trial?.state).toBe('verified')
      expect(verified.autoCheckin).toBe(false)
      const approved = repo.upsertSite({
        ...verified,
        loginRule: {},
        trialRequest: { action: 'approve' }
      })
      expect(approved.checkinRule.mode).toBe('steps')
      expect(approved.autoCheckin).not.toBe(false)
      expect(approved.checkinUrl).toBe('https://lesson.test/claim')
      await repo.flushAsync()
    } finally {
      vi.useRealTimers()
    }
  })
  it('reserves one next-day trial and requires explicit approval after verified execution', async () => {
    const { repo, site, execute, orchestrator } = setup()
    const manual = repo.upsertSite({
      ...site,
      loginRule: {},
      checkinRule: { mode: 'manual', successKeywords: ['成功'], alreadySignedKeywords: [] }
    })
    const stage = {
      ...manual,
      loginRule: {},
      trialRequest: { action: 'stage' as const },
      steps: [{ type: 'click' as const, selector: '#go' }]
    }
    const staged = repo.upsertSite(stage)
    expect(staged.steps).toBeUndefined()
    expect(staged.trial?.state).toBe('pending')
    expect(() =>
      repo.upsertSite({ ...manual, loginRule: {}, trialRequest: { action: 'approve' } })
    ).toThrow()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(Date.now() + 86400000))
      execute.mockImplementationOnce(async (ctx) => ({
        siteId: ctx.site.id,
        siteName: ctx.site.name,
        authType: ctx.site.authType,
        status: 'success' as const,
        verification: 'action_verified' as const,
        submitted: true,
        message: 'ok',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 1,
        logs: []
      }))
      await orchestrator.runAll('scheduled')
      expect(execute.mock.calls[0][0].site.checkinRule.mode).toBe('steps')
      const verified = repo.getSitesForRenderer()[0]
      expect(verified.trial?.state).toBe('verified')
      expect(verified.checkinRule.mode).toBe('manual')
      await orchestrator.runAll('scheduled')
      expect(execute).toHaveBeenCalledTimes(1)
      expect(
        repo.upsertSite({ ...verified, loginRule: {}, trialRequest: { action: 'approve' } })
          .checkinRule.mode
      ).toBe('steps')
    } finally {
      vi.useRealTimers()
    }
  })
  it('remains idle and reusable when the initial checkpoint cannot be written', async () => {
    const { repo, site, execute, orchestrator } = setup()
    const write = vi.spyOn(repo, 'setRecoveryState').mockImplementationOnce(() => {
      throw new Error('disk-full')
    })
    await expect(orchestrator.runSingle(site.id)).rejects.toThrow('disk-full')
    expect(orchestrator.isRunning()).toBe(false)
    expect(execute).not.toHaveBeenCalled()
    write.mockRestore()
    await orchestrator.runSingle(site.id)
    expect(execute).toHaveBeenCalledTimes(1)
    await repo.flushAsync()
  })
  it('reconciles an in-flight legacy target instead of repeating an unknown submission', async () => {
    const { repo, site, execute, orchestrator } = setup()
    repo.setSiteDailyStatus({
      siteId: site.id,
      date: formatLocalDate(),
      status: 'checking_in',
      message: 'request sent',
      updatedAt: new Date().toISOString()
    })
    repo.setRecoveryState({
      runId: 'interrupted',
      trigger: 'scheduled',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      targets: [{ siteId: site.id }],
      completedKeys: [],
      manualQueue: []
    })
    await orchestrator.resumeInterrupted()
    expect(execute.mock.calls[0][0].recoveryOnly).toBe(true)
    expect(orchestrator.getActiveRun().manualQueue).toHaveLength(1)
    expect(repo.getDailyStatus(formatLocalDate())[site.id].status).toBe('interrupted')
    await repo.flushAsync()
  })
  it('requires reconciliation on a later run after an unknown result', async () => {
    const { repo, site, execute, orchestrator } = setup()
    repo.setSiteDailyStatus({
      siteId: site.id,
      date: formatLocalDate(),
      status: 'unverified',
      message: 'response unknown',
      updatedAt: new Date().toISOString()
    })
    await orchestrator.runSingle(site.id)
    expect(execute.mock.calls[0][0].recoveryOnly).toBe(true)
    expect(orchestrator.getActiveRun().manualQueue).toHaveLength(1)
    await repo.flushAsync()
  })
  it('preserves started phase and baseline when recovery crashes before preflight', async () => {
    const { repo, site, execute, orchestrator } = setup()
    repo.setRecoveryState({
      runId: 'old',
      trigger: 'scheduled',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      targets: [{ siteId: site.id, phase: 'started', balanceBefore: 2 }],
      completedKeys: [],
      manualQueue: []
    })
    const write = repo.setRecoveryState.bind(repo)
    const crash = vi.spyOn(repo, 'setRecoveryState').mockImplementationOnce((state) => {
      write(state)
      throw new Error('crash during recovery')
    })
    await expect(orchestrator.resumeInterrupted()).rejects.toThrow('crash during recovery')
    crash.mockRestore()
    expect(repo.getRecoveryState()?.targets[0]).toMatchObject({
      phase: 'started',
      balanceBefore: 2
    })
    await orchestrator.resumeInterrupted()
    expect(execute.mock.calls[0][0].recoveryOnly).toBe(true)
    await repo.flushAsync()
  })
  it('owns the execution lock throughout asynchronous dry-run decryption', async () => {
    const { repo, site, execute, orchestrator } = setup()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const decrypt = vi.spyOn(repo, 'decryptSitePasswordAsync').mockImplementation(async () => {
      await gate
      return 'secret'
    })
    const dryRun = orchestrator.dryRunSite({
      id: site.id,
      name: site.name,
      siteUrl: site.siteUrl,
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: site.checkinRule
    })
    try {
      expect(orchestrator.isRunning()).toBe(true)
      expect(await orchestrator.runSingle(site.id)).toBeNull()
      expect(execute).not.toHaveBeenCalled()
    } finally {
      release()
      await dryRun
      decrypt.mockRestore()
    }
    expect(execute).toHaveBeenCalledTimes(1)
    expect(orchestrator.isRunning()).toBe(false)
    await repo.flushAsync()
  })
  it('does not dispatch a dry-run after cancellation during decryption', async () => {
    const { repo, site, execute, orchestrator } = setup()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const decrypt = vi.spyOn(repo, 'decryptSitePasswordAsync').mockImplementation(async () => {
      await gate
      return 'secret'
    })
    const dryRun = orchestrator.dryRunSite({
      id: site.id,
      name: site.name,
      siteUrl: site.siteUrl,
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: site.checkinRule
    })
    orchestrator.cancel()
    release()
    expect((await dryRun).status).toBe('cancelled')
    expect(execute).not.toHaveBeenCalled()
    decrypt.mockRestore()
    expect(orchestrator.isRunning()).toBe(false)
  })
  it('runs only a selected failed account and restores only unfinished targets', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-orchestrator-recover-'))
    dirs.push(dir)
    const repo = new AppRepository(dir, { encrypt: (p) => p, decrypt: (p) => p })
    const site = repo.upsertSite({
      name: '双账号',
      siteUrl: 'https://dual.test',
      authType: 'password',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: [] },
      accounts: [
        { id: 'a', label: 'A', authType: 'password', enabled: true },
        { id: 'b', label: 'B', authType: 'password', enabled: true }
      ]
    })
    repo.setSiteDailyStatus({
      siteId: site.id,
      accountId: 'a',
      date: formatLocalDate(),
      status: 'success',
      message: 'ok',
      updatedAt: new Date().toISOString()
    })
    repo.setSiteDailyStatus({
      siteId: site.id,
      accountId: 'b',
      date: formatLocalDate(),
      status: 'failed',
      message: 'failed',
      updatedAt: new Date().toISOString()
    })
    const states: Record<IdentityProvider, IdentityState> = {
      linuxdo: { provider: 'linuxdo', status: 'authenticated' },
      github: { provider: 'github', status: 'authenticated' }
    }
    const execute = vi.fn(async (context) => ({
      siteId: context.site.id,
      siteName: context.site.name,
      accountId: context.account?.id,
      authType: context.site.authType,
      status: 'success' as const,
      message: 'ok',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1,
      logs: []
    }))
    const create = () =>
      new CheckinOrchestrator({
        repo,
        identity: {
          getStates: () => states,
          checkProvider: async (provider) => states[provider],
          markUnauthenticated: (provider) => states[provider]
        },
        runner: { executeAutoSite: execute },
        emit: () => {}
      })
    await create().runSelected([site.id], true)
    expect(execute.mock.calls.map(([ctx]) => ctx.account?.id)).toEqual(['b'])
    execute.mockClear()
    repo.setRecoveryState({
      runId: 'old',
      trigger: 'scheduled',
      date: formatLocalDate(),
      startedAt: new Date().toISOString(),
      targets: [
        { siteId: site.id, accountId: 'a', phase: 'pending' },
        { siteId: site.id, accountId: 'b', phase: 'pending' }
      ],
      completedKeys: [site.id + '::a'],
      manualQueue: []
    })
    // A pending target is retried only when the today's ledger does not already confirm it.
    repo.setSiteDailyStatus({
      siteId: site.id,
      accountId: 'b',
      date: formatLocalDate(),
      status: 'interrupted',
      message: 'interrupted',
      updatedAt: new Date().toISOString()
    })
    await create().resumeInterrupted()
    expect(execute.mock.calls.map(([ctx]) => ctx.account?.id)).toEqual(['b'])
    expect(repo.getRecoveryState()?.targets ?? []).toEqual([])
  })
})
