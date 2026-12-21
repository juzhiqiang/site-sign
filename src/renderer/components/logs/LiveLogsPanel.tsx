import { formatLocalTimeWithSeconds } from '../../../shared/date'
import type { ActiveRunState } from '../../../shared/types'
import type { LiveLogItem } from '../../hooks/useAppStore'
import { getSiteStatusMeta } from '../status-meta'

interface LiveLogsPanelProps {
  activeRun: ActiveRunState
  liveLogs: LiveLogItem[]
}

export function LiveLogsPanel({ activeRun, liveLogs }: LiveLogsPanelProps) {
  const activeMeta = getSiteStatusMeta(activeRun.currentStatus)

  return (
    <div data-testid="live-logs-panel">
      <div className="log-site-head" style={{ marginBottom: '14px' }}>
        <h2 className="section-heading">
          {activeRun.running
            ? activeRun.cancelling
              ? '实时执行流: 正在停止任务...'
              : `实时执行流: ${activeRun.currentSiteName || '初始化中'}`
            : '最近一次实时执行流'}
        </h2>
        <span className={`status-cell ${activeRun.running ? activeMeta.tone : 'neutral'}`}>
          {activeRun.running ? (activeRun.cancelling ? '停止中' : activeMeta.label) : '已结束'}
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
  )
}
