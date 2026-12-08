import { WebContentsView, type BrowserWindow } from 'electron'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserState,
  SiteConfig
} from '../../shared/types'
import { attachCfHeaderTracker } from './cloudflare'
import { getConfiguredBrowserSession, getPartitionForSite } from '../session/browser-session'

const DEFAULT_STATE: EmbeddedBrowserState = {
  open: false,
  visible: false,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false
}

export class EmbeddedBrowserManager {
  private readonly getMainWindow: () => BrowserWindow | null
  private readonly onStateChange: (state: EmbeddedBrowserState) => void

  private view: WebContentsView | null = null
  private currentPartition: string | null = null
  private lastBounds: EmbeddedBrowserBounds = { x: 0, y: 0, width: 0, height: 0 }
  private manualPollTimer: NodeJS.Timeout | null = null
  private manualKeywordChecker: (() => Promise<boolean>) | null = null
  private onManualClosedCallback: (() => void) | null = null
  private state: EmbeddedBrowserState = { ...DEFAULT_STATE }

  constructor(params: {
    getMainWindow: () => BrowserWindow | null
    onStateChange: (state: EmbeddedBrowserState) => void
  }) {
    this.getMainWindow = params.getMainWindow
    this.onStateChange = params.onStateChange
  }

  getState(): EmbeddedBrowserState {
    return { ...this.state }
  }

  private emitState(): void {
    this.onStateChange(this.getState())
  }

