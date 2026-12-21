import { memo } from 'react'
import { Minus, Plus, Shield, Trash2, X } from 'lucide-react'
import type {
  EmbeddedBrowserActionType,
  EmbeddedBrowserSessionActionType,
  EmbeddedBrowserSessionInfo
} from '../../../shared/types'

interface BrowserSessionBarProps {
  partitionLabel: string
  sessionInfo: EmbeddedBrowserSessionInfo | null
  sessionFeedback: string | null
  sessionBusy: boolean
  zoomPct: number
  onAction: (action: EmbeddedBrowserActionType) => void
  onSessionAction: (action: EmbeddedBrowserSessionActionType) => void
  onClose: () => void
}

export const BrowserSessionBar = memo(function BrowserSessionBar({
  partitionLabel,
  sessionInfo,
  sessionFeedback,
  sessionBusy,
  zoomPct,
  onAction,
  onSessionAction,
  onClose
}: BrowserSessionBarProps) {
  return (
    <div className="browser-session-bar" data-testid="browser-session-bar">
      <div className="browser-session-meta">
        <span className="status-cell info" data-testid="session-partition-badge">
          {sessionInfo?.partitionLabel ?? partitionLabel}
        </span>
        <span className="browser-session-text tabular" data-testid="session-cookie-count">
          站点 Cookie: {sessionInfo?.siteCookieCount ?? 0} 项
        </span>
        <span
          className={`status-cell ${sessionInfo?.hasCfClearance ? 'success' : 'neutral'}`}
          data-testid="session-cf-badge"
        >
          {sessionInfo?.hasCfClearance ? 'CF 盾有效' : '无 CF 盾'}
        </span>
        {sessionFeedback && (
          <span className="picker-feedback" role="status" data-testid="session-feedback">
            {sessionFeedback}
          </span>
        )}
      </div>

      <div className="browser-session-actions">
        <div className="browser-zoom-controls" role="group" aria-label="页面缩放">
          <button
            type="button"
            className="btn-icon-ghost"
            onClick={() => onAction('zoom_out')}
            aria-label="缩小页面"
            title="缩小 (Ctrl+-)"
            data-testid="btn-browser-zoom-out"
          >
            <Minus size={14} strokeWidth={2} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn-ghost tabular"
            onClick={() => onAction('zoom_reset')}
            title="重置为 100% (Ctrl+0)"
            data-testid="btn-browser-zoom-reset"
          >
            {zoomPct}%
          </button>
          <button
            type="button"
            className="btn-icon-ghost"
            onClick={() => onAction('zoom_in')}
            aria-label="放大页面"
            title="放大 (Ctrl+=)"
            data-testid="btn-browser-zoom-in"
          >
            <Plus size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          className="btn-secondary"
          disabled={sessionBusy}
          onClick={() => onSessionAction('clear_site_cookies')}
          data-testid="btn-clear-site-cookies"
        >
          <Trash2 size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>清当前站登录态</span>
        </button>

        {sessionInfo && sessionInfo.otherAccountPartitionsCount > 0 && (
          <button
            type="button"
            className="btn-secondary"
            disabled={sessionBusy || !sessionInfo.hasCfClearance}
            onClick={() => onSessionAction('sync_cf_clearance')}
            data-testid="btn-sync-cf-clearance"
          >
            <Shield size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>同步 CF 盾到其他账号</span>
          </button>
        )}

        <button
          type="button"
          className="btn-icon-ghost"
          onClick={onClose}
          aria-label="关闭会话面板"
        >
          <X size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
})
