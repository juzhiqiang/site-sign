import type { useManualSession } from '../hooks/useManualSession'
import type { WorkflowSet } from '../../shared/workflows'
import { WorkflowEditor } from './browser/WorkflowEditor'
import { GuidedLesson } from './browser/GuidedLesson'
import { RuleWorkbench } from './browser/RuleWorkbench'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Code2,
  Workflow,
  Crosshair,
  Download,
  ExternalLink,
  FolderOpen,
  LogIn,
  RotateCcw,
  RotateCw,
  Search,
  Shield,
  Square,
  X
} from 'lucide-react'
import { formatPartitionBadgeLabel } from '../../shared/embedded-browser-utils'
import { formatLedgerKey } from '../../shared/site-utils'
import { formatBytes } from '../../shared/update-utils'
import type {
  EmbeddedBrowserActionType,
  EmbeddedBrowserAutoLoginResult,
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
import { BrowserFindBar } from './browser/BrowserFindBar'
import { BrowserPickerBar } from './browser/BrowserPickerBar'
import { BrowserRecordingBar } from './browser/BrowserRecordingBar'
import { BrowserSessionBar } from './browser/BrowserSessionBar'
import { BrowserTabBar } from './browser/BrowserTabBar'

import type { PickedApplyTarget } from '../utils/site-payload-utils'
export type { PickedApplyTarget } from '../utils/site-payload-utils'

interface EmbeddedBrowserViewProps {
  repair?: import('../../shared/diagnostics').Diagnosis
  queueControls?: ReturnType<typeof useManualSession>['controls']
  busy: boolean
  onSaveSite: (site: import('../../shared/types').SiteUpsertInput) => Promise<void>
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
  ) => Promise<string | void>
  onLoadSessionInfo: () => Promise<EmbeddedBrowserSessionInfo | null>
  onSessionAction: (
    action: EmbeddedBrowserSessionActionType
  ) => Promise<{ ok: boolean; message: string; sessionInfo?: EmbeddedBrowserSessionInfo | null }>
  onAutoLogin: (cancel?: boolean) => Promise<EmbeddedBrowserAutoLoginResult>
  onClose: () => void
  onMarkManualSigned: (siteId: string, accountId?: string) => void
  onBoundsChange: (bounds: EmbeddedBrowserBounds) => void
}

