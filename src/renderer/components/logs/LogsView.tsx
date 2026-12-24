import { memo, useEffect, useMemo, useState } from 'react'
import { Activity, HeartPulse, ListChecks, Trash2 } from 'lucide-react'
import { formatLocalTimeWithSeconds } from '../../../shared/date'
import { computeSiteHealthSummaries, type SiteHealthSummary } from '../../../shared/health-utils'
import type { ActiveRunState, RunRecord, SiteConfig, SiteDailyStatus } from '../../../shared/types'
import { useLiveLogs } from '../../hooks/useAppStore'
import { getSiteStatusMeta, getTriggerLabel } from '../status-meta'
import { LiveLogsPanel } from './LiveLogsPanel'
import { RunRecordDetail } from './RunRecordDetail'
import { Diagnostics } from './Diagnostics'
import { SiteHealthPanel } from './SiteHealthPanel'

const LIVE_RUN_KEY = '__live__'
const RUNS_PAGE_SIZE = 40

interface RunListSummary {
  id: string
  triggerLabel: string
  startedTime: string
  date: string
  totalCount: number
  okCount: number
  blockedCount: number
  failedCount: number
}

const RunListItem = memo(function RunListItem({
  summary,
  active,
  onSelect
}: {
  summary: RunListSummary
  active: boolean
  onSelect: (id: string) => void
}) {
  const tone = summary.failedCount > 0 ? 'danger' : summary.blockedCount > 0 ? 'warn' : 'success'

  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      className={`run-list-item${active ? ' active' : ''}`}
      onClick={() => onSelect(summary.id)}
    >
      <div className="run-item-top">
        <span className="run-item-title">
          <span className={`status-dot ${tone}`} aria-hidden="true" />
          <span>{summary.triggerLabel}</span>
        </span>
        <span className="run-item-time tabular">{summary.startedTime}</span>
      </div>
      <div className="run-item-meta tabular">
        {summary.date} · 成功 {summary.okCount}/{summary.totalCount}
        {summary.blockedCount > 0 ? ` · 掉登跳过 ${summary.blockedCount}` : ''}
        {summary.failedCount > 0 ? ` · 失败 ${summary.failedCount}` : ''}
      </div>
    </button>
  )
})

interface LogsViewProps {
  sites: SiteConfig[]
  runs: RunRecord[]
  today: string
  dailyStatus?: Record<string, SiteDailyStatus>
  healthSummaries?: SiteHealthSummary[]
  activeRun: ActiveRunState
  onClearLogs: () => void
  onRunSingle: (siteId: string) => void
  onRepair: (d: import('../../../shared/diagnostics').Diagnosis) => void
  onEditSite: (site: SiteConfig) => void
}

