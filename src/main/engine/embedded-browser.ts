import {
  canUpdateWorkflowOrigin,
  isWorkflowPage,
  workflowOriginError
} from '../../shared/workflow-origin'
import { readDomBalance } from './balance-verifier'
import { uniqueTarget } from './unique-target'
import {
  shell,
  WebContentsView,
  type BrowserWindow,
  type DownloadItem,
  type Session,
  type WebContents
} from 'electron'
import {
  buildEmbeddedTabId,
  clampZoomFactor,
  isLikelyOAuthPopupUrl,
  MAX_EMBEDDED_TABS,
  selectLruEvictTabId,
  stepZoomFactor
} from '../../shared/embedded-browser-utils'
import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import type {
  AppSettings,
  EmbeddedBrowserActionType,
  EmbeddedBrowserAutoLoginResult,
  EmbeddedBrowserBounds,
  EmbeddedBrowserDownloadState,
  EmbeddedBrowserFindState,
  EmbeddedBrowserLoadError,
  EmbeddedBrowserSessionActionType,
  EmbeddedBrowserSessionInfo,
  EmbeddedBrowserState,
  EmbeddedBrowserTabInfo,
  IdentityProvider,
  PickedElementResult,
  SelectorHighlightResult,
  SiteConfig
} from '../../shared/types'
import { attachCfHeaderTracker } from './cloudflare'
import { EmbeddedBrowserInspector } from './embedded-browser-inspector'
import { runEmbeddedBrowserAutoLogin } from './embedded-browser-login'
import {
  attachEmbeddedContextMenu,
  attachEmbeddedKeyboardShortcuts,
  createManualKeywordChecker
} from './embedded-browser-menu'
import {
  PICKER_CANCELLED_SENTINEL,
  PICKER_CAPTURED_SENTINEL,
  RECORDER_STEP_SENTINEL
} from './embedded-browser-scripts'
import {
  getEmbeddedTabSessionInfo,
  performEmbeddedTabSessionAction
} from './embedded-browser-session'
import { getConfiguredBrowserSession, getPartitionForSite } from '../session/browser-session'
import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  ExternalProtocolLauncher
} from '../utils/external-protocol'

interface EmbeddedTabRuntime {
  workflowRedirect?: EmbeddedBrowserState['workflowRedirect']
  entry: Pick<SiteConfig, 'siteUrl' | 'checkinUrl'>
  pickRevision?: number
  recordOrigin?: string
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
  private assertWorkflowTab(tab: EmbeddedTabRuntime): void {
    if (this.getActiveTab() !== tab || tab.view.webContents.isDestroyed())
      throw Error('请重新选择当前标签页')
  }

  private assertVisibleTab(tab: EmbeddedTabRuntime): void {
    if (
      this.getActiveTab() !== tab ||
      !this.visible ||
      tab.view.webContents.isDestroyed() ||
      !tab.view.getVisible()
    )
      throw Error('请等待当前标签页可见后再调试')
  }

  assertWorkflowVisible(tabId: string): void {
    const tab = this.getActiveTab()
    if (!tab || tab.tabId !== tabId) throw Error('请重新选择当前标签页')
    this.assertVisibleTab(tab)
  }

  workflowTarget(site: SiteConfig, tabId: string) {
    const tab = this.getActiveTab()
    if (!tab || tab.tabId !== tabId || tab.siteId !== site.id) throw Error('请重新选择当前标签页')
    const account = site.accounts?.find((a) => a.id === tab.accountId)
    if (
      (site.accounts?.length ? !account : tab.accountId !== undefined) ||
      tab.partition !== getPartitionForSite(site, account)
    )
      throw Error('请先选择具体账号')
    const wc = tab.view.webContents
    const guard = () => {
      this.assertWorkflowTab(tab)
      if (
        this.autoLoginAbort ||
        this.inspector.isRecordingActive() ||
        this.inspector.isPickerActive()
      )
        throw Error('页面已切换或正在操作，请重新测试')
    }
    guard()
    return { wc, account, guard }
  }

  async startWorkflowCapture(site: SiteConfig, tabId: string, kind: 'picker' | 'recording') {
    const { wc } = this.workflowTarget(site, tabId)
    this.assertWorkflowVisible(tabId)
    if (wc.isLoadingMainFrame()) throw Error('请等待页面加载完成')
    const error = workflowOriginError(site.siteUrl, wc.getURL())
    if (error) throw Error(error)
    const origin = new URL(site.siteUrl).origin
    if (kind === 'picker') await this.inspector.setPickerActive(true, origin)
    else await this.inspector.setRecordingActive(true, origin)
  }

