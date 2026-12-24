import { issueFor } from './autonomy'
import { formatLedgerKey, isIdempotentSkip } from './site-utils'
import type { RunRecord, SiteRunResult } from './types'
export interface Diagnosis {
  failedId: string
  failure: SiteRunResult
  priorId?: string
  count: number
  problem: string
  advice: string
  index?: number
  preLogin: boolean
}
export function diagnoseRuns(runs: RunRecord[]) {
  const accounts = new Map<string, Diagnosis | null>()
  for (const run of runs) {
    if (run.trigger === 'manual_mark') continue
    for (const r of run.results) {
      if (isIdempotentSkip(r) || r.status === 'cancelled') continue
      const key = formatLedgerKey(r.siteId, r.accountId)
      const current = accounts.get(key)
      if (current === null || current?.priorId) continue
      if (r.status === 'success' || r.status === 'already_signed') {
        if (current) current.priorId = run.id
        else accounts.set(key, null)
        continue
      }
      if (current) {
        current.count++
        continue
      }
      const match = r.message.match(/\[(登录前)?步骤\s*(\d+)\//)
      const problem = issueFor(r)
      const advice =
        problem === '登录异常'
          ? '检查登录入口和身份状态'
          : problem === '网络或超时'
            ? '检查连接和下次重试时间'
            : problem === '待核实'
              ? '核对今日状态或余额，避免重复提交'
              : problem === '待人工'
                ? '处理待办，或录制本次签到'
                : '检查目标是否改变，重新拾取唯一按钮'
      accounts.set(key, {
        failedId: run.id,
        failure: r,
        count: 1,
        problem,
        advice,
        index: match ? Number(match[2]) - 1 : undefined,
        preLogin: !!match?.[1]
      })
    }
  }
  return [...accounts.values()].filter((d): d is Diagnosis => !!d).sort((a, b) => b.count - a.count)
}
