import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Code2,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  FolderOpen,
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Shield,
  Square,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import { formatPartitionBadgeLabel } from '../../shared/embedded-browser-utils'
import { formatBytes } from '../../shared/update-utils'
import type {
  EmbeddedBrowserActionType,
  EmbeddedBrowserBounds,
  EmbeddedBrowserSessionActionType,
  EmbeddedBrowserSessionInfo,
  EmbeddedBrowserState,
  PickedElementResult,
  RecipeStep,
  SelectorHighlightResult,
  SiteConfig,
  SiteDailyStatus
} from '../../shared/types'

export type PickedApplyTarget =
  | 'checkin_button'
  | 'oauth_button'
  | 'logged_in_selector'
  | 'balance_selector'
  | 'append_step'
  | 'append_pre_login_step'

interface EmbeddedBrowserViewProps {
  browser: EmbeddedBrowserState
  sites: SiteConfig[]
  dailyStatus: Record<string, SiteDailyStatus>
  onBackToSites: () => void
  onSelectSite: (siteId: string, accountId?: string) => void
  onSwitchTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onNavigate: (url: string) => void
  onAction: (action: EmbeddedBrowserActionType) => void
  onFindInPage: (query: string, options?: { forward?: boolean; findNext?: boolean }) => void
  onTogglePicker: (enabled: boolean) => void
  onHighlightSelector: (selector: string) => Promise<SelectorHighlightResult>
  onToggleRecording: (enabled: boolean) => void
  onEditRecording: (action: 'undo' | 'clear') => void
  onSaveRecordedSteps: (
    siteId: string,
    target: 'steps' | 'preLoginSteps',
    steps: RecipeStep[]
  ) => Promise<void>
  onApplyPicked: (
    siteId: string,
    target: PickedApplyTarget,
    picked: PickedElementResult
  ) => Promise<void>
  onLoadSessionInfo: () => Promise<EmbeddedBrowserSessionInfo | null>
  onSessionAction: (
    action: EmbeddedBrowserSessionActionType
  ) => Promise<{ ok: boolean; message: string; sessionInfo?: EmbeddedBrowserSessionInfo | null }>
  onClose: () => void
  onMarkManualSigned: (siteId: string) => void
  onBoundsChange: (bounds: EmbeddedBrowserBounds) => void
}

function summarizeStep(step: RecipeStep): string {
  if (step.type === 'click') {
    const label = step.text || step.selector || '元素'
    return `点击 ${label.slice(0, 18)}`
  }
  if (step.type === 'fill') {
    return `填写 ${(step.selector || '输入框').slice(0, 18)}`
  }
  if (step.type === 'extract_text') {
    return `提取 ${(step.selector || '文本').slice(0, 18)}`
  }
  if (step.type === 'wait') {
    return `等待 ${step.ms}ms`
  }
  return step.type
}

