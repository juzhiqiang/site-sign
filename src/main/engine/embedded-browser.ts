import {
  clipboard,
  Menu,
  shell,
  WebContentsView,
  type BrowserWindow,
  type DownloadItem,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
  type WebFrameMain
} from 'electron'
import {
  appendRecordedStep,
  buildEmbeddedTabId,
  clampZoomFactor,
  formatPartitionBadgeLabel,
  isLikelyOAuthPopupUrl,
  MAX_EMBEDDED_TABS,
  selectLruEvictTabId,
  stepZoomFactor
} from '../../shared/embedded-browser-utils'
import {
  applyIframePrefixToPickedPayload,
  buildIframeSelectorPrefix,
  buildPickedElementResult,
  orderFramesForSelector,
  parseIframeSelector,
  type RawPickedElementPayload
} from '../../shared/selector-utils'
import { cookieBelongsToSiteHost, isHttpOrHttpsUrl } from '../../shared/site-utils'
import type {
  EmbeddedBrowserActionType,
  EmbeddedBrowserBounds,
  EmbeddedBrowserDownloadState,
  EmbeddedBrowserFindState,
  EmbeddedBrowserLoadError,
  EmbeddedBrowserSessionActionType,
  EmbeddedBrowserSessionInfo,
  EmbeddedBrowserState,
  EmbeddedBrowserTabInfo,
  PickedElementResult,
  RecipeStep,
  SelectorHighlightResult,
  SiteConfig
} from '../../shared/types'
import { attachCfHeaderTracker } from './cloudflare'
import {
  buildHighlightSelectorScript,
  CLEANUP_PICKER_SCRIPT,
  CLEANUP_RECORDER_SCRIPT,
  CLEAR_HIGHLIGHT_SCRIPT,
  DRAIN_RECORDED_QUEUE_SCRIPT,
  EMBEDDED_ISOLATED_WORLD_ID,
  PICKER_CANCELLED_SENTINEL,
  PICKER_CAPTURED_SENTINEL,
  PICKER_INJECT_SCRIPT,
  READ_PICKER_STATE_SCRIPT,
  RECORDER_INJECT_SCRIPT,
  RECORDER_STEP_SENTINEL
} from './embedded-browser-scripts'
import { getInteractableFrames, safeExecuteInFrame, type ExecutableFrame } from './frame-utils'
import {
  clearTargetSiteAuthCookies,
  getConfiguredBrowserSession,
  getPartitionForSite,
  replicateCfClearance
} from '../session/browser-session'
import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  ExternalProtocolLauncher
} from '../utils/external-protocol'

interface EmbeddedTabRuntime {
  tabId: string
  siteId: string
  siteName: string
  accountId?: string
  accountLabel?: string
  partition: string
  view: WebContentsView
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoomFactor: number
  isManualCheckin: boolean
  loadError?: EmbeddedBrowserLoadError
  find?: EmbeddedBrowserFindState
  lastPicked?: PickedElementResult
  manualPollTimer: NodeJS.Timeout | null
  manualKeywordChecker: (() => Promise<boolean>) | null
  onManualClosedCallback: (() => void) | null
  popupWindows: Set<BrowserWindow>
  lastUsedAt: number
}

interface RawRecordedEvent {
  action: 'click' | 'fill'
  payload: RawPickedElementPayload
  value?: string
}

const DEFAULT_STATE: EmbeddedBrowserState = {
  open: false,
  visible: false,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  zoomFactor: 1,
  tabs: []
}

export class EmbeddedBrowserManager {
  private readonly getMainWindow: () => BrowserWindow | null
  private readonly onStateChange: (state: EmbeddedBrowserState) => void
  private readonly externalProtocol: ExternalProtocolLauncher

  private readonly tabs = new Map<string, EmbeddedTabRuntime>()
  private readonly tabByWebContentsId = new Map<number, EmbeddedTabRuntime>()
  private readonly downloadHookedSessions = new WeakSet<Session>()

  private activeTabId: string | undefined
  private visible = false
  private lastBounds: EmbeddedBrowserBounds = { x: 0, y: 0, width: 0, height: 0 }
  private pickerActive = false
  private recordingActive = false
  private recordedSteps: RecipeStep[] = []
  private lastDownload: EmbeddedBrowserDownloadState | undefined
  private interactivePollTimer: NodeJS.Timeout | null = null
  private collectingPicker = false
  private drainingRecorder = false
  private useCounter = 0

  constructor(params: {
    getMainWindow: () => BrowserWindow | null
    onStateChange: (state: EmbeddedBrowserState) => void
    externalProtocol?: ExternalProtocolLauncher
  }) {
    this.getMainWindow = params.getMainWindow
    this.onStateChange = params.onStateChange
    this.externalProtocol =
      params.externalProtocol ??
      new ExternalProtocolLauncher({ getParentWindow: params.getMainWindow })
  }

  private getActiveTab(): EmbeddedTabRuntime | undefined {
    return this.activeTabId ? this.tabs.get(this.activeTabId) : undefined
  }

  private toTabInfo(tab: EmbeddedTabRuntime): EmbeddedBrowserTabInfo {
    return {
      tabId: tab.tabId,
      siteId: tab.siteId,
      siteName: tab.siteName,
      accountId: tab.accountId,
      accountLabel: tab.accountLabel,
      partition: tab.partition,
      url: tab.url,
      title: tab.title,
      loading: tab.loading,
      isManualCheckin: tab.isManualCheckin || undefined
    }
  }

