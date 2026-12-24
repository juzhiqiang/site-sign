import { restorePreviousRule } from '../../src/renderer/utils/site-payload-utils'
import { diagnoseRuns } from '../../src/shared/diagnostics'
import { notificationSummary } from '../../src/shared/autonomy'
import { describe, expect, it } from 'vitest'
import { weeklyReport } from '../../src/shared/autonomy'
import type { RunRecord, SiteConfig, SiteRunResult } from '../../src/shared/types'

describe('weeklyReport', () => {
  it('freezes dispatch scope, deduplicates account days and keeps manual and uncertain evidence separate', () => {
    const result = {
      siteId: 's',
      siteName: 'S',
      accountId: 'a',
      status: 'success',
      message: 'ok',
      verification: 'balance_verified',
      balance: { delta: 1, unit: '元' }
    } as SiteRunResult
    const run = {
      date: '2026-12-23',
      trigger: 'scheduled',
      autoTargets: ['s::a', 's::b', 's::c', 's::d'],
      results: [
        result,
        {
          ...result,
          accountId: 'b',
          status: 'failed',
          message: '未找到点击目标',
          balance: undefined
        },
        { ...result, accountId: 'c', message: '幂等跳过' }
      ]
    } as RunRecord
    const report = weeklyReport(
      [],
      [run, run, { ...run, trigger: 'manual_mark', results: [result] }],
      '2026-12-24'
    )
    expect(report).toMatchObject({
      samples: 2,
      completed: 1,
      confirmed: 1,
      manual: 1,
      undispatched: 1,
      issues: { 目标缺失: 1 },
      earnings: [{ site: 'S', unit: '元', amount: 1 }]
    })
  })
  it('excludes legacy semi-automatic sites, accepts only business evidence and ignores older dates', () => {
    const site = {
      id: 's',
      enabled: true,
      authType: 'password',
      checkinRule: { mode: 'click' }
    } as SiteConfig
    const run = {
      date: '2026-12-18',
      trigger: 'catchup',
      results: [{ siteId: 's', status: 'already_signed', message: 'ok' }]
    } as RunRecord
    expect(weeklyReport([site], [run, { ...run, date: '2026-12-17' }], '2026-12-24')).toMatchObject(
      { samples: 1, confirmed: 0, completed: 1 }
    )
    site.checkinRule.mode = 'manual'
    expect(weeklyReport([site], [run], '2026-12-24').samples).toBe(0)
  })
})

it('counts all final outcomes once', () => {
  const results = [
    'success',
    'already_signed',
    'interrupted',
    'need_manual',
    'cancelled',
    'unverified',
    'failed',
    'auth_required'
  ].map((status) => ({ status })) as SiteRunResult[]
  expect(notificationSummary(results)).toEqual({
    completed: 2,
    text: '完成 2，中断 1，待人工 1，取消 1，待核实 1，失败 1，待登录 1'
  })
})

it('compares the same account and pinpoints a failed action', () => {
  const row = {
    siteId: 'site',
    status: 'failed',
    accountId: 'a',
    message: '[步骤 2/3] 未找到点击目标',
    logs: []
  } as unknown as SiteRunResult
  const runs = [
    { id: 'failure', results: [row, { ...row, accountId: 'b', status: 'success' }] },
    { id: 'ok', results: [{ ...row, status: 'success' }] }
  ] as RunRecord[]
  expect(diagnoseRuns(runs)[0]).toMatchObject({
    index: 1,
    problem: '目标缺失',
    priorId: 'ok',
    failedId: 'failure'
  })
})

it('compares only common scheduled accounts when both periods have dispatch rosters', () => {
  const row = (date: string, ids: string[]) =>
    ({
      date,
      trigger: 'scheduled',
      autoTargets: ids,
      results: ids.map((siteId) => ({ siteId, message: 'ok', status: 'success' }))
    }) as RunRecord
  const runs = [row('2026-12-22', ['a', 'b']), row('2026-12-16', ['b', 'c'])]
  for (const offset of [0, 7]) expect(weeklyReport([], runs, '2026-12-24', offset).samples).toBe(1)
})

it('drops all newer optional fields when a previous rule is restored from JSON', () => {
  const site = JSON.parse(
    JSON.stringify({
      id: 's',
      loginRule: {},
      checkinRule: { mode: 'steps' },
      steps: [{ type: 'click', selector: '#old' }],
      verify: { enabled: true },
      checkinUrl: 'https://example.test/old',
      previousRule: {
        checkinRule: { mode: 'click' },
        steps: undefined,
        verify: undefined,
        checkinUrl: undefined
      }
    })
  )
  expect(restorePreviousRule(site)).toMatchObject({
    checkinRule: { mode: 'click' },
    steps: undefined,
    verify: undefined,
    checkinUrl: undefined
  })
})
