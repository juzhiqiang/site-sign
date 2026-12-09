import { describe, expect, it } from 'vitest'
import {
  computeOverallHealthOverview,
  computeSiteHealthSummaries
} from '../../src/shared/health-utils'
import type { RunRecord, SiteConfig, SiteRunResult } from '../../src/shared/types'

function makeSite(id: string, name: string): SiteConfig {
  const now = new Date().toISOString()
  return {
    id,
    name,
    siteUrl: `https://${id}.example.com`,
    authType: 'linuxdo',
    enabled: true,
    loginRule: {},
    checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] },
    createdAt: now,
    updatedAt: now
  }
}

function makeRes(
  siteId: string,
  status: SiteRunResult['status'],
  message: string,
  durationMs: number,
  finishedAt: string
): SiteRunResult {
  return {
    siteId,
    siteName: siteId,
    authType: 'linuxdo',
    status,
    message,
    startedAt: finishedAt,
    finishedAt,
    durationMs,
    logs: []
  }
}

describe('health-utils', () => {
  it('computes 7-day success rate, avg duration, consecutive failures, trend, and attention sorting', () => {
    const sites = [makeSite('good', '稳定站'), makeSite('flaky', '连败站'), makeSite('idle', '新站点')]

    const runs: RunRecord[] = [
      // Outside 7-day window (2026-12-01 vs reference 2026-12-09) -> ignored
      {
        id: 'old',
        trigger: 'scheduled',
        date: '2026-12-01',
        startedAt: '2026-12-01T09:00:00.000Z',
        results: [makeRes('good', 'failed', '旧失败', 5000, '2026-12-01T09:00:05.000Z')]
      },
      {
        id: 'r1',
        trigger: 'scheduled',
        date: '2026-12-07',
        startedAt: '2026-12-07T09:00:00.000Z',
        results: [
          makeRes('good', 'success', '签到成功', 4000, '2026-12-07T09:00:04.000Z'),
          makeRes('flaky', 'success', '签到成功', 6000, '2026-12-07T09:00:06.000Z')
        ]
      },
      {
        id: 'r2',
        trigger: 'scheduled',
        date: '2026-12-08',
        startedAt: '2026-12-08T09:00:00.000Z',
        results: [
          makeRes('good', 'already_signed', '幂等跳过', 0, '2026-12-08T09:00:00.000Z'),
          makeRes('flaky', 'failed', '未找到签到按钮', 8000, '2026-12-08T09:00:08.000Z')
        ]
      },
      {
        id: 'r3',
        trigger: 'scheduled',
        date: '2026-12-09',
        startedAt: '2026-12-09T09:00:00.000Z',
        results: [
          makeRes('good', 'success', '签到成功', 6000, '2026-12-09T09:00:06.000Z'),
          makeRes(
            'flaky',
            'failed',
            'unauthorized_client: not authorized',
            10000,
            '2026-12-09T09:00:10.000Z'
          )
        ]
      }
    ]

    const summaries = computeSiteHealthSummaries(sites, runs, '2026-12-09', 7)
    // Attention site sorted first
    expect(summaries[0].siteId).toBe('flaky')
    expect(summaries[0].needsAttention).toBe(true)
    expect(summaries[0].consecutiveFailures).toBe(2)
    expect(summaries[0].successRate).toBe(33) // 1 / 3
    expect(summaries[0].avgDurationMs).toBe(8000) // (6000 + 8000 + 10000) / 3
    expect(summaries[0].lastFailureReason).toContain('unauthorized_client')
    expect(summaries[0].lastSiteFault?.code).toBe('unauthorized_client')
    expect(summaries[0].dailyTrend).toHaveLength(7)
    expect(summaries[0].dailyTrend[6]).toEqual({ date: '2026-12-09', status: 'fail' })

    const good = summaries.find((s) => s.siteId === 'good')!
    expect(good.needsAttention).toBe(false)
    expect(good.successRate).toBe(100)
    expect(good.avgDurationMs).toBe(5000) // excludes 0ms idempotent skip -> (4000 + 6000) / 2
    expect(good.consecutiveFailures).toBe(0)

    const idle = summaries.find((s) => s.siteId === 'idle')!
    expect(idle.successRate).toBeNull()
    expect(idle.avgDurationMs).toBeNull()
    expect(idle.needsAttention).toBe(false)

    const overview = computeOverallHealthOverview(summaries)
    expect(overview.trackedSites).toBe(2)
    expect(overview.healthySites).toBe(1)
    expect(overview.attentionSites).toBe(1)
    expect(overview.overallSuccessRate).toBe(67) // 4 / 6
  })
})
