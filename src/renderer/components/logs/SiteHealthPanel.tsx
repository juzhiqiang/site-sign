import { weeklyReport } from '../../../shared/autonomy'
import { useMemo, useState } from 'react'
import { AlertTriangle, Pencil, Play } from 'lucide-react'
import {
  computeOverallHealthOverview,
  computeSiteHealthSummaries,
  type SiteHealthSummary
} from '../../../shared/health-utils'
import type { ActiveRunState, RunRecord, SiteConfig, SiteDailyStatus } from '../../../shared/types'
import { getAuthTypeLabel } from '../status-meta'

interface SiteHealthPanelProps {
  sites: SiteConfig[]
  runs: RunRecord[]
  today: string
  dailyStatus?: Record<string, SiteDailyStatus>
  summaries?: SiteHealthSummary[]
  activeRun: ActiveRunState
  onRunSingle: (siteId: string) => void
  onEditSite: (site: SiteConfig) => void
}

function formatAvgDuration(ms: number | null): string {
  if (ms === null) return '暂无'
  return `${(ms / 1000).toFixed(1)}s`
}

function getRateTone(rate: number | null): 'success' | 'warn' | 'danger' | 'neutral' {
  if (rate === null) return 'neutral'
  if (rate >= 80) return 'success'
  if (rate >= 50) return 'warn'
  return 'danger'
}

function getTrendLabel(status: SiteHealthSummary['dailyTrend'][number]['status']): string {
  switch (status) {
    case 'ok':
      return '成功 / 已签'
    case 'fail':
      return '失败'
    case 'warn':
      return '掉登或待人工'
    default:
      return '无记录'
  }
}

