import { formatLocalTimeWithSeconds } from '../../../shared/date'
import type { RunRecord } from '../../../shared/types'
import { getAuthTypeLabel, getSiteStatusMeta, getTriggerLabel } from '../status-meta'

interface RunRecordDetailProps {
  run: RunRecord
}

export function RunRecordDetail({ run }: RunRecordDetailProps) {
  return (
    <>
      <div className="log-site-head" style={{ marginBottom: '14px' }}>
        <h2 className="section-heading">
          {getTriggerLabel(run.trigger)} ({run.date})
        </h2>
        <span className="field-hint tabular">
          开始于 {formatLocalTimeWithSeconds(run.startedAt)}
        </span>
      </div>

      {run.results.map((item, resultIdx) => {
        const meta = getSiteStatusMeta(item.status)
        return (
          <div
            key={`${run.id}-${item.siteId}-${item.accountId ?? resultIdx}`}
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
}