  private syncNavState(): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const wc = this.view.webContents
    const url = wc.getURL() || this.state.url
    const title = wc.getTitle() || this.state.title
    this.state = {
      ...this.state,
      url,
      title,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward()
    }
    this.emitState()
  }

  private clearManualPoller(): void {
    if (this.manualPollTimer) {
      clearInterval(this.manualPollTimer)
      this.manualPollTimer = null
    }
  }

  private destroyView(): void {
    this.clearManualPoller()
    const mainWin = this.getMainWindow()
    if (this.view) {
      try {
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.contentView.removeChildView(this.view)
        }
      } catch {
        // ignore if already detached
      }
      try {
        if (!this.view.webContents.isDestroyed()) {
          this.view.webContents.close()
        }
      } catch {
        // ignore
      }
      this.view = null
      this.currentPartition = null
    }
  }

  private ensureView(partition: string): WebContentsView {
    const mainWin = this.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) {
      throw new Error('主窗口不可用')
    }

    if (this.view && !this.view.webContents.isDestroyed() && this.currentPartition === partition) {
      return this.view
    }

    this.destroyView()
    const ses = getConfiguredBrowserSession(partition)
    attachCfHeaderTracker(ses)

    const view = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    // Keep links and _blank OAuth jumps inside the same embedded view — zero extra floating windows
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (url && url !== 'about:blank' && !view.webContents.isDestroyed()) {
        void view.webContents.loadURL(url).catch(() => {})
      }
      return { action: 'deny' }
    })

    view.webContents.on('did-start-loading', () => {
      this.state = { ...this.state, loading: true }
      this.emitState()
    })

    view.webContents.on('did-stop-loading', () => {
      this.state = { ...this.state, loading: false }
      this.syncNavState()
    })

    view.webContents.on('did-navigate', () => {
      this.syncNavState()
    })

    view.webContents.on('did-navigate-in-page', () => {
      this.syncNavState()
    })

    view.webContents.on('page-title-updated', (_e, title) => {
      this.state = { ...this.state, title }
      this.emitState()
    })

    mainWin.contentView.addChildView(view)
    this.view = view
    this.currentPartition = partition
    return view
  }

  openSite(
    site: SiteConfig,
    options?: {
      url?: string
      partition?: string
      isManualCheckin?: boolean
      onManualKeywordDetected?: (status: 'success' | 'already_signed', message: string) => void
      onManualClosed?: () => void
    }
  ): EmbeddedBrowserState {
    // Finish any previous manual session callback cleanly
    if (this.onManualClosedCallback) {
      const prevCb = this.onManualClosedCallback
      this.onManualClosedCallback = null
      prevCb()
    }
    this.clearManualPoller()

    const partition = options?.partition || getPartitionForSite(site)
    const targetUrl = options?.url || site.checkinUrl || site.siteUrl
    const view = this.ensureView(partition)

    this.state = {
      open: true,
      visible: true,
      siteId: site.id,
      siteName: site.name,
      url: targetUrl,
      title: site.name,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      isManualCheckin: Boolean(options?.isManualCheckin)
    }

    if (this.lastBounds.width > 0 && this.lastBounds.height > 0) {
      view.setBounds(this.lastBounds)
      view.setVisible(true)
    } else {
      view.setVisible(false)
    }

    void view.webContents.loadURL(targetUrl).catch(() => {})
    this.emitState()

    if (options?.isManualCheckin && options.onManualKeywordDetected) {
      const onDetected = options.onManualKeywordDetected
      this.onManualClosedCallback = options.onManualClosed ?? null
      let detected = false
      const successKws = site.checkinRule.successKeywords ?? []
      const alreadyKws = site.checkinRule.alreadySignedKeywords ?? []

      if (successKws.length > 0 || alreadyKws.length > 0) {
        const payload = JSON.stringify({ successKws, alreadyKws })
        const checkOnce = async (): Promise<boolean> => {
          if (detected || !this.view || this.view.webContents.isDestroyed()) return detected
          try {
            const res = (await this.view.webContents.executeJavaScript(
              `(() => {
                const cfg = ${payload};
                const lower = (document.body?.innerText || '').toLowerCase();
                const already = cfg.alreadyKws.find((k) => k && lower.includes(k.toLowerCase()));
                const ok = cfg.successKws.find((k) => k && lower.includes(k.toLowerCase()));
                return { already, ok };
              })()`,
              true
            )) as { already?: string; ok?: string }
            if (res.already) {
              detected = true
              this.clearManualPoller()
              onDetected('already_signed', `内置浏览检测到今日已签到 (${res.already})`)
              return true
            }
            if (res.ok) {
              detected = true
              this.clearManualPoller()
              onDetected('success', `内置浏览检测到签到成功 (${res.ok})`)
              return true
            }
          } catch {
            // ignore transient navigation errors
          }
          return false
        }

        this.manualKeywordChecker = checkOnce
        this.manualPollTimer = setInterval(() => {
          void checkOnce()
        }, 1200)
      }
    } else {
      this.manualKeywordChecker = null
    }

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
    if (!this.view || this.view.webContents.isDestroyed()) return
    if (clean.width > 0 && clean.height > 0) {
      this.view.setBounds(clean)
      this.view.setVisible(this.state.open && this.state.visible)
    } else {
      this.view.setVisible(false)
    }
  }

  setVisible(visible: boolean): void {
    this.state = { ...this.state, visible: this.state.open && visible }
    if (this.view && !this.view.webContents.isDestroyed()) {
      const shouldShow =
        this.state.open &&
        this.state.visible &&
        this.lastBounds.width > 0 &&
        this.lastBounds.height > 0
      if (shouldShow) {
        this.view.setBounds(this.lastBounds)
      }
      this.view.setVisible(shouldShow)
    }
    this.emitState()
  }

  navigate(rawUrl: string): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const trimmed = rawUrl.trim()
    if (!trimmed) return
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    void this.view.webContents.loadURL(normalized).catch(() => {})
  }

  performAction(action: 'back' | 'forward' | 'reload'): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const wc = this.view.webContents
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack()
    } else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward()
    } else if (action === 'reload') {
      wc.reload()
    }
  }

  async close(): Promise<void> {
    if (this.manualKeywordChecker) {
      const checker = this.manualKeywordChecker
      this.manualKeywordChecker = null
      await checker().catch(() => false)
    }
    if (this.onManualClosedCallback) {
      const cb = this.onManualClosedCallback
      this.onManualClosedCallback = null
      cb()
    }
    this.destroyView()
    this.state = { ...DEFAULT_STATE }
    this.emitState()
  }

  destroy(): void {
    this.manualKeywordChecker = null
    this.onManualClosedCallback = null
    this.destroyView()
  }
}
