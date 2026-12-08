import { BrowserWindow } from 'electron'
import { attachCfHeaderTracker, clearHeaderSignal } from './cloudflare'
import { getConfiguredBrowserSession, SHARED_BROWSER_PARTITION } from '../session/browser-session'
import { applyWindowIcon, createAppWindowIcon } from '../utils/app-icon'

const MAX_POOLED_WINDOWS = 4

export class RunnerWindowManager {
  private readonly windowsByPartition = new Map<string, BrowserWindow>()
  private activeWin: BrowserWindow | null = null
  private popupWindows = new Set<BrowserWindow>()

  ensureWindow(partition: string = SHARED_BROWSER_PARTITION, visible: boolean = false): BrowserWindow {
    const existing = this.windowsByPartition.get(partition)
    if (existing && !existing.isDestroyed()) {
      // Touch LRU order
      this.windowsByPartition.delete(partition)
      this.windowsByPartition.set(partition, existing)

      if (this.activeWin && this.activeWin !== existing && !this.activeWin.isDestroyed()) {
        this.activeWin.hide()
      }
      this.activeWin = existing
      if (visible && !existing.isVisible()) {
        existing.show()
      }
      return existing
    }

    // Hide previously active window and evict oldest pooled window if over limit
    if (this.activeWin && !this.activeWin.isDestroyed()) {
      this.activeWin.hide()
    }
    this.closePopups()
    while (this.windowsByPartition.size >= MAX_POOLED_WINDOWS) {
      const oldestKey = this.windowsByPartition.keys().next().value
      if (!oldestKey) break
      const oldestWin = this.windowsByPartition.get(oldestKey)
      this.windowsByPartition.delete(oldestKey)
      if (oldestWin && !oldestWin.isDestroyed()) {
        oldestWin.destroy()
      }
    }

    const ses = getConfiguredBrowserSession(partition)
    attachCfHeaderTracker(ses)

    const appIcon = createAppWindowIcon()
    const win = new BrowserWindow({
      width: 1120,
      height: 780,
      show: visible,
      title: 'SiteSign 执行窗口',
      icon: appIcon,
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    applyWindowIcon(win)

    // Allow OAuth popups in the exact same partition so window.opener stays intact
    win.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 980,
        height: 720,
        show: visible,
        icon: appIcon,
        autoHideMenuBar: true,
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false
        }
      }
    }))

    win.webContents.on('did-create-window', (childWin) => {
      applyWindowIcon(childWin)
      this.popupWindows.add(childWin)
      attachCfHeaderTracker(childWin.webContents.session)
      childWin.once('closed', () => {
        this.popupWindows.delete(childWin)
      })
    })

    win.on('closed', () => {
      if (this.windowsByPartition.get(partition) === win) {
        this.windowsByPartition.delete(partition)
      }
      if (this.activeWin === win) {
        this.activeWin = null
      }
    })

    this.windowsByPartition.set(partition, win)
    this.activeWin = win
    return win
  }

  getActivePopup(): BrowserWindow | undefined {
    for (const popup of this.popupWindows) {
      if (!popup.isDestroyed()) return popup
    }
    return undefined
  }

  getWindow(): BrowserWindow | null {
    if (this.activeWin && !this.activeWin.isDestroyed()) return this.activeWin
    return null
  }

  focus(): void {
    const popup = this.getActivePopup()
    const target = popup ?? this.getWindow()
    if (!target || target.isDestroyed()) return
    if (target.isMinimized()) target.restore()
    target.show()
    target.focus()
  }

  hide(): void {
    for (const popup of this.popupWindows) {
      if (!popup.isDestroyed()) popup.hide()
    }
    for (const win of this.windowsByPartition.values()) {
      if (!win.isDestroyed() && win.isVisible()) {
        win.hide()
      }
    }
  }

  async navigate(win: BrowserWindow, url: string, timeoutMs: number = 30_000): Promise<void> {
    if (win.isDestroyed()) throw new Error('执行窗口已关闭')
    clearHeaderSignal(win.webContents.id)
    try {
      await Promise.race([
        win.loadURL(url),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error(`页面加载超时: ${url}`)), timeoutMs)
        )
      ])
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // ERR_ABORTED happens on normal OAuth / CF redirects; HTTP 403/503 CF interstitials also finish DOM load
      if (msg.includes('ERR_ABORTED') || msg.includes('ERR_HTTP_RESPONSE_CODE_FAILURE')) {
        return
      }
      throw err
    }
  }

  closePopups(): void {
    for (const popup of this.popupWindows) {
      if (!popup.isDestroyed()) {
        popup.destroy()
      }
    }
    this.popupWindows.clear()
  }

  closeAll(): void {
    this.closePopups()
    for (const win of this.windowsByPartition.values()) {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
    this.windowsByPartition.clear()
    this.activeWin = null
  }
}
