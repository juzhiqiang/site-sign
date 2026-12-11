import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRepository } from '../../src/main/storage/repository'
import { CheckinOrchestrator } from '../../src/main/engine/checkin-orchestrator'
import { formatLocalDate } from '../../src/shared/date'
import type { IdentityProvider, IdentityState } from '../../src/shared/types'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
describe('account-level batch and recovery', () => {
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
        { siteId: site.id, accountId: 'a' },
        { siteId: site.id, accountId: 'b' }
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
