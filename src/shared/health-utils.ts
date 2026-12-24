import { classifySiteSideFault } from './site-utils'
import type {
  RunRecord,
  SiteConfig,
  SiteDailyStatus,
  SiteFaultInfo,
  SiteRunResult
} from './types'

export type DailyTrendStatus = 'ok' | 'fail' | 'warn' | 'none'

export interface DailyTrendPoint {
  date: string
  status: DailyTrendStatus
}

interface HealthMetrics {
  /** Total non-cancelled attempts within the window */
  totalRuns: number
  successRuns: number
  failedRuns: number
  authBlockedRuns: number
  manualRuns: number
  /** Percentage 0..100 over decisive (success + failed) attempts, or null when no samples */
  successRate: number | null
  /** Average execution duration in ms across positive-duration samples, or null */
  avgDurationMs: number | null
  /** Consecutive failures counting backward from the most recent decisive result */
  consecutiveFailures: number
  lastRunDate?: string
  lastStatus?: SiteRunResult['status']
  lastFailureReason?: string
  lastFailureDate?: string
  lastSiteFault?: SiteFaultInfo
  /** Highlight sites with repeated failures, low success rate, or site-side OAuth faults */
  needsAttention: boolean
  dailyTrend: DailyTrendPoint[]
}

export interface AccountHealthSummary extends HealthMetrics {
  /** Omitted for the legacy site-level default account */
  accountId?: string
  accountLabel: string
  authType: SiteConfig['authType']
  enabled: boolean
}

export interface SiteHealthSummary extends HealthMetrics {
  siteId: string
  siteName: string
  authType: SiteConfig['authType']
  enabled: boolean
  /** Includes disabled accounts for display; only enabled accounts contribute to site metrics */
  accounts?: AccountHealthSummary[]
}

export interface OverallHealthOverview {
  trackedSites: number
  healthySites: number
  attentionSites: number
  totalSamples: number
  overallSuccessRate: number | null
  avgDurationMs: number | null
}

const zhCnCollator = new Intl.Collator('zh-CN')

export function buildRecentDateList(referenceDate: string, windowDays: number): string[] {
  const days = Math.max(1, Math.floor(windowDays))
  const parts = referenceDate.split('-').map((n) => Number(n))
  const base =
    parts.length === 3 && parts.every((n) => !Number.isNaN(n))
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date()

  const list: string[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    list.push(`${y}-${m}-${day}`)
  }
  return list
}

interface HealthEntry {
  date: string
  res: SiteRunResult
}

/** Entries must be sorted newest-first. Rates count attempts; trends use only each day's latest. */
function computeHealthMetrics(
  entries: HealthEntry[],
  dates: string[],
  accountFailureStreak?: number
): HealthMetrics {
  let totalRuns = 0
  let successRuns = 0
  let failedRuns = 0
  let authBlockedRuns = 0
  let manualRuns = 0
  let durationSum = 0
  let durationCount = 0

  let lastFailureReason: string | undefined
  let lastFailureDate: string | undefined
  let lastSiteFault: SiteFaultInfo | undefined

  const perDateStatus = new Map<string, DailyTrendStatus>()

  for (const { date, res } of entries) {
    if (!perDateStatus.has(date)) {
      perDateStatus.set(
        date,
        res.status === 'success' || res.status === 'already_signed'
          ? 'ok'
          : res.status === 'failed'
            ? 'fail'
            : 'warn'
      )
    }
    if (res.status === 'cancelled') continue
    totalRuns += 1

    if (res.durationMs > 0) {
      durationSum += res.durationMs
      durationCount += 1
    }

    if (res.status === 'success' || res.status === 'already_signed') {
      successRuns += 1
    } else if (res.status === 'failed') {
      failedRuns += 1
      if (!lastFailureReason) {
        lastFailureReason = res.message
        lastFailureDate = date
      }
      const fault = res.siteFault ?? classifySiteSideFault(res.message)
      if (fault && !lastSiteFault) {
        lastSiteFault = fault
      }
    } else if (res.status === 'auth_required') {
      authBlockedRuns += 1
    } else if (
      res.status === 'need_manual' ||
      res.status === 'cf_manual_required' ||
      res.status === 'manual_opened'
    ) {
      manualRuns += 1
    }
  }

  // Site aggregates supply the maximum account streak; never join failures across accounts.
  let consecutiveFailures = accountFailureStreak ?? 0
  if (accountFailureStreak === undefined) {
    for (const { res } of entries) {
      if (res.status === 'failed') {
        consecutiveFailures += 1
      } else if (res.status === 'success' || res.status === 'already_signed') {
        break
      }
    }
  }

  const decisiveTotal = successRuns + failedRuns
  const successRate = decisiveTotal > 0 ? Math.round((successRuns / decisiveTotal) * 100) : null
  const avgDurationMs = durationCount > 0 ? Math.round(durationSum / durationCount) : null

  const needsAttention =
    consecutiveFailures >= 2 || (successRate !== null && successRate < 60) || Boolean(lastSiteFault)

  const dailyTrend: DailyTrendPoint[] = dates.map((date) => ({
    date,
    status: perDateStatus.get(date) ?? 'none'
  }))

  return {
    totalRuns,
    successRuns,
    failedRuns,
    authBlockedRuns,
    manualRuns,
    successRate,
    avgDurationMs,
    consecutiveFailures,
    lastRunDate: entries[0]?.date,
    lastStatus: entries[0]?.res.status,
    lastFailureReason,
    lastFailureDate,
    lastSiteFault,
    needsAttention,
    dailyTrend
  }
}

