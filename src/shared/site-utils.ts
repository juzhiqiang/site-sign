import type {
  IdentityProvider,
  RunRecord,
  SiteAccount,
  SiteConfig,
  SiteDailyStatus,
  SiteFaultInfo,
  SiteRunStatus
} from './types'
import { getPartitionForSite } from './session-utils'

export function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Resolve `raw` against `baseUrl` and require http/https, identical origin, and no embedded credentials.
 */
export function resolveSameOriginHttpUrl(
  raw: string,
  baseUrl: string,
  originBaseUrl: string = baseUrl
): URL | undefined {
  if (!raw || !raw.trim()) return undefined
  try {
    const parsed = new URL(raw, baseUrl)
    const allowedOrigin = new URL(originBaseUrl).origin
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password ||
      parsed.origin !== allowedOrigin
    ) {
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}

export function normalizeUrlForDedup(raw: string): string {
  try {
    const parsed = new URL(raw.trim())
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`
  } catch {
    return raw.trim().toLowerCase()
  }
}

export function getEnabledAccounts(site: SiteConfig): SiteAccount[] {
  if (!site.accounts || site.accounts.length === 0) return []
  return site.accounts.filter((a) => a.enabled)
}

export function isSiteAutoCheckinEnabled(site: Pick<SiteConfig, 'autoCheckin'>): boolean {
  return site.autoCheckin !== false
}

export type CheckinExecutionSource = 'custom_workflow' | 'site_rule'

/**
 * The workflow mode selects the actual check-in implementation for the owner.
 * The site autoCheckin flag only controls whether the task enters scheduled or
 * batch execution and must not be folded into this decision.
 */
export function getCheckinExecutionSource(
  site: SiteConfig,
  account?: SiteAccount
): CheckinExecutionSource {
  return (account ?? site).workflows?.mode === 'custom' ? 'custom_workflow' : 'site_rule'
}

export function canAutomate(owner: SiteConfig | SiteAccount) {
  return owner.workflows?.mode === 'custom' || owner.authType !== 'manual'
}
export function isAutomatedCheckin(site: SiteConfig, account?: SiteAccount) {
  const owner = account ?? site
  return (
    getCheckinExecutionSource(site, account) === 'custom_workflow' ||
    (owner.authType !== 'manual' && site.checkinRule.mode !== 'manual')
  )
}
export function hasAutoCapableAccount(site: SiteConfig): boolean {
  if (site.accounts && site.accounts.length > 0) {
    return site.accounts.some((a) => a.enabled && canAutomate(a))
  }
  return canAutomate(site)
}

export function hasAutoCheckinTarget(site: SiteConfig): boolean {
  if (!site.enabled) return false
  if (!isSiteAutoCheckinEnabled(site)) return false
  return hasAutoCapableAccount(site)
}

export function siteUsesProvider(site: SiteConfig, provider: IdentityProvider): boolean {
  if (!site.enabled) return false
  if (site.accounts && site.accounts.length > 0) {
    return site.accounts.some((a) => a.enabled && a.authType === provider)
  }
  return site.authType === provider
}

export function formatLedgerKey(siteId: string, accountId?: string): string {
  return accountId ? `${siteId}::${accountId}` : siteId
}

/**
 * 判断执行结果或当日状态是否为“当日幂等跳过”。
 * 优先读取结构化布尔字段 `skippedIdempotent`，兼容旧版本历史 JSON 中仅保留文案的记录。
 */
export function isIdempotentSkip(record: {
  skippedIdempotent?: boolean
  message?: string
}): boolean {
  if (typeof record.skippedIdempotent === 'boolean') return record.skippedIdempotent
  return typeof record.message === 'string' && record.message.includes('幂等跳过')
}

export function isDoneStatus(status?: SiteRunStatus): boolean {
  return status === 'success' || status === 'already_signed'
}

export function isSiteCompletedToday(
  site: SiteConfig,
  dailyStatus: Record<string, SiteDailyStatus>
): boolean {
  const enabledAccounts = getEnabledAccounts(site)
  if (enabledAccounts.length > 0) {
    return enabledAccounts.every((acct) =>
      isDoneStatus(dailyStatus[formatLedgerKey(site.id, acct.id)]?.status)
    )
  }
  return isDoneStatus(dailyStatus[site.id]?.status)
}

export function isSiteAutoCompletedToday(
  site: SiteConfig,
  dailyStatus: Record<string, SiteDailyStatus>
): boolean {
  const enabledAutoAccounts = getEnabledAccounts(site).filter(canAutomate)
  if (site.accounts && site.accounts.length > 0) {
    if (enabledAutoAccounts.length === 0) return true
    return enabledAutoAccounts.every((acct) =>
      isDoneStatus(dailyStatus[formatLedgerKey(site.id, acct.id)]?.status)
    )
  }
  if (!canAutomate(site)) return true
  return isDoneStatus(dailyStatus[site.id]?.status)
}

const ACTIVE_RUNNING_STATUSES: SiteRunStatus[] = [
  'checking_auth',
  'navigating',
  'cf_waiting',
  'logging_in',
  'checking_in'
]

/**
 * Compute an honest aggregate SiteDailyStatus for a site across its enabled accounts
 * so a later succeeding account never hides an earlier failing or blocked account.
 */
export function aggregateSiteDailyStatus(
  site: SiteConfig,
  dailyStatus: Record<string, SiteDailyStatus>
): SiteDailyStatus | undefined {
  const enabledAccounts = getEnabledAccounts(site)
  if (enabledAccounts.length === 0) {
    return dailyStatus[site.id]
  }

  const records: Array<{ account: SiteAccount; record?: SiteDailyStatus }> = enabledAccounts.map(
    (account) => ({
      account,
      record: dailyStatus[formatLedgerKey(site.id, account.id)]
    })
  )

  const populated = records.map((r) => r.record).filter((r): r is SiteDailyStatus => Boolean(r))

  if (populated.length === 0) {
    return dailyStatus[site.id]
  }

  const latest = populated.reduce((acc, cur) => (cur.updatedAt > acc.updatedAt ? cur : acc))

  const total = enabledAccounts.length
  const doneCount = records.filter((r) => isDoneStatus(r.record?.status)).length
  const failedItems = records.filter((r) => r.record?.status === 'failed')
  const authItems = records.filter((r) => r.record?.status === 'auth_required')
  const manualItems = records.filter((r) => r.record?.status === 'need_manual')
  const cfManualItem = records.find((r) => r.record?.status === 'cf_manual_required')
  const runningItem = records.find(
    (r) => r.record && ACTIVE_RUNNING_STATUSES.includes(r.record.status)
  )
  const cancelledItems = records.filter((r) => r.record?.status === 'cancelled')

  let status: SiteRunStatus
  let message: string

  if (cfManualItem?.record) {
    status = 'cf_manual_required'
    message = `${cfManualItem.account.label}: ${cfManualItem.record.message}`
  } else if (runningItem?.record) {
    status = runningItem.record.status
    message = `${runningItem.account.label}: ${runningItem.record.message}`
  } else if (doneCount === total) {
    const allAlready = records.every((r) => r.record?.status === 'already_signed')
    status = allAlready ? 'already_signed' : 'success'
    message = `全部 ${total} 个账号已完成签到`
  } else if (failedItems.length > 0) {
    status = 'failed'
    const firstErr = failedItems[0]
    message = `${doneCount}/${total} 账号已签，${failedItems.length} 个失败 (${firstErr.account.label}: ${firstErr.record?.message ?? ''})`
  } else if (authItems.length > 0) {
    status = 'auth_required'
    message = `${doneCount}/${total} 账号已签，${authItems.length} 个待登录跳过`
  } else if (manualItems.length > 0) {
    status = 'need_manual'
    message = `${doneCount}/${total} 账号已签，${manualItems.length} 个待人工接力`
  } else if (cancelledItems.length > 0) {
    status = 'cancelled'
    message = `${doneCount}/${total} 账号已签，其余已取消`
  } else {
    const pending = populated.find((r) => !isDoneStatus(r.status))
    status = pending?.status ?? 'idle'
    message = `${doneCount}/${total} 账号已签 · ${pending?.message ?? '仍有账号未执行'}`
  }

  // Sum current balance readings when units are consistent
  const balanceItems = populated
    .map((r) => r.balance)
    .filter((b): b is NonNullable<SiteDailyStatus['balance']> => Boolean(b))
  let aggregatedBalance: SiteDailyStatus['balance']
  if (balanceItems.length > 0) {
    const units = new Set(balanceItems.map((b) => b.unit || ''))
    if (units.size === 1) {
      const readings = balanceItems
        .map((b) => b.after ?? b.before)
        .filter((value): value is number => typeof value === 'number')
      if (readings.length > 0) {
        const current = Number(readings.reduce((a, b) => a + b, 0).toFixed(4))
        aggregatedBalance = {
          after: current,
          unit: balanceItems[0].unit
        }
      }
    }
  }

  const firstSiteFault = failedItems.map((f) => f.record?.siteFault).find(Boolean)
  const verificationRank: Record<string, number> = {
    passive_unverified: 1,
    action_verified: 2,
    balance_verified: 3
  }
  const verificationLevels = [
    undefined,
    'passive_unverified',
    'action_verified',
    'balance_verified'
  ] as const
  const completedRecords = records
    .map((r) => r.record)
    .filter((r): r is SiteDailyStatus => Boolean(r && isDoneStatus(r.status)))
  const weakestRank =
    doneCount === total && completedRecords.length > 0
      ? Math.min(...completedRecords.map((r) => verificationRank[r.verification ?? ''] ?? 0))
      : undefined
  const verification = weakestRank === undefined ? undefined : verificationLevels[weakestRank]

  return {
    siteId: site.id,
    date: latest.date,
    status,
    message,
    updatedAt: latest.updatedAt,
    balance: aggregatedBalance,
    siteFault: firstSiteFault,
    verification
  }
}

const SITE_SIDE_FAULT_PATTERNS: ReadonlyArray<{ code: string; label: string; re: RegExp }> = [
  {
    code: 'unauthorized_client',
    label: '目标站 OAuth 应用异常',
    re: /unauthorized_client|not authorized to request an authorization code/i
  },
  {
    code: 'invalid_client',
    label: '目标站 OAuth 客户端无效',
    re: /invalid_client|client.*not found|无效的客户端/i
  },
  {
    code: 'redirect_uri_mismatch',
    label: '目标站 OAuth 回调地址异常',
    re: /redirect_uri_mismatch|redirect uri.*mismatch|回调地址不匹配/i
  },
  {
    code: 'invalid_scope',
    label: '目标站 OAuth 权限范围异常',
    re: /invalid_scope/i
  }
]

export function classifySiteSideFault(message: string): SiteFaultInfo | undefined {
  if (!message) return undefined
  for (const item of SITE_SIDE_FAULT_PATTERNS) {
    if (item.re.test(message)) {
      return { code: item.code, label: item.label }
    }
  }
  return undefined
}

/**
 * Count how many consecutive distinct dates (ending with the site's latest run)
 * ended in a site-side OAuth fault, stopping as soon as a non-fault day is encountered.
 */
export function countConsecutiveSiteFaultDays(runs: RunRecord[], siteId: string): number {
  const byDate = new Map<string, { hasFault: boolean; hasHealthy: boolean }>()
  for (const run of runs) {
    for (const res of run.results) {
      if (res.siteId !== siteId) continue
      const entry = byDate.get(run.date) ?? { hasFault: false, hasHealthy: false }
      const fault =
        res.siteFault ?? (res.status === 'failed' ? classifySiteSideFault(res.message) : undefined)
      if (fault) {
        entry.hasFault = true
      } else if (res.status === 'success' || res.status === 'already_signed') {
        entry.hasHealthy = true
      }
      byDate.set(run.date, entry)
    }
  }
  const sortedDates = [...byDate.keys()].sort((a, b) => (b > a ? 1 : b < a ? -1 : 0))
  let count = 0
  for (const date of sortedDates) {
    const info = byDate.get(date)!
    if (info.hasHealthy || !info.hasFault) break
    count += 1
  }
  return count
}

export function collectPartitionsFromSites(sites: SiteConfig[]): string[] {
  const set = new Set<string>()
  for (const site of sites) {
    set.add(getPartitionForSite(site))
    if (site.accounts) {
      for (const account of site.accounts) {
        set.add(getPartitionForSite(site, account))
      }
    }
  }
  return [...set]
}

/**
 * Detect OAuth authorize URLs launched before a target SPA finished hydrating
 * its public OAuth client configuration (e.g. New-API clicking "Continue with LinuxDO"
 * while localStorage.status is still empty, producing `client_id=undefined` or empty `client_id`).
 */
export function hasInvalidOAuthClientId(url: string): boolean {
  try {
    const parsed = new URL(url)
    const lowerPath = parsed.pathname.toLowerCase()
    if (!lowerPath.includes('/oauth/authorize') && !lowerPath.includes('/oauth2/authorize')) {
      return false
    }
    if (!parsed.searchParams.has('client_id')) return false
    const cid = (parsed.searchParams.get('client_id') ?? '').trim().toLowerCase()
    return cid === '' || cid === 'undefined' || cid === 'null'
  } catch {
    return false
  }
}

/**
 * Determine whether a cookie's domain belongs to the target site host (same host,
 * parent domain cookie like `.freegg.app`, or child subdomain like `api.freegg.app`),
 * strictly respecting dot boundaries so unrelated domains (e.g. `github.com`, `linux.do`,
 * `notfreegg.app`) are never matched.
 */
export function cookieBelongsToSiteHost(cookieDomain: string, siteHostname: string): boolean {
  const c = (cookieDomain || '').trim().toLowerCase().replace(/^\./, '')
  const h = (siteHostname || '').trim().toLowerCase().replace(/^\./, '')
  if (!c || !h) return false
  if (c === h) return true
  if (h.endsWith(`.${c}`)) return true
  if (c.endsWith(`.${h}`)) return true
  return false
}

const AUTH_SEARCH_ALIASES: Record<SiteConfig['authType'], string> = {
  linuxdo: 'linuxdo linux.do',
  github: 'github',
  password: 'password 账密 账号密码',
  session: 'session 会话 引导 演示',
  manual: 'manual 手动 手动签到'
}

/**
 * Multi-token case-insensitive quick search across site name, URLs, notes,
 * credentials username, sub-accounts, and auth type aliases.
 */
export function matchesSiteSearch(
  site: SiteConfig,
  rawQuery: string,
  extraSearchText?: string
): boolean {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true

  const haystackParts: string[] = [
    site.name,
    site.siteUrl,
    site.checkinUrl ?? '',
    site.loginUrl ?? '',
    site.notes ?? '',
    site.loginRule.username ?? '',
    AUTH_SEARCH_ALIASES[site.authType] ?? site.authType,
    site.autoCheckin === false ? '不自动 不参与自动签到' : '',
    extraSearchText ?? ''
  ]

  if (site.accounts) {
    for (const acct of site.accounts) {
      haystackParts.push(acct.label, acct.username ?? '', AUTH_SEARCH_ALIASES[acct.authType] ?? '')
    }
  }

  const haystack = haystackParts.join(' ').toLowerCase()
  return tokens.every((tok) => haystack.includes(tok))
}

const TRACKER_ANALYTICS_HOSTS = new Set([
  'static.cloudflareinsights.com',
  'www.google-analytics.com',
  'analytics.google.com',
  'www.googletagmanager.com',
  'hm.baidu.com',
  's4.cnzz.com',
  's9.cnzz.com'
])

/**
 * Decide whether a network request inside a HIDDEN background runner window can be
 * safely aborted to save bandwidth, CPU, and RAM without ever impacting Cloudflare
 * Turnstile, OAuth, or site scripts/layout.
 */
export function shouldBlockHiddenRunnerResource(resourceType: string, url: string): boolean {
  if (!url) return false
  const lowerUrl = url.toLowerCase()
  if (lowerUrl.includes('challenges.cloudflare.com')) return false
  if (resourceType === 'media' || resourceType === 'font') return true
  if (resourceType === 'mainFrame' || resourceType === 'subFrame') return false
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (TRACKER_ANALYTICS_HOSTS.has(host)) return true
  } catch {
    return false
  }
  return false
}
