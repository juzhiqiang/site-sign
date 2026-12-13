import { describe, expect, it } from 'vitest'
import {
  computeOverallHealthOverview,
  computeSiteHealthSummaries
} from '../../src/shared/health-utils'
import type { RunRecord, SiteAccount, SiteConfig, SiteRunResult } from '../../src/shared/types'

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
  finishedAt: string,
  accountId?: string
): SiteRunResult {
  return {
    siteId,
    siteName: siteId,
    accountId,
    authType: 'linuxdo',
    status,
    message,
    startedAt: finishedAt,
    finishedAt,
    durationMs,
    logs: []
  }
}

function makeAccount(id: string, enabled: boolean = true): SiteAccount {
  return { id, label: `账号 ${id}`, authType: 'linuxdo', enabled }
}

function makeRun(date: string, ...results: SiteRunResult[]): RunRecord {
  return {
    id: `${date}-${results[0]?.finishedAt}`,
    trigger: 'scheduled',
    date,
    startedAt: date,
    results
  }
}

function accountResult(
  accountId: string,
  status: SiteRunResult['status'],
  finishedAt: string,
  durationMs: number = 1000
): SiteRunResult {
  return makeRes('multi', status, `${accountId}: ${status}`, durationMs, finishedAt, accountId)
}

function summarize(
  runs: RunRecord[],
  accounts: SiteAccount[] = [makeAccount('a'), makeAccount('b')]
) {
  const site = { ...makeSite('multi', '多账号站点'), accounts }
  return computeSiteHealthSummaries([site], runs, '2026-12-11', 3)[0]
}

