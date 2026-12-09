import { classifySiteSideFault } from './site-utils'
import type { RunRecord, SiteConfig, SiteFaultInfo, SiteRunResult } from './types'

export type DailyTrendStatus = 'ok' | 'fail' | 'warn' | 'none'

export interface DailyTrendPoint {
  date: string
  status: DailyTrendStatus
}

export interface SiteHealthSummary {
  siteId: string
  siteName: string
  authType: SiteConfig['authType']
  enabled: boolean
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

export interface OverallHealthOverview {
  trackedSites: number
  healthySites: number
  attentionSites: number
  totalSamples: number
  overallSuccessRate: number | null
  avgDurationMs: number | null
}

function buildRecentDateList(referenceDate: string, windowDays: number): string[] {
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

export function computeSiteHealthSummaries(
  sites: SiteConfig[],
  runs: RunRecord[],
  referenceDate: string,
  windowDays: number = 7
): SiteHealthSummary[] {
  const dates = buildRecentDateList(referenceDate, windowDays)
  const dateSet = new Set(dates)

  // Group results per site within the date window, sorted newest-first by finishedAt/startedAt
  const entriesBySite = new Map<string, Array<{ date: string; res: SiteRunResult }>>()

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

  for (const bucket of entriesBySite.values()) {
    bucket.sort((a, b) => {
      const timeA = a.res.finishedAt || a.res.startedAt || a.date
      const timeB = b.res.finishedAt || b.res.startedAt || b.date
      return timeB.localeCompare(timeA)
    })
  }

  const summaries: SiteHealthSummary[] = sites.map((site) => {
    const entries = entriesBySite.get(site.id) ?? []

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
      if (res.status === 'cancelled') continue

      if (res.durationMs > 0) {
        durationSum += res.durationMs
        durationCount += 1
      }

      const prevDayStatus = perDateStatus.get(date)
      if (res.status === 'success' || res.status === 'already_signed') {
        successRuns += 1
        if (!prevDayStatus) perDateStatus.set(date, 'ok')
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
        if (!prevDayStatus || prevDayStatus === 'warn') {
          perDateStatus.set(date, 'fail')
        }
      } else if (res.status === 'auth_required') {
        authBlockedRuns += 1
        if (!prevDayStatus) perDateStatus.set(date, 'warn')
      } else if (res.status === 'need_manual' || res.status === 'cf_manual_required') {
        manualRuns += 1
        if (!prevDayStatus) perDateStatus.set(date, 'warn')
      }
    }

    // Count consecutive failures from newest decisive result backward
    let consecutiveFailures = 0
    for (const { res } of entries) {
      if (res.status === 'failed') {
        consecutiveFailures += 1
      } else if (res.status === 'success' || res.status === 'already_signed') {
        break
      }
    }

    const totalRuns = successRuns + failedRuns + authBlockedRuns + manualRuns
    const decisiveTotal = successRuns + failedRuns
    const successRate =
      decisiveTotal > 0 ? Math.round((successRuns / decisiveTotal) * 100) : null
    const avgDurationMs = durationCount > 0 ? Math.round(durationSum / durationCount) : null

    const needsAttention =
      consecutiveFailures >= 2 ||
      (successRate !== null && successRate < 60) ||
      Boolean(lastSiteFault)

    const dailyTrend: DailyTrendPoint[] = dates.map((date) => ({
      date,
      status: perDateStatus.get(date) ?? 'none'
    }))

    return {
      siteId: site.id,
      siteName: site.name,
      authType: site.authType,
      enabled: site.enabled,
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
    return a.siteName.localeCompare(b.siteName, 'zh-CN')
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
      healthySites += 1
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
    overallSuccessRate:
      totalDecisive > 0 ? Math.round((totalSuccess / totalDecisive) * 100) : null,
    avgDurationMs: durationSites > 0 ? Math.round(durationWeightedSum / durationSites) : null
  }
}