export function computeSiteHealthSummaries(
  sites: SiteConfig[],
  runs: RunRecord[],
  referenceDate: string,
  windowDays: number = 7,
  dailyStatus?: Record<string, SiteDailyStatus>
): SiteHealthSummary[] {
  const dates = buildRecentDateList(referenceDate, windowDays)
  const dateSet = new Set(dates)

  // Group results per site within the date window, sorted newest-first by finishedAt/startedAt.
  const entriesBySite = new Map<string, HealthEntry[]>()
  for (const run of runs) {
    if (!dateSet.has(run.date)) continue
    for (const res of run.results) {
      let bucket = entriesBySite.get(res.siteId)
      if (!bucket) {
        bucket = []
        entriesBySite.set(res.siteId, bucket)
      }
      bucket.push({ date: run.date, res })
    }
  }
  const sortNewestFirst = (list: HealthEntry[]): void => {
    list.sort((a, b) => {
      const timeA = a.res.finishedAt || a.res.startedAt || a.date
      const timeB = b.res.finishedAt || b.res.startedAt || b.date
      return timeB > timeA ? 1 : timeB < timeA ? -1 : 0
    })
  }
  for (const bucket of entriesBySite.values()) {
    sortNewestFirst(bucket)
  }

  const summaries: SiteHealthSummary[] = sites.map((site) => {
    const entries = entriesBySite.get(site.id) ?? []
    const entriesByAccount = new Map<string | undefined, HealthEntry[]>()
    for (const entry of entries) {
      let bucket = entriesByAccount.get(entry.res.accountId)
      if (!bucket) {
        bucket = []
        entriesByAccount.set(entry.res.accountId, bucket)
      }
      bucket.push(entry)
    }

    // Copy only safe metadata. A non-empty account list never falls back to the default account.
    const accountMetadata =
      site.accounts && site.accounts.length > 0
        ? site.accounts.map((account) => ({
            accountId: account.id,
            accountLabel: account.label,
            authType: account.authType,
            enabled: account.enabled
          }))
        : [
            {
              accountId: undefined,
              accountLabel: site.name,
              authType: site.authType,
              enabled: true
            }
          ]

    const effectiveEntriesByAccount = new Map<string | undefined, HealthEntry[]>()
    const accounts: AccountHealthSummary[] = accountMetadata.map((account) => {
      const accountEntries = [...(entriesByAccount.get(account.accountId) ?? [])]
      if (dailyStatus) {
        const ledgerKey = account.accountId ? `${site.id}::${account.accountId}` : site.id
        const accountDaily = dailyStatus[ledgerKey]
        const siteDaily = account.accountId ? dailyStatus[site.id] : undefined
        const isDoneDaily = (entry?: SiteDailyStatus): boolean =>
          Boolean(
            entry &&
              entry.date === referenceDate &&
              (entry.status === 'success' || entry.status === 'already_signed')
          )
        // Prefer per-account daily status; fall back to site-level daily status only when the
        // aggregate itself is confirmed done (never masking an unresolved/failed sibling account).
        const candidateDaily =
          accountDaily && isDoneDaily(accountDaily)
            ? accountDaily
            : siteDaily &&
                isDoneDaily(siteDaily) &&
                (!accountDaily || accountDaily.updatedAt <= siteDaily.updatedAt)
              ? siteDaily
              : undefined

        if (candidateDaily) {
          const latestRun = accountEntries[0]
          const latestRunTime = latestRun
            ? latestRun.res.finishedAt || latestRun.res.startedAt || latestRun.date
            : ''
          const dailyTime = candidateDaily.updatedAt || referenceDate
          // Only synthesize when no run entry at or after dailyTime exists (prevents double-counting).
          if (!latestRun || latestRunTime < dailyTime) {
            accountEntries.unshift({
              date: referenceDate,
              res: {
                siteId: site.id,
                siteName: site.name,
                accountId: account.accountId,
                accountLabel: account.accountId ? account.accountLabel : undefined,
                authType: account.authType,
                status: candidateDaily.status,
                message: candidateDaily.message,
                startedAt: dailyTime,
                finishedAt: dailyTime,
                durationMs: candidateDaily.durationMs ?? 0,
                logs: []
              }
            })
          }
        }
      }
      effectiveEntriesByAccount.set(account.accountId, accountEntries)
      return {
        ...account,
        ...computeHealthMetrics(accountEntries, dates)
      }
    })
    const enabledAccounts = accounts.filter((account) => account.enabled)
    const enabledEntries: HealthEntry[] = []
    for (const account of enabledAccounts) {
      const list = effectiveEntriesByAccount.get(account.accountId)
      if (list) enabledEntries.push(...list)
    }
    sortNewestFirst(enabledEntries)

    const consecutiveFailures = Math.max(
      0,
      ...enabledAccounts.map((account) => account.consecutiveFailures)
    )
    const metrics = computeHealthMetrics(enabledEntries, dates, consecutiveFailures)
    const dailyTrend: DailyTrendPoint[] = dates.map((date, index) => {
      const statuses = enabledAccounts.map((account) => account.dailyTrend[index].status)
      const status: DailyTrendStatus = statuses.every((value) => value === 'none')
        ? 'none'
        : statuses.includes('fail')
          ? 'fail'
          : statuses.every((value) => value === 'ok')
            ? 'ok'
            : 'warn'
      return { date, status }
    })

    return {
      ...metrics,
      siteId: site.id,
      siteName: site.name,
      authType: site.authType,
      enabled: site.enabled,
      accounts,
      needsAttention:
        metrics.needsAttention || enabledAccounts.some((account) => account.needsAttention),
      dailyTrend
    }
  })

  // Sort: needsAttention first, then higher consecutiveFailures, then lower successRate, then name
  return summaries.sort((a, b) => {
    if (a.needsAttention !== b.needsAttention) return a.needsAttention ? -1 : 1
    if (a.consecutiveFailures !== b.consecutiveFailures) {
      return b.consecutiveFailures - a.consecutiveFailures
    }
    const rateA = a.successRate ?? 101
    const rateB = b.successRate ?? 101
    if (rateA !== rateB) return rateA - rateB
    return zhCnCollator.compare(a.siteName, b.siteName)
  })
}