export function LogsView({
  sites,
  runs,
  today,
  dailyStatus,
  healthSummaries: precomputedHealthSummaries,
  activeRun,
  onClearLogs,
  onRunSingle,
  onRepair,
  onEditSite
}: LogsViewProps) {
  const liveLogs = useLiveLogs()
  const [subTab, setSubTab] = useState<'runs' | 'health'>('runs')
  const showLiveEntry = activeRun.running || liveLogs.length > 0
  const [userSelectedId, setUserSelectedId] = useState<string | null>(null)
  const [visibleRunCount, setVisibleRunCount] = useState(RUNS_PAGE_SIZE)
  const [hydratedRuns, setHydratedRuns] = useState<Record<string, RunRecord>>({})

  const healthSummaries = useMemo(
    () =>
      precomputedHealthSummaries ?? computeSiteHealthSummaries(sites, runs, today, 7, dailyStatus),
    [precomputedHealthSummaries, sites, runs, today, dailyStatus]
  )
  const attentionCount = useMemo(
    () => healthSummaries.filter((s) => s.needsAttention).length,
    [healthSummaries]
  )

  const runSummaries = useMemo<RunListSummary[]>(
    () =>
      runs.map((run) => {
        let okCount = 0
        let blockedCount = 0
        let failedCount = 0
        for (const r of run.results) {
          if (r.status === 'success' || r.status === 'already_signed') okCount += 1
          else if (r.status === 'auth_required') blockedCount += 1
          else if (r.status === 'failed') failedCount += 1
        }
        return {
          id: run.id,
          triggerLabel: getTriggerLabel(run.trigger),
          startedTime: formatLocalTimeWithSeconds(run.startedAt),
          date: run.date,
          totalCount: run.results.length,
          okCount,
          blockedCount,
          failedCount
        }
      }),
    [runs]
  )

  const resolveSelectedId = (): string | null => {
    if (!showLiveEntry && runs.length === 0) return null
    if (userSelectedId === LIVE_RUN_KEY && showLiveEntry) return LIVE_RUN_KEY
    if (userSelectedId && runs.some((r) => r.id === userSelectedId)) return userSelectedId
    if (activeRun.running) return LIVE_RUN_KEY
    return runs[0]?.id ?? (showLiveEntry ? LIVE_RUN_KEY : null)
  }

  const effectiveSelectedId = resolveSelectedId()
  const selectedRunSummary =
    effectiveSelectedId && effectiveSelectedId !== LIVE_RUN_KEY
      ? (runs.find((r) => r.id === effectiveSelectedId) ?? runs[0])
      : undefined
  const selectedRun = selectedRunSummary
    ? (hydratedRuns[selectedRunSummary.id] ?? selectedRunSummary)
    : undefined
  const isViewingLive = effectiveSelectedId === LIVE_RUN_KEY && showLiveEntry
  const activeMeta = getSiteStatusMeta(activeRun.currentStatus)

  useEffect(() => {
    if (!selectedRunSummary?.logsOmitted) return
    if (hydratedRuns[selectedRunSummary.id]) return
    let active = true
    void window.siteSignApi
      .getRunDetail(selectedRunSummary.id)
      .then((full) => {
        if (!active || !full) return
        setHydratedRuns((prev) => ({ ...prev, [full.id]: full }))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [hydratedRuns, selectedRunSummary?.id, selectedRunSummary?.logsOmitted])

  return (
    <main className="workspace">
      <div className="workspace-toolbar">
        <div className="segmented" role="tablist" aria-label="日志视图切换">
          <button
            type="button"
            role="tab"
            className="segmented-item"
            aria-selected={subTab === 'runs'}
            onClick={() => setSubTab('runs')}
            data-testid="tab-logs-runs"
          >
            <ListChecks size={14} strokeWidth={2} />
            <span>执行批次</span>
          </button>
          <button
            type="button"
            role="tab"
            className="segmented-item tabular"
            aria-selected={subTab === 'health'}
            onClick={() => setSubTab('health')}
            data-testid="tab-site-health"
          >
            <HeartPulse size={14} strokeWidth={2} />
            <span>站点健康 (7天){attentionCount > 0 ? ` · ${attentionCount}` : ''}</span>
          </button>
        </div>

        {subTab === 'runs' && (runs.length > 0 || liveLogs.length > 0) && (
          <button type="button" className="btn-secondary" onClick={onClearLogs}>
            <Trash2 size={14} strokeWidth={1.8} />
            <span>清空历史记录</span>
          </button>
        )}
      </div>

      {subTab === 'health' ? (
        <>
          <Diagnostics sites={sites} runs={runs} repair={onRepair} edit={onEditSite} />
          <SiteHealthPanel
            sites={sites}
            runs={runs}
            today={today}
            dailyStatus={dailyStatus}
            summaries={healthSummaries}
            activeRun={activeRun}
            onRunSingle={onRunSingle}
            onEditSite={onEditSite}
          />
        </>
      ) : runs.length === 0 && !showLiveEntry ? (
        <div className="table-shell">
          <div className="empty-state">
            <h2 className="empty-title">暂无执行记录</h2>
            <p className="empty-desc">
              每次一键签到、单站点签到或定时自动执行后，这里会完整记录身份预检、Cloudflare
              处理与结果详情。
            </p>
          </div>
        </div>
      ) : (
        <div className="logs-grid">
          <div className="logs-sidebar" role="listbox" aria-label="历史执行批次">
            {showLiveEntry && (
              <button
                type="button"
                role="option"
                aria-selected={isViewingLive}
                className={`run-list-item${isViewingLive ? ' active' : ''}`}
                onClick={() => setUserSelectedId(LIVE_RUN_KEY)}
                data-testid="log-live-item"
              >
                <div className="run-item-top">
                  <span className="run-item-title">
                    <Activity size={14} strokeWidth={2} />
                    <span>{activeRun.running ? '实时执行流（进行中）' : '最近一次实时流'}</span>
                  </span>
                  <span className="run-item-time tabular">{liveLogs.length} 条</span>
                </div>
                <div className="run-item-meta">
                  {activeRun.running
                    ? `${activeRun.currentSiteName || '准备任务'} · ${activeMeta.label}`
                    : '执行已结束，可切换下方历史归档'}
                </div>
              </button>
            )}

            {runSummaries.slice(0, visibleRunCount).map((summary) => (
              <RunListItem
                key={summary.id}
                summary={summary}
                active={!isViewingLive && selectedRun?.id === summary.id}
                onSelect={setUserSelectedId}
              />
            ))}

            {runSummaries.length > visibleRunCount && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setVisibleRunCount((count) => count + RUNS_PAGE_SIZE)}
              >
                加载更多历史记录 ({runSummaries.length - visibleRunCount} 条)
              </button>
            )}
          </div>

          <div className="logs-detail">
            {isViewingLive ? (
              <LiveLogsPanel activeRun={activeRun} liveLogs={liveLogs} />
            ) : (
              selectedRun && <RunRecordDetail run={selectedRun} />
            )}
          </div>
        </div>
      )}
    </main>
  )
}
