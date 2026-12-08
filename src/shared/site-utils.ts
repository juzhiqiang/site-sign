import type {
  IdentityProvider,
  SiteAccount,
  SiteConfig,
  SiteDailyStatus,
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

export function hasAutoCheckinTarget(site: SiteConfig): boolean {
  if (!site.enabled) return false
  if (site.accounts && site.accounts.length > 0) {
    return site.accounts.some((a) => a.enabled && a.authType !== 'manual')
  }
  return site.authType !== 'manual'
}

export function siteUsesProvider(site: SiteConfig, provider: IdentityProvider): boolean {
  if (!site.enabled) return false
  if (site.accounts && site.accounts.length > 0) {
    return site.accounts.some((a) => a.enabled && a.authType === provider)
  }
  return site.authType === provider
}

export function getSiteLedgerKeys(site: SiteConfig): string[] {
  const enabledAccounts = getEnabledAccounts(site)
  if (enabledAccounts.length > 0) {
    return enabledAccounts.map((a) => `${site.id}::${a.id}`)
  }
  return [site.id]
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
    return enabledAccounts.every((acct) => isDoneStatus(dailyStatus[`${site.id}::${acct.id}`]?.status))
  }
  return isDoneStatus(dailyStatus[site.id]?.status)
}

export function isSiteAutoCompletedToday(
  site: SiteConfig,
  dailyStatus: Record<string, SiteDailyStatus>
): boolean {
  const enabledAutoAccounts = getEnabledAccounts(site).filter((a) => a.authType !== 'manual')
  if (site.accounts && site.accounts.length > 0) {
    if (enabledAutoAccounts.length === 0) return true
    return enabledAutoAccounts.every((acct) =>
      isDoneStatus(dailyStatus[`${site.id}::${acct.id}`]?.status)
    )
  }
  if (site.authType === 'manual') return true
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
      record: dailyStatus[`${site.id}::${account.id}`]
    })
  )

  const populated = records
    .map((r) => r.record)
    .filter((r): r is SiteDailyStatus => Boolean(r))

  if (populated.length === 0) {
    return dailyStatus[site.id]
  }

  const latest = populated.reduce((acc, cur) =>
    cur.updatedAt > acc.updatedAt ? cur : acc
  )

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
    status = latest.status
    message = `${doneCount}/${total} 账号已签 · ${latest.message}`
  }

  // Sum balance deltas when units are consistent
  const balanceItems = populated
    .map((r) => r.balance)
    .filter((b): b is NonNullable<SiteDailyStatus['balance']> => Boolean(b))
  let aggregatedBalance: SiteDailyStatus['balance']
  if (balanceItems.length > 0) {
    const units = new Set(balanceItems.map((b) => b.unit || ''))
    if (units.size === 1) {
      const deltas = balanceItems
        .map((b) => b.delta)
        .filter((d): d is number => typeof d === 'number')
      if (deltas.length > 0) {
        const sumDelta = Number(deltas.reduce((a, b) => a + b, 0).toFixed(4))
        aggregatedBalance = {
          delta: sumDelta,
          unit: balanceItems[0].unit
        }
      }
    }
  }

  return {
    siteId: site.id,
    date: latest.date,
    status,
    message,
    updatedAt: latest.updatedAt,
    balance: aggregatedBalance
  }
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