  confirmedRedirectTarget(site: SiteConfig, tabId: string, origin: string) {
    const { wc } = this.workflowTarget(site, tabId)
    this.assertWorkflowVisible(tabId)
    const tab = this.getActiveTab()!
    const observed = tab.workflowRedirect
    if (
      !observed ||
      observed.from !== new URL(site.siteUrl).origin ||
      observed.to !== origin ||
      tab.entry.siteUrl !== site.siteUrl ||
      tab.entry.checkinUrl !== site.checkinUrl ||
      wc.isLoadingMainFrame() ||
      tab.loadError ||
      !isWorkflowPage(origin, wc.getURL())
    ) {
      throw Error('跳转页面已变化，请返回配置站点重新检查')
    }
    return observed
  }

  applyWorkflowOrigin(site: SiteConfig) {
    for (const tab of this.tabs.values()) {
      if (tab.siteId !== site.id) continue
      tab.entry = { siteUrl: site.siteUrl, checkinUrl: site.checkinUrl }
      tab.recordOrigin = site.authType === 'session' ? new URL(site.siteUrl).origin : undefined
      tab.workflowRedirect = undefined
      tab.lastPicked = undefined
    }
    this.emitState()
  }

  async readPickedBalance(site: SiteConfig, tabId: string, revision: number, selector: string) {
    const tab = this.getActiveTab()
    const picked = tab?.lastPicked
    if (
      !tab ||
      !picked ||
      picked.inspectionOnly ||
      tab.tabId !== tabId ||
      tab.siteId !== site.id ||
      tab.pickRevision !== revision ||
      tab.loading ||
      !this.visible ||
      ![picked.selector, ...picked.alternatives].includes(selector)
    )
      throw new Error('页面或拾取目标已变化，请重新拾取')
    const account = site.accounts?.find((a) => a.id === tab.accountId)
    if (
      (site.accounts?.length ? !account : tab.accountId !== undefined) ||
      tab.partition !== getPartitionForSite(site, account)
    )
      throw new Error('请在站点工作台的「资源管理」中打开具体账号再拾取')
    const wc = tab.view.webContents
    const url = wc.getURL()
    if (
      ![site.siteUrl, site.checkinUrl].some((u) => u && new URL(u).origin === new URL(url).origin)
    )
      throw new Error('请返回本站再拾取余额')
    const divisor = site.verify?.mode === 'dom_selector' ? site.verify.unitDivisor : undefined
    const { matches, amount } = await readDomBalance(wc, selector, divisor)
    if (
      this.getActiveTab() !== tab ||
      tab.loading ||
      wc.isDestroyed() ||
      wc.getURL() !== url ||
      tab.lastPicked !== picked
    )
      throw new Error('页面已切换，请重新拾取')
    if (matches !== 1)
      throw new Error(matches ? '命中多个元素，请重拾余额数字' : '余额元素已失效，请重新拾取')
    return { accountId: tab.accountId, amount }
  }

  async debugClick(
    tabId: string,
    site: SiteConfig,
    phase: 'steps' | 'preLoginSteps',
    index: number,
    execute: boolean,
    beforeDispatch?: () => void
  ) {
    const tab = this.getActiveTab()
    const step = (phase === 'steps' ? site.steps : site.loginRule.preLoginSteps)?.[index]
    if (
      !tab ||
      tab.tabId !== tabId ||
      tab.siteId !== site.id ||
      step?.type !== 'click' ||
      tab.loading
    )
      throw new Error('请确认当前标签页、加载状态和点击步骤')
    this.assertVisibleTab(tab)
    const wc = tab.view.webContents
    const origin = new URL(wc.getURL()).origin
    if (
      ![site.siteUrl, phase === 'steps' ? site.checkinUrl : site.loginUrl].some(
        (u) => u && new URL(u).origin === origin
      )
    )
      throw new Error('只能在本站点调试')
    return uniqueTarget(wc, step.selector, step.text, {
      alternatives: step.alternatives,
      allowedOrigin: tab.recordOrigin,
      beforeDispatch: () => {
        this.assertVisibleTab(tab)
        beforeDispatch?.()
      },
      inspectOnly: !execute
    })
  }