  getState(): EmbeddedBrowserState {
    const active = this.getActiveTab()
    if (!active || this.tabs.size === 0) {
      return {
        ...DEFAULT_STATE,
        tabs: []
      }
    }
    return {
      open: true,
      visible: this.visible,
      activeTabId: active.tabId,
      siteId: active.siteId,
      siteName: active.siteName,
      accountId: active.accountId,
      accountLabel: active.accountLabel,
      partition: active.partition,
      url: active.url,
      title: active.title,
      loading: active.loading,
      canGoBack: active.canGoBack,
      canGoForward: active.canGoForward,
      zoomFactor: active.zoomFactor,
      tabs: [...this.tabs.values()].map((t) => this.toTabInfo(t)),
      isManualCheckin: active.isManualCheckin || undefined,
      pickerActive: this.pickerActive || undefined,
      lastPicked: active.lastPicked,
      recordingActive: this.recordingActive || undefined,
      recordedSteps:
        this.recordingActive || this.recordedSteps.length > 0 ? [...this.recordedSteps] : undefined,
      find: active.find ? { ...active.find } : undefined,
      loadError: active.loadError ? { ...active.loadError } : undefined,
      lastDownload: this.lastDownload ? { ...this.lastDownload } : undefined
    }
  }

  private emitState(): void {
    this.onStateChange(this.getState())
  }

  private wrapWebFrameMain(frame: WebFrameMain, isMainFrame: boolean): ExecutableFrame {
    return {
      id: frame.frameTreeNodeId,
      url: frame.url || '',
      name: frame.name || '',
      isMainFrame,
      detached: frame.detached,
      isDestroyed: () => frame.isDestroyed(),
      executeJavaScript: (code: string, userGesture: boolean = true) =>
        frame.executeJavaScript(code, userGesture)
    }
  }

  private async execInFrame<T>(
    wc: WebContents,
    frame: ExecutableFrame,
    code: string
  ): Promise<T | undefined> {
    if (wc.isDestroyed()) return undefined
    if (frame.isMainFrame) {
      try {
        return (await wc.executeJavaScriptInIsolatedWorld(
          EMBEDDED_ISOLATED_WORLD_ID,
          [{ code }],
          true
        )) as T
      } catch {
        return await safeExecuteInFrame<T>(frame, code)
      }
    }
    return await safeExecuteInFrame<T>(frame, code)
  }

  private syncTabNavState(tab: EmbeddedTabRuntime): void {
    if (tab.view.webContents.isDestroyed()) return
    const wc = tab.view.webContents
    tab.url = wc.getURL() || tab.url
    tab.title = wc.getTitle() || tab.title
    tab.canGoBack = wc.navigationHistory.canGoBack()
    tab.canGoForward = wc.navigationHistory.canGoForward()
    this.emitState()
  }

  private startManualPoller(tab: EmbeddedTabRuntime): void {
    if (tab.manualPollTimer || !tab.manualKeywordChecker) return
    const checker = tab.manualKeywordChecker
    tab.manualPollTimer = setInterval(() => {
      void checker()
    }, 1200)
  }

  private clearManualPoller(tab: EmbeddedTabRuntime): void {
    if (tab.manualPollTimer) {
      clearInterval(tab.manualPollTimer)
      tab.manualPollTimer = null
    }
  }

  private updateInteractivePoller(): void {
    const shouldPoll =
      this.visible && (this.pickerActive || this.recordingActive) && Boolean(this.getActiveTab())
    if (shouldPoll && !this.interactivePollTimer) {
      // console-message sentinels deliver instant notifications; this timer only acts as an isolated-world fallback.
      this.interactivePollTimer = setInterval(() => {
        if (this.pickerActive) {
          void this.collectPickedElement()
        }
        if (this.recordingActive) {
          void this.drainRecordedSteps()
        }
      }, 400)
    } else if (!shouldPoll && this.interactivePollTimer) {
      clearInterval(this.interactivePollTimer)
      this.interactivePollTimer = null
    }
  }

  private hookSessionDownloads(ses: Session): void {
    if (this.downloadHookedSessions.has(ses)) return
    this.downloadHookedSessions.add(ses)

    ses.on('will-download', (_event, item: DownloadItem, wc: WebContents) => {
      const ownerTab = this.tabByWebContentsId.get(wc.id)
      if (!ownerTab) return

      let lastProgressEmitAt = 0
      const updateDownload = (
        state: EmbeddedBrowserDownloadState['state'],
        forceEmit: boolean = false
      ): void => {
        const now = Date.now()
        if (!forceEmit && state === 'progressing' && now - lastProgressEmitAt < 150) {
          return
        }
        lastProgressEmitAt = now
        this.lastDownload = {
          fileName: item.getFilename() || '未命名文件',
          state,
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes(),
          savePath: item.getSavePath() || undefined
        }
        this.emitState()
      }

      updateDownload('progressing', true)
      item.on('updated', (_e, state) => {
        if (state === 'progressing') {
          updateDownload('progressing', false)
        } else if (state === 'interrupted') {
          updateDownload('interrupted', true)
        }
      })
      item.once('done', (_e, state) => {
        if (state === 'completed') {
          updateDownload('completed', true)
        } else if (state === 'cancelled') {
          updateDownload('cancelled', true)
        } else {
          updateDownload('interrupted', true)
        }
      })
    })
  }

