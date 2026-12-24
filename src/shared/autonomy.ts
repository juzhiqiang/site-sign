import { buildRecentDateList } from './health-utils'
import { formatLedgerKey, isIdempotentSkip } from './site-utils'
import type { RunRecord, SiteConfig, SiteRunResult } from './types'

export function issueFor(r: Pick<SiteRunResult, 'message' | 'status'>): string {
  if (/未找到.*(点击目标|签到|按钮|元素)|找不到.*签到/.test(r.message)) return '目标缺失'
  if (/多个候选|不唯一/.test(r.message)) return '目标重复'
  if (r.status === 'auth_required' || /登录|OAuth/.test(r.message)) return '登录异常'
  if (r.status === 'need_manual' || r.status === 'cf_manual_required') return '待人工'
  if (r.status === 'unverified' || r.status === 'interrupted') return '待核实'
  if (/超时|网络|ERR_/.test(r.message)) return '网络或超时'
  return r.status === 'cancelled' ? '取消' : '其他异常'
}

export function weeklyReport(sites: SiteConfig[], runs: RunRecord[], today: string, offset = 0) {
  const dates = buildRecentDateList(today, 7 + offset).slice(0, 7)
  const legacy = new Set<string>()
  for (const s of sites) {
    if (!s.enabled || s.autoCheckin === false || s.checkinRule.mode === 'manual') continue
    if (s.accounts?.length) {
      for (const a of s.accounts)
        if (a.enabled && a.authType !== 'manual') legacy.add(formatLedgerKey(s.id, a.id))
    } else if (s.authType !== 'manual') legacy.add(s.id)
  }
  const otherDates = buildRecentDateList(today, 14).slice(
    offset === 0 ? 0 : 7,
    offset === 0 ? 7 : 14
  )
  const roster = (days: string[]) => {
    const batches = runs.filter(
      (r) => days.includes(r.date) && ['scheduled', 'catchup'].includes(r.trigger)
    )
    return batches.length
      ? new Set(batches.flatMap((r) => r.autoTargets ?? [...legacy]))
      : undefined
  }
  const other = roster(otherDates)
  const pending = new Set<string>(),
    dispatched = new Set<string>(),
    interventions = new Set<string>(),
    versions = new Set<string>()
  const attempts = new Map<string, SiteRunResult>()
  const profits = new Map<string, { site: string; unit: string; amount: number }>()
  const credited = new Set<string>()
  let manual = 0,
    incomplete = false
  for (const run of runs) {
    if (!dates.includes(run.date)) continue
    const eligible = run.autoTargets ? new Set(run.autoTargets) : legacy
    const scheduled = run.trigger === 'scheduled' || run.trigger === 'catchup'
    if (scheduled) {
      versions.add(run.appVersion || '版本未知')
      if (!run.autoTargets) incomplete = true
      for (const k of run.autoTargets ?? [])
        if (!other || other.has(k)) pending.add(run.date + '|' + k)
    }
    for (const r of run.results) {
      const k = formatLedgerKey(r.siteId, r.accountId)
      const id = run.date + '|' + k
      if (run.trigger === 'manual_mark') manual++
      if (scheduled && eligible.has(k)) dispatched.add(id)
      if (isIdempotentSkip(r)) continue
      if (
        r.status === 'success' &&
        r.verification === 'balance_verified' &&
        (r.balance?.delta ?? 0) > 0
      ) {
        const unit = r.balance?.unit || '未标单位',
          group = r.siteId + '|' + unit
        if (!credited.has(id + '|' + unit)) {
          credited.add(id + '|' + unit)
          const total = profits.get(group) ?? { site: r.siteName, unit, amount: 0 }
          total.amount += r.balance!.delta!
          profits.set(group, total)
        }
      }
      if (
        (!scheduled && run.trigger !== 'auto_retry') ||
        (!scheduled && !run.autoTargets) ||
        !eligible.has(k) ||
        (other && !other.has(k))
      )
        continue
      if (['need_manual', 'cf_manual_required', 'manual_opened'].includes(r.status))
        interventions.add(id)
      const prev = attempts.get(id)
      if (!prev || prev.finishedAt < r.finishedAt) attempts.set(id, r)
    }
  }
  let completed = 0,
    confirmed = 0
  const issues: Record<string, number> = {}
  for (const r of attempts.values()) {
    if (r.status === 'success' || r.status === 'already_signed') {
      completed++
      if (r.verification === 'action_verified' || r.verification === 'balance_verified') confirmed++
    } else {
      const issue = issueFor(r)
      issues[issue] = (issues[issue] ?? 0) + 1
    }
  }
  return {
    dates,
    versions: [...versions],
    samples: attempts.size,
    completed,
    confirmed,
    issues,
    interventions: interventions.size,
    manual,
    undispatched: incomplete ? null : [...pending].filter((id) => !dispatched.has(id)).length,
    earnings: [...profits.values()]
  }
}

export function notificationSummary(results: SiteRunResult[]) {
  const counts = new Map<string, number>()
  for (const r of results) {
    const label =
      r.status === 'success' || r.status === 'already_signed'
        ? '完成'
        : r.nextRetryAt
          ? '等待重试'
          : r.status === 'interrupted'
            ? '中断'
            : r.status === 'unverified'
              ? '待核实'
              : r.status === 'auth_required'
                ? '待登录'
                : r.status === 'failed'
                  ? '失败'
                  : r.status === 'cancelled'
                    ? '取消'
                    : '待人工'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return {
    completed: counts.get('完成') ?? 0,
    text: [...counts].map(([label, n]) => label + ' ' + n).join('，')
  }
}
