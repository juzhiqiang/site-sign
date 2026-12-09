import { BrowserWindow } from 'electron'
import { attachCfHeaderTracker, clearHeaderSignal } from './cloudflare'
import { getConfiguredBrowserSession, SHARED_BROWSER_PARTITION } from '../session/browser-session'
import { applyWindowIcon, createAppWindowIcon } from '../utils/app-icon'

const MAX_POOLED_WINDOWS = 6

export class RunnerWindowManager {
  private readonly windowsByPartition = new Map<string, BrowserWindow>()
  private readonly popupsByPartition = new Map<string, Set<BrowserWindow>>()
  private readonly activePartitions = new Set<string>()
  private activeWin: BrowserWindow | null = null

  private getPartitionPopups(partition: string): Set<BrowserWindow> {
    let set = this.popupsByPartition.get(partition)
    if (!set) {
      set = new Set<BrowserWindow>()
      this.popupsByPartition.set(partition, set)
    }
    return set
  }

  ensureWindow(partition: string = SHARED_BROWSER_PARTITION, visible: boolean = false): BrowserWindow {
    this.activePartitions.add(partition)
    const existing = this.windowsByPartition.get(partition)
    if (existing && !existing.isDestroyed()) {
      // Touch LRU order
      this.windowsByPartition.delete(partition)
      this.windowsByPartition.set(partition, existing)

      // Hide previously active window only if its partition is NOT actively executing concurrently
      if (this.activeWin && this.activeWin !== existing && !this.activeWin.isDestroyed()) {
        const prevPart = this.findPartitionForWindow(this.activeWin)
        if (!prevPart || !this.activePartitions.has(prevPart)) {
          this.activeWin.hide()
        }
      }
      this.activeWin = existing
      if (visible && !existing.isVisible()) {
        existing.show()
      }
      return existing
    }

    // Hide previously active idle window and close stale popups only for this partition
    if (this.activeWin && !this.activeWin.isDestroyed()) {
      const prevPart = this.findPartitionForWindow(this.activeWin)
      if (!prevPart || !this.activePartitions.has(prevPart)) {
        this.activeWin.hide()
      }
    }
    this.closePopups(partition)

    // Evict oldest idle pooled window if over limit (never evict actively running partitions)
    while (this.windowsByPartition.size >= MAX_POOLED_WINDOWS) {
      let evicted = false
      for (const [key, candidateWin] of this.windowsByPartition.entries()) {
        if (this.activePartitions.has(key)) continue
        this.windowsByPartition.delete(key)
        this.closePopups(key)
        if (!candidateWin.isDestroyed()) {
          candidateWin.destroy()
        }
        evicted = true
        break
      }
      if (!evicted) break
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
      const popups = this.getPartitionPopups(partition)
      popups.add(childWin)
      attachCfHeaderTracker(childWin.webContents.session)
      childWin.once('closed', () => {
        popups.delete(childWin)
      })
    })

    win.on('closed', () => {
      if (this.windowsByPartition.get(partition) === win) {
        this.windowsByPartition.delete(partition)
      }
      this.activePartitions.delete(partition)
      if (this.activeWin === win) {
        this.activeWin = null
      }
    })

    this.windowsByPartition.set(partition, win)
    this.activeWin = win
    return win
  }

  private findPartitionForWindow(win: BrowserWindow): string | undefined {
    for (const [part, w] of this.windowsByPartition.entries()) {
      if (w === win) return part
    }
    return undefined
  }

  getActivePopup(partition?: string): BrowserWindow | undefined {
    if (partition) {
      const popups = this.popupsByPartition.get(partition)
      if (!popups) return undefined
      for (const popup of popups) {
        if (!popup.isDestroyed()) return popup
      }
      return undefined
    }
    for (const popups of this.popupsByPartition.values()) {
      for (const popup of popups) {
        if (!popup.isDestroyed()) return popup
      }
    }
    return undefined
  }

  getWindow(partition?: string): BrowserWindow | null {
    if (partition) {
      const w = this.windowsByPartition.get(partition)
      if (w && !w.isDestroyed()) return w
      return null
    }
    if (this.activeWin && !this.activeWin.isDestroyed()) return this.activeWin
    for (const w of this.windowsByPartition.values()) {
      if (!w.isDestroyed()) return w
    }
    return null
  }

  focus(partition?: string): void {
    const popup = this.getActivePopup(partition)
    let target = popup ?? this.getWindow(partition)
    if (!target || target.isDestroyed()) {
      // Fallback: prefer any currently visible runner window (e.g. awaiting CF manual confirmation)
      for (const w of this.windowsByPartition.values()) {
        if (!w.isDestroyed() && w.isVisible()) {
          target = w
          break
        }
      }
    }
    if (!target || target.isDestroyed()) return
    if (target.isMinimized()) target.restore()
    target.show()
    target.focus()
  }

  releasePartition(partition: string, keepVisible: boolean = false): void {
    this.activePartitions.delete(partition)
    this.closePopups(partition)
    if (!keepVisible) {
      const win = this.windowsByPartition.get(partition)
      if (win && !win.isDestroyed() && win.isVisible()) {
        win.hide()
      }
    }
  }

  hide(): void {
    for (const popups of this.popupsByPartition.values()) {
      for (const popup of popups) {
        if (!popup.isDestroyed()) popup.hide()
      }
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

  closePopups(partition?: string): void {
    if (partition) {
      const popups = this.popupsByPartition.get(partition)
      if (!popups) return
      for (const popup of popups) {
        if (!popup.isDestroyed()) {
          popup.destroy()
        }
      }
      popups.clear()
      return
    }
    for (const popups of this.popupsByPartition.values()) {
      for (const popup of popups) {
        if (!popup.isDestroyed()) {
          popup.destroy()
        }
      }
      popups.clear()
    }
  }

  closeAll(): void {
    this.closePopups()
    for (const win of this.windowsByPartition.values()) {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
    this.windowsByPartition.clear()
    this.popupsByPartition.clear()
    this.activePartitions.clear()
    this.activeWin = null
  }
}
