import { memo } from 'react'
import { Copy, X } from 'lucide-react'
import type {
  PickedElementResult,
  SelectorHighlightResult,
  SiteConfig
} from '../../../shared/types'
import type { PickedApplyTarget } from '../EmbeddedBrowserView'

interface BrowserPickerBarProps {
  baseSelector: string
  activePicked: PickedElementResult
  activeHighlight: SelectorHighlightResult | null
  pickerFeedback: string | null
  currentSite?: SiteConfig
  onCopySelector: () => void
  onApply: (target: PickedApplyTarget, label: string) => void
  onSelectAlternative: (selector: string) => void
  onTogglePicker: (enabled: boolean) => void
}

export const BrowserPickerBar = memo(function BrowserPickerBar({
  baseSelector,
  activePicked,
  activeHighlight,
  pickerFeedback,
  currentSite,
  onCopySelector,
  onApply,
  onSelectAlternative,
  onTogglePicker
}: BrowserPickerBarProps) {
  return (
    <div className="picker-result-bar" data-testid="picker-result-bar">
      <div className="picker-result-top">
        <div className="picker-result-info">
          <span className="picker-tag-pill">&lt;{activePicked.tagName}&gt;</span>
          <code className="picker-selector-code" data-testid="picked-selector-value">
            {activePicked.selector}
          </code>
          {activeHighlight && (
            <span
              className={`status-cell tabular ${
                activeHighlight.matchCount === 1
                  ? 'success'
                  : activeHighlight.matchCount > 1
                    ? 'warn'
                    : 'danger'
              }`}
              data-testid="picker-match-count"
            >
              {activeHighlight.matchCount === 1
                ? '唯一命中 (1)'
                : activeHighlight.matchCount > 1
                  ? `命中 ${activeHighlight.matchCount} 个`
                  : '未命中 (0)'}
            </span>
          )}
          {activePicked.text && (
            <span className="picker-text-preview" title={activePicked.text}>
              「{activePicked.text.slice(0, 28)}」
            </span>
          )}
          {pickerFeedback && (
            <span
              className="picker-feedback"
              style={
                pickerFeedback.startsWith('未保存')
                  ? { color: 'var(--status-danger-fg)' }
                  : undefined
              }
              role="status"
              data-testid="picker-feedback"
            >
              {pickerFeedback}
            </span>
          )}
        </div>

        <div className="picker-result-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={onCopySelector}
            data-testid="btn-copy-picked-selector"
          >
            <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>复制</span>
          </button>
          {currentSite && !activePicked.inspectionOnly && (
            <>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onApply('checkin_button', '设为签到按钮')}
                data-testid="btn-apply-checkin-btn"
              >
                <span>设为签到按钮</span>
              </button>
              {currentSite.authType !== 'manual' && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onApply('append_pre_login_step', '追加登录前步骤')}
                  title="追加为登录前动作链 (preLoginSteps) 的一步，不改变当前签到模式"
                  data-testid="btn-append-pre-login-step"
                >
                  <span>登录前步骤</span>
                </button>
              )}
              {currentSite.checkinRule.mode === 'manual' ? (
                <span>请在规则工作台录制候选</span>
              ) : (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onApply('append_step', '追加到动作链')}
                  data-testid="btn-append-recipe-step"
                >
                  <span>追加动作链</span>
                </button>
              )}
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onApply('logged_in_selector', '设为已登录校验')}
                data-testid="btn-apply-loggedin-sel"
              >
                <span>已登录校验</span>
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onApply('balance_selector', '设为余额验账元素')}
                title="保存验账规则，并将唯一金额记录到当前账号的资源中心"
                data-testid="btn-apply-balance-sel"
              >
                <span>余额验账</span>
              </button>
              {(currentSite.authType === 'linuxdo' || currentSite.authType === 'github') && (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onApply('oauth_button', '设为 OAuth 按钮')}
                  data-testid="btn-apply-oauth-btn"
                >
                  <span>OAuth 按钮</span>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onTogglePicker(true)}
            data-testid="btn-repick-element"
          >
            <span>重拾</span>
          </button>
          <button
            type="button"
            className="btn-icon-ghost"
            onClick={() => onTogglePicker(false)}
            aria-label="关闭拾取结果"
            title="关闭拾取结果"
          >
            <X size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
      </div>

      {(activePicked.warning || activePicked.alternatives.length > 0) && (
        <div className="picker-result-sub">
          {activePicked.warning && <span className="picker-warning">{activePicked.warning}</span>}
          {activePicked.alternatives.length > 0 && (
            <div className="picker-alts">
              <span className="picker-alt-label">备选:</span>
              {[baseSelector, ...activePicked.alternatives].map((alt) => (
                <button
                  key={alt}
                  type="button"
                  className={`picker-alt-chip ${alt === activePicked.selector ? 'active' : ''}`}
                  onClick={() => onSelectAlternative(alt)}
                >
                  {alt}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
})
