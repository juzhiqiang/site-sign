import { useState } from 'react'
import { Activity, Trash2 } from 'lucide-react'
import { formatLocalTimeWithSeconds } from '../../shared/date'
import type { ActiveRunState, RunRecord } from '../../shared/types'
import type { LiveLogItem } from '../hooks/useAppStore'
import { getAuthTypeLabel, getSiteStatusMeta, getTriggerLabel } from './status-meta'

const LIVE_RUN_KEY = '__live__'

interface LogsViewProps {
  runs: RunRecord[]
  activeRun: ActiveRunState
  liveLogs: LiveLogItem[]
  onClearLogs: () => void
}

export function LogsView({ runs, activeRun, liveLogs, onClearLogs }: LogsViewProps) {
  const showLiveEntry = activeRun.running || liveLogs.length > 0
  const [userSelectedId, setUserSelectedId] = useState<string | null>(null)

  const resolveSelectedId = (): string | null => {
    if (!showLiveEntry && runs.length === 0) return null
    if (userSelectedId === LIVE_RUN_KEY && showLiveEntry) return LIVE_RUN_KEY
    if (userSelectedId && runs.some((r) => r.id === userSelectedId)) return userSelectedId
    if (activeRun.running) return LIVE_RUN_KEY
    return runs[0]?.id ?? (showLiveEntry ? LIVE_RUN_KEY : null)
  }

  const effectiveSelectedId = resolveSelectedId()
  const selectedRun =
    effectiveSelectedId && effectiveSelectedId !== LIVE_RUN_KEY
      ? runs.find((r) => r.id === effectiveSelectedId) ?? runs[0]
      : undefined
  const isViewingLive = effectiveSelectedId === LIVE_RUN_KEY && showLiveEntry
  const activeMeta = getSiteStatusMeta(activeRun.currentStatus)

  return (
    <main className="workspace">
      <div className="workspace-header">
        <h1 className="page-title">执行日志与历史批次</h1>
        {(runs.length > 0 || liveLogs.length > 0) && (
          <button type="button" className="btn-secondary" onClick={onClearLogs}>
            <Trash2 size={14} strokeWidth={1.8} />
            <span>清空历史记录</span>
          </button>
        )}
      </div>

      {runs.length === 0 && !showLiveEntry ? (
        <div className="table-shell">
          <div className="empty-state">
            <h2 className="empty-title">暂无执行记录</h2>
            <p className="empty-desc">
              每次一键签到、单站点签到或定时自动执行后，这里会完整记录身份预检、Cloudflare 处理与结果详情。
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
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <Activity size={14} strokeWidth={2} />
                    <span>{activeRun.running ? '实时执行流（进行中）' : '最近一次实时流'}</span>
                  </span>
                  <span className="tabular">{liveLogs.length} 条</span>
                </div>
                <div className="run-item-meta">
                  {activeRun.running
                    ? `${activeRun.currentSiteName || '准备任务'} · ${activeMeta.label}`
                    : '执行已结束，可切换下方历史归档'}
                </div>
              </button>
            )}

            {runs.map((run) => {
              const okCount = run.results.filter(
                (r) => r.status === 'success' || r.status === 'already_signed'
              ).length
              const blockedCount = run.results.filter((r) => r.status === 'auth_required').length
              const failedCount = run.results.filter((r) => r.status === 'failed').length

              return (
                <button
                  key={run.id}
                  type="button"
                  role="option"
                  aria-selected={!isViewingLive && selectedRun?.id === run.id}
                  className={`run-list-item${!isViewingLive && selectedRun?.id === run.id ? ' active' : ''}`}
                  onClick={() => setUserSelectedId(run.id)}
                >
                  <div className="run-item-top">
                    <span>{getTriggerLabel(run.trigger)}</span>
                    <span className="tabular">{formatLocalTimeWithSeconds(run.startedAt)}</span>
                  </div>
                  <div className="run-item-meta tabular">
                    {run.date} · 成功 {okCount}/{run.results.length}
                    {blockedCount > 0 ? ` · 掉登跳过 ${blockedCount}` : ''}
                    {failedCount > 0 ? ` · 失败 ${failedCount}` : ''}
                  </div>
                </button>
              )
            })}
          </div>

          <div className="logs-detail">
            {isViewingLive ? (
              <div data-testid="live-logs-panel">
                <div className="log-site-head" style={{ marginBottom: '14px' }}>
                  <h2 className="section-heading">
                    {activeRun.running
                      ? `实时执行流: ${activeRun.currentSiteName || '初始化中'}`
                      : '最近一次实时执行流'}
                  </h2>
                  <span className={`status-cell ${activeRun.running ? activeMeta.tone : 'neutral'}`}>
                    {activeRun.running ? activeMeta.label : '已结束'}
                  </span>
                </div>

                {liveLogs.length === 0 ? (
                  <p className="field-hint">正在等待执行引擎输出步骤日志...</p>
                ) : (
                  <div className="log-steps">
                    {liveLogs.map((item) => (
                      <div key={item.id} className={`log-step-line ${item.entry.level}`}>
                        <span className="log-step-time tabular">
                          {formatLocalTimeWithSeconds(item.entry.timestamp)}
                        </span>
                        {item.siteName && <span className="log-step-site">[{item.siteName}]</span>}
                        <span>{item.entry.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              selectedRun && (
                <>
                  <div className="log-site-head" style={{ marginBottom: '14px' }}>
                    <h2 className="section-heading">
                      {getTriggerLabel(selectedRun.trigger)} ({selectedRun.date})
                    </h2>
                    <span className="field-hint tabular">
                      开始于 {formatLocalTimeWithSeconds(selectedRun.startedAt)}
                    </span>
                  </div>

                  {selectedRun.results.map((item, resultIdx) => {
                    const meta = getSiteStatusMeta(item.status)
                    return (
                      <div
                        key={`${selectedRun.id}-${item.siteId}-${item.accountId ?? resultIdx}`}
                        className="log-site-block"
                      >
                        <div className="log-site-head">
                          <div>
                            <span className="site-cell-name" style={{ display: 'inline' }}>
                              {item.accountLabel ? `${item.siteName} (${item.accountLabel})` : item.siteName}
                            </span>
                            <span className="field-hint" style={{ marginLeft: '10px' }}>
                              {getAuthTypeLabel(item.authType)} · 耗时 {(item.durationMs / 1000).toFixed(1)}s
                              {item.balance?.delta !== undefined
                                ? ` · 余额变化 ${item.balance.delta > 0 ? '+' : ''}${item.balance.delta}${item.balance.unit ? ` ${item.balance.unit}` : ''}`
                                : ''}
                            </span>
                          </div>
                          <span className={`status-cell ${meta.tone}`}>{meta.label}</span>
                        </div>

                        <div className="log-steps">
                          {item.logs.map((step, idx) => (
                            <div key={idx} className={`log-step-line ${step.level}`}>
                              <span className="log-step-time tabular">
                                {formatLocalTimeWithSeconds(step.timestamp)}
                              </span>
                              <span>{step.message}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </>
              )
            )}
          </div>
        </div>
      )}
    </main>
  )
}
