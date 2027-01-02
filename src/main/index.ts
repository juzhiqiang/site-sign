import path from 'path'
import { app, BrowserWindow, nativeTheme, powerMonitor } from 'electron'
import { formatLocalDate } from '../shared/date'
import { IPC_CHANNELS } from '../shared/ipc'
import type { LiveProgressEvent } from '../shared/types'
import { CheckinOrchestrator } from './engine/checkin-orchestrator'
import { EmbeddedBrowserManager } from './engine/embedded-browser'
import { recordManualCompletion } from './engine/manual-completion'
import { RunnerWindowManager } from './engine/runner-window'
import { SiteExecutor } from './engine/site-executor'
import { registerIpcHandlers } from './ipc/register-handlers'
import { CheckinScheduler } from './scheduler/scheduler'
import { configureGlobalBrowserIdentity } from './session/browser-session'
import { IdentityManager } from './session/identity-manager'
import { AppRepository } from './storage/repository'
import { setJsonStoreWarningHandler } from './storage/json-store'
import { TrayManager } from './tray/tray-manager'
import {
  applyWindowIcon,
  createAppWindowIcon,
  getEffectiveAppUserModelId,
  syncWindowsDevStartMenuShortcut
} from './utils/app-icon'
import { createAppShutdownCoordinator, type AppShutdownCoordinator } from './utils/app-shutdown'
import { ExternalProtocolLauncher } from './utils/external-protocol'
import { AppUpdater } from './utils/app-updater'

configureGlobalBrowserIdentity()
app.setAppUserModelId(getEffectiveAppUserModelId())

if (process.env.SITESIGN_USER_DATA_DIR) {
  app.setPath('userData', process.env.SITESIGN_USER_DATA_DIR)
}

const isTestMode = process.env.SITESIGN_E2E === '1'
const gotSingleInstanceLock = isTestMode ? true : app.requestSingleInstanceLock()

let mainWindow: BrowserWindow | null = null
let shutdown: AppShutdownCoordinator | null = null
let ensureMainWindow: ((showWhenReady: boolean) => BrowserWindow) | null = null
let trayDestroyTimer: NodeJS.Timeout | null = null
const TRAY_IDLE_DESTROY_MS = 30_000
const isQuitting = (): boolean => Boolean(shutdown?.isQuitting())

function cancelTrayDestroyTimer(): void {
  if (trayDestroyTimer) {
    clearTimeout(trayDestroyTimer)
    trayDestroyTimer = null
  }
}