export function SiteHealthPanel({
  sites,
  runs,
  today,
  dailyStatus,
  summaries: precomputedSummaries,
  activeRun,
  onRunSingle,
  onEditSite
}: SiteHealthPanelProps) {
  const reports = useMemo(
    () => [0, 7].map((offset) => weeklyReport(sites, runs, today, offset)),
    [sites, runs, today]
  )
  const [onlyAttention, setOnlyAttention] = useState(false)

  const summaries = useMemo(
    () => precomputedSummaries ?? computeSiteHealthSummaries(sites, runs, today, 7, dailyStatus),
    [precomputedSummaries, sites, runs, today, dailyStatus]
  )
  const overview = useMemo(() => computeOverallHealthOverview(summaries), [summaries])
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites])

  const visibleRows = onlyAttention ? summaries.filter((s) => s.needsAttention) : summaries

  return (
    <div className="health-panel" data-testid="site-health-panel">
      <section className="health-kpi-card" data-testid="auto-report">
        <strong>自动签到 · 按账号日统计</strong>
        {reports.map(
          (
            {
              dates,
              versions,
              samples,
              completed,
              confirmed,
              issues,
              interventions,
              manual,
              undispatched,
              earnings
            },
            index
          ) => {
            const rate = (n: number) => (samples ? ((n / samples) * 100).toFixed(1) + '%' : '暂无')
            return (
              <details key={dates[0]} open={!index}>
                <summary>
                  {index ? '前 7 天' : '近 7 天'} · 自动完成 {rate(completed)} ({completed}/
                  {samples}) · 业务确认 {rate(confirmed)} · 人工介入 {rate(interventions)} ·
                  手动确认 {manual} 次
                </summary>
                <div>
                  {dates[0]} 至 {dates[6]} · {versions.join(' / ') || '无定时批次'} · 未派发{' '}
                  {undispatched ?? '历史名单不全'} ·{' '}
                  {Object.entries(issues)
                    .map(([key, count]) => key + ' ' + count)
                    .join(' · ') || '无已记录异常'}
                </div>
                <div>
                  已验账收益 ·{' '}
                  {earnings
                    .map((e) => e.site + ' +' + Number(e.amount.toFixed(6)) + ' ' + e.unit)
                    .join(' · ') || '暂无'}
                </div>
              </details>
            )
          }
        )}
        <span>
          两期均有定时或补跑批次时仅比较共同账号，按当日最终自动结果计数，排除幂等跳过。历史批次缺名单时按现有配置估算。手动确认与收益覆盖所有站点。
        </span>
      </section>
      <div className="health-kpi-grid">
        <div className="health-kpi-card">
          <span className="health-kpi-label">近 7 天整体成功率</span>
          <span
            className={`health-kpi-value tabular ${getRateTone(overview.overallSuccessRate)}`}
            data-testid="health-overall-rate"
          >
            {overview.overallSuccessRate !== null ? `${overview.overallSuccessRate}%` : '暂无'}
          </span>
          <span className="health-kpi-sub tabular">有效样本 {overview.totalSamples} 次</span>
        </div>

        <div className="health-kpi-card">
          <span className="health-kpi-label">近 7 天平均单站耗时</span>
          <span className="health-kpi-value tabular">
            {formatAvgDuration(overview.avgDurationMs)}
          </span>
          <span className="health-kpi-sub tabular">已统计 {overview.trackedSites} 个站点</span>
        </div>

        <div className={`health-kpi-card${overview.attentionSites > 0 ? ' attention' : ''}`}>
          <span className="health-kpi-label">需关注 / 连续失败</span>
          <span
            className={`health-kpi-value tabular ${overview.attentionSites > 0 ? 'danger' : 'success'}`}
            data-testid="health-attention-count"
          >
            {overview.attentionSites} 个
          </span>
          <span className="health-kpi-sub">连续失败 2 次及以上或成功率低于 60%</span>
        </div>

        <div className="health-kpi-card">
          <span className="health-kpi-label">稳定健康站点</span>
          <span className="health-kpi-value tabular success">{overview.healthySites} 个</span>
          <span className="health-kpi-sub">近 7 天成功率 80% 及以上</span>
        </div>
      </div>

      <div className="health-toolbar">
        <div className="segmented" role="tablist" aria-label="按健康状态筛选">
          <button
            type="button"
            role="tab"
            className="segmented-item tabular"
            aria-selected={!onlyAttention}
            onClick={() => setOnlyAttention(false)}
          >
            全部站点 ({summaries.length})
          </button>
          <button
            type="button"
            role="tab"
            className="segmented-item tabular"
            aria-selected={onlyAttention}
            onClick={() => setOnlyAttention(true)}
            data-testid="btn-filter-health-attention"
          >
            仅看需关注 ({overview.attentionSites})
          </button>
        </div>

        <span className="field-hint">
          统计窗口: 近 7 天（含今日 {today}），已剔除幂等跳过的 0s 耗时干扰
        </span>
      </div>

      <div className="table-shell" tabIndex={0} role="region" aria-label="近 7 天站点健康列表">
        {visibleRows.length === 0 ? (
          <div className="empty-state">
            <h2 className="empty-title">
              {onlyAttention ? '暂无异常告警站点' : '暂无可统计的站点'}
            </h2>
            <p className="empty-desc">
              {onlyAttention
                ? '过去 7 天内未检测到连续失败或低成功率站点。'
                : '添加站点并执行签到后，这里会自动聚合近 7 天成功率、耗时与失败原因。'}
            </p>
          </div>
        ) : (
          <table className="sites-table health-table">
            <thead>
              <tr>
                <th className="col-health-site">站点</th>
                <th className="col-health-trend">近 7 天趋势</th>
                <th className="col-health-rate">7 天成功率</th>
                <th className="col-health-dur">平均耗时</th>
                <th className="col-health-reason">最近失败原因</th>
                <th className="col-health-actions">快捷操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((item) => {
                const site = siteById.get(item.siteId)
                const tone = getRateTone(item.successRate)
                const isManualOnly = site?.authType === 'manual' && !site.accounts?.length

                return (
                  <tr
                    key={item.siteId}
                    className={item.needsAttention ? 'row-attention' : undefined}
                    data-testid={`health-row-${item.siteId}`}
                  >
                    <td>
                      <div className="health-site-name-row">
                        <span className="site-cell-name">{item.siteName}</span>
                        {item.consecutiveFailures >= 2 && (
                          <span
                            className="health-streak-pill danger tabular"
                            data-testid={`health-panel-streak-${item.siteId}`}
                          >
                            <AlertTriangle size={12} strokeWidth={2.2} />
                            连败 {item.consecutiveFailures} 次
                          </span>
                        )}
                        {item.lastSiteFault && (
                          <span className="health-streak-pill warn">
                            {item.lastSiteFault.label}
                          </span>
                        )}
                      </div>
                      <span className="auth-sub">
                        {getAuthTypeLabel(item.authType)}
                        {!item.enabled ? ' · 已停用' : ''}
                      </span>
                    </td>

                    <td>
                      <div className="health-trend-dots" aria-label="近 7 天每日状态">
                        {item.dailyTrend.map((pt) => (
                          <span
                            key={pt.date}
                            className={`health-dot ${pt.status}`}
                            title={`${pt.date}: ${getTrendLabel(pt.status)}`}
                          />
                        ))}
                      </div>
                    </td>

                    <td>
                      {item.successRate !== null ? (
                        <div className="health-rate-cell">
                          <span className={`health-rate-num tabular ${tone}`}>
                            {item.successRate}%
                          </span>
                          <span className="field-hint tabular">
                            {item.successRuns}/{item.successRuns + item.failedRuns}
                          </span>
                          <div className="health-rate-bar" aria-hidden="true">
                            <div
                              className={`health-rate-fill ${tone}`}
                              style={{ width: `${item.successRate}%` }}
                            />
                          </div>
                        </div>
                      ) : (
                        <span className="field-hint">暂无样本</span>
                      )}
                    </td>

                    <td className="tabular">{formatAvgDuration(item.avgDurationMs)}</td>

                    <td>
                      {item.lastFailureReason ? (
                        <div
                          className="result-summary health-failure-msg"
                          title={`${item.lastFailureDate ?? ''} ${item.lastFailureReason}`}
                        >
                          {item.lastFailureReason}
                        </div>
                      ) : (
                        <span className="field-hint">近 7 天无失败</span>
                      )}
                    </td>

                    <td>
                      <div className="row-actions">
                        {site && !isManualOnly && (
                          <button
                            type="button"
                            className="btn-ghost"
                            disabled={activeRun.running}
                            onClick={() => onRunSingle(site.id)}
                          >
                            <Play size={14} strokeWidth={1.8} />
                            <span>重试</span>
                          </button>
                        )}
                        {site && (
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => onEditSite(site)}
                            aria-label={`编辑 ${site.name}`}
                          >
                            <Pencil size={14} strokeWidth={1.8} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