  private readonly getMainWindow: () => BrowserWindow | null
  private readonly onStateChange: (state: EmbeddedBrowserState) => void
  private readonly externalProtocol: ExternalProtocolLauncher
  private readonly inspector: EmbeddedBrowserInspector

  private readonly tabs = new Map<string, EmbeddedTabRuntime>()
  private readonly tabByWebContentsId = new Map<number, EmbeddedTabRuntime>()
  private readonly downloadHookedSessions = new WeakSet<Session>()

  private activeTabId: string | undefined
  private visible = false
  private lastBounds: EmbeddedBrowserBounds = { x: 0, y: 0, width: 0, height: 0 }
  private lastDownload: EmbeddedBrowserDownloadState | undefined
  private autoLoginAbort: AbortController | null = null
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
    this.inspector = new EmbeddedBrowserInspector({
      getActiveTab: () => {
        const active = this.getActiveTab()
        if (!active) return undefined
        return {
          webContents: active.view.webContents,
          recordOrigin: active.recordOrigin,
          setLastPicked: (picked) => {
            if (picked) active.pickRevision = (active.pickRevision ?? 0) + 1
            active.lastPicked = picked
          }
        }
      },
      isVisible: () => this.visible,
      onStateChanged: () => this.emitState()
    })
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
      workflowRedirect: active.workflowRedirect,
      url: active.url,
      title: active.title,
      loading: active.loading,
      autoLoginRunning: Boolean(this.autoLoginAbort) || undefined,
      canGoBack: active.canGoBack,
      canGoForward: active.canGoForward,
      zoomFactor: active.zoomFactor,
      tabs: [...this.tabs.values()].map((t) => this.toTabInfo(t)),
      isManualCheckin: active.isManualCheckin || undefined,
      pickerActive: this.inspector.isPickerActive() || undefined,
      lastPicked: active.lastPicked,
      pickRevision: active.pickRevision,
      recordingActive: this.inspector.isRecordingActive() || undefined,
      recordingStartUrl: this.inspector.getRecordingStartUrl(),
      recordedSteps: this.inspector.getRecordedSteps(),
      find: active.find ? { ...active.find } : undefined,
      loadError: active.loadError ? { ...active.loadError } : undefined,
      lastDownload: this.lastDownload ? { ...this.lastDownload } : undefined
    }
  }

  private emitState(): void {
    this.onStateChange(this.getState())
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
    void checker()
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
        tab.view.webContents.close({ waitForBeforeUnload: false })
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
      if (victim) this.destroyTabRuntime(victim, true)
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
      entry: { siteUrl: params.site.siteUrl, checkinUrl: params.site.checkinUrl },
      tabId: params.tabId,
      siteId: params.site.id,
      recordOrigin:
        params.site.authType === 'session' ? new URL(params.site.siteUrl).origin : undefined,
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

    attachEmbeddedContextMenu({
      wc,
      getMainWindow: this.getMainWindow,
      isPickerActive: () => this.inspector.isPickerActive(),
      // The context menu cannot display an error; picking off-site is rejected by the inspector.
      onTogglePicker: (enabled) => void this.setPickerActive(enabled).catch(() => {})
    })

    attachEmbeddedKeyboardShortcuts({
      wc,
      onOpenFind: () => {
        tab.find = {
          active: true,
          query: tab.find?.query ?? '',
          activeMatchOrdinal: tab.find?.activeMatchOrdinal ?? 0,
          matches: tab.find?.matches ?? 0
        }
        this.emitState()
      },
      onCloseFindIfActive: () => {
        if (!tab.find?.active) return false
        this.findInPage('')
        return true
      },
      onAction: (action) => this.performAction(action)
    })

    wc.on('did-start-loading', () => {
      tab.loading = true
      tab.loadError = undefined
      if (this.activeTabId === tab.tabId) this.emitState()
    })

    wc.on('did-stop-loading', () => {
      tab.loading = false
      this.syncTabNavState(tab)
    })

    // Only a completed HTTP redirect from an exact entry URL may be proposed.
    // A link click, OAuth window, iframe, or address bar navigation alone is not evidence.
    let entry: EmbeddedTabRuntime['entry'] | undefined
    let start: URL | undefined
    let landing: string | undefined
    wc.on('did-start-navigation', (event) => {
      if (!event.isMainFrame || event.isSameDocument) return
      tab.workflowRedirect = undefined
      landing = undefined
      entry = tab.entry
      start = [entry.siteUrl, entry.checkinUrl]
        .filter((u): u is string => !!u && isWorkflowPage(tab.entry.siteUrl, u))
        .map((u) => new URL(u))
        .find((u) => u.href === event.url)
    })
    wc.on('did-redirect-navigation', (event) => {
      if (!event.isMainFrame || !start) return
      const url = URL.parse(event.url)
      if (
        !url ||
        url.username ||
        url.password ||
        url.pathname !== start.pathname ||
        (url.search && url.search !== start.search) ||
        (url.origin !== start.origin && !canUpdateWorkflowOrigin(start.href, url.origin))
      ) {
        start = undefined
        landing = undefined
        return
      }
      landing = url.href
    })
    wc.on('did-navigate', (_event, url, status) => {
      if (entry === tab.entry && start && landing === url && status >= 200 && status < 300) {
        const to = new URL(url).origin
        if (canUpdateWorkflowOrigin(start.href, to))
          tab.workflowRedirect = { from: start.origin, to }
      }
      start = undefined
      landing = undefined
      tab.loadError = undefined
      this.syncTabNavState(tab)
    })

    wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) tab.workflowRedirect = undefined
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

    const reinjectOnLoad = (): void => {
      if (this.activeTabId === tab.tabId) {
        void tab.manualKeywordChecker?.()
        void this.inspector.injectActiveOverlays(wc)
      }
    }
    wc.on('did-finish-load', reinjectOnLoad)
    wc.on('did-frame-finish-load', reinjectOnLoad)

    wc.on('console-message', (details) => {
      if (this.activeTabId !== tab.tabId) return
      const msg = details.message
      if (msg === PICKER_CAPTURED_SENTINEL && this.inspector.isPickerActive()) {
        void this.inspector.collectPickedElement(details.frame)
      } else if (msg === PICKER_CANCELLED_SENTINEL && this.inspector.isPickerActive()) {
        this.inspector.cancelPickerFromPage(wc)
      } else if (msg === RECORDER_STEP_SENTINEL && this.inspector.isRecordingActive()) {
        void this.inspector.drainRecordedSteps(details.frame)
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
    this.inspector.updatePoller()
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

    const prevTab = this.getActiveTab()
    if (prevTab && prevTab.tabId !== tabId) {
      this.cancelAutoLogin()
      void this.inspector.cleanupOnTabSwitch(prevTab.view.webContents)
    }

    let tab = this.tabs.get(tabId)
    const needsRecreate = !tab || tab.view.webContents.isDestroyed() || tab.partition !== partition

    if (needsRecreate) {
      if (tab) this.destroyTabRuntime(tab, true)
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
      if (tab.entry.siteUrl !== site.siteUrl || tab.entry.checkinUrl !== site.checkinUrl) {
        tab.workflowRedirect = undefined
        tab.entry = { siteUrl: site.siteUrl, checkinUrl: site.checkinUrl }
      }
      tab.siteName = site.name
      tab.recordOrigin = site.authType === 'session' ? new URL(site.siteUrl).origin : undefined
      tab.accountLabel = accountLabel
      tab.lastUsedAt = ++this.useCounter
      if (options?.isManualCheckin) {
        tab.isManualCheckin = true
      }
      if (options?.url && tab.url !== options.url) {
        tab.url = options.url
        tab.loading = true
        tab.loadError = undefined
        void tab.view.webContents.loadURL(options.url).catch(() => {})
      }
    }

    if (tab && options?.isManualCheckin && options.onManualKeywordDetected) {
      const boundTab = tab
      this.clearManualPoller(boundTab)
      boundTab.onManualClosedCallback = options.onManualClosed ?? null
      boundTab.manualKeywordChecker = createManualKeywordChecker({
        wc: boundTab.view.webContents,
        site,
        onDetected: options.onManualKeywordDetected,
        onStopPolling: () => {
          boundTab.manualKeywordChecker = null
          this.clearManualPoller(boundTab)
        }
      })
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
      this.cancelAutoLogin()
      void this.inspector.cleanupOnTabSwitch(prev.view.webContents)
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
    if (wasActive) {
      this.cancelAutoLogin()
    }
    this.destroyTabRuntime(target, true)

    if (this.tabs.size === 0) {
      this.activeTabId = undefined
      this.visible = false
      this.inspector.reset(true)
      this.emitState()
      return this.getState()
    }

    if (wasActive) {
      this.inspector.reset(false)
      const remaining = [...this.tabs.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      this.activeTabId = remaining[0]?.tabId
    }
    this.applyVisibilityToViews()
    this.emitState()
    return this.getState()
  }

  setBounds(bounds: EmbeddedBrowserBounds): void {
    this.lastBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    }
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

  async highlightSelector(rawSelector: string): Promise<SelectorHighlightResult> {
    return await this.inspector.highlightSelector(rawSelector)
  }

  async setPickerActive(enabled: boolean): Promise<EmbeddedBrowserState> {
    await this.inspector.setPickerActive(enabled)
    return this.getState()
  }

  async setRecordingActive(enabled: boolean): Promise<EmbeddedBrowserState> {
    await this.inspector.setRecordingActive(enabled)
    return this.getState()
  }

  editRecording(action: 'undo' | 'clear'): EmbeddedBrowserState {
    this.inspector.editRecording(action)
    return this.getState()
  }

  async getSessionInfo(site?: SiteConfig): Promise<EmbeddedBrowserSessionInfo | null> {
    const tab = this.getActiveTab()
    return await getEmbeddedTabSessionInfo(
      tab
        ? {
            partition: tab.partition,
            accountLabel: tab.accountLabel,
            url: tab.url,
            webContents: tab.view.webContents
          }
        : undefined,
      site
    )
  }

  async performSessionAction(
    action: EmbeddedBrowserSessionActionType,
    site?: SiteConfig
  ): Promise<{ ok: boolean; message: string; sessionInfo?: EmbeddedBrowserSessionInfo | null }> {
    const tab = this.getActiveTab()
    return await performEmbeddedTabSessionAction({
      action,
      tab: tab
        ? {
            partition: tab.partition,
            accountLabel: tab.accountLabel,
            url: tab.url,
            webContents: tab.view.webContents
          }
        : undefined,
      site,
      lastDownload: this.lastDownload,
      onDismissDownload: () => {
        this.lastDownload = undefined
        this.emitState()
      }
    })
  }

  cancelAutoLogin(): void {
    if (this.autoLoginAbort && !this.autoLoginAbort.signal.aborted) {
      this.autoLoginAbort.abort()
    }
  }

  async autoLoginActiveTab(params: {
    site: SiteConfig
    password?: string
    settings: AppSettings
    onProviderSessionInvalidated: (provider: IdentityProvider, reason: string) => void
  }): Promise<EmbeddedBrowserAutoLoginResult> {
    const tab = this.getActiveTab()
    if (!tab || tab.view.webContents.isDestroyed()) {
      return { ok: false, status: 'failed', message: '当前没有打开的内置浏览标签页' }
    }
    if (this.autoLoginAbort) {
      return { ok: false, status: 'failed', message: '当前标签页正在执行自动登录，请稍候' }
    }
    const account = tab.accountId
      ? params.site.accounts?.find((a) => a.id === tab.accountId)
      : undefined
    const controller = new AbortController()
    this.autoLoginAbort = controller
    this.emitState()
    try {
      return await runEmbeddedBrowserAutoLogin({
        wc: tab.view.webContents,
        site: params.site,
        account,
        password: params.password,
        settings: params.settings,
        popupWindows: tab.popupWindows,
        signal: controller.signal,
        onProviderSessionInvalidated: params.onProviderSessionInvalidated
      })
    } finally {
      if (this.autoLoginAbort === controller) {
        this.autoLoginAbort = null
      }
      this.syncTabNavState(tab)
      this.emitState()
    }
  }

  async close(): Promise<void> {
    this.cancelAutoLogin()
    this.inspector.reset(true)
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
    this.lastDownload = undefined
    this.emitState()
  }

  destroy(): void {
    this.cancelAutoLogin()
    this.inspector.reset(true)
    for (const tab of [...this.tabs.values()]) {
      this.destroyTabRuntime(tab, false)
    }
    this.activeTabId = undefined
    this.visible = false
    this.lastDownload = undefined
  }
}