describe('health-utils', () => {
  it('computes 7-day success rate, avg duration, consecutive failures, trend, and attention sorting', () => {
    const sites = [
      makeSite('good', '稳定站'),
      makeSite('flaky', '连败站'),
      makeSite('idle', '新站点')
    ]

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

  it('keeps an earlier account failure when another account succeeds later', () => {
    const summary = summarize([
      makeRun(
        '2026-12-11',
        accountResult('a', 'failed', '2026-12-11T09:00:00.000Z'),
        accountResult('b', 'success', '2026-12-11T10:00:00.000Z')
      )
    ])

    expect(summary.dailyTrend[2].status).toBe('fail')
    expect(summary.consecutiveFailures).toBe(1)
    expect(summary.accounts?.find((account) => account.accountId === 'a')).toMatchObject({
      accountLabel: '账号 a',
      failedRuns: 1,
      consecutiveFailures: 1,
      dailyTrend: [
        { date: '2026-12-09', status: 'none' },
        { date: '2026-12-10', status: 'none' },
        { date: '2026-12-11', status: 'fail' }
      ]
    })
  })

  it('repairs only the rerun account and requires every enabled account to complete', () => {
    const first = makeRun(
      '2026-12-11',
      accountResult('a', 'failed', '2026-12-11T09:00:00.000Z'),
      accountResult('b', 'failed', '2026-12-11T09:01:00.000Z')
    )
    const retryA = makeRun('2026-12-11', accountResult('a', 'success', '2026-12-11T10:00:00.000Z'))
    const partial = summarize([retryA, first])
    expect(partial.dailyTrend[2].status).toBe('fail')
    expect(
      partial.accounts?.find((account) => account.accountId === 'a')?.consecutiveFailures
    ).toBe(0)
    expect(
      partial.accounts?.find((account) => account.accountId === 'b')?.consecutiveFailures
    ).toBe(1)

    const repaired = summarize([
      retryA,
      first,
      makeRun('2026-12-11', accountResult('b', 'already_signed', '2026-12-11T11:00:00.000Z', 0))
    ])
    expect(repaired.dailyTrend[2].status).toBe('ok')
    expect(repaired.consecutiveFailures).toBe(0)
    expect(repaired).toMatchObject({ totalRuns: 4, successRuns: 2, failedRuns: 2, successRate: 50 })
  })

  it('warns about a missing enabled account and does not count the site as healthy', () => {
    const summary = summarize([
      makeRun('2026-12-11', accountResult('a', 'success', '2026-12-11T09:00:00.000Z'))
    ])

    expect(summary.dailyTrend.map((point) => point.status)).toEqual(['none', 'none', 'warn'])
    expect(summary.successRate).toBe(100)
    expect(summary.accounts?.find((account) => account.accountId === 'b')).toMatchObject({
      totalRuns: 0,
      successRate: null,
      avgDurationMs: null,
      consecutiveFailures: 0
    })
    expect(computeOverallHealthOverview([summary]).healthySites).toBe(0)
  })

  it.each<SiteRunResult['status']>([
    'auth_required',
    'need_manual',
    'cf_manual_required',
    'manual_opened',
    'unverified',
    'interrupted',
    'cancelled',
    'checking_in'
  ])('uses the latest %s result instead of an earlier success', (status) => {
    const summary = summarize([
      makeRun(
        '2026-12-11',
        accountResult('a', 'success', '2026-12-11T09:00:00.000Z'),
        accountResult('a', status, '2026-12-11T10:00:00.000Z'),
        accountResult('b', 'already_signed', '2026-12-11T11:00:00.000Z', 0)
      )
    ])
    expect(summary.dailyTrend[2].status).toBe('warn')
    expect(
      summary.accounts?.find((account) => account.accountId === 'a')?.dailyTrend[2].status
    ).toBe('warn')
    expect(computeOverallHealthOverview([summary]).healthySites).toBe(0)
  })

  it('prioritizes a current failure over warnings and missing accounts', () => {
    const summary = summarize(
      [
        makeRun(
          '2026-12-11',
          accountResult('a', 'failed', '2026-12-11T09:00:00.000Z'),
          accountResult('b', 'auth_required', '2026-12-11T11:00:00.000Z')
        )
      ],
      [makeAccount('a'), makeAccount('b'), makeAccount('c')]
    )
    expect(summary.dailyTrend[2].status).toBe('fail')
  })

  it('counts failure streaks independently across interleaved accounts and takes the maximum', () => {
    const summary = summarize([
      makeRun(
        '2026-12-09',
        accountResult('a', 'failed', '2026-12-09T09:00:00.000Z'),
        accountResult('b', 'success', '2026-12-09T10:00:00.000Z')
      ),
      makeRun(
        '2026-12-10',
        accountResult('a', 'failed', '2026-12-10T09:00:00.000Z'),
        accountResult('b', 'failed', '2026-12-10T10:00:00.000Z')
      ),
      makeRun(
        '2026-12-11',
        accountResult('a', 'interrupted', '2026-12-11T09:00:00.000Z'),
        accountResult('b', 'success', '2026-12-11T10:00:00.000Z')
      )
    ])

    expect(summary.consecutiveFailures).toBe(2)
    expect(summary.needsAttention).toBe(true)
    expect(summary.accounts?.map((account) => account.consecutiveFailures)).toEqual([2, 0])
    expect(summary.dailyTrend.map((point) => point.status)).toEqual(['fail', 'fail', 'warn'])
  })

  it('keeps same-day decisive attempts in failure streaks while skipping warning and cancelled attempts', () => {
    const summary = summarize(
      [
        makeRun('2026-12-09', accountResult('a', 'success', '2026-12-09T09:00:00.000Z')),
        makeRun(
          '2026-12-11',
          accountResult('a', 'failed', '2026-12-11T09:00:00.000Z'),
          accountResult('a', 'unverified', '2026-12-11T10:00:00.000Z'),
          accountResult('a', 'failed', '2026-12-11T11:00:00.000Z'),
          accountResult('a', 'cancelled', '2026-12-11T12:00:00.000Z')
        )
      ],
      [makeAccount('a')]
    )
    expect(summary.consecutiveFailures).toBe(2)
    expect(summary.dailyTrend[2].status).toBe('warn')
  })

  it('does not combine failures of different accounts into an attention-triggering streak', () => {
    const successes = [9, 10, 11, 12].flatMap((hour) => [
      accountResult('a', 'success', `2026-12-11T${hour.toString().padStart(2, '0')}:00:00.000Z`),
      accountResult('b', 'success', `2026-12-11T${hour.toString().padStart(2, '0')}:01:00.000Z`)
    ])
    const summary = summarize([
      makeRun(
        '2026-12-11',
        ...successes,
        accountResult('a', 'failed', '2026-12-11T13:00:00.000Z'),
        accountResult('b', 'failed', '2026-12-11T14:00:00.000Z')
      )
    ])
    expect(summary.successRate).toBe(80)
    expect(summary.consecutiveFailures).toBe(1)
    expect(summary.needsAttention).toBe(false)
    expect(summary.dailyTrend[2].status).toBe('fail')
  })

  it('excludes disabled account attempts from every site metric and retains safe account summaries', () => {
    const disabled = { ...makeAccount('b', false), encryptedPassword: 'must-not-be-exposed' }
    const runs = [
      makeRun('2026-12-10', accountResult('b', 'failed', '2026-12-10T10:00:00.000Z', 10000)),
      makeRun('2026-12-11', accountResult('a', 'success', '2026-12-11T09:00:00.000Z', 2000), {
        ...accountResult('b', 'failed', '2026-12-11T10:00:00.000Z', 10000),
        message: 'unauthorized_client: not authorized'
      })
    ]
    const summary = summarize(runs, [makeAccount('a'), disabled])

    expect(summary).toMatchObject({
      totalRuns: 1,
      successRuns: 1,
      failedRuns: 0,
      successRate: 100,
      avgDurationMs: 2000,
      consecutiveFailures: 0,
      needsAttention: false,
      lastRunDate: '2026-12-11',
      lastStatus: 'success'
    })
    expect(summary.lastFailureReason).toBeUndefined()
    expect(summary.lastFailureDate).toBeUndefined()
    expect(summary.lastSiteFault).toBeUndefined()
    expect(summary.dailyTrend.map((point) => point.status)).toEqual(['none', 'none', 'ok'])
    expect(summary.accounts?.find((account) => account.accountId === 'b')).toMatchObject({
      enabled: false,
      consecutiveFailures: 2
    })
    expect(JSON.stringify(summary)).not.toContain('must-not-be-exposed')
    expect(computeOverallHealthOverview([summary])).toMatchObject({
      healthySites: 1,
      attentionSites: 0,
      totalSamples: 1,
      overallSuccessRate: 100,
      avgDurationMs: 2000
    })
  })

  it('does not infer success for all-disabled accounts, unknown accounts, or ambiguous legacy records', () => {
    const runs = [
      makeRun(
        '2026-12-11',
        accountResult('a', 'success', '2026-12-11T09:00:00.000Z'),
        accountResult('removed', 'success', '2026-12-11T10:00:00.000Z'),
        makeRes('multi', 'success', '旧版站点结果', 1000, '2026-12-11T11:00:00.000Z')
      )
    ]
    const disabled = summarize(runs, [makeAccount('a', false)])
    expect(disabled).toMatchObject({ totalRuns: 0, successRate: null, avgDurationMs: null })
    expect(disabled.lastStatus).toBeUndefined()
    expect(disabled.dailyTrend.every((point) => point.status === 'none')).toBe(true)
    expect(computeOverallHealthOverview([disabled]).healthySites).toBe(0)

    const partial = summarize(runs)
    expect(partial.totalRuns).toBe(1)
    expect(partial.dailyTrend[2].status).toBe('warn')
  })

  it('keeps attempt statistics consistent and excludes cancelled duration and window-external samples', () => {
    const summary = summarize(
      [
        makeRun('2026-12-08', accountResult('a', 'success', '2026-12-08T09:00:00.000Z', 90000)),
        makeRun(
          '2026-12-11',
          accountResult('a', 'success', '2026-12-11T09:00:00.000Z', 2000),
          accountResult('a', 'failed', '2026-12-11T10:00:00.000Z', 4000),
          accountResult('a', 'auth_required', '2026-12-11T11:00:00.000Z', 0),
          accountResult('a', 'need_manual', '2026-12-11T12:00:00.000Z', 0),
          accountResult('a', 'unverified', '2026-12-11T13:00:00.000Z', 6000),
          accountResult('a', 'interrupted', '2026-12-11T14:00:00.000Z', 8000),
          accountResult('a', 'cancelled', '2026-12-11T15:00:00.000Z', 90000)
        )
      ],
      [makeAccount('a')]
    )

    expect(summary).toMatchObject({
      totalRuns: 6,
      successRuns: 1,
      failedRuns: 1,
      authBlockedRuns: 1,
      manualRuns: 1,
      successRate: 50,
      avgDurationMs: 5000,
      consecutiveFailures: 1
    })
    expect(summary.accounts?.[0]).toMatchObject({
      totalRuns: 6,
      successRate: 50,
      avgDurationMs: 5000
    })
    expect(computeOverallHealthOverview([summary])).toMatchObject({
      totalSamples: 2,
      overallSuccessRate: 50,
      avgDurationMs: 5000
    })
  })

  it('keeps warning-only and empty histories free of successful samples', () => {
    const summary = summarize([
      makeRun(
        '2026-12-11',
        accountResult('a', 'unverified', '2026-12-11T09:00:00.000Z'),
        accountResult('b', 'interrupted', '2026-12-11T10:00:00.000Z')
      )
    ])
    expect(summary).toMatchObject({ totalRuns: 2, successRuns: 0, successRate: null })
    expect(summary.dailyTrend[2].status).toBe('warn')
    expect(computeOverallHealthOverview([summary])).toMatchObject({
      trackedSites: 1,
      healthySites: 0,
      totalSamples: 0,
      overallSuccessRate: null
    })

    const empty = summarize([])
    expect(empty.accounts).toHaveLength(2)
    expect(empty.dailyTrend.every((point) => point.status === 'none')).toBe(true)
    expect(empty.successRate).toBeNull()
  })

  it.each([{ accounts: undefined }, { accounts: [] }] as Array<{
    accounts: SiteConfig['accounts']
  }>)('preserves default single-account behavior with $accounts', ({ accounts }) => {
    const site = { ...makeSite('single', '单账号站点'), accounts }
    const summary = computeSiteHealthSummaries(
      [site],
      [
        makeRun(
          '2026-12-11',
          makeRes('single', 'failed', '旧失败', 3000, '2026-12-11T09:00:00.000Z')
        ),
        makeRun(
          '2026-12-11',
          makeRes('single', 'success', '补跑成功', 1000, '2026-12-11T10:00:00.000Z')
        )
      ],
      '2026-12-11',
      1
    )[0]
    expect(summary).toMatchObject({
      totalRuns: 2,
      successRuns: 1,
      failedRuns: 1,
      successRate: 50,
      avgDurationMs: 2000,
      consecutiveFailures: 0,
      lastStatus: 'success'
    })
    expect(summary.dailyTrend).toEqual([{ date: '2026-12-11', status: 'ok' }])
    expect(summary.accounts).toHaveLength(1)
    expect(summary.accounts?.[0]).toMatchObject({ accountLabel: '单账号站点', totalRuns: 2 })
    expect(summary.accounts?.[0].accountId).toBeUndefined()
  })

  it('uses startedAt when finishedAt is absent without depending on input order', () => {
    const latest = { ...accountResult('a', 'success', '2026-12-11T11:00:00.000Z'), finishedAt: '' }
    const runs = [
      makeRun('2026-12-11', latest),
      makeRun('2026-12-11', accountResult('a', 'failed', '2026-12-11T09:00:00.000Z')),
      makeRun('2026-12-11', accountResult('b', 'already_signed', '2026-12-11T10:00:00.000Z', 0))
    ]
    const summary = summarize(runs)
    expect(summary.dailyTrend[2].status).toBe('ok')
    expect(summary.consecutiveFailures).toBe(0)
    expect(summarize([...runs].reverse())).toEqual(summary)
  })

  it('breaks consecutive failure streak from today dailyStatus when manually marked signed without double-counting', () => {
    const site = makeSite('manual-fixed', '手动标记站')
    const failedRuns: RunRecord[] = [
      makeRun(
        '2026-12-13',
        makeRes('manual-fixed', 'failed', '登录超时', 4000, '2026-12-13T09:00:00.000Z')
      ),
      makeRun(
        '2026-12-12',
        makeRes('manual-fixed', 'failed', '按钮未找到', 3000, '2026-12-12T09:00:00.000Z')
      )
    ]

    // Legacy manual mark present only in dailyStatus (newer than latest failure)
    const legacyMarked = computeSiteHealthSummaries([site], failedRuns, '2026-12-13', 7, {
      'manual-fixed': {
        siteId: 'manual-fixed',
        date: '2026-12-13',
        status: 'success',
        message: '手动确认已完成今日签到',
        updatedAt: '2026-12-13T10:00:00.000Z'
      }
    })[0]

    expect(legacyMarked.consecutiveFailures).toBe(0)
    expect(legacyMarked.successRuns).toBe(1)
    expect(legacyMarked.failedRuns).toBe(2)
    expect(legacyMarked.lastStatus).toBe('success')
    expect(legacyMarked.dailyTrend[6].status).toBe('ok')

    // When runs already includes the manual_mark record at the same timestamp, do NOT double-count
    const runsWithManual = [
      makeRun(
        '2026-12-13',
        makeRes('manual-fixed', 'success', '手动确认已完成今日签到', 0, '2026-12-13T10:00:00.000Z')
      ),
      ...failedRuns
    ]
    const recorded = computeSiteHealthSummaries([site], runsWithManual, '2026-12-13', 7, {
      'manual-fixed': {
        siteId: 'manual-fixed',
        date: '2026-12-13',
        status: 'success',
        message: '手动确认已完成今日签到',
        updatedAt: '2026-12-13T10:00:00.000Z'
      }
    })[0]
    expect(recorded.consecutiveFailures).toBe(0)
    expect(recorded.successRuns).toBe(1)
    expect(recorded.totalRuns).toBe(3)

    // Multi-account site where only account b succeeded must NOT clear account a's failure streak
    const multi = {
      ...makeSite('multi-manual', '多账号站'),
      accounts: [
        { id: 'a', label: 'A', authType: 'linuxdo' as const, enabled: true },
        { id: 'b', label: 'B', authType: 'github' as const, enabled: true }
      ]
    }
    const multiRuns: RunRecord[] = [
      makeRun(
        '2026-12-13',
        { ...makeRes('multi-manual', 'failed', 'A 失败', 1000, '2026-12-13T09:00:00.000Z'), accountId: 'a', accountLabel: 'A' },
        { ...makeRes('multi-manual', 'success', 'B 成功', 1000, '2026-12-13T09:05:00.000Z'), accountId: 'b', accountLabel: 'B' }
      ),
      makeRun(
        '2026-12-12',
        { ...makeRes('multi-manual', 'failed', 'A 失败', 1000, '2026-12-12T09:00:00.000Z'), accountId: 'a', accountLabel: 'A' }
      )
    ]
    const multiSummary = computeSiteHealthSummaries([multi], multiRuns, '2026-12-13', 7, {
      'multi-manual::a': {
        siteId: 'multi-manual',
        accountId: 'a',
        date: '2026-12-13',
        status: 'failed',
        message: 'A 失败',
        updatedAt: '2026-12-13T09:00:00.000Z'
      },
      'multi-manual::b': {
        siteId: 'multi-manual',
        accountId: 'b',
        date: '2026-12-13',
        status: 'success',
        message: 'B 成功',
        updatedAt: '2026-12-13T09:05:00.000Z'
      },
      'multi-manual': {
        siteId: 'multi-manual',
        date: '2026-12-13',
        status: 'failed',
        message: 'A 失败',
        updatedAt: '2026-12-13T09:05:00.000Z'
      }
    })[0]
    expect(multiSummary.consecutiveFailures).toBe(2)
  })
})
