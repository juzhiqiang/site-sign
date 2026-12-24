import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { recordManualCompletion } from '../../src/main/engine/manual-completion'
import { AppRepository } from '../../src/main/storage/repository'
import type { SecretCipher } from '../../src/main/storage/secrets'
import { formatLocalDate } from '../../src/shared/date'
import { computeSiteHealthSummaries } from '../../src/shared/health-utils'
import type { LiveProgressEvent } from '../../src/shared/types'

const mockCipher: SecretCipher = {
  encrypt: (plain) => `mock:${plain}`,
  decrypt: (enc) => (enc.startsWith('mock:') ? enc.slice(5) : enc)
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-manual-mark-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('recordManualCompletion', () => {
  it('writes both dailyStatus and a manual_mark RunRecord so failure streaks stay reset today and on later days', () => {
    const repo = new AppRepository(makeTempDir(), mockCipher)
    const site = repo.upsertSite({
      name: '连败手动站',
      siteUrl: 'https://manual-streak.example.com',
      authType: 'manual',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] }
    })

    const today = formatLocalDate()
    const failAt1 = new Date(Date.now() - 120_000).toISOString()
    const failAt2 = new Date(Date.now() - 60_000).toISOString()
    repo.addRun({
      id: 'fail-1',
      trigger: 'manual_single',
      date: today,
      startedAt: failAt1,
      finishedAt: failAt1,
      results: [
        {
          siteId: site.id,
          siteName: site.name,
          authType: 'manual',
          status: 'failed',
          message: '第一次失败',
          startedAt: failAt1,
          finishedAt: failAt1,
          durationMs: 1200,
          logs: []
        }
      ]
    })
    repo.addRun({
      id: 'fail-2',
      trigger: 'manual_single',
      date: today,
      startedAt: failAt2,
      finishedAt: failAt2,
      results: [
        {
          siteId: site.id,
          siteName: site.name,
          authType: 'manual',
          status: 'failed',
          message: '第二次失败',
          startedAt: failAt2,
          finishedAt: failAt2,
          durationMs: 1200,
          logs: []
        }
      ]
    })

    expect(
      computeSiteHealthSummaries(repo.getSitesForRenderer(), repo.getRuns(), today, 7)[0]
        .consecutiveFailures
    ).toBe(2)

    const emitted: LiveProgressEvent[] = []
    const removeFromManualQueue = vi.fn()
    const onTrayRefresh = vi.fn()

    const { runRecord } = recordManualCompletion({
      repo,
      orchestrator: {
        removeFromManualQueue,
        getActiveRun: () => ({
          running: false,
          currentStatus: 'idle',
          total: 0,
          completed: 0,
          skippedAuth: 0,
          skippedByProvider: { linuxdo: [], github: [] },
          readyToResumeProviders: [],
          manualQueue: []
        })
      },
      emit: (ev) => emitted.push(ev),
      onTrayRefresh,
      siteId: site.id,
      status: 'success',
      message: '手动确认已完成今日签到'
    })

    expect(runRecord?.trigger).toBe('manual_mark')
    expect(removeFromManualQueue).toHaveBeenCalledWith(site.id, undefined)
    expect(onTrayRefresh).toHaveBeenCalledTimes(1)
    expect(emitted).toHaveLength(1)
    expect(emitted[0].runRecord?.id).toBe(runRecord?.id)
    expect(repo.getDailyStatus(today)[site.id].status).toBe('success')

    // Today's streak is reset to 0 without relying on dailyStatus alone
    const healthToday = computeSiteHealthSummaries(
      repo.getSitesForRenderer(),
      repo.getRuns(),
      today,
      7,
      repo.getDailyStatus(today)
    )[0]
    expect(healthToday.consecutiveFailures).toBe(0)
    expect(healthToday.successRuns).toBe(1)

    // Next day (empty dailyStatus) STILL remembers the manual completion in runs
    const [y, m, d] = today.split('-').map(Number)
    const nextDayDate = new Date(y, m - 1, d + 1)
    const tomorrow = `${nextDayDate.getFullYear()}-${String(nextDayDate.getMonth() + 1).padStart(2, '0')}-${String(nextDayDate.getDate()).padStart(2, '0')}`
    const healthTomorrow = computeSiteHealthSummaries(
      repo.getSitesForRenderer(),
      repo.getRuns(),
      tomorrow,
      7,
      {}
    )[0]
    expect(healthTomorrow.consecutiveFailures).toBe(0)
  })

  it('records per-account completion when marking a multi-account site signed', () => {
    const repo = new AppRepository(makeTempDir(), mockCipher)
    const site = repo.upsertSite({
      name: '多账号手动站',
      siteUrl: 'https://multi-manual.example.com',
      authType: 'linuxdo',
      enabled: true,
      loginRule: {},
      checkinRule: { mode: 'manual', successKeywords: [], alreadySignedKeywords: [] },
      accounts: [
        { id: 'acct-1', label: '主号', authType: 'linuxdo', enabled: true },
        { id: 'acct-2', label: '小号', authType: 'github', enabled: true },
        { id: 'acct-off', label: '停用号', authType: 'github', enabled: false }
      ]
    })

    const today = formatLocalDate()
    for (const i of [1, 2]) {
      const ts = new Date(Date.now() - (3 - i) * 60_000).toISOString()
      repo.addRun({
        id: `multi-fail-${i}`,
        trigger: 'manual_single',
        date: today,
        startedAt: ts,
        finishedAt: ts,
        results: [
          {
            siteId: site.id,
            siteName: site.name,
            accountId: 'acct-1',
            accountLabel: '主号',
            authType: 'linuxdo',
            status: 'failed',
            message: '失败',
            startedAt: ts,
            finishedAt: ts,
            durationMs: 500,
            logs: []
          }
        ]
      })
    }

    const params: Parameters<typeof recordManualCompletion>[0] = {
      repo,
      orchestrator: {
        removeFromManualQueue: vi.fn(),
        getActiveRun: () => ({
          running: false,
          currentStatus: 'idle',
          total: 0,
          completed: 0,
          skippedAuth: 0,
          skippedByProvider: { linuxdo: [], github: [] },
          readyToResumeProviders: [],
          manualQueue: []
        })
      },
      emit: vi.fn(),
      onTrayRefresh: vi.fn(),
      siteId: site.id,
      status: 'success',
      message: '手动确认已完成今日签到'
    }
    expect(() => recordManualCompletion(params)).toThrow(/账号/)
    const { runRecord } = recordManualCompletion({ ...params, accountId: 'acct-1' })
    expect(runRecord?.results.map((r) => r.accountId)).toEqual(['acct-1'])
    expect(repo.getDailyStatus(today)[site.id]?.status).not.toBe('success')
    expect(repo.getDailyStatus(today)[site.id + '::acct-2']).toBeUndefined()
    recordManualCompletion({ ...params, accountId: 'acct-2' })
    expect(repo.getDailyStatus(today)[`${site.id}::acct-1`].status).toBe('success')
    expect(repo.getDailyStatus(today)[site.id].status).toBe('success')

    const health = computeSiteHealthSummaries(
      repo.getSitesForRenderer(),
      repo.getRuns(),
      today,
      7,
      repo.getDailyStatus(today)
    )[0]
    expect(health.consecutiveFailures).toBe(0)
  })
})