  private attachContextMenu(tab: EmbeddedTabRuntime): void {
    const wc = tab.view.webContents
    wc.on('context-menu', (_event, params) => {
      const mainWin = this.getMainWindow()
      if (!mainWin || mainWin.isDestroyed() || wc.isDestroyed()) return

      const template: MenuItemConstructorOptions[] = [
        {
          label: '后退',
          enabled: wc.navigationHistory.canGoBack(),
          click: () => wc.navigationHistory.goBack()
        },
        {
          label: '前进',
          enabled: wc.navigationHistory.canGoForward(),
          click: () => wc.navigationHistory.goForward()
        },
        {
          label: '重新加载',
          click: () => wc.reload()
        },
        { type: 'separator' }
      ]

      if (params.isEditable) {
        template.push(
          { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
          { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
          { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
          { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll },
          { type: 'separator' }
        )
      } else if (params.selectionText) {
        template.push(
          { label: '复制选中文本', role: 'copy' },
          { type: 'separator' }
        )
      }

      if (params.linkURL && isHttpOrHttpsUrl(params.linkURL)) {
        template.push(
          {
            label: '复制链接地址',
            click: () => clipboard.writeText(params.linkURL)
          },
          {
            label: '在系统浏览器中打开链接',
            click: () => void shell.openExternal(params.linkURL).catch(() => {})
          },
          { type: 'separator' }
        )
      }

      template.push(
        {
          label: this.pickerActive ? '退出元素拾取' : '拾取页面元素',
          click: () => void this.setPickerActive(!this.pickerActive)
        },
        {
          label: '审查元素 (DevTools)',
          click: () => {
            if (!wc.isDestroyed()) {
              wc.openDevTools({ mode: 'detach' })
              wc.inspectElement(params.x, params.y)
            }
          }
        }
      )

      const menu = Menu.buildFromTemplate(template)
      menu.popup({ window: mainWin })
    })
  }

  private attachKeyboardShortcuts(tab: EmbeddedTabRuntime): void {
    const wc = tab.view.webContents
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const mod = input.control || input.meta
      const key = input.key.toLowerCase()

      if (mod && !input.alt && key === 'f') {
        event.preventDefault()
        tab.find = {
          active: true,
          query: tab.find?.query ?? '',
          activeMatchOrdinal: tab.find?.activeMatchOrdinal ?? 0,
          matches: tab.find?.matches ?? 0
        }
        this.emitState()
        return
      }

      if ((mod && !input.alt && key === 'r') || input.key === 'F5') {
        event.preventDefault()
        this.performAction('reload')
        return
      }

      if (mod && !input.alt && (key === '=' || key === '+')) {
        event.preventDefault()
        this.performAction('zoom_in')
        return
      }

      if (mod && !input.alt && key === '-') {
        event.preventDefault()
        this.performAction('zoom_out')
        return
      }

      if (mod && !input.alt && key === '0') {
        event.preventDefault()
        this.performAction('zoom_reset')
        return
      }

      if (input.alt && input.key === 'ArrowLeft') {
        event.preventDefault()
        this.performAction('back')
        return
      }

      if (input.alt && input.key === 'ArrowRight') {
        event.preventDefault()
        this.performAction('forward')
        return
      }

      if (input.key === 'F12' || (mod && input.shift && key === 'i')) {
        event.preventDefault()
        this.performAction('devtools')
        return
      }

      if (input.key === 'Escape') {
        if (tab.find?.active) {
          event.preventDefault()
          this.findInPage('')
        }
      }
    })
  }

  private destroyTabRuntime(tab: EmbeddedTabRuntime, invokeManualClosed: boolean): void {
    this.clearManualPoller(tab)
    if (invokeManualClosed && tab.onManualClosedCallback) {
      const cb = tab.onManualClosedCallback
      tab.onManualClosedCallback = null
      cb()
    } else {
      tab.onManualClosedCallback = null
    }
    tab.manualKeywordChecker = null

    for (const popup of tab.popupWindows) {
      try {
        if (!popup.isDestroyed()) popup.destroy()
      } catch {
        // ignore
      }
    }
    tab.popupWindows.clear()

    const mainWin = this.getMainWindow()
    try {
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.contentView.removeChildView(tab.view)
      }
    } catch {
      // ignore if already detached
    }
    if (!tab.view.webContents.isDestroyed()) {
      this.tabByWebContentsId.delete(tab.view.webContents.id)
      try {
        tab.view.webContents.close()
      } catch {
        // ignore
      }
    }
    this.tabs.delete(tab.tabId)
  }

  private createTabRuntime(params: {
    tabId: string
    site: SiteConfig
    accountId?: string
    accountLabel?: string
    partition: string
    targetUrl: string
    isManualCheckin: boolean
  }): EmbeddedTabRuntime {
    const mainWin = this.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) {
      throw new Error('主窗口不可用')
    }

    const evictId = selectLruEvictTabId(
      [...this.tabs.values()].map((t) => this.toTabInfo(t)),
      new Map([...this.tabs.values()].map((t) => [t.tabId, t.lastUsedAt])),
      this.activeTabId,
      MAX_EMBEDDED_TABS
    )
    if (evictId) {
      const victim = this.tabs.get(evictId)
      if (victim) {
        this.destroyTabRuntime(victim, true)
      }
    }

    const ses = getConfiguredBrowserSession(params.partition)
    attachCfHeaderTracker(ses)
    this.hookSessionDownloads(ses)