function showMainWindow(): void {
  cancelTrayDestroyTimer()
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (ensureMainWindow) {
      ensureMainWindow(true)
    }
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(() => {
    app.setAppUserModelId(getEffectiveAppUserModelId())
    syncWindowsDevStartMenuShortcut()

    const dataDir = path.join(app.getPath('userData'), 'data')
    const repo = new AppRepository(dataDir)

    const broadcast = (event: LiveProgressEvent): void => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.PROGRESS_EVENT, event)
      }
    }
    setJsonStoreWarningHandler((message) => broadcast({ type: 'state', message }))

    const externalProtocol = new ExternalProtocolLauncher({
      getParentWindow: () => mainWindow,
      onNotice: (message) => broadcast({ type: 'state', message })
    })

    const runner = new RunnerWindowManager(externalProtocol)
    const executor = new SiteExecutor(runner)

    const embeddedBrowser = new EmbeddedBrowserManager({
      getMainWindow: () => mainWindow,
      onStateChange: (embeddedState) => {
        broadcast({ type: 'embedded_browser', embeddedBrowser: embeddedState })
      },
      externalProtocol
    })

    const updater = new AppUpdater({
      onChange: (updateState) => {
        broadcast({ type: 'update', update: updateState })
      },
      onRequestQuitForInstall: () => {
        setTimeout(() => {
          if (shutdown) shutdown.requestQuit()
          else app.quit()
        }, 400)
      }
    })

    let orchestrator!: CheckinOrchestrator
    let trayManager!: TrayManager

    let trayRefreshTimer: NodeJS.Timeout | null = null
    const refreshTray = (): void => {
      if (!trayManager) return
      if (trayRefreshTimer) return
      trayRefreshTimer = setTimeout(() => {
        trayRefreshTimer = null
        if (!trayManager) return
        trayManager.updateMenu({
          sites: repo.getSitesReadonly(),
          dailyStatus: repo.getDailyStatus(formatLocalDate()),
          identities: identity.getStates(),
          running: orchestrator.isRunning(),
          manualQueueCount: orchestrator.getActiveRun().manualQueue.length
        })
      }, 180)
    }

    const identity = new IdentityManager(
      runner,
      (states) => {
        broadcast({ type: 'identities', identities: states })
        orchestrator?.onIdentityUpdated(states)
        refreshTray()
      },
      (provider, reason) => {
        const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
        trayManager?.notifyCfManualRequired(repo.getSettings(), `${label} 身份检查`, reason)
      },
      externalProtocol
    )

    orchestrator = new CheckinOrchestrator({
      repo,
      identity,
      runner: executor,
      emit: (event) => {
        broadcast(event)
        if (event.type === 'run_finished') {
          runner.shrinkIdlePool(repo.getSettings().showRunnerWindowAlways ? 1 : 0)
        }
        if (event.type !== 'log') {
          refreshTray()
        }
      },
      notifier: {
        onAuthExpired: (providers, skippedCount) => {
          trayManager.notifyAuthExpired(repo.getSettings(), providers, skippedCount)
        },
        onCfManualRequired: (siteName, reason) => {
          trayManager.notifyCfManualRequired(repo.getSettings(), siteName, reason)
        },
        onManualQueueSummary: (items) => {
          trayManager.notifyManualQueueSummary(repo.getSettings(), items)
        },
        onRunComplete: (run) => {
          trayManager.notifyRunComplete(repo.getSettings(), run)
        }
      },
      onAutoOpenManualItem: (item) => {
        const targetSite = repo.getSiteByIdRaw(item.siteId)
        if (!targetSite) return
        showMainWindow()
        embeddedBrowser.openSite(targetSite, {
          url: item.url,
          partition: item.partition,
          accountId: item.accountId,
          accountLabel: item.accountLabel,
          isManualCheckin: true,
          onManualKeywordDetected: (detectedStatus, message) => {
            recordManualCompletion({
              repo,
              orchestrator,
              emit: broadcast,
              onTrayRefresh: refreshTray,
              siteId: targetSite.id,
              accountId: item.accountId,
              accountLabel: item.accountLabel,
              status: detectedStatus,
              message
            })
          },
          onManualClosed: () => {
            refreshTray()
          }
        })
      }
    })

    trayManager = new TrayManager({
      onShowMainWindow: () => showMainWindow(),
      onRunAll: () => {
        void orchestrator
          .runAll('manual_all')
          .catch((error) =>
            console.error('托盘一键签到失败', error instanceof Error ? error.message : '未知错误')
          )
      },
      onOpenIdentityLogin: (provider) => {
        void identity.openLoginWindow(provider)
      },
      onFocusRunner: () => runner.focus(),
      onQuit: () => {
        if (shutdown) shutdown.requestQuit()
        else app.quit()
      }
    })

    trayManager.init()
    refreshTray()

    const scheduler = new CheckinScheduler({
      onIdle: () => orchestrator.runDueRecovery(),
      getContext: () => {
        const settings = repo.getSettings()
        const isRunning = orchestrator.isRunning()
        return {
          settings,
          sites: repo.getSitesReadonly(),
          dailyStatus:
            settings.scheduleEnabled && !isRunning ? repo.getDailyStatus(formatLocalDate()) : {},
          isRunning
        }
      },
      hasTriggeredKey: (key) => repo.hasTriggeredScheduleKey(key),
      markTriggeredKey: (key) => repo.markScheduleKeyTriggered(key),
      onTrigger: async (trigger) => {
        await orchestrator.runAll(trigger)
      }
    })

    scheduler.start()
    updater.scheduleStartupCleanup()
    updater.startAutoCheck(() => repo.getSettings().autoCheckUpdateOnStartup)
    identity.startKeepAlive(() => repo.getSettings().identityKeepAliveMinutes, {
      canUseBackgroundWindow: () => !orchestrator.isRunning(),
      getCfAutoWaitSeconds: () => repo.getSettings().cfAutoWaitSeconds
    })
    powerMonitor.on('resume', () => {
      scheduler.onSystemResume()
      void identity.probeSilentKeepAlive()
    })

    registerIpcHandlers({
      repo,
      identity,
      orchestrator,
      runner,
      embeddedBrowser,
      updater,
      emit: broadcast,
      onTrayRefresh: refreshTray,
      getMainWindow: () => mainWindow
    })

    const scheduleTrayWindowReclaim = (): void => {
      if (isTestMode) return
      cancelTrayDestroyTimer()
      trayDestroyTimer = setTimeout(() => {
        trayDestroyTimer = null
        if (
          isQuitting() ||
          !mainWindow ||
          mainWindow.isDestroyed() ||
          mainWindow.isVisible() ||
          embeddedBrowser.getState().open ||
          orchestrator.isRunning()
        ) {
          return
        }
        const stale = mainWindow
        mainWindow = null
        stale.destroy()
      }, TRAY_IDLE_DESTROY_MS)
    }

    const createMainWindow = (showWhenReady: boolean): BrowserWindow => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (showWhenReady) showMainWindow()
        return mainWindow
      }
      const win = new BrowserWindow({
        width: 1200,
        height: 780,
        minWidth: 960,
        minHeight: 640,
        show: false,
        title: 'SiteSign 自动签到控制台',
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#191a1e' : '#f7f8fa',
        icon: createAppWindowIcon(),
        autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, '../preload/index.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true
        }
      })
      mainWindow = win
      applyWindowIcon(win)
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (event) => event.preventDefault())

      win.once('ready-to-show', () => {
        if (process.env.SITESIGN_PACKAGE_SMOKE === '1') {
          void (async () => {
            const deadline = Date.now() + 5000
            while (Date.now() < deadline) {
              const ready = await win.webContents.executeJavaScript(`(async () => {
                if (document.querySelector('.brand-title')?.textContent !== 'SiteSign' || !window.siteSignApi) return false;
                const snapshot = await window.siteSignApi.getSnapshot();
                return Array.isArray(snapshot.sites) && !!snapshot.settings;
              })()`)
              if (ready) {
                console.log('SITESIGN_PACKAGE_SMOKE_READY')
                setTimeout(() => app.quit(), 300)
                return
              }
              await new Promise<void>((resolve) => setTimeout(resolve, 50))
            }
            throw new Error('冒烟界面或 IPC 未就绪')
          })().catch((error) => {
            console.error(error instanceof Error ? error.message : '冒烟失败')
            app.exit(1)
          })
        }
        if (!win.isDestroyed()) {
          applyWindowIcon(win)
        }
        if (showWhenReady) {
          showMainWindow()
        }
      })

      win.on('show', () => {
        cancelTrayDestroyTimer()
      })

      win.on('close', (event) => {
        if (!isQuitting() && !isTestMode && repo.getSettings().minimizeToTrayOnClose) {
          event.preventDefault()
          win.hide()
          trayManager.notifyMinimizedToTray()
          scheduleTrayWindowReclaim()
        }
      })

      win.on('closed', () => {
        if (mainWindow === win) {
          mainWindow = null
        }
      })

      const rendererUrl = process.env['ELECTRON_RENDERER_URL']
      if (rendererUrl) {
        void win.loadURL(rendererUrl)
      } else {
        void win.loadFile(path.join(__dirname, '../renderer/index.html'))
      }
      return win
    }

    ensureMainWindow = createMainWindow

    const startHidden = process.argv.includes('--hidden')
    if (!startHidden || isTestMode || process.env.SITESIGN_PACKAGE_SMOKE === '1') {
      createMainWindow(!startHidden)
    }

    shutdown = createAppShutdownCoordinator({
      stopBackgroundServices: () => {
        cancelTrayDestroyTimer()
        if (trayRefreshTimer) {
          clearTimeout(trayRefreshTimer)
          trayRefreshTimer = null
        }
        scheduler.stop()
        updater.stop()
        identity.stopKeepAlive()
        identity.abortAllChecks()
      },
      cancelOrchestrator: () => orchestrator.cancel(),
      waitForOrchestratorIdle: (timeoutMs) => orchestrator.waitForIdle(timeoutMs),
      flushAsync: () => repo.flushAsync(),
      flushSync: () => repo.flushSync(),
      destroyChildResources: () => {
        identity.closeAllLoginWindows()
        embeddedBrowser.destroy()
        runner.closeAll()
      },
      destroyMainWindow: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy()
        }
      },
      destroyTray: () => trayManager.destroy(),
      quitApp: () => app.quit(),
      forceExitApp: (code) => app.exit(code)
    })

    app.on('before-quit', (event) => {
      shutdown?.handleBeforeQuit(event)
    })
    if (process.env.SITESIGN_DISABLE_STARTUP_CATCHUP !== '1') {
      setTimeout(() => {
        void orchestrator.resumeInterrupted().catch((error) =>
          broadcast({
            type: 'state',
            message: error instanceof Error ? error.message : '中断恢复失败'
          })
        )
      }, 500)
    }
  })

  app.on('window-all-closed', () => {
    if (isQuitting() || isTestMode) {
      app.quit()
    }
  })
}