export function EmbeddedBrowserView({
  repair,
  queueControls: q,
  onSaveSite,
  busy,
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
  onAutoLogin,
  onClose,
  onMarkManualSigned,
  onBoundsChange
}: EmbeddedBrowserViewProps) {
  const [workflowOpen, toggleWorkflow] = useState(false)
  const [drafts, setDrafts] = useState(() => new Map<string, WorkflowSet>())
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const [urlDraft, setUrlDraft] = useState<{ base: string; value: string } | null>(null)
  const urlInput = urlDraft && urlDraft.base === browser.url ? urlDraft.value : browser.url

  const pickedBaseKey = browser.lastPicked
    ? `${browser.activeTabId ?? ''}|${browser.pickRevision ?? 0}|${browser.lastPicked.selector}|${browser.lastPicked.tagName}|${browser.lastPicked.text}`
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
  const [autoLoginFeedback, setAutoLoginFeedback] = useState<{
    tabId: string
    ok: boolean
    message: string
  } | null>(null)

  const selectedSelector =
    selectorDraft && selectorDraft.key === pickedBaseKey
      ? selectorDraft.value
      : (browser.lastPicked?.selector ?? '')
  const pickerFeedback =
    feedbackDraft && feedbackDraft.key === pickedBaseKey ? feedbackDraft.text : null

  const highlightLookupKey = `${browser.activeTabId ?? ''}|${selectedSelector}`
  const activeHighlight =
    highlightState && highlightState.key === highlightLookupKey ? highlightState.result : null

  // Sync native WebContentsView bounds with the stage DOM box
  useEffect(() => {
    const stage = stageNode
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
  }, [onBoundsChange, stageNode])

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
  }, [
    browser.activeTabId,
    browser.lastPicked,
    browser.pickerActive,
    onHighlightSelector,
    selectedSelector
  ])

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
  const sessionSite = currentSite?.authType === 'session' && !currentSite.accounts?.length
  const guided =
    currentSite?.workflows?.mode !== 'custom' &&
    sessionSite &&
    currentSite.checkinRule.mode === 'manual'
  const enabledAccounts = currentSite?.accounts?.filter((a) => a.enabled) ?? []
  const activeAccount = browser.accountId
    ? currentSite?.accounts?.find((a) => a.id === browser.accountId)
    : undefined
  const chooseAccount = !!currentSite?.accounts?.length && !activeAccount
  const stage = (
    <div
      ref={setStageNode}
      className="embedded-browser-stage"
      data-testid="embedded-browser-stage"
    />
  )
  const activeFlows = (activeAccount ?? currentSite)?.workflows
  const custom = activeFlows?.mode === 'custom'
  const runSaved = async (flow: 'login' | 'balance') => {
    const tabId = browser.activeTabId
    if (!tabId) return
    setAutoLoginFeedback({
      tabId,
      ok: true,
      message: flow === 'login' ? '正在运行登录流程' : '正在运行余额流程'
    })
    try {
      const result = await window.siteSignApi.runSavedWorkflow(tabId, flow)
      setAutoLoginFeedback({ tabId, ok: result.status === 'completed', message: result.message })
    } catch (e) {
      setAutoLoginFeedback({
        tabId,
        ok: false,
        message: e instanceof Error ? e.message : '流程运行失败'
      })
    }
  }
  const canAutoLogin = Boolean(
    currentSite && !['manual', 'session'].includes(activeAccount?.authType ?? currentSite.authType)
  )
  const activeAutoLoginNotice =
    autoLoginFeedback && autoLoginFeedback.tabId === (browser.activeTabId ?? '')
      ? autoLoginFeedback
      : null
  const currentStatus = browser.siteId
    ? dailyStatus[formatLedgerKey(browser.siteId, browser.accountId)]?.status
    : undefined
  const isManualPending =
    ((!custom &&
      (currentSite?.authType === 'manual' || currentSite?.checkinRule.mode === 'manual')) ||
      ['unverified', 'interrupted', 'need_manual', 'manual_opened'].includes(
        currentStatus ?? ''
      )) &&
    (!currentSite?.accounts?.length || !!activeAccount) &&
    currentStatus !== 'success' &&
    currentStatus !== 'already_signed'

  const activePicked = useMemo<PickedElementResult | undefined>(
    () =>
      browser.lastPicked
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
        : undefined,
    [browser.lastPicked, selectedSelector]
  )

  const recordedSteps = useMemo(() => browser.recordedSteps ?? [], [browser.recordedSteps])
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

  const handleCopySelector = useCallback(async (): Promise<void> => {
    if (!activePicked) return
    try {
      await navigator.clipboard.writeText(activePicked.selector)
      setFeedbackDraft({ key: pickedBaseKey, text: '已复制选择器' })
    } catch {
      setFeedbackDraft({ key: pickedBaseKey, text: '复制失败，请手动选中复制' })
    }
  }, [activePicked, pickedBaseKey])

  const handleApply = useCallback(
    async (target: PickedApplyTarget, label: string): Promise<void> => {
      if (!activePicked || !browser.siteId) return
      try {
        const message = await onApplyPicked(browser.siteId, target, activePicked)
        setFeedbackDraft({ key: pickedBaseKey, text: message ?? `已${label}` })
      } catch (err) {
        const detail = (err instanceof Error ? err.message : String(err)).replace(
          /^Error invoking remote method .*?: Error: /,
          ''
        )
        setFeedbackDraft({ key: pickedBaseKey, text: '未保存，' + detail })
      }
    },
    [activePicked, browser.siteId, onApplyPicked, pickedBaseKey]
  )

  const handleToggleFind = useCallback((): void => {
    if (findBarOpen) {
      setFindOpenManual(false)
      setFindDraft('')
      onFindInPage('')
    } else {
      setFindOpenManual(true)
    }
  }, [findBarOpen, onFindInPage])

  const handleFindInputChange = useCallback(
    (val: string): void => {
      setFindDraft(val)
      onFindInPage(val, { forward: true, findNext: false })
    },
    [onFindInPage]
  )

  const handleFindKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>): void => {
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
    },
    [findDraft, onFindInPage]
  )

  const handleFindStep = useCallback(
    (forward: boolean): void => {
      onFindInPage(findDraft, { forward, findNext: true })
    },
    [findDraft, onFindInPage]
  )

  const handleToggleSessionPanel = (): void => {
    const next = !sessionOpen
    setSessionOpen(next)
    setSessionFeedback(null)
    if (next) {
      void onLoadSessionInfo().then((info) => setSessionInfo(info))
    }
  }

  const handleRunSessionAction = useCallback(
    async (action: EmbeddedBrowserSessionActionType): Promise<void> => {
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
    },
    [onSessionAction]
  )

  const handleSaveRecorded = useCallback(
    async (target: 'steps' | 'preLoginSteps'): Promise<void> => {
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
    },
    [browser.siteId, onEditRecording, onSaveRecordedSteps, onToggleRecording, recordedSteps]
  )

  const handleAutoLoginClick = useCallback(async (): Promise<void> => {
    const tabId = browser.activeTabId ?? ''
    if (browser.autoLoginRunning) {
      await onAutoLogin(true)
      setAutoLoginFeedback({ tabId, ok: false, message: '已取消自动登录' })
      return
    }
    setAutoLoginFeedback({ tabId, ok: true, message: '正在按站点认证规则自动登录...' })
    try {
      const res = await onAutoLogin(false)
      setAutoLoginFeedback({ tabId, ok: res.ok, message: res.message })
    } catch (err) {
      setAutoLoginFeedback({
        tabId,
        ok: false,
        message: err instanceof Error ? err.message : '自动登录失败'
      })
    }
  }, [browser.activeTabId, browser.autoLoginRunning, onAutoLogin])

  const handleSelectAlternative = useCallback(
    (alt: string): void => {
      setFeedbackDraft(null)
      setSelectorDraft({ key: pickedBaseKey, value: alt })
    },
    [pickedBaseKey]
  )

  return (
    <main className="browser-workspace" data-testid="embedded-browser-view">
      <div className="browser-shell">
        <BrowserTabBar
          tabs={browser.tabs}
          activeTabId={browser.activeTabId}
          siteId={browser.siteId}
          accountId={browser.accountId}
          sites={sites}
          currentSite={currentSite}
          enabledAccounts={enabledAccounts}
          onSelectSite={onSelectSite}
          onSwitchTab={onSwitchTab}
          onCloseTab={onCloseTab}
        />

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

            {currentSite && (
              <button
                type="button"
                className="browser-toggle-btn"
                disabled={
                  browser.recordingActive || browser.autoLoginRunning || (busy && workflowOpen)
                }
                aria-pressed={workflowOpen}
                onClick={() => {
                  if (browser.pickerActive || browser.lastPicked) onTogglePicker(false)
                  toggleWorkflow(!workflowOpen)
                }}
                data-testid="workflow-toggle"
                title="标记并编辑当前账号的自动化流程"
              >
                <Workflow size={15} />
                <span>流程</span>
              </button>
            )}
            {!workflowOpen &&
              custom &&
              (['login', 'balance'] as const).map(
                (flow) =>
                  activeFlows[flow].some((s) => !s.disabled) && (
                    <button
                      type="button"
                      key={flow}
                      disabled={
                        busy || browser.recordingActive || browser.pickerActive || browser.loading
                      }
                      className="browser-toggle-btn"
                      title="运行当前账号已保存的自定义流程"
                      data-testid={flow === 'login' ? 'workflow-sign-in' : 'workflow-query'}
                      onClick={() => void runSaved(flow)}
                    >
                      {flow === 'login' ? '运行登录' : '查余额'}
                    </button>
                  )
              )}
            {!workflowOpen && !custom && canAutoLogin && (
              <button
                type="button"
                className="browser-toggle-btn"
                aria-pressed={Boolean(browser.autoLoginRunning)}
                onClick={() => void handleAutoLoginClick()}
                title={
                  browser.autoLoginRunning
                    ? '点击停止当前自动登录流程'
                    : '按站点配置的 OAuth / 账密规则在当前页面自动登录'
                }
                data-testid="btn-browser-auto-login"
              >
                {browser.autoLoginRunning ? (
                  <>
                    <Square size={12} strokeWidth={2.2} aria-hidden="true" />
                    <span>停止登录</span>
                  </>
                ) : (
                  <>
                    <LogIn size={14} strokeWidth={1.9} aria-hidden="true" />
                    <span>自动登录</span>
                  </>
                )}
              </button>
            )}

            {!workflowOpen && !guided && (
              <>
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
              </>
            )}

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
                onClick={() => onMarkManualSigned(browser.siteId!, browser.accountId)}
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

        {recordFeedback && (
          <div className="browser-info-bar" role="status" data-testid="recording-saved-feedback">
            <span>{recordFeedback}</span>
          </div>
        )}

        {!workflowOpen && activeAutoLoginNotice && (
          <div
            className={activeAutoLoginNotice.ok ? 'browser-info-bar' : 'browser-error-bar'}
            role="status"
            data-testid="browser-auto-login-feedback"
          >
            <span>{activeAutoLoginNotice.message}</span>
            {!browser.autoLoginRunning && (
              <button
                type="button"
                className="btn-icon-ghost"
                onClick={() => setAutoLoginFeedback(null)}
                aria-label="关闭自动登录提示"
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {findBarOpen && (
          <BrowserFindBar
            inputRef={findInputRef}
            findDraft={findDraft}
            findState={browser.find}
            onChange={handleFindInputChange}
            onKeyDown={handleFindKeyDown}
            onFindStep={handleFindStep}
            onClose={handleToggleFind}
          />
        )}

        {sessionOpen && (
          <BrowserSessionBar
            partitionLabel={partitionLabel}
            sessionInfo={sessionInfo}
            sessionFeedback={sessionFeedback}
            sessionBusy={sessionBusy}
            zoomPct={zoomPct}
            onAction={onAction}
            onSessionAction={(action) => void handleRunSessionAction(action)}
            onClose={() => setSessionOpen(false)}
          />
        )}

        {browser.loadError && (
          <div className="browser-error-bar" role="alert" data-testid="browser-load-error">
            <div className="browser-error-info">
              <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
              <span>
                页面加载失败 ({browser.loadError.errorDescription}, 错误码{' '}
                {browser.loadError.errorCode})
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
              <button type="button" className="btn-ghost" onClick={() => onAction('open_external')}>
                <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                <span>系统浏览器打开</span>
              </button>
            </div>
          </div>
        )}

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

        {browser.pickerActive && (
          <div className="picker-hint-bar" data-testid="picker-active-banner">
            <span>
              拾取模式已开启：移动鼠标高亮元素，点击页面目标即可生成稳定选择器（不会触发页面原点击，按
              Esc 取消）。
            </span>
          </div>
        )}

        {q && (
          <div className="rule-controls" data-testid="queue-controls">
            <strong>
              {q.name} · 剩余 {q.remaining} 项
            </strong>
            <button className="btn-secondary" onClick={q.toggle}>
              {!q.here ? '返回待办' : q.paused ? '继续' : '暂停'}
            </button>
            <button className="btn-ghost" disabled={!q.back || q.recording} onClick={q.back}>
              上一项
            </button>
            <button className="btn-ghost" disabled={q.recording} onClick={q.skip}>
              跳过
            </button>
            <button className="btn-ghost" disabled={q.recording} onClick={q.later}>
              稍后处理
            </button>
            <button className="btn-ghost" onClick={q.exit}>
              退出连续处理
            </button>
            {q.recording && <span>录制期间暂停切换</span>}
          </div>
        )}
        {!workflowOpen && sessionSite && (
          <GuidedLesson
            key={browser.activeTabId}
            browser={browser}
            site={currentSite}
            busy={busy}
            save={onSaveSite}
            record={onToggleRecording}
            pick={onTogglePicker}
            clear={() => onEditRecording('clear')}
          />
        )}
        {!workflowOpen && currentSite && !guided && (
          <RuleWorkbench
            repair={repair}
            key={browser.activeTabId}
            site={currentSite}
            sites={sites}
            browser={browser}
            picked={activePicked}
            busy={busy}
            save={onSaveSite}
            record={onToggleRecording}
            clear={() => onEditRecording('clear')}
            pick={() => onTogglePicker(true)}
          />
        )}
        {!workflowOpen && !guided && showRecordingBar && (
          <BrowserRecordingBar
            recordingActive={Boolean(browser.recordingActive)}
            recordedSteps={recordedSteps}
            currentSite={currentSite}
            onToggleRecording={onToggleRecording}
            onEditRecording={onEditRecording}
            onSaveRecorded={(target) => void handleSaveRecorded(target)}
          />
        )}

        {!workflowOpen && !guided && activePicked && !browser.pickerActive && (
          <BrowserPickerBar
            baseSelector={browser.lastPicked!.selector}
            activePicked={activePicked}
            activeHighlight={activeHighlight}
            pickerFeedback={pickerFeedback}
            currentSite={currentSite}
            onCopySelector={() => void handleCopySelector()}
            onApply={(target, label) => void handleApply(target, label)}
            onSelectAlternative={handleSelectAlternative}
            onTogglePicker={onTogglePicker}
          />
        )}

        {workflowOpen && chooseAccount && (
          <div className="browser-info-bar">请从上方账号列表选择要编辑的账号。</div>
        )}
        {workflowOpen && currentSite && !chooseAccount && browser.activeTabId ? (
          <WorkflowEditor
            key={browser.activeTabId}
            drafts={drafts}
            onDraft={(key, value) =>
              setDrafts((prev) => {
                const next = new Map(prev)
                if (value) next.set(key, value)
                else next.delete(key)
                return next
              })
            }
            browser={browser}
            site={currentSite}
            sites={sites}
            busy={busy}
            pick={onTogglePicker}
          >
            {stage}
          </WorkflowEditor>
        ) : (
          stage
        )}
      </div>
    </main>
  )
}
