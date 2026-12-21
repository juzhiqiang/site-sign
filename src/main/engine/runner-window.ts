import crypto from 'crypto'
import { BrowserWindow, type Session } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import { shouldBlockHiddenRunnerResource } from '../../shared/site-utils'
import { attachCfHeaderTracker, clearHeaderSignal } from './cloudflare'
import { getConfiguredBrowserSession, SHARED_BROWSER_PARTITION } from '../session/browser-session'
import { applyWindowIcon, createAppWindowIcon } from '../utils/app-icon'
import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  ExternalProtocolLauncher
} from '../utils/external-protocol'

const MAX_POOLED_WINDOWS = 4
const IDLE_WINDOW_TTL_MS = 45_000
const IDLE_SWEEP_INTERVAL_MS = 15_000

export interface WindowLease {
  id: string
  partition: string
  win: BrowserWindow
}

interface PooledWindowEntry {
  id: string
  partition: string
  webContentsId: number
  win: BrowserWindow
  inUse: boolean
  lastUsedAt: number
}

export class RunnerWindowManager {
  private readonly pool: PooledWindowEntry[] = []
  private readonly poolByWebContentsId = new Map<number, PooledWindowEntry>()
  private readonly popupsByOwner = new WeakMap<BrowserWindow, Set<BrowserWindow>>()
  private readonly allPopups = new Set<BrowserWindow>()
  private readonly filteredSessions = new WeakSet<Session>()
  private readonly externalProtocol: ExternalProtocolLauncher
  private activeWin: BrowserWindow | null = null
  private idleSweepTimer: NodeJS.Timeout | null = null

  constructor(externalProtocol?: ExternalProtocolLauncher) {
    this.externalProtocol = externalProtocol ?? new ExternalProtocolLauncher()
  }

  private attachHiddenResourceFilter(ses: Session): void {
    if (this.filteredSessions.has(ses)) return
    this.filteredSessions.add(ses)

    ses.webRequest.onBeforeRequest((details, callback) => {
      if (this.poolByWebContentsId.size > 0 && typeof details.webContentsId === 'number') {
        const entry = this.poolByWebContentsId.get(details.webContentsId)
        if (entry && !entry.win.isDestroyed() && !entry.win.isVisible()) {
          if (shouldBlockHiddenRunnerResource(details.resourceType, details.url)) {
            callback({ cancel: true })
            return
          }
        }
      }
      callback({ cancel: false })
    })
  }

  private getOwnerPopups(owner: BrowserWindow): Set<BrowserWindow> {
    let set = this.popupsByOwner.get(owner)
    if (!set) {
      set = new Set<BrowserWindow>()
      this.popupsByOwner.set(owner, set)
    }
    return set
  }

  private ensureIdleSweeper(): void {
    if (this.idleSweepTimer) return
    this.idleSweepTimer = setInterval(() => {
      this.evictExpiredIdleWindows()
    }, IDLE_SWEEP_INTERVAL_MS)
  }

