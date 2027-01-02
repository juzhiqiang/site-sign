import { describe, expect, it } from 'vitest'
import {
  aggregateSiteDailyStatus,
  classifySiteSideFault,
  collectPartitionsFromSites,
  cookieBelongsToSiteHost,
  countConsecutiveSiteFaultDays,
  formatLedgerKey,
  getCheckinExecutionSource,
  hasAutoCheckinTarget,
  hasInvalidOAuthClientId,
  isHttpOrHttpsUrl,
  isIdempotentSkip,
  isSiteAutoCompletedToday,
  isSiteCompletedToday,
  matchesSiteSearch,
  resolveSameOriginHttpUrl,
  shouldBlockHiddenRunnerResource,
  siteUsesProvider
} from '../../src/shared/site-utils'
import type { RunRecord, SiteConfig, SiteDailyStatus } from '../../src/shared/types'

const multiAccountSite: SiteConfig = {
  id: 'site-multi',
  name: '多账号测试站',
  siteUrl: 'https://multi.example.com',
  authType: 'manual',
  enabled: true,
  loginRule: {},
  checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
  accounts: [
    { id: 'a1', label: '账号一', authType: 'linuxdo', enabled: true },
    { id: 'a2', label: '账号二', authType: 'password', partition: 'persist:custom-a2', enabled: true, username: 'u2' },
    { id: 'a3', label: '停用账号', authType: 'github', enabled: false }
  ],
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z'
}

