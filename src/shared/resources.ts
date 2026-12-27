import type {
  LearnedFastPath,
  ResourceEdit,
  ResourceProfile,
  RunRecord,
  SiteConfig,
  SiteDailyStatus,
  SiteRunStatus
} from './types'
import { formatLocalDate } from './date'
import { buildRecentDateList } from './health-utils'
import { readOnlyUrl } from './readonly-query'
import { formatLedgerKey, isIdempotentSkip } from './site-utils'
import { isRecord } from './validation-utils'

export function validateResourceEdit(value: unknown): asserts value is ResourceEdit {
  if (
    !isRecord(value) ||
    Object.keys(value).some((k) => !['label', 'unit', 'expiresOn', 'amount', 'low'].includes(k))
  )
    throw new Error('资源信息无效')
  for (const key of ['label', 'unit']) {
    const str = value[key]
    if (str !== undefined && (typeof str !== 'string' || str.length > (key === 'unit' ? 16 : 64)))
      throw new Error('资源名称或单位过长')
  }
  const day = value.expiresOn
  if (
    day !== undefined &&
    (typeof day !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day)
  )
    throw new Error('到期日无效')
  if (value.amount != null && !Number.isFinite(value.amount)) throw new Error('请输入有效余额')
  if (
    value.low !== undefined &&
    (typeof value.low !== 'number' || !Number.isFinite(value.low) || value.low < 0)
  )
    throw new Error('预警值不能为负数')
}
export function isResourceProfile(value: unknown): boolean {
  if (!isRecord(value) || 'amount' in value) return false
  const { observation, ...edit } = value
  try {
    validateResourceEdit(edit)
  } catch {
    return false
  }
  return (
    observation === undefined ||
    (isRecord(observation) &&
      Number.isFinite(observation.value) &&
      (observation.unit === undefined || typeof observation.unit === 'string') &&
      (observation.source === 'query' ||
        observation.source === 'manual' ||
        observation.source === 'picker') &&
      typeof observation.at === 'string' &&
      Number.isFinite(Date.parse(observation.at)))
  )
}

export function balanceQuery(site: SiteConfig, learned?: LearnedFastPath) {
  const rule = site.verify
  if (!rule?.enabled || rule.mode !== 'fetch_json' || !rule.url || (rule.method ?? 'GET') !== 'GET')
    return
  const url = readOnlyUrl(site, rule.url, learned, site.checkinUrl || site.siteUrl)
  if (url) return { ...rule, url }
}

interface Snapshot {
  value: number
  at: string
  source: 'query' | 'manual' | 'picker' | 'checkin'
  unit?: string
}
interface Activity {
  snapshot?: Snapshot
  last?: { status: SiteRunStatus; at: string; message: string }
}

export function resourceRows(
  sites: SiteConfig[],
  runs: RunRecord[],
  daily: Record<string, SiteDailyStatus>,
  today: string
) {
  const days = buildRecentDateList(today, 7)
  const activity = new Map<string, Activity>()
  for (const run of runs) {
    for (const r of run.results) {
      if (isIdempotentSkip(r)) continue
      const id = formatLedgerKey(r.siteId, r.accountId)
      const entry: Activity = activity.get(id) ?? {}
      activity.set(id, entry)
      if (!entry.last || entry.last.at < r.finishedAt)
        entry.last = { status: r.status, at: r.finishedAt, message: r.message }
      const b = r.balance
      if (!b) continue
      const at = b.after !== undefined ? r.finishedAt : r.startedAt
      const value = b.after ?? b.before
      if (
        value !== undefined &&
        Number.isFinite(value) &&
        (!entry.snapshot || entry.snapshot.at < at)
      ) {
        entry.snapshot = { value, at, source: 'checkin', unit: b.unit }
      }
    }
  }
  return sites.flatMap((site) =>
    (site.accounts?.length ? site.accounts : [undefined]).map((account) => {
      const key = formatLedgerKey(site.id, account?.id)
      const profile: ResourceProfile = (account ? account.resource : site.resource) ?? {}
      const activityEntry = activity.get(key)
      const ledger = daily[key]
      let snapshot: Snapshot | undefined = profile.observation
      const recorded = activityEntry?.snapshot
      if (recorded && (!snapshot || snapshot.at < recorded.at)) snapshot = recorded
      if (
        ledger?.balance?.after !== undefined &&
        (!snapshot || snapshot.at < ledger.updatedAt) &&
        !isIdempotentSkip(ledger)
      )
        snapshot = {
          value: ledger.balance.after,
          at: ledger.updatedAt,
          source: 'checkin',
          unit: ledger.balance.unit
        }
      const unit = snapshot?.unit || profile.unit || site.verify?.unitLabel
      const value = snapshot?.value
      const low =
        value !== undefined &&
        profile.low !== undefined &&
        (!profile.unit || profile.unit === unit) &&
        value <= profile.low
      const expiry = !profile.expiresOn
        ? undefined
        : profile.expiresOn < today
          ? 'expired'
          : Date.parse(profile.expiresOn) - Date.parse(today) <= 7 * 86400000
            ? 'soon'
            : 'later'
      const stale = !!snapshot && formatLocalDate(new Date(snapshot.at)) < days[0]
      const enabled = site.enabled && (account?.enabled ?? true)
      const status = ledger?.status ?? activityEntry?.last?.status
      const attention =
        low ||
        stale ||
        expiry === 'expired' ||
        expiry === 'soon' ||
        ['failed', 'auth_required', 'interrupted', 'unverified'].includes(status ?? '')
      return {
        key,
        site,
        account,
        enabled,
        profile,
        snapshot,
        unit,
        value,
        low,
        expiry,
        stale,
        attention,
        status,
        last: activityEntry?.last
      }
    })
  )
}
export type ResourceRow = ReturnType<typeof resourceRows>[number]