export function computeOverallHealthOverview(
  summaries: SiteHealthSummary[]
): OverallHealthOverview {
  let trackedSites = 0
  let healthySites = 0
  let attentionSites = 0
  let totalSuccess = 0
  let totalDecisive = 0
  let durationWeightedSum = 0
  let durationSites = 0

  for (const item of summaries) {
    if (item.totalRuns > 0) trackedSites += 1
    if (item.needsAttention) {
      attentionSites += 1
    } else if (item.successRate !== null && item.successRate >= 80) {
      let latestNonEmptyStatus: DailyTrendStatus | undefined
      for (let i = item.dailyTrend.length - 1; i >= 0; i -= 1) {
        if (item.dailyTrend[i].status !== 'none') {
          latestNonEmptyStatus = item.dailyTrend[i].status
          break
        }
      }
      if (latestNonEmptyStatus === 'ok') {
        healthySites += 1
      }
    }
    totalSuccess += item.successRuns
    totalDecisive += item.successRuns + item.failedRuns
    if (item.avgDurationMs !== null) {
      durationWeightedSum += item.avgDurationMs
      durationSites += 1
    }
  }

  return {
    trackedSites,
    healthySites,
    attentionSites,
    totalSamples: totalDecisive,
    overallSuccessRate: totalDecisive > 0 ? Math.round((totalSuccess / totalDecisive) * 100) : null,
    avgDurationMs: durationSites > 0 ? Math.round(durationWeightedSum / durationSites) : null
  }
}
