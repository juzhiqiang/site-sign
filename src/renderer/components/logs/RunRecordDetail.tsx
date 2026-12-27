import { memo, useState } from 'react'
import { formatLocalTimeWithSeconds } from '../../../shared/date'
import type { FailureEvidence, RunRecord } from '../../../shared/types'
import {
  getAuthTypeLabel,
  getSiteStatusMeta,
  getTriggerLabel,
  getVerificationBadge
} from '../status-meta'

interface RunRecordDetailProps {
  run: RunRecord
}

export function FailureEvidenceBox({ evidence }: { evidence: FailureEvidence }) {
  const [expanded, setExpanded] = useState(false)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const handleToggleImage = async (): Promise<void> => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (imageUrl || !evidence.screenshotFile) return
    setLoading(true)
    try {
      const dataUrl = await window.siteSignApi.readEvidenceImage(evidence.screenshotFile)
      setImageUrl(dataUrl)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="evidence-box" data-testid="failure-evidence-box">
      <div className="evidence-head">
        <span className="evidence-title">失败现场留证</span>
        {evidence.screenshotFile && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void handleToggleImage()}
            data-testid="btn-toggle-evidence"
          >
            {expanded ? '收起截图' : '查看失败截图'}
          </button>
        )}
      </div>
      <div className="evidence-meta">
        {evidence.url && <div>停留地址: {evidence.url}</div>}
        {evidence.title && <div>页面标题: {evidence.title}</div>}
        {evidence.alerts && evidence.alerts.length > 0 && (
          <div>页面提示: {evidence.alerts.join(' / ')}</div>
        )}
        {evidence.visibleButtons && evidence.visibleButtons.length > 0 && (
          <div>可见按钮: {evidence.visibleButtons.join(' / ')}</div>
        )}
      </div>
      {expanded && (
        <div className="evidence-preview">
          {loading ? (
            <span className="field-hint">正在加载截图...</span>
          ) : imageUrl ? (
            <img
              src={imageUrl}
              alt="失败现场截图"
              className="evidence-img"
              data-testid="evidence-screenshot-img"
            />
          ) : (
            <span className="field-hint">截图文件已清理或不可用</span>
          )}
        </div>
      )}
    </div>
  )
}

export const RunRecordDetail = memo(function RunRecordDetail({ run }: RunRecordDetailProps) {
  return (
    <>
      <div className="log-detail-header">
        <h2 className="section-heading">
          {getTriggerLabel(run.trigger)} ({run.date})
        </h2>
        <span className="field-hint tabular">
          开始于 {formatLocalTimeWithSeconds(run.startedAt)}
        </span>
      </div>

      {run.results.map((item, resultIdx) => {
        const meta = getSiteStatusMeta(item.status, item.siteFault)
        const verifyBadge = getVerificationBadge(item.verification, item.status)
        return (
          <div
            key={`${run.id}-${item.siteId}-${item.accountId ?? resultIdx}`}
            className="log-site-block"
          >
            <div className="log-site-head">
              <div className="log-site-title-group">
                <span className="log-site-name">
                  {item.accountLabel ? `${item.siteName} (${item.accountLabel})` : item.siteName}
                </span>
                <span className="log-site-meta">
                  {getAuthTypeLabel(item.authType)} · 耗时 {(item.durationMs / 1000).toFixed(1)}s
                  {(item.balance?.after ?? item.balance?.before) !== undefined
                    ? ` · 余额 ${item.balance?.after ?? item.balance?.before}${item.balance?.unit ? ` ${item.balance?.unit}` : ''}`
                    : ''}
                  {verifyBadge ? ` · ${verifyBadge.label}` : ''}
                  {item.retryCount ? ' · 当日自动重试 ' + item.retryCount + ' 次' : ''}
                  {item.nextRetryAt
                    ? ' · 计划重试 ' + formatLocalTimeWithSeconds(item.nextRetryAt)
                    : ''}
                  {item.recoveryReason === 'uncertain' ? ' · 结果待核实，仅只读核对' : ''}
                  {item.siteFault ? ` · ${item.siteFault.label}` : ''}
                </span>
              </div>
              <span className={`status-cell ${meta.tone}`}>
                <span className={`status-dot ${meta.tone}`} aria-hidden="true" />
                <span>{meta.label}</span>
              </span>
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

            {item.evidence && <FailureEvidenceBox evidence={item.evidence} />}
          </div>
        )
      })}
    </>
  )
})