export function EmbeddedBrowserView({
  browser,
  sites,
  dailyStatus,
  onBackToSites,
  onSelectSite,
  onSwitchTab,
  onCloseTab,
  onNavigate,
  onAction,
  onFindInPage,
  onTogglePicker,
  onHighlightSelector,
  onToggleRecording,
  onEditRecording,
  onSaveRecordedSteps,
  onApplyPicked,
  onLoadSessionInfo,
  onSessionAction,
  onClose,
  onMarkManualSigned,
  onBoundsChange
}: EmbeddedBrowserViewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const [urlDraft, setUrlDraft] = useState<{ base: string; value: string } | null>(null)
  const urlInput = urlDraft && urlDraft.base === browser.url ? urlDraft.value : browser.url

  const pickedBaseKey = browser.lastPicked
    ? `${browser.activeTabId ?? ''}|${browser.lastPicked.selector}|${browser.lastPicked.tagName}|${browser.lastPicked.text}`
    : ''
  const [selectorDraft, setSelectorDraft] = useState<{ key: string; value: string } | null>(null)
  const [feedbackDraft, setFeedbackDraft] = useState<{ key: string; text: string } | null>(null)
  const [highlightState, setHighlightState] = useState<{
    key: string
    result: SelectorHighlightResult
  } | null>(null)

  const [findOpenManual, setFindOpenManual] = useState(false)
  const [findDraft, setFindDraft] = useState('')
  const findBarOpen = findOpenManual || Boolean(browser.find?.active)

  const [sessionOpen, setSessionOpen] = useState(false)
  const [sessionInfo, setSessionInfo] = useState<EmbeddedBrowserSessionInfo | null>(null)
  const [sessionFeedback, setSessionFeedback] = useState<string | null>(null)
  const [sessionBusy, setSessionBusy] = useState(false)
  const [recordFeedback, setRecordFeedback] = useState<string | null>(null)

  const selectedSelector =
    selectorDraft && selectorDraft.key === pickedBaseKey
      ? selectorDraft.value
      : browser.lastPicked?.selector ?? ''
  const pickerFeedback =
    feedbackDraft && feedbackDraft.key === pickedBaseKey ? feedbackDraft.text : null

  const highlightLookupKey = `${browser.activeTabId ?? ''}|${selectedSelector}`
  const activeHighlight =
    highlightState && highlightState.key === highlightLookupKey ? highlightState.result : null

  // Sync native WebContentsView bounds with the stage DOM box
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

  // Focus find input whenever Ctrl+F or button opens the find bar
  useEffect(() => {
    if (findBarOpen) {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    }
  }, [findBarOpen])

  // Real-time highlight verification whenever picked element / alternative selector changes
  useEffect(() => {
    if (!selectedSelector || browser.pickerActive || !browser.lastPicked) return
    let active = true
    const key = `${browser.activeTabId ?? ''}|${selectedSelector}`
    void onHighlightSelector(selectedSelector).then((res) => {
      if (active) {
        setHighlightState({ key, result: res })
      }
    })
    return () => {
      active = false
    }
  }, [browser.activeTabId, browser.lastPicked, browser.pickerActive, onHighlightSelector, selectedSelector])

  // Keep session panel fresh when switching tabs or finishing navigation while panel is open
  useEffect(() => {
    if (!sessionOpen || browser.loading || !browser.activeTabId) return
    let active = true
    void onLoadSessionInfo().then((info) => {
      if (active) setSessionInfo(info)
    })
    return () => {
      active = false
    }
  }, [browser.activeTabId, browser.loading, onLoadSessionInfo, sessionOpen])

  // Renderer-side keyboard shortcuts (when focus is in toolbar/address bar instead of WebContentsView)
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFindOpenManual(true)
        findInputRef.current?.focus()
      } else if (e.key === 'Escape' && findBarOpen) {
        e.preventDefault()
        setFindOpenManual(false)
        setFindDraft('')
        onFindInPage('')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [findBarOpen, onFindInPage])

  const currentSite = sites.find((s) => s.id === browser.siteId)
  const enabledAccounts = currentSite?.accounts?.filter((a) => a.enabled) ?? []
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

  const recordedSteps = browser.recordedSteps ?? []
  const showRecordingBar = Boolean(browser.recordingActive) || recordedSteps.length > 0
  const zoomPct = Math.round((browser.zoomFactor || 1) * 100)
  const partitionLabel = browser.partition
    ? formatPartitionBadgeLabel(browser.partition, browser.accountLabel)
    : '会话'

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

  const handleToggleFind = (): void => {
    if (findBarOpen) {
      setFindOpenManual(false)
      setFindDraft('')
      onFindInPage('')
    } else {
      setFindOpenManual(true)
    }
  }

  const handleFindInputChange = (val: string): void => {
    setFindDraft(val)
    onFindInPage(val, { forward: true, findNext: false })
  }

  const handleFindKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (findDraft.trim()) {
        onFindInPage(findDraft, { forward: !e.shiftKey, findNext: true })
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setFindOpenManual(false)
      setFindDraft('')
      onFindInPage('')
    }
  }

  const handleToggleSessionPanel = (): void => {
    const next = !sessionOpen
    setSessionOpen(next)
    setSessionFeedback(null)
    if (next) {
      void onLoadSessionInfo().then((info) => setSessionInfo(info))
    }
  }

  const handleRunSessionAction = async (action: EmbeddedBrowserSessionActionType): Promise<void> => {
    setSessionBusy(true)
    setSessionFeedback(null)
    try {
      const res = await onSessionAction(action)
      setSessionFeedback(res.message)
      if (res.sessionInfo !== undefined) {
        setSessionInfo(res.sessionInfo)
      }
    } finally {
      setSessionBusy(false)
    }
  }

  const handleSaveRecorded = async (target: 'steps' | 'preLoginSteps'): Promise<void> => {
    if (!browser.siteId || recordedSteps.length === 0) return
    await onSaveRecordedSteps(browser.siteId, target, recordedSteps)
    onToggleRecording(false)
    onEditRecording('clear')
    setRecordFeedback(
      target === 'steps'
        ? `已将 ${recordedSteps.length} 步保存为签到动作链`
        : `已将 ${recordedSteps.length} 步追加为登录前步骤`
    )
    window.setTimeout(() => setRecordFeedback(null), 3200)
  }

  return (
    <main className="browser-workspace" data-testid="embedded-browser-view">
      <div className="browser-shell">
        {/* Multi-tab strip + Site/Account quick open */}
        {browser.tabs.length > 0 && (
          <div className="browser-tabbar">
            <div className="browser-tabs-list" role="tablist" aria-label="已打开站点标签页">
              {browser.tabs.map((tab) => {
                const isActive = tab.tabId === browser.activeTabId
                const tabTitle = tab.accountLabel
                  ? `${tab.siteName} · ${tab.accountLabel}`
                  : tab.siteName
                return (
                  <div
                    key={tab.tabId}
                    className={`browser-tab${isActive ? ' is-active' : ''}`}
                    data-testid={`browser-tab-${tab.tabId}`}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault()
                        onCloseTab(tab.tabId)
                      }
                    }}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className="browser-tab-trigger"
                      title={tab.title || tabTitle}
                      onClick={() => onSwitchTab(tab.tabId)}
                    >
                      {tab.loading && <span className="browser-tab-loading-dot" aria-hidden="true" />}
                      <span className="browser-tab-label">{tabTitle}</span>
                    </button>
                    <button
                      type="button"
                      className="browser-tab-close"
                      aria-label={`关闭标签页 ${tabTitle}`}
                      data-testid={`btn-close-tab-${tab.tabId}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onCloseTab(tab.tabId)
                      }}
                    >
                      <X size={13} strokeWidth={2} />
                    </button>
                  </div>
                )
              })}
            </div>

            <div className="browser-tabbar-selectors">
              {sites.length > 0 && (
                <select
                  className="browser-site-select"
                  value={browser.siteId ?? ''}
                  onChange={(e) => {
                    if (e.target.value) onSelectSite(e.target.value)
                  }}
                  aria-label="切换内置浏览站点"
                  data-testid="select-browser-site"
                >
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}

              {currentSite && enabledAccounts.length > 1 && (
                <select
                  className="browser-site-select browser-account-select"
                  value={browser.accountId ?? ''}
                  onChange={(e) => {
                    onSelectSite(currentSite.id, e.target.value || undefined)
                  }}
                  aria-label="切换当前站点子账号"
                  data-testid="select-browser-account"
                >
                  <option value="">默认账号</option>
                  {enabledAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}

        {/* Primary browser toolbar */}
        <div className="browser-toolbar" role="toolbar" aria-label="内置浏览器工具栏">
          <div className="browser-toolbar-left" role="group" aria-label="页面导航">
            <button
              type="button"
              className="btn-ghost"
              onClick={onBackToSites}
              data-testid="btn-browser-back-list"
            >
              <ArrowLeft size={15} strokeWidth={1.9} aria-hidden="true" />
              <span>返回列表</span>
            </button>

            <span className="browser-sep" role="separator" aria-orientation="vertical" />

            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!browser.canGoBack}
              onClick={() => onAction('back')}
              aria-label="后退"
              title="后退 (Alt+←)"
            >
              <ChevronLeft size={16} strokeWidth={1.9} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!browser.canGoForward}
              onClick={() => onAction('forward')}
              aria-label="前进"
              title="前进 (Alt+→)"
            >
              <ChevronRight size={16} strokeWidth={1.9} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              onClick={() => onAction(browser.loading ? 'stop' : 'reload')}
              aria-label={browser.loading ? '停止加载' : '刷新页面'}
              title={browser.loading ? '停止加载' : '刷新页面 (Ctrl+R)'}
              data-testid="btn-browser-reload-stop"
            >
              {browser.loading ? (
                <X size={15} strokeWidth={2} aria-hidden="true" />
              ) : (
                <RotateCw size={14} strokeWidth={1.9} aria-hidden="true" />
              )}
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

          <div className="browser-toolbar-right" role="group" aria-label="拾取与辅助工具">
            {zoomPct !== 100 && (
              <button
                type="button"
                className="browser-zoom-pill tabular"
                onClick={() => onAction('zoom_reset')}
                title="点击重置缩放至 100% (Ctrl+0)"
                data-testid="btn-browser-zoom-pill"
              >
                {zoomPct}%
              </button>
            )}

            <button
              type="button"
              className="browser-toggle-btn"
              aria-pressed={Boolean(browser.pickerActive)}
              onClick={() => onTogglePicker(!browser.pickerActive)}
              title="点选页面元素生成稳定 CSS 选择器"
              data-testid="btn-browser-picker"
            >
              <Crosshair size={14} strokeWidth={1.9} aria-hidden="true" />
              <span>拾取</span>
            </button>

            <button
              type="button"
              className={`browser-toggle-btn${browser.recordingActive ? ' is-recording' : ''}`}
              aria-pressed={Boolean(browser.recordingActive)}
              onClick={() => onToggleRecording(!browser.recordingActive)}
              title="连续录制点击与填写操作生成动作链"
              data-testid="btn-browser-record"
            >
              <Circle size={12} strokeWidth={2.2} aria-hidden="true" />
              <span>录制</span>
            </button>

            <button
              type="button"
              className="browser-toggle-btn"
              aria-pressed={sessionOpen}
              onClick={handleToggleSessionPanel}
              title="查看会话分区、Cookie / CF 盾状态与缩放控制"
              data-testid="btn-browser-session"
            >
              <Shield size={14} strokeWidth={1.9} aria-hidden="true" />
              <span>会话</span>
            </button>

            <span className="browser-sep" role="separator" aria-orientation="vertical" />

            <button
              type="button"
              className="btn-icon-ghost browser-icon-toggle"
              aria-pressed={findBarOpen}
              onClick={handleToggleFind}
              aria-label="页内查找"
              title="页内查找 (Ctrl+F)"
              data-testid="btn-browser-find"
            >
              <Search size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="btn-icon-ghost"
              onClick={() => onAction('devtools')}
              aria-label="开发者工具"
              title="开发者工具 (F12)"
              data-testid="btn-browser-devtools"
            >
              <Code2 size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="btn-icon-ghost"
              onClick={() => onAction('open_external')}
              aria-label="在系统浏览器中打开"
              title="在系统默认浏览器中打开当前页"
              data-testid="btn-browser-open-external"
            >
              <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
            </button>

            {isManualPending && browser.siteId && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => onMarkManualSigned(browser.siteId!)}
                data-testid="btn-browser-mark-signed"
              >
                <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                <span>标记已签</span>
              </button>
            )}

            <button
              type="button"
              className="btn-icon-ghost"
              onClick={onClose}
              aria-label="关闭内置浏览"
              title="关闭全部内置浏览标签页"
              data-testid="btn-browser-close"
            >
              <X size={16} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </div>

          {browser.loading && <div className="browser-loading-bar" aria-hidden="true" />}
        </div>

        {/* Inline status announcement for saved recordings */}
        {recordFeedback && (
          <div className="browser-info-bar" role="status" data-testid="recording-saved-feedback">
            <span>{recordFeedback}</span>
          </div>
        )}

        {/* Inline Find-in-Page bar */}
        {findBarOpen && (
          <div className="browser-find-bar" data-testid="browser-find-bar">
            <Search size={14} strokeWidth={1.9} className="browser-find-icon" aria-hidden="true" />
            <input
              ref={findInputRef}
              type="text"
              className="browser-find-input"
              value={findDraft}
              onChange={(e) => handleFindInputChange(e.target.value)}
              onKeyDown={handleFindKeyDown}
              placeholder="在当前页面查找文本..."
              aria-label="页内查找关键词"
              data-testid="input-browser-find"
            />
            <span className="browser-find-count tabular" data-testid="browser-find-count">
              {findDraft.trim()
                ? `${browser.find?.activeMatchOrdinal ?? 0} / ${browser.find?.matches ?? 0}`
                : '输入关键词'}
            </span>
            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!findDraft.trim()}
              onClick={() => onFindInPage(findDraft, { forward: false, findNext: true })}
              aria-label="上一个匹配项"
              title="上一个 (Shift+Enter)"
            >
              <ChevronUp size={15} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              disabled={!findDraft.trim()}
              onClick={() => onFindInPage(findDraft, { forward: true, findNext: true })}
              aria-label="下一个匹配项"
              title="下一个 (Enter)"
            >
              <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-icon-ghost"
              onClick={handleToggleFind}
              aria-label="关闭页内查找"
              title="关闭 (Esc)"
              data-testid="btn-close-find"
            >
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Inline Session, Cookie, CF & Zoom utility bar */}
        {sessionOpen && (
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
                onClick={() => void handleRunSessionAction('clear_site_cookies')}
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
                  onClick={() => void handleRunSessionAction('sync_cf_clearance')}
                  data-testid="btn-sync-cf-clearance"
                >
                  <Shield size={13} strokeWidth={1.9} aria-hidden="true" />
                  <span>同步 CF 盾到其他账号</span>
                </button>
              )}

              <button
                type="button"
                className="btn-icon-ghost"
                onClick={() => setSessionOpen(false)}
                aria-label="关闭会话面板"
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Load Error recovery bar */}
        {browser.loadError && (
          <div className="browser-error-bar" role="alert" data-testid="browser-load-error">
            <div className="browser-error-info">
              <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
              <span>
                页面加载失败 ({browser.loadError.errorDescription}, 错误码 {browser.loadError.errorCode})
              </span>
            </div>
            <div className="browser-session-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => onAction('reload')}
                data-testid="btn-error-retry"
              >
                <RotateCcw size={13} strokeWidth={1.9} aria-hidden="true" />
                <span>重试加载</span>
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onAction('open_external')}
              >
                <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                <span>系统浏览器打开</span>
              </button>
            </div>
          </div>
        )}

        {/* Download status bar */}
        {browser.lastDownload && (
          <div className="browser-download-bar" data-testid="browser-download-bar">
            <div className="browser-download-info">
              <Download size={14} strokeWidth={2} aria-hidden="true" />
              <span className="browser-download-name">{browser.lastDownload.fileName}</span>
              <span className="browser-download-meta tabular">
                {browser.lastDownload.state === 'progressing'
                  ? `下载中 ${formatBytes(browser.lastDownload.receivedBytes)}${browser.lastDownload.totalBytes > 0 ? ` / ${formatBytes(browser.lastDownload.totalBytes)}` : ''}`
                  : browser.lastDownload.state === 'completed'
                    ? '下载完成'
                    : browser.lastDownload.state === 'cancelled'
                      ? '已取消'
                      : '下载中断'}
              </span>
            </div>
            <div className="browser-session-actions">
              {browser.lastDownload.state === 'completed' && browser.lastDownload.savePath && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleRunSessionAction('show_download_in_folder')}
                >
                  <FolderOpen size={13} strokeWidth={1.9} aria-hidden="true" />
                  <span>打开所在目录</span>
                </button>
              )}
              <button
                type="button"
                className="btn-icon-ghost"
                onClick={() => void handleRunSessionAction('dismiss_download')}
                aria-label="关闭下载提示"
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Element Picker active hint bar */}
        {browser.pickerActive && (
          <div className="picker-hint-bar" data-testid="picker-active-banner">
            <span>
              拾取模式已开启：移动鼠标高亮元素，点击页面目标即可生成稳定选择器（不会触发页面原点击，按 Esc 取消）。
            </span>
          </div>
        )}

        {/* Continuous Step Recording bar */}
        {showRecordingBar && (
          <div className="browser-recording-bar" data-testid="browser-recording-bar">
            <div className="browser-recording-top">
              <div className="browser-recording-info">
                <span
                  className={`browser-record-dot${browser.recordingActive ? ' is-live' : ''}`}
                  aria-hidden="true"
                />
                <span className="browser-recording-title">
                  {browser.recordingActive
                    ? `正在录制步骤（已录 ${recordedSteps.length} 步）：请正常点击按钮或输入内容`
                    : `录制已暂停（共 ${recordedSteps.length} 步）`}
                </span>
              </div>

              <div className="browser-recording-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => onToggleRecording(!browser.recordingActive)}
                  data-testid="btn-record-toggle-state"
                >
                  {browser.recordingActive ? (
                    <>
                      <Square size={12} strokeWidth={2.2} aria-hidden="true" />
                      <span>停止录制</span>
                    </>
                  ) : (
                    <>
                      <Circle size={12} strokeWidth={2.2} aria-hidden="true" />
                      <span>继续录制</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={recordedSteps.length === 0}
                  onClick={() => onEditRecording('undo')}
                  data-testid="btn-record-undo"
                >
                  <Undo2 size={13} strokeWidth={1.9} aria-hidden="true" />
                  <span>撤销</span>
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={recordedSteps.length === 0}
                  onClick={() => onEditRecording('clear')}
                  data-testid="btn-record-clear"
                >
                  <span>清空</span>
                </button>
                {currentSite && (
                  <>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={recordedSteps.length === 0}
                      onClick={() => void handleSaveRecorded('steps')}
                      data-testid="btn-record-save-steps"
                    >
                      <span>保存为动作链</span>
                    </button>
                    {currentSite.authType !== 'manual' && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={recordedSteps.length === 0}
                        onClick={() => void handleSaveRecorded('preLoginSteps')}
                        data-testid="btn-record-save-prelogin"
                      >
                        <span>保存为登录前步骤</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {recordedSteps.length > 0 && (
              <div className="browser-recorded-chips" data-testid="recorded-steps-list">
                {recordedSteps.map((step, idx) => (
                  <span key={`${step.type}-${idx}`} className="browser-recorded-chip tabular">
                    {idx + 1}. {summarizeStep(step)}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Picker Result bar with real-time match highlight & balance target */}
        {activePicked && !browser.pickerActive && (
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
                  <span className="picker-feedback" role="status" data-testid="picker-feedback">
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
                  <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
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
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => void handleApply('balance_selector', '设为余额验账元素')}
                      title="设为 DOM 余额验账选择器 (verify.selector)"
                      data-testid="btn-apply-balance-sel"
                    >
                      <span>余额验账</span>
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
                  <X size={14} strokeWidth={1.9} aria-hidden="true" />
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