describe('site-utils multi-account & validation helpers', () => {
  it('validates http/https URLs strictly and rejects javascript/file protocols', () => {
    expect(isHttpOrHttpsUrl('https://example.com/checkin')).toBe(true)
    expect(isHttpOrHttpsUrl('http://127.0.0.1:8080')).toBe(true)
    expect(isHttpOrHttpsUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpOrHttpsUrl('file:///etc/passwd')).toBe(false)
    expect(isHttpOrHttpsUrl('not-a-url')).toBe(false)
  })

  it('evaluates auto check-in target and provider usage across enabled accounts', () => {
    expect(hasAutoCheckinTarget(multiAccountSite)).toBe(true)
    expect(siteUsesProvider(multiAccountSite, 'linuxdo')).toBe(true)
    // a3 is disabled, so github should not count
    expect(siteUsesProvider(multiAccountSite, 'github')).toBe(false)
  })

  it('keeps the check-in execution source separate from the auto-checkin schedule switch', () => {
    const customWorkflows = { mode: 'custom' as const, login: [], checkin: [], balance: [] }
    const siteWithCustomWorkflow: SiteConfig = {
      ...multiAccountSite,
      id: 'site-custom-workflow',
      autoCheckin: false,
      workflows: customWorkflows
    }

    expect(getCheckinExecutionSource(siteWithCustomWorkflow)).toBe('custom_workflow')
    expect(getCheckinExecutionSource({ ...siteWithCustomWorkflow, workflows: undefined })).toBe(
      'site_rule'
    )
    expect(
      getCheckinExecutionSource(siteWithCustomWorkflow, {
        ...multiAccountSite.accounts![0],
        workflows: { ...customWorkflows, mode: 'builtin' }
      })
    ).toBe('site_rule')
  })

  it('never masks an earlier failed account when a later account succeeds', () => {
    const ledger: Record<string, SiteDailyStatus> = {
      'site-multi::a1': {
        siteId: 'site-multi',
        accountId: 'a1',
        accountLabel: '账号一',
        date: '2026-12-08',
        status: 'failed',
        message: '按钮未找到',
        updatedAt: '2026-12-08T09:00:01.000Z'
      },
      'site-multi::a2': {
        siteId: 'site-multi',
        accountId: 'a2',
        accountLabel: '账号二',
        date: '2026-12-08',
        status: 'success',
        message: '签到成功',
        updatedAt: '2026-12-08T09:00:10.000Z',
        balance: { before: 1, after: 2, delta: 1, unit: 'USD' }
      }
    }

    const agg = aggregateSiteDailyStatus(multiAccountSite, ledger)
    expect(agg?.status).toBe('failed')
    expect(agg?.message).toContain('1/2 账号已签')
    expect(agg?.message).toContain('1 个失败')
    expect(isSiteCompletedToday(multiAccountSite, ledger)).toBe(false)
    expect(isSiteAutoCompletedToday(multiAccountSite, ledger)).toBe(false)
  })

  it('reports the weakest verification level across all completed accounts', () => {
    const base = {
      siteId: 'site-multi',
      date: '2026-12-08',
      message: '签到成功',
      updatedAt: '2026-12-08T09:00:10.000Z'
    }
    const mixed: Record<string, SiteDailyStatus> = {
      'site-multi::a1': {
        ...base,
        accountId: 'a1',
        accountLabel: '账号一',
        status: 'success',
        verification: 'action_verified',
        updatedAt: '2026-12-08T09:00:01.000Z'
      },
      'site-multi::a2': {
        ...base,
        accountId: 'a2',
        accountLabel: '账号二',
        status: 'success',
        verification: 'passive_unverified'
      }
    }
    const mixedAgg = aggregateSiteDailyStatus(multiAccountSite, mixed)
    expect(mixedAgg?.status).toBe('success')
    expect(mixedAgg?.verification).toBe('passive_unverified')

    const verified: Record<string, SiteDailyStatus> = {
      'site-multi::a1': {
        ...mixed['site-multi::a1'],
        verification: 'balance_verified'
      },
      'site-multi::a2': {
        ...mixed['site-multi::a2'],
        verification: 'action_verified'
      }
    }
    expect(aggregateSiteDailyStatus(multiAccountSite, verified)?.verification).toBe(
      'action_verified'
    )
  })

  it('marks multi-account site completed only when all enabled accounts succeed and sums balance delta', () => {
    const ledger: Record<string, SiteDailyStatus> = {
      'site-multi::a1': {
        siteId: 'site-multi',
        accountId: 'a1',
        accountLabel: '账号一',
        date: '2026-12-08',
        status: 'success',
        message: '签到成功',
        updatedAt: '2026-12-08T09:00:01.000Z',
        balance: { before: 2, after: 3, delta: 1, unit: 'USD' }
      },
      'site-multi::a2': {
        siteId: 'site-multi',
        accountId: 'a2',
        accountLabel: '账号二',
        date: '2026-12-08',
        status: 'already_signed',
        message: '今日已签',
        updatedAt: '2026-12-08T09:00:05.000Z',
        balance: { before: 5, after: 5.5, delta: 0.5, unit: 'USD' }
      }
    }

    const agg = aggregateSiteDailyStatus(multiAccountSite, ledger)
    expect(agg?.status).toBe('success')
    expect(agg?.balance).toEqual({ after: 8.5, unit: 'USD' })
    expect(isSiteCompletedToday(multiAccountSite, ledger)).toBe(true)
    expect(isSiteAutoCompletedToday(multiAccountSite, ledger)).toBe(true)
  })

  it('collects all site and account partitions for complete cache cleanup', () => {
    const isolatedSite: SiteConfig = {
      ...multiAccountSite,
      id: 'site-iso',
      authType: 'password',
      sessionScope: 'isolated',
      accounts: undefined
    }
    const partitions = collectPartitionsFromSites([multiAccountSite, isolatedSite])
    expect(partitions).toContain('persist:sitesign-linuxdo')
    expect(partitions).toContain('persist:custom-a2')
    expect(partitions).toContain('persist:sitesign-site-site-iso')
  })

  it('classifies RFC 6749 OAuth provider client faults and ignores ordinary failures', () => {
    const unauthorized = classifySiteSideFault(
      '目标站的 Linux.do OAuth 应用被服务端拒绝或配置异常 (unauthorized_client: The client is not authorized)'
    )
    expect(unauthorized).toEqual({
      code: 'unauthorized_client',
      label: '目标站 OAuth 应用异常'
    })

    const mismatch = classifySiteSideFault('redirect_uri_mismatch: invalid callback')
    expect(mismatch?.code).toBe('redirect_uri_mismatch')

    expect(classifySiteSideFault('未找到签到按钮 (#checkinBtn)')).toBeUndefined()
  })

  it('counts consecutive distinct days with site-side OAuth faults and resets after a success', () => {
    const makeRun = (
      id: string,
      date: string,
      status: 'failed' | 'success',
      faultCode?: string
    ): RunRecord => ({
      id,
      trigger: 'scheduled',
      date,
      startedAt: `${date}T09:00:00.000Z`,
      finishedAt: `${date}T09:00:05.000Z`,
      results: [
        {
          siteId: 's-fault',
          siteName: '故障站',
          authType: 'linuxdo',
          status,
          message: faultCode ? `fault (${faultCode})` : 'ok',
          startedAt: `${date}T09:00:00.000Z`,
          finishedAt: `${date}T09:00:05.000Z`,
          durationMs: 5000,
          logs: [],
          siteFault: faultCode ? { code: faultCode, label: '目标站 OAuth 应用异常' } : undefined
        }
      ]
    })

    const threeDays: RunRecord[] = [
      makeRun('r3', '2026-12-09', 'failed', 'unauthorized_client'),
      makeRun('r2b', '2026-12-08', 'failed', 'unauthorized_client'),
      makeRun('r2a', '2026-12-08', 'failed', 'unauthorized_client'),
      makeRun('r1', '2026-12-07', 'failed', 'unauthorized_client'),
      makeRun('r0', '2026-12-06', 'success')
    ]
    expect(countConsecutiveSiteFaultDays(threeDays, 's-fault')).toBe(3)

    const recovered: RunRecord[] = [
      makeRun('r4', '2026-12-10', 'success'),
      ...threeDays
    ]
    expect(countConsecutiveSiteFaultDays(recovered, 's-fault')).toBe(0)
  })

  it('detects missing or undefined OAuth client_id caused by premature SPA click while allowing valid IDs', () => {
    expect(
      hasInvalidOAuthClientId(
        'https://connect.linux.do/oauth2/authorize?response_type=code&client_id=undefined&state=abc'
      )
    ).toBe(true)
    expect(
      hasInvalidOAuthClientId(
        'https://connect.linux.do/oauth2/authorize?response_type=code&client_id=&state=abc'
      )
    ).toBe(true)
    expect(
      hasInvalidOAuthClientId(
        'https://github.com/login/oauth/authorize?client_id=null&scope=user'
      )
    ).toBe(true)
    expect(
      hasInvalidOAuthClientId(
        'https://connect.linux.do/oauth2/authorize?response_type=code&client_id=KZUecGfhhDZMVnv8UtEdhOhf9sNOhqVX&state=abc'
      )
    ).toBe(false)
    expect(hasInvalidOAuthClientId('https://connect.linux.do/oauth2/authorize')).toBe(false)
    expect(hasInvalidOAuthClientId('https://agentrouter.org/login?client_id=undefined')).toBe(false)
  })

  it('matches target site cookies across root, parent, and subdomains without touching unrelated domains', () => {
    expect(cookieBelongsToSiteHost('freegg.app', 'freegg.app')).toBe(true)
    expect(cookieBelongsToSiteHost('.freegg.app', 'freegg.app')).toBe(true)
    expect(cookieBelongsToSiteHost('api.freegg.app', 'freegg.app')).toBe(true)
    expect(cookieBelongsToSiteHost('.freegg.app', 'app.freegg.app')).toBe(true)
    expect(cookieBelongsToSiteHost('notfreegg.app', 'freegg.app')).toBe(false)
    expect(cookieBelongsToSiteHost('github.com', 'freegg.app')).toBe(false)
    expect(cookieBelongsToSiteHost('linux.do', 'freegg.app')).toBe(false)
  })

  it('matches sites across name, URL, notes, sub-account labels, and multi-token queries', () => {
    const notedSite: SiteConfig = {
      ...multiAccountSite,
      notes: '每日签到送额度'
    }
    expect(matchesSiteSearch(notedSite, '')).toBe(true)
    expect(matchesSiteSearch(notedSite, 'multi.example')).toBe(true)
    expect(matchesSiteSearch(notedSite, '账号二 u2')).toBe(true)
    expect(matchesSiteSearch(notedSite, '每日签到 多账号')).toBe(true)
    expect(matchesSiteSearch(notedSite, 'linux.do')).toBe(true)
    expect(matchesSiteSearch(notedSite, '不存在的关键词')).toBe(false)
  })

  it('blocks media and analytics beacons in hidden runner windows without ever blocking Cloudflare or site scripts', () => {
    expect(shouldBlockHiddenRunnerResource('media', 'https://cdn.example.com/promo.mp4')).toBe(true)
    expect(shouldBlockHiddenRunnerResource('font', 'https://cdn.example.com/font.woff2')).toBe(true)
    expect(
      shouldBlockHiddenRunnerResource('font', 'https://challenges.cloudflare.com/font.woff2')
    ).toBe(false)
    expect(
      shouldBlockHiddenRunnerResource('script', 'https://static.cloudflareinsights.com/beacon.min.js')
    ).toBe(true)
    expect(
      shouldBlockHiddenRunnerResource('xhr', 'https://www.google-analytics.com/g/collect')
    ).toBe(true)
    expect(
      shouldBlockHiddenRunnerResource('script', 'https://challenges.cloudflare.com/turnstile/v0/api.js')
    ).toBe(false)
    expect(
      shouldBlockHiddenRunnerResource('media', 'https://challenges.cloudflare.com/audio.mp3')
    ).toBe(false)
    expect(shouldBlockHiddenRunnerResource('mainFrame', 'https://example.com/checkin')).toBe(false)
    expect(shouldBlockHiddenRunnerResource('image', 'https://example.com/captcha.png')).toBe(false)
  })

  it('formats ledger keys, checks idempotent skips, and validates same-origin http(s) URLs', () => {
    expect(formatLedgerKey('site-1')).toBe('site-1')
    expect(formatLedgerKey('site-1', 'acct-a')).toBe('site-1::acct-a')

    expect(isIdempotentSkip({ skippedIdempotent: true, message: 'done' })).toBe(true)
    expect(isIdempotentSkip({ skippedIdempotent: false, message: '幂等跳过' })).toBe(false)
    expect(isIdempotentSkip({ message: '今日已完成签到，按状态账本幂等跳过' })).toBe(true)
    expect(isIdempotentSkip({ message: '签到成功' })).toBe(false)

    expect(resolveSameOriginHttpUrl('/api/balance', 'https://a.example.com/app')?.href).toBe(
      'https://a.example.com/api/balance'
    )
    expect(resolveSameOriginHttpUrl('https://evil.example.com/api', 'https://a.example.com')).toBe(
      undefined
    )
    expect(
      resolveSameOriginHttpUrl('https://user:pass@a.example.com/api', 'https://a.example.com')
    ).toBe(undefined)
    expect(resolveSameOriginHttpUrl('javascript:alert(1)', 'https://a.example.com')).toBe(undefined)
  })
})