  private stopIdleSweeperIfEmpty(): void {
    if (this.pool.length === 0 && this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer)
      this.idleSweepTimer = null
    }
  }

  private removePoolEntryAt(index: number): PooledWindowEntry {
    const [removed] = this.pool.splice(index, 1)
    this.poolByWebContentsId.delete(removed.webContentsId)
    return removed
  }

  private evictExpiredIdleWindows(): void {
    const now = Date.now()
    for (let i = this.pool.length - 1; i >= 0; i -= 1) {
      const entry = this.pool[i]
      if (entry.win.isDestroyed()) {
        this.removePoolEntryAt(i)
        continue
      }
      if (!entry.inUse && !entry.win.isVisible() && now - entry.lastUsedAt >= IDLE_WINDOW_TTL_MS) {
        this.removePoolEntryAt(i)
        this.closePopupsFor(entry.win)
        if (this.activeWin === entry.win) {
          this.activeWin = null
        }
        entry.win.destroy()
      }
    }
    this.stopIdleSweeperIfEmpty()
  }

  /** Reclaim excess hidden idle windows immediately after a batch finishes to lower resident RAM. */
  shrinkIdlePool(keepCount: number = 1): void {
    this.pruneDestroyedEntries()
    const idleIndices: number[] = []
    for (let i = 0; i < this.pool.length; i += 1) {
      const entry = this.pool[i]
      if (!entry.inUse && !entry.win.isVisible()) {
        idleIndices.push(i)
      }
    }
    if (idleIndices.length <= keepCount) return
    // Sort oldest first so we keep the most recently used warm window(s)
    idleIndices.sort((a, b) => this.pool[a].lastUsedAt - this.pool[b].lastUsedAt)
    const toEvict = idleIndices
      .slice(0, idleIndices.length - Math.max(0, keepCount))
      .sort((a, b) => b - a)
    for (const idx of toEvict) {
      const evicted = this.removePoolEntryAt(idx)
      this.closePopupsFor(evicted.win)
      if (this.activeWin === evicted.win) {
        this.activeWin = null
      }
      if (!evicted.win.isDestroyed()) {
        evicted.win.destroy()
      }
    }
    this.stopIdleSweeperIfEmpty()
  }

  private pruneDestroyedEntries(): void {
    for (let i = this.pool.length - 1; i >= 0; i -= 1) {
      if (this.pool[i].win.isDestroyed()) {
        this.removePoolEntryAt(i)
      }
    }
  }

  /**
   * Acquire an exclusive BrowserWindow lease for the given session partition.
   * Multiple concurrent leases may share the same partition (e.g. distinct hosts under
   * `persist:sitesign-linuxdo`) because each lease owns its own BrowserWindow and OAuth popups.
   */
  acquireWindow(
    partition: string = SHARED_BROWSER_PARTITION,
    visible: boolean = false
  ): WindowLease {
    this.pruneDestroyedEntries()
    this.ensureIdleSweeper()

    // Reuse an idle pooled window for the exact same partition if available
    const idleIdx = this.pool.findIndex(
      (entry) => !entry.inUse && entry.partition === partition && !entry.win.isDestroyed()
    )
    if (idleIdx >= 0) {
      const entry = this.pool[idleIdx]
      entry.inUse = true
      entry.lastUsedAt = Date.now()
      this.closePopupsFor(entry.win)
      try {
        entry.win.webContents.setBackgroundThrottling(false)
      } catch {
        // ignore if unsupported
      }
      this.activeWin = entry.win
      if (visible && !entry.win.isVisible()) {
        entry.win.show()
      }
      return { id: entry.id, partition: entry.partition, win: entry.win }
    }

    // Evict oldest idle pooled window if over pool cap (never evict in-use windows)
    while (this.pool.length >= MAX_POOLED_WINDOWS) {
      let oldestIdleIdx = -1
      let oldestTime = Infinity
      for (let i = 0; i < this.pool.length; i += 1) {
        const cand = this.pool[i]
        if (!cand.inUse && cand.lastUsedAt < oldestTime) {
          oldestTime = cand.lastUsedAt
          oldestIdleIdx = i
        }
      }
      if (oldestIdleIdx < 0) break
      const evicted = this.removePoolEntryAt(oldestIdleIdx)
      this.closePopupsFor(evicted.win)
      if (!evicted.win.isDestroyed()) {
        evicted.win.destroy()
      }
    }

    const ses = getConfiguredBrowserSession(partition)
    attachCfHeaderTracker(ses)
    this.attachHiddenResourceFilter(ses)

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

    // Allow OAuth popups in the exact same partition so window.opener stays intact,
    // while routing custom desktop app schemes cleanly when the window is visible.
    win.webContents.setWindowOpenHandler(({ url }) => {
      const kind = classifyNavigationUrl(url)
      if (kind === 'external_app') {
        if (!win.isDestroyed() && win.isVisible()) {
          void this.externalProtocol.requestOpen(url, win.webContents.getURL())
        }
        return { action: 'deny' }
      }
      if (kind === 'blocked') {
        return { action: 'deny' }
      }
      return {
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
      }
    })

    attachExternalProtocolGuards(win.webContents, {
      launcher: this.externalProtocol,
      canOpenExternal: () => !win.isDestroyed() && win.isVisible()
    })

    win.webContents.on('did-create-window', (childWin) => {
      applyWindowIcon(childWin)
      const ownerPopups = this.getOwnerPopups(win)
      ownerPopups.add(childWin)
      this.allPopups.add(childWin)
      attachCfHeaderTracker(childWin.webContents.session)
      attachExternalProtocolGuards(childWin.webContents, {
        launcher: this.externalProtocol,
        canOpenExternal: () => !childWin.isDestroyed() && childWin.isVisible()
      })
      childWin.once('closed', () => {
        ownerPopups.delete(childWin)
        this.allPopups.delete(childWin)
      })
    })

    const leaseId = crypto.randomUUID()
    const webContentsId = win.webContents.id
    const entry: PooledWindowEntry = {
      id: leaseId,
      partition,
      webContentsId,
      win,
      inUse: true,
      lastUsedAt: Date.now()
    }

    win.on('closed', () => {
      const idx = this.pool.findIndex((p) => p.id === leaseId)
      if (idx >= 0) this.removePoolEntryAt(idx)
      else this.poolByWebContentsId.delete(webContentsId)
      if (this.activeWin === win) {
        this.activeWin = null
      }
      this.stopIdleSweeperIfEmpty()
    })

    this.pool.push(entry)
    this.poolByWebContentsId.set(webContentsId, entry)
    this.activeWin = win
    return { id: leaseId, partition, win }
  }

  /**
   * Release a window lease after an execution finishes: closes its popups, hides the window
   * (unless keepVisible is set), re-enables Chromium background throttling, and navigates
   * to `about:blank` to immediately reclaim third-party SPA DOM/V8 memory & timers.
   */
  releaseWindow(lease: WindowLease, keepVisible: boolean = false): void {
    const entry = this.pool.find((p) => p.id === lease.id)
    this.closePopupsFor(lease.win)

    if (entry) {
      entry.inUse = false
      entry.lastUsedAt = Date.now()
    }

    if (!keepVisible && !lease.win.isDestroyed()) {
      if (lease.win.isVisible()) {
        lease.win.hide()
      }
      try {
        lease.win.webContents.setBackgroundThrottling(true)
      } catch {
        // ignore if unsupported
      }
      const currentUrl = lease.win.webContents.getURL()
      if (currentUrl && currentUrl !== 'about:blank') {
        void lease.win.loadURL('about:blank').catch(() => {})
      }
    }
  }

  /** Return the active child popup spawned by a specific owner BrowserWindow */
  getActivePopupFor(owner: BrowserWindow): BrowserWindow | undefined {
    const popups = this.popupsByOwner.get(owner)
    if (!popups) return undefined
    for (const popup of popups) {
      if (!popup.isDestroyed()) return popup
    }
    return undefined
  }

  getActivePopup(): BrowserWindow | undefined {
    for (const popup of this.allPopups) {
      if (!popup.isDestroyed()) return popup
    }
    return undefined
  }

  getWindow(): BrowserWindow | null {
    for (const entry of this.pool) {
      if (!entry.win.isDestroyed() && entry.win.isVisible()) return entry.win
    }
    if (this.activeWin && !this.activeWin.isDestroyed()) return this.activeWin
    for (const entry of this.pool) {
      if (!entry.win.isDestroyed()) return entry.win
    }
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
    for (const popup of this.allPopups) {
      if (!popup.isDestroyed()) popup.hide()
    }
    for (const entry of this.pool) {
      if (!entry.win.isDestroyed() && entry.win.isVisible()) {
        entry.win.hide()
      }
    }
  }

  async navigate(
    win: BrowserWindow,
    url: string,
    timeoutMs: number = 30_000,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted) throw new Error('CANCELLED')
    if (win.isDestroyed()) throw new Error('执行窗口已关闭')
    clearHeaderSignal(win.webContents.id)
    let timer: NodeJS.Timeout | undefined
    const stopNavigation = (): void => {
      if (!win.isDestroyed() && typeof win.webContents?.stop === 'function') {
        try {
          win.webContents.stop()
        } catch {
          // ignore stop errors on closing/destroyed webContents
        }
      }
    }
    try {
      await raceWithAbort(
        Promise.race([
          win.loadURL(url),
          new Promise<void>((_, reject) => {
            timer = setTimeout(() => {
              stopNavigation()
              reject(new Error(`页面加载超时: ${url}`))
            }, timeoutMs)
          })
        ]),
        signal,
        stopNavigation
      )
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('CANCELLED', { cause: err })
      }
      const msg = err instanceof Error ? err.message : String(err)
      // ERR_ABORTED happens on normal OAuth / CF redirects; HTTP 403/503 CF interstitials also finish DOM load
      if (msg.includes('ERR_ABORTED') || msg.includes('ERR_HTTP_RESPONSE_CODE_FAILURE')) {
        return
      }
      throw err
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  closePopupsFor(owner: BrowserWindow): void {
    const popups = this.popupsByOwner.get(owner)
    if (!popups) return
    for (const popup of popups) {
      this.allPopups.delete(popup)
      if (!popup.isDestroyed()) {
        popup.destroy()
      }
    }
    popups.clear()
  }

  closePopups(): void {
    for (const popup of this.allPopups) {
      if (!popup.isDestroyed()) {
        popup.destroy()
      }
    }
    this.allPopups.clear()
  }

  closeAll(): void {
    if (this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer)
      this.idleSweepTimer = null
    }
    this.closePopups()
    for (const entry of this.pool) {
      if (!entry.win.isDestroyed()) {
        entry.win.destroy()
      }
    }
    this.pool.length = 0
    this.poolByWebContentsId.clear()
    this.activeWin = null
  }
}