    const view = new WebContentsView({
      webPreferences: {
        partition: params.partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    const tab: EmbeddedTabRuntime = {
      tabId: params.tabId,
      siteId: params.site.id,
      siteName: params.site.name,
      accountId: params.accountId,
      accountLabel: params.accountLabel,
      partition: params.partition,
      view,
      url: params.targetUrl,
      title: params.site.name,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      zoomFactor: 1,
      isManualCheckin: params.isManualCheckin,
      manualPollTimer: null,
      manualKeywordChecker: null,
      onManualClosedCallback: null,
      popupWindows: new Set(),
      lastUsedAt: ++this.useCounter
    }

    const wc = view.webContents
    this.tabByWebContentsId.set(wc.id, tab)

    wc.setWindowOpenHandler(({ url, features, disposition }) => {
      const kind = classifyNavigationUrl(url)
      if (kind === 'external_app') {
        if (this.visible && this.activeTabId === tab.tabId) {
          const sourceUrl = !wc.isDestroyed() ? wc.getURL() : ''
          void this.externalProtocol.requestOpen(url, sourceUrl)
        }
        return { action: 'deny' }
      }
      if (kind === 'web') {
        const sourceUrl = !wc.isDestroyed() ? wc.getURL() : ''
        if (isLikelyOAuthPopupUrl(url, sourceUrl, features, disposition)) {
          const parentWin = this.getMainWindow()
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
              width: 560,
              height: 700,
              autoHideMenuBar: true,
              webPreferences: {
                partition: params.partition,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true
              }
            }
          }
        }
        if (!wc.isDestroyed()) {
          void wc.loadURL(url).catch(() => {})
        }
      }
      return { action: 'deny' }
    })

    wc.on('did-create-window', (popupWin) => {
      tab.popupWindows.add(popupWin)
      attachExternalProtocolGuards(popupWin.webContents, {
        launcher: this.externalProtocol,
        canOpenExternal: () => !popupWin.isDestroyed() && popupWin.isVisible()
      })
      popupWin.on('closed', () => {
        tab.popupWindows.delete(popupWin)
      })
    })

    attachExternalProtocolGuards(wc, {
      launcher: this.externalProtocol,
      canOpenExternal: () => this.visible && this.activeTabId === tab.tabId
    })

    this.attachContextMenu(tab)
    this.attachKeyboardShortcuts(tab)

    wc.on('did-start-loading', () => {
      tab.loading = true
      tab.loadError = undefined
      if (this.activeTabId === tab.tabId) this.emitState()
    })

    wc.on('did-stop-loading', () => {
      tab.loading = false
      this.syncTabNavState(tab)
    })

    wc.on('did-navigate', () => {
      tab.loadError = undefined
      this.syncTabNavState(tab)
    })

    wc.on('did-navigate-in-page', () => {
      this.syncTabNavState(tab)
    })

    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || errorCode === -302) return
      tab.loading = false
      tab.loadError = {
        errorCode,
        errorDescription: errorDescription || '页面加载失败',
        validatedURL: validatedURL || tab.url
      }
      if (this.activeTabId === tab.tabId) this.emitState()
    })

    wc.on('page-title-updated', (_e, title) => {
      tab.title = title
      if (this.activeTabId === tab.tabId) this.emitState()
    })

    wc.on('found-in-page', (_e, result) => {
      if (!tab.find?.active) return
      tab.find = {
        ...tab.find,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches
      }
      if (this.activeTabId === tab.tabId) this.emitState()
    })

    wc.on('did-finish-load', () => {
      if (this.activeTabId === tab.tabId) {
        if (this.pickerActive) void this.injectPickerOverlay(tab)
        if (this.recordingActive) void this.injectRecorder(tab)
      }
    })

    wc.on('did-frame-finish-load', () => {
      if (this.activeTabId === tab.tabId) {
        if (this.pickerActive) void this.injectPickerOverlay(tab)
        if (this.recordingActive) void this.injectRecorder(tab)
      }
    })

    wc.on('console-message', (details) => {
      if (this.activeTabId !== tab.tabId) return
      const msg = details.message
      if (msg === PICKER_CAPTURED_SENTINEL && this.pickerActive) {
        void this.collectPickedElement(details.frame)
      } else if (msg === PICKER_CANCELLED_SENTINEL && this.pickerActive) {
        this.pickerActive = false
        void this.removePickerOverlay(tab)
        this.updateInteractivePoller()
        this.emitState()
      } else if (msg === RECORDER_STEP_SENTINEL && this.recordingActive) {
        void this.drainRecordedSteps(details.frame)
      }
    })

    mainWin.contentView.addChildView(view)
    view.setVisible(false)
    this.tabs.set(params.tabId, tab)
    return tab
  }

  private applyVisibilityToViews(): void {
    const hasBounds = this.lastBounds.width > 0 && this.lastBounds.height > 0
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents.isDestroyed()) continue
      const showThis = this.visible && tab.tabId === this.activeTabId && hasBounds
      if (showThis) {
        try {
          tab.view.webContents.setBackgroundThrottling(false)
        } catch {
          // ignore if unsupported
        }
        tab.view.setBounds(this.lastBounds)
        tab.view.setVisible(true)
        this.startManualPoller(tab)
      } else {
        tab.view.setVisible(false)
        try {
          tab.view.webContents.setBackgroundThrottling(true)
        } catch {
          // ignore if unsupported
        }
        this.clearManualPoller(tab)
      }
    }
    this.updateInteractivePoller()
  }

  private attachManualKeywordChecker(
    tab: EmbeddedTabRuntime,
    site: SiteConfig,
    onDetected: (status: 'success' | 'already_signed', message: string) => void,
    onManualClosed?: () => void
  ): void {
    this.clearManualPoller(tab)
    tab.onManualClosedCallback = onManualClosed ?? null
    const successKws = site.checkinRule.successKeywords ?? []
    const alreadyKws = site.checkinRule.alreadySignedKeywords ?? []

    if (successKws.length === 0 && alreadyKws.length === 0) {
      tab.manualKeywordChecker = null
      return
    }

    let detected = false
    const payload = JSON.stringify({ successKws, alreadyKws })
    const keywordProbeScript = `(() => {
      const cfg = ${payload};
      const lower = (document.body?.innerText || '').toLowerCase();
      const already = cfg.alreadyKws.find((k) => k && lower.includes(k.toLowerCase()));
      const ok = cfg.successKws.find((k) => k && lower.includes(k.toLowerCase()));
      return { already, ok };
    })()`

    tab.manualKeywordChecker = async (): Promise<boolean> => {
      if (detected || tab.view.webContents.isDestroyed()) return detected
      try {
        const frames = getInteractableFrames(tab.view.webContents)
        const results = (
          await Promise.all(
            frames.map((frame) =>
              safeExecuteInFrame<{ already?: string; ok?: string }>(frame, keywordProbeScript)
            )
          )
        ).filter((r): r is { already?: string; ok?: string } => Boolean(r))
        const already = results.find((r) => r.already)?.already
        const ok = results.find((r) => r.ok)?.ok
        if (already) {
          detected = true
          tab.manualKeywordChecker = null
          this.clearManualPoller(tab)
          onDetected('already_signed', `内置浏览检测到今日已签到 (${already})`)
          return true
        }
        if (ok) {
          detected = true
          tab.manualKeywordChecker = null
          this.clearManualPoller(tab)
          onDetected('success', `内置浏览检测到签到成功 (${ok})`)
          return true
        }
      } catch {
        // ignore transient navigation errors
      }
      return false
    }
  }

  openSite(
    site: SiteConfig,
    options?: {
      url?: string
      partition?: string
      accountId?: string
      accountLabel?: string
      isManualCheckin?: boolean
      onManualKeywordDetected?: (status: 'success' | 'already_signed', message: string) => void
      onManualClosed?: () => void
    }
  ): EmbeddedBrowserState {
    const account = options?.accountId
      ? site.accounts?.find((a) => a.id === options.accountId)
      : undefined
    const accountId = account?.id ?? options?.accountId
    const accountLabel = account?.label ?? options?.accountLabel
    const partition = options?.partition || getPartitionForSite(site, account)
    const targetUrl = options?.url || site.checkinUrl || site.siteUrl
    const tabId = buildEmbeddedTabId(site.id, accountId)

    // Cleanly stop picker/recording on previously active tab when switching
    const prevTab = this.getActiveTab()
    if (prevTab && prevTab.tabId !== tabId) {
      if (this.pickerActive) {
        this.pickerActive = false
        void this.removePickerOverlay(prevTab)
      }
      if (this.recordingActive) {
        this.recordingActive = false
        void this.removeRecorder(prevTab)
      }
      void this.clearHighlights(prevTab)
    }

    let tab = this.tabs.get(tabId)
    const needsRecreate =
      !tab || tab.view.webContents.isDestroyed() || tab.partition !== partition

    if (needsRecreate) {
      if (tab) {
        this.destroyTabRuntime(tab, true)
      }
      tab = this.createTabRuntime({
        tabId,
        site,
        accountId,
        accountLabel,
        partition,
        targetUrl,
        isManualCheckin: Boolean(options?.isManualCheckin)
      })
      void tab.view.webContents.loadURL(targetUrl).catch(() => {})
    } else if (tab) {
      tab.siteName = site.name
      tab.accountLabel = accountLabel
      tab.lastUsedAt = ++this.useCounter
      if (options?.isManualCheckin) {
        tab.isManualCheckin = true
      }
      // If caller passed an explicit different target URL (e.g. manual queue deferredUrl), navigate to it
      if (options?.url && tab.url !== options.url) {
        tab.url = options.url
        tab.loading = true
        tab.loadError = undefined
        void tab.view.webContents.loadURL(options.url).catch(() => {})
      }
    }

    if (tab && options?.isManualCheckin && options.onManualKeywordDetected) {
      this.attachManualKeywordChecker(
        tab,
        site,
        options.onManualKeywordDetected,
        options.onManualClosed
      )
    }

    this.activeTabId = tabId
    this.visible = true
    this.applyVisibilityToViews()
    this.emitState()
    return this.getState()
  }

  switchTab(tabId: string): EmbeddedBrowserState {
    const next = this.tabs.get(tabId)
    if (!next || next.view.webContents.isDestroyed()) {
      return this.getState()
    }
    const prev = this.getActiveTab()
    if (prev && prev.tabId !== tabId) {
      if (this.pickerActive) {
        this.pickerActive = false
        void this.removePickerOverlay(prev)
      }
      if (this.recordingActive) {
        this.recordingActive = false
        void this.removeRecorder(prev)
      }
      void this.clearHighlights(prev)
    }
    next.lastUsedAt = ++this.useCounter
    this.activeTabId = tabId
    this.applyVisibilityToViews()
    this.emitState()
    return this.getState()
  }

  async closeTab(tabId: string): Promise<EmbeddedBrowserState> {
    const target = this.tabs.get(tabId)
    if (!target) return this.getState()

    if (target.manualKeywordChecker) {
      const checker = target.manualKeywordChecker
      target.manualKeywordChecker = null
      await checker().catch(() => false)
    }
    const wasActive = this.activeTabId === tabId
    this.destroyTabRuntime(target, true)

    if (this.tabs.size === 0) {
      this.activeTabId = undefined
      this.visible = false
      this.pickerActive = false
      this.recordingActive = false
      this.recordedSteps = []
      this.updateInteractivePoller()
      this.emitState()
      return this.getState()
    }

    if (wasActive) {
      this.pickerActive = false
      this.recordingActive = false
      const remaining = [...this.tabs.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      this.activeTabId = remaining[0]?.tabId
    }
    this.applyVisibilityToViews()
    this.emitState()
    return this.getState()
  }

  setBounds(bounds: EmbeddedBrowserBounds): void {
    const clean: EmbeddedBrowserBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    }
    this.lastBounds = clean
    this.applyVisibilityToViews()
  }

  setVisible(visible: boolean): void {
    this.visible = this.tabs.size > 0 && visible
    this.applyVisibilityToViews()
    this.emitState()
  }

  navigate(rawUrl: string): void {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) return
    const trimmed = rawUrl.trim()
    if (!trimmed) return
    const kind = classifyNavigationUrl(trimmed)
    if (kind === 'external_app') {
      void this.externalProtocol.requestOpen(trimmed, tab.url)
      return
    }
    if (kind === 'blocked' && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      return
    }
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    tab.loadError = undefined
    void tab.view.webContents.loadURL(normalized).catch(() => {})
  }

  performAction(action: EmbeddedBrowserActionType): EmbeddedBrowserState {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) return this.getState()
    const wc = tab.view.webContents

    switch (action) {
      case 'back':
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        break
      case 'forward':
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
        break
      case 'reload':
        tab.loadError = undefined
        wc.reload()
        break
      case 'stop':
        wc.stop()
        tab.loading = false
        this.emitState()
        break
      case 'zoom_in':
      case 'zoom_out':
      case 'zoom_reset': {
        const dir = action === 'zoom_in' ? 'in' : action === 'zoom_out' ? 'out' : 'reset'
        const nextZoom = clampZoomFactor(stepZoomFactor(tab.zoomFactor, dir))
        tab.zoomFactor = nextZoom
        wc.setZoomFactor(nextZoom)
        this.emitState()
        break
      }
      case 'devtools':
        if (wc.isDevToolsOpened()) {
          wc.closeDevTools()
        } else {
          wc.openDevTools({ mode: 'detach' })
        }
        break
      case 'open_external': {
        const target = wc.getURL() || tab.url
        if (isHttpOrHttpsUrl(target)) {
          void shell.openExternal(target).catch(() => {})
        }
        break
      }
    }
    return this.getState()
  }

  findInPage(query: string, options?: { forward?: boolean; findNext?: boolean }): void {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) return
    const wc = tab.view.webContents
    const trimmed = query.trim()

    if (!trimmed) {
      try {
        wc.stopFindInPage('clearSelection')
      } catch {
        // ignore
      }
      tab.find = undefined
      this.emitState()
      return
    }

    const isSameQuery = tab.find?.query === trimmed
    tab.find = {
      active: true,
      query: trimmed,
      activeMatchOrdinal: isSameQuery ? (tab.find?.activeMatchOrdinal ?? 0) : 0,
      matches: isSameQuery ? (tab.find?.matches ?? 0) : 0
    }
    wc.findInPage(trimmed, {
      forward: options?.forward ?? true,
      findNext: options?.findNext ?? false,
      matchCase: false
    })
    this.emitState()
  }

  private async injectPickerOverlay(tab: EmbeddedTabRuntime): Promise<void> {
    if (tab.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(tab.view.webContents)
    await Promise.all(
      frames.map((frame) => this.execInFrame(tab.view.webContents, frame, PICKER_INJECT_SCRIPT))
    )
  }

  private async removePickerOverlay(tab: EmbeddedTabRuntime): Promise<void> {
    if (tab.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(tab.view.webContents)
    await Promise.all(
      frames.map((frame) => this.execInFrame(tab.view.webContents, frame, CLEANUP_PICKER_SCRIPT))
    )
  }

  private async injectRecorder(tab: EmbeddedTabRuntime): Promise<void> {
    if (tab.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(tab.view.webContents)
    await Promise.all(
      frames.map((frame) => this.execInFrame(tab.view.webContents, frame, RECORDER_INJECT_SCRIPT))
    )
  }

  private async removeRecorder(tab: EmbeddedTabRuntime): Promise<void> {
    if (tab.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(tab.view.webContents)
    await Promise.all(
      frames.map((frame) => this.execInFrame(tab.view.webContents, frame, CLEANUP_RECORDER_SCRIPT))
    )
  }

  private async clearHighlights(tab: EmbeddedTabRuntime): Promise<void> {
    if (tab.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(tab.view.webContents)
    await Promise.all(
      frames.map((frame) => this.execInFrame(tab.view.webContents, frame, CLEAR_HIGHLIGHT_SCRIPT))
    )
  }

  async highlightSelector(rawSelector: string): Promise<SelectorHighlightResult> {
    const tab = this.getActiveTab()
    const clean = (rawSelector || '').trim()
    if (!tab || tab.view.webContents.isDestroyed()) {
      return { selector: clean, matchCount: 0, frameCount: 0 }
    }
    if (!clean) {
      await this.clearHighlights(tab)
      return { selector: '', matchCount: 0, frameCount: 0 }
    }

    const wc = tab.view.webContents
    const parsed = parseIframeSelector(clean)
    const allFrames = getInteractableFrames(wc)
    const targetFrames = orderFramesForSelector(allFrames, parsed)
    const targetSet = new Set(targetFrames)

    // Clear highlights on non-target frames first
    await Promise.all(
      allFrames
        .filter((f) => !targetSet.has(f))
        .map((f) => this.execInFrame(wc, f, CLEAR_HIGHLIGHT_SCRIPT))
    )

    const highlightScript = buildHighlightSelectorScript(parsed.innerSelector)
    let totalMatches = 0
    let matchedFrames = 0
    let firstError: string | undefined

    const results = await Promise.all(
      targetFrames.map((frame) =>
        this.execInFrame<{ matchCount?: number; error?: string }>(wc, frame, highlightScript)
      )
    )
    for (const res of results) {
      if (!res) continue
      if (res.error && !firstError) firstError = res.error
      if (typeof res.matchCount === 'number' && res.matchCount > 0) {
        totalMatches += res.matchCount
        matchedFrames += 1
      }
    }

    return {
      selector: clean,
      matchCount: totalMatches,
      frameCount: matchedFrames,
      error: firstError
    }
  }

  private async collectPickedElement(sourceFrame?: WebFrameMain): Promise<void> {
    if (this.collectingPicker) return
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed() || !this.pickerActive) return

    this.collectingPicker = true
    try {
      const wc = tab.view.webContents
      const mainFrame = wc.mainFrame
      const mainFrameUrl = mainFrame?.url || wc.getURL() || ''
      let raw: RawPickedElementPayload | null = null
      let cancelled = false
      let pickedFromSubframe = false
      let pickedFrameUrl = ''
      let pickedFrameName = ''

      const readState = async (
        frame: ExecutableFrame
      ): Promise<{ payload: RawPickedElementPayload | null; cancelled: boolean } | undefined> =>
        this.execInFrame<{ payload: RawPickedElementPayload | null; cancelled: boolean }>(
          wc,
          frame,
          READ_PICKER_STATE_SCRIPT
        )

      if (sourceFrame && !sourceFrame.isDestroyed() && !sourceFrame.detached) {
        const isMain = Boolean(mainFrame && sourceFrame === mainFrame)
        const res = await readState(this.wrapWebFrameMain(sourceFrame, isMain))
        if (res?.payload) {
          raw = res.payload
          pickedFromSubframe = !isMain
          pickedFrameUrl = sourceFrame.url || ''
          pickedFrameName = sourceFrame.name || ''
        } else if (res?.cancelled) {
          cancelled = true
        }
      }

      if (!raw && !cancelled) {
        const frames = getInteractableFrames(wc)
        for (const frame of frames) {
          const res = await readState(frame)
          if (res?.payload) {
            raw = res.payload
            pickedFromSubframe = !frame.isMainFrame
            pickedFrameUrl = frame.url
            pickedFrameName = frame.name
            break
          }
          if (res?.cancelled) {
            cancelled = true
            break
          }
        }
      }

      if (!raw && !cancelled) {
        return
      }

      await this.removePickerOverlay(tab)
      this.pickerActive = false
      this.updateInteractivePoller()

      if (cancelled || !raw) {
        this.emitState()
        return
      }

      const normalizedRaw = pickedFromSubframe
        ? applyIframePrefixToPickedPayload(
            raw,
            buildIframeSelectorPrefix(pickedFrameUrl, mainFrameUrl, pickedFrameName)
          )
        : raw
      const picked = buildPickedElementResult(normalizedRaw)
      tab.lastPicked = picked
      this.emitState()
    } catch {
      this.pickerActive = false
      this.updateInteractivePoller()
      await this.removePickerOverlay(tab)
      this.emitState()
    } finally {
      this.collectingPicker = false
    }
  }

  private async drainRecordedSteps(sourceFrame?: WebFrameMain): Promise<void> {
    if (this.drainingRecorder) return
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed() || !this.recordingActive) return

    this.drainingRecorder = true
    try {
      const wc = tab.view.webContents
      const mainFrame = wc.mainFrame
      const mainFrameUrl = mainFrame?.url || wc.getURL() || ''
      const frames: ExecutableFrame[] =
        sourceFrame && !sourceFrame.isDestroyed() && !sourceFrame.detached
          ? [
              this.wrapWebFrameMain(sourceFrame, Boolean(mainFrame && sourceFrame === mainFrame)),
              ...getInteractableFrames(wc).filter((f) => f.id !== sourceFrame.frameTreeNodeId)
            ]
          : getInteractableFrames(wc)

      let added = false
      for (const frame of frames) {
        const events = await this.execInFrame<RawRecordedEvent[]>(
          wc,
          frame,
          DRAIN_RECORDED_QUEUE_SCRIPT
        )
        if (!Array.isArray(events) || events.length === 0) continue

        for (const ev of events) {
          if (!ev || !ev.payload) continue
          const normalizedRaw = !frame.isMainFrame
            ? applyIframePrefixToPickedPayload(
                ev.payload,
                buildIframeSelectorPrefix(frame.url, mainFrameUrl, frame.name)
              )
            : ev.payload
          const picked = buildPickedElementResult(normalizedRaw)
          const step: RecipeStep =
            ev.action === 'fill'
              ? {
                  type: 'fill',
                  selector: picked.selector,
                  value: ev.value ?? ''
                }
              : picked.text && picked.text.length <= 24
                ? { type: 'click', selector: picked.selector, text: picked.text }
                : { type: 'click', selector: picked.selector }
          this.recordedSteps = appendRecordedStep(this.recordedSteps, step)
          added = true
        }
      }

      if (added) {
        this.emitState()
      }
    } finally {
      this.drainingRecorder = false
    }
  }

  async setPickerActive(enabled: boolean): Promise<EmbeddedBrowserState> {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) {
      this.pickerActive = false
      this.updateInteractivePoller()
      this.emitState()
      return this.getState()
    }
    if (enabled) {
      if (this.recordingActive) {
        this.recordingActive = false
        await this.removeRecorder(tab)
      }
      await this.clearHighlights(tab)
      this.pickerActive = true
      tab.lastPicked = undefined
      await this.injectPickerOverlay(tab)
      this.updateInteractivePoller()
      this.emitState()
    } else {
      this.pickerActive = false
      tab.lastPicked = undefined
      this.updateInteractivePoller()
      await this.removePickerOverlay(tab)
      await this.clearHighlights(tab)
      this.emitState()
    }
    return this.getState()
  }

  async setRecordingActive(enabled: boolean): Promise<EmbeddedBrowserState> {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) {
      this.recordingActive = false
      this.updateInteractivePoller()
      this.emitState()
      return this.getState()
    }

    if (enabled) {
      if (this.pickerActive) {
        this.pickerActive = false
        await this.removePickerOverlay(tab)
      }
      await this.clearHighlights(tab)
      this.recordingActive = true
      this.recordedSteps = []
      await this.injectRecorder(tab)
      this.updateInteractivePoller()
      this.emitState()
    } else {
      await this.drainRecordedSteps()
      this.recordingActive = false
      this.updateInteractivePoller()
      await this.removeRecorder(tab)
      this.emitState()
    }
    return this.getState()
  }

  editRecording(action: 'undo' | 'clear'): EmbeddedBrowserState {
    if (action === 'undo') {
      this.recordedSteps = this.recordedSteps.slice(0, -1)
    } else {
      this.recordedSteps = []
    }
    this.emitState()
    return this.getState()
  }

  async getSessionInfo(site?: SiteConfig): Promise<EmbeddedBrowserSessionInfo | null> {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) return null
    const ses = getConfiguredBrowserSession(tab.partition)
    const currentUrl = tab.view.webContents.getURL() || tab.url
    let hostname = ''
    try {
      hostname = new URL(currentUrl).hostname
    } catch {
      hostname = ''
    }

    const allCookies = await ses.cookies.get({})
    const siteCookies = hostname
      ? allCookies.filter((c) => cookieBelongsToSiteHost(c.domain || '', hostname))
      : []
    const cfCookie = siteCookies.find((c) => c.name === 'cf_clearance' && Boolean(c.value))

    const otherPartitions = new Set<string>()
    if (site?.accounts && site.accounts.length > 0) {
      for (const acc of site.accounts) {
        if (!acc.enabled) continue
        const p = getPartitionForSite(site, acc)
        if (p && p !== tab.partition) otherPartitions.add(p)
      }
    }

    return {
      partition: tab.partition,
      partitionLabel: formatPartitionBadgeLabel(tab.partition, tab.accountLabel),
      siteCookieCount: siteCookies.length,
      hasCfClearance: Boolean(cfCookie),
      cfClearanceExpiresAt: cfCookie?.expirationDate
        ? new Date(cfCookie.expirationDate * 1000).toISOString()
        : undefined,
      otherAccountPartitionsCount: otherPartitions.size
    }
  }

  async performSessionAction(
    action: EmbeddedBrowserSessionActionType,
    site?: SiteConfig
  ): Promise<{ ok: boolean; message: string; sessionInfo?: EmbeddedBrowserSessionInfo | null }> {
    const tab = this.getActiveTab()

    if (action === 'dismiss_download') {
      this.lastDownload = undefined
      this.emitState()
      return { ok: true, message: '已关闭下载提示' }
    }

    if (action === 'show_download_in_folder') {
      const savePath = this.lastDownload?.savePath
      if (!savePath) {
        return { ok: false, message: '未找到已下载文件路径' }
      }
      shell.showItemInFolder(savePath)
      return { ok: true, message: '已在文件管理器中定位下载文件' }
    }

    if (!tab || tab.view.webContents.isDestroyed()) {
      return { ok: false, message: '当前没有打开的内置浏览标签页' }
    }

    const currentUrl = tab.view.webContents.getURL() || tab.url

    if (action === 'clear_site_cookies') {
      const removed = await clearTargetSiteAuthCookies(tab.partition, currentUrl, true)
      tab.view.webContents.reload()
      const info = await this.getSessionInfo(site)
      return {
        ok: true,
        message: `已清理当前站 ${removed} 项登录 Cookie（已保留 cf_clearance）并刷新页面`,
        sessionInfo: info
      }
    }

    if (action === 'sync_cf_clearance') {
      const targets: string[] = []
      if (site?.accounts) {
        for (const acc of site.accounts) {
          if (!acc.enabled) continue
          const p = getPartitionForSite(site, acc)
          if (p && p !== tab.partition) targets.push(p)
        }
      }
      if (targets.length === 0) {
        return { ok: false, message: '当前站点没有其他启用子账号分区可同步' }
      }
      const synced = await replicateCfClearance(tab.partition, targets, currentUrl)
      const info = await this.getSessionInfo(site)
      return {
        ok: synced > 0,
        message:
          synced > 0
            ? `已将 cf_clearance 同步到同站其他 ${synced} 个子账号分区`
            : '当前站暂无可同步的 cf_clearance Cookie',
        sessionInfo: info
      }
    }

    return { ok: false, message: '不支持的会话操作' }
  }

  async close(): Promise<void> {
    if (this.interactivePollTimer) {
      clearInterval(this.interactivePollTimer)
      this.interactivePollTimer = null
    }
    const allTabs = [...this.tabs.values()]
    for (const tab of allTabs) {
      if (tab.manualKeywordChecker) {
        const checker = tab.manualKeywordChecker
        tab.manualKeywordChecker = null
        await checker().catch(() => false)
      }
      this.destroyTabRuntime(tab, true)
    }
    this.activeTabId = undefined
    this.visible = false
    this.pickerActive = false
    this.recordingActive = false
    this.recordedSteps = []
    this.lastDownload = undefined
    this.emitState()
  }

  destroy(): void {
    if (this.interactivePollTimer) {
      clearInterval(this.interactivePollTimer)
      this.interactivePollTimer = null
    }
    for (const tab of [...this.tabs.values()]) {
      this.destroyTabRuntime(tab, false)
    }
    this.activeTabId = undefined
    this.visible = false
    this.pickerActive = false
    this.recordingActive = false
    this.recordedSteps = []
    this.lastDownload = undefined
  }
}
