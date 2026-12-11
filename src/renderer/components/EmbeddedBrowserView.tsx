import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  RotateCw,
  X
} from 'lucide-react'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserState,
  PickedElementResult,
  SiteConfig,
  SiteDailyStatus
} from '../../shared/types'

export type PickedApplyTarget =
  | 'checkin_button'
  | 'oauth_button'
  | 'logged_in_selector'
  | 'append_step'
  | 'append_pre_login_step'

interface EmbeddedBrowserViewProps {
  browser: EmbeddedBrowserState
  sites: SiteConfig[]
  dailyStatus: Record<string, SiteDailyStatus>
  onBackToSites: () => void
  onSelectSite: (siteId: string) => void
  onNavigate: (url: string) => void
  onAction: (action: 'back' | 'forward' | 'reload') => void
  onTogglePicker: (enabled: boolean) => void
  onApplyPicked: (
    siteId: string,
    target: PickedApplyTarget,
    picked: PickedElementResult
  ) => Promise<void>
  onClose: () => void
  onMarkManualSigned: (siteId: string) => void
  onBoundsChange: (bounds: EmbeddedBrowserBounds) => void
}

export function EmbeddedBrowserView({
  browser,
  sites,
  dailyStatus,
  onBackToSites,
  onSelectSite,
  onNavigate,
  onAction,
  onTogglePicker,
  onApplyPicked,
  onClose,
  onMarkManualSigned,
  onBoundsChange
}: EmbeddedBrowserViewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const [urlDraft, setUrlDraft] = useState<{ base: string; value: string } | null>(null)
  const urlInput = urlDraft && urlDraft.base === browser.url ? urlDraft.value : browser.url

  const pickedBaseKey = browser.lastPicked
    ? `${browser.lastPicked.selector}|${browser.lastPicked.tagName}|${browser.lastPicked.text}`
    : ''
  const [selectorDraft, setSelectorDraft] = useState<{ key: string; value: string } | null>(null)
  const [feedbackDraft, setFeedbackDraft] = useState<{ key: string; text: string } | null>(null)

  const selectedSelector =
    selectorDraft && selectorDraft.key === pickedBaseKey
      ? selectorDraft.value
      : browser.lastPicked?.selector ?? ''
  const pickerFeedback =
    feedbackDraft && feedbackDraft.key === pickedBaseKey ? feedbackDraft.text : null

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    let rafId = 0
    const syncBounds = (): void => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        const rect = stage.getBoundingClientRect()
        onBoundsChange({
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height
        })
      })
    }

    syncBounds()
    const observer = new ResizeObserver(syncBounds)
    observer.observe(stage)
    window.addEventListener('resize', syncBounds)

    return () => {
      cancelAnimationFrame(rafId)
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
    }
  }, [onBoundsChange])

  const currentSite = sites.find((s) => s.id === browser.siteId)
  const currentStatus = browser.siteId ? dailyStatus[browser.siteId]?.status : undefined
  const isManualPending =
    (currentSite?.authType === 'manual' ||
      currentSite?.checkinRule.mode === 'manual' ||
      currentStatus === 'need_manual') &&
    currentStatus !== 'success' &&
    currentStatus !== 'already_signed'

  const activePicked: PickedElementResult | undefined = browser.lastPicked
    ? {
        ...browser.lastPicked,
        selector: selectedSelector || browser.lastPicked.selector,
        suggestedStep:
          browser.lastPicked.suggestedStep.type === 'click'
            ? {
                ...browser.lastPicked.suggestedStep,
                selector: selectedSelector || browser.lastPicked.selector
              }
            : browser.lastPicked.suggestedStep.type === 'fill'
              ? {
                  ...browser.lastPicked.suggestedStep,
                  selector: selectedSelector || browser.lastPicked.selector
                }
              : browser.lastPicked.suggestedStep.type === 'extract_text'
                ? {
                    ...browser.lastPicked.suggestedStep,
                    selector: selectedSelector || browser.lastPicked.selector
                  }
                : browser.lastPicked.suggestedStep
      }
    : undefined

  const handleSubmitUrl = (e: FormEvent): void => {
    e.preventDefault()
    if (urlInput.trim()) {
      setUrlDraft(null)
      onNavigate(urlInput.trim())
    }
  }

  const handleCopySelector = async (): Promise<void> => {
    if (!activePicked) return
    try {
      await navigator.clipboard.writeText(activePicked.selector)
      setFeedbackDraft({ key: pickedBaseKey, text: '已复制选择器' })
    } catch {
      setFeedbackDraft({ key: pickedBaseKey, text: '复制失败，请手动选中复制' })
    }
  }

  const handleApply = async (target: PickedApplyTarget, label: string): Promise<void> => {
    if (!activePicked || !browser.siteId) return
    await onApplyPicked(browser.siteId, target, activePicked)
    setFeedbackDraft({ key: pickedBaseKey, text: `已${label}` })
  }

  return (
    <main className="browser-workspace" data-testid="embedded-browser-view">
      <div className="browser-shell">
        <div className="browser-toolbar">
          <div className="browser-toolbar-left">
            <button
              type="button"
              className="btn-ghost"
              onClick={onBackToSites}
              data-testid="btn-browser-back-list"
            >
              <ArrowLeft size={15} strokeWidth={1.9} />
              <span>返回列表</span>
            </button>

            <span className="browser-sep" aria-hidden="true" />

            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!browser.canGoBack}
              onClick={() => onAction('back')}
              aria-label="后退"
              title="后退"
            >
              <ChevronLeft size={16} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!browser.canGoForward}
              onClick={() => onAction('forward')}
              aria-label="前进"
              title="前进"
            >
              <ChevronRight size={16} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              onClick={() => onAction('reload')}
              aria-label="刷新页面"
              title="刷新页面"
            >
              <RotateCw
                size={14}
                strokeWidth={1.9}
                className={browser.loading ? 'spin' : undefined}
              />
            </button>
          </div>

          <form className="browser-address-form" onSubmit={handleSubmitUrl}>
            <input
              type="text"
              className="browser-address-input"
              value={urlInput}
              onChange={(e) => setUrlDraft({ base: browser.url, value: e.target.value })}
              aria-label="站点地址栏"
              data-testid="embedded-browser-url"
            />
          </form>

          <div className="browser-toolbar-right">
            <button
              type="button"
              className={browser.pickerActive ? 'btn-primary' : 'btn-ghost'}
              onClick={() => onTogglePicker(!browser.pickerActive)}
              title="在页面上点选元素，自动生成稳定 CSS 选择器"
              data-testid="btn-browser-picker"
            >
              <Crosshair size={14} strokeWidth={1.9} />
              <span>{browser.pickerActive ? '退出拾取' : '拾取元素'}</span>
            </button>

            {sites.length > 0 && (
              <select
                className="browser-site-select"
                value={browser.siteId ?? ''}
                onChange={(e) => {
                  if (e.target.value) onSelectSite(e.target.value)
                }}
                aria-label="切换内置浏览站点"
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}

            {isManualPending && browser.siteId && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => onMarkManualSigned(browser.siteId!)}
                data-testid="btn-browser-mark-signed"
              >
                <Check size={14} strokeWidth={2.2} />
                <span>标记已签</span>
              </button>
            )}

            <button
              type="button"
              className="btn-icon-ghost"
              onClick={onClose}
              aria-label="关闭内置浏览"
              title="关闭内置浏览"
              data-testid="btn-browser-close"
            >
              <X size={16} strokeWidth={1.9} />
            </button>
          </div>
        </div>

        {browser.pickerActive && (
          <div className="picker-hint-bar" data-testid="picker-active-banner">
            <span>
              拾取模式已开启：移动鼠标高亮元素，点击页面目标即可生成稳定选择器（不会触发页面原点击，按 Esc 取消）。
            </span>
          </div>
        )}

        {activePicked && !browser.pickerActive && (
          <div className="picker-result-bar" data-testid="picker-result-bar">
            <div className="picker-result-top">
              <div className="picker-result-info">
                <span className="picker-tag-pill">&lt;{activePicked.tagName}&gt;</span>
                <code className="picker-selector-code" data-testid="picked-selector-value">
                  {activePicked.selector}
                </code>
                {activePicked.text && (
                  <span className="picker-text-preview" title={activePicked.text}>
                    「{activePicked.text.slice(0, 28)}」
                  </span>
                )}
                {pickerFeedback && (
                  <span className="picker-feedback" data-testid="picker-feedback">
                    {pickerFeedback}
                  </span>
                )}
              </div>

              <div className="picker-result-actions">
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => void handleCopySelector()}
                  data-testid="btn-copy-picked-selector"
                >
                  <Copy size={13} strokeWidth={1.9} />
                  <span>复制</span>
                </button>
                {currentSite && (
                  <>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => void handleApply('checkin_button', '设为签到按钮')}
                      data-testid="btn-apply-checkin-btn"
                    >
                      <span>设为签到按钮</span>
                    </button>
                    {currentSite.authType !== 'manual' && (
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => void handleApply('append_pre_login_step', '追加登录前步骤')}
                        title="追加为登录前动作链 (preLoginSteps) 的一步，不改变当前签到模式"
                        data-testid="btn-append-pre-login-step"
                      >
                        <span>登录前步骤</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => void handleApply('append_step', '追加到动作链')}
                      data-testid="btn-append-recipe-step"
                    >
                      <span>追加动作链</span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => void handleApply('logged_in_selector', '设为已登录校验')}
                      data-testid="btn-apply-loggedin-sel"
                    >
                      <span>已登录校验</span>
                    </button>
                    {(currentSite.authType === 'linuxdo' || currentSite.authType === 'github') && (
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => void handleApply('oauth_button', '设为 OAuth 按钮')}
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
                  <X size={14} strokeWidth={1.9} />
                </button>
              </div>
            </div>

            {(activePicked.warning || activePicked.alternatives.length > 0) && (
              <div className="picker-result-sub">
                {activePicked.warning && (
                  <span className="picker-warning">{activePicked.warning}</span>
                )}
                {activePicked.alternatives.length > 0 && (
                  <div className="picker-alts">
                    <span className="picker-alt-label">备选:</span>
                    {[browser.lastPicked!.selector, ...activePicked.alternatives].map((alt) => (
                      <button
                        key={alt}
                        type="button"
                        className={`picker-alt-chip ${alt === activePicked.selector ? 'active' : ''}`}
                        onClick={() => setSelectorDraft({ key: pickedBaseKey, value: alt })}
                      >
                        {alt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div
          ref={stageRef}
          className="embedded-browser-stage"
          data-testid="embedded-browser-stage"
        />
      </div>
    </main>
  )
}
