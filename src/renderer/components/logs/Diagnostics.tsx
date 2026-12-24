import { useMemo, useState } from 'react'
import { diagnoseRuns, type Diagnosis } from '../../../shared/diagnostics'
import type { RunRecord, SiteConfig } from '../../../shared/types'

function Comparison({ item }: { item: Diagnosis }) {
  const [lines, setLines] = useState<string[]>()
  const compare = async () => {
    const details = await Promise.all(
      [item.priorId, item.failedId].map(async (id) => {
        if (!id) return '暂无成功记录'
        const run = await window.siteSignApi.getRunDetail(id)
        const r = run?.results.find(
          (row) => row.siteId === item.failure.siteId && row.accountId === item.failure.accountId
        )
        if (!r) return '记录已清理'
        return (
          run?.date +
          ' · ' +
          r.logs
            .filter((l) => /步骤|已点击|登录|验账/.test(l.message))
            .map((l) => l.message.slice(0, 100))
            .slice(-10)
            .join(' → ') +
          ' · ' +
          r.message.slice(0, 120)
        )
      })
    )
    setLines(details)
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !lines)
          void compare().catch(() => setLines(['读取失败', '请查看执行日志']))
      }}
    >
      <summary>对比最近成功和异常步骤</summary>
      {lines ? (
        <>
          <div>上次成功 · {lines[0]}</div>
          <div>本次异常 · {lines[1]}</div>
        </>
      ) : (
        '正在读取'
      )}
    </details>
  )
}

export function Diagnostics({
  sites,
  runs,
  repair,
  edit
}: {
  sites: SiteConfig[]
  runs: RunRecord[]
  repair: (d: Diagnosis) => void
  edit: (s: SiteConfig) => void
}) {
  const rows = useMemo(() => diagnoseRuns(runs), [runs])
  return (
    <details
      className="health-kpi-card"
      style={{ overflowWrap: 'anywhere' }}
      data-testid="diagnostics"
    >
      <summary>故障诊断 · {rows.length} 个账号上次自动执行未完成</summary>
      {rows.map((d) => {
        const r = d.failure
        const site = sites.find((s) => s.id === r.siteId)
        if (!site) return null
        return (
          <section key={d.failedId + r.siteId + r.accountId} className="rule-controls">
            <strong>
              {site.name} {r.accountLabel} · 连续 {d.count} 次未完成 · {d.problem}
              {d.index !== undefined ? ' · 第 ' + (d.index + 1) + ' 步' : ''}
            </strong>
            <span>
              {d.advice}
              {r.nextRetryAt ? ' · 计划重试 ' + new Date(r.nextRetryAt).toLocaleString() : ''}
            </span>
            <button className="btn-secondary" onClick={() => repair(d)}>
              打开并重新拾取
            </button>
            <button className="btn-ghost" onClick={() => edit(site)}>
              编辑规则
            </button>
            <Comparison item={d} />
          </section>
        )
      })}
    </details>
  )
}
