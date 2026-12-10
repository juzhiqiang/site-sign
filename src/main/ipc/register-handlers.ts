import { app, ipcMain } from 'electron'
import { formatLocalDate, getNextScheduledTime } from '../../shared/date'
import { IPC_CHANNELS } from '../../shared/ipc'
import type {
  AppSettings,
  AppSnapshot,
  EmbeddedBrowserBounds,
  IdentityProvider,
  LiveProgressEvent,
  SiteUpsertInput
} from '../../shared/types'
import type { CheckinOrchestrator } from '../engine/checkin-orchestrator'
import type { EmbeddedBrowserManager } from '../engine/embedded-browser'
import type { RunnerWindowManager } from '../engine/runner-window'
import { clearBrowserSessionData } from '../session/browser-session'
import type { IdentityManager } from '../session/identity-manager'
import type { AppRepository } from '../storage/repository'

export function registerIpcHandlers(deps: {
  repo: AppRepository
  identity: IdentityManager
  orchestrator: CheckinOrchestrator
  runner: RunnerWindowManager
  embeddedBrowser: EmbeddedBrowserManager
  emit: (event: LiveProgressEvent) => void
  onTrayRefresh: () => void
}): void {
  const { repo, identity, orchestrator, runner, embeddedBrowser, emit, onTrayRefresh } = deps

  const buildSnapshot = (): AppSnapshot => {
    const today = formatLocalDate()
    const settings = repo.getSettings()
    return {
      today,
      sites: repo.getSitesForRenderer(),
      settings,
      identities: identity.getStates(),
      dailyStatus: repo.getDailyStatus(today),
      activeRun: orchestrator.getActiveRun(),
      runs: repo.getRuns(),
      nextScheduledTime: settings.scheduleEnabled
        ? getNextScheduledTime(settings.scheduleTimes)
        : undefined,
      embeddedBrowser: embeddedBrowser.getState()
    }
  }

  ipcMain.handle(IPC_CHANNELS.GET_SNAPSHOT, () => buildSnapshot())

  ipcMain.handle(IPC_CHANNELS.UPSERT_SITE, (_e, input: SiteUpsertInput) => {
    const saved = repo.upsertSite(input)
    onTrayRefresh()
    return saved
  })

  ipcMain.handle(IPC_CHANNELS.DELETE_SITE, (_e, siteId: string) => {
    repo.deleteSite(siteId)
    onTrayRefresh()
  })

  ipcMain.handle(IPC_CHANNELS.TOGGLE_SITE, (_e, siteId: string, enabled: boolean) => {
    const updated = repo.toggleSite(siteId, enabled)
    onTrayRefresh()
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.UPDATE_SETTINGS, (_e, patch: Partial<AppSettings>) => {
    const updated = repo.updateSettings(patch)
    if (typeof patch.openAtLogin === 'boolean' && app.isPackaged) {
      app.setLoginItemSettings({
        openAtLogin: updated.openAtLogin,
        args: ['--hidden']
      })
    }
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.CHECK_IDENTITY, async (_e, provider: IdentityProvider) => {
    const settings = repo.getSettings()
    const state = await identity.checkProvider(provider, {
      force: true,
      cfAutoWaitSeconds: settings.cfAutoWaitSeconds,
      cfManualTimeoutSeconds: settings.cfManualTimeoutSeconds,
      autoHideAfterCf: settings.autoHideAfterCf,
      alwaysShowWindow: settings.showRunnerWindowAlways
    })
    onTrayRefresh()
    return state
  })

  ipcMain.handle(IPC_CHANNELS.CHECK_ALL_IDENTITIES, async () => {
    const states = await identity.checkAll(true)
    onTrayRefresh()
    return states
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_IDENTITY_LOGIN, async (_e, provider: IdentityProvider) => {
    const state = await identity.openLoginWindow(provider)
    onTrayRefresh()
    return state
  })

  ipcMain.handle(IPC_CHANNELS.RUN_ALL, async () => {
    void orchestrator.runAll('manual_all')
  })

  ipcMain.handle(IPC_CHANNELS.RUN_SINGLE, async (_e, siteId: string) => {
    void orchestrator.runSingle(siteId)
  })

  ipcMain.handle(IPC_CHANNELS.DRY_RUN_SITE, async (_e, input: SiteUpsertInput) => {
    return await orchestrator.dryRunSite(input)
  })

  ipcMain.handle(IPC_CHANNELS.RESUME_SKIPPED, async (_e, provider?: IdentityProvider) => {
    void orchestrator.resumeSkipped(provider)
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_MANUAL_QUEUE_ITEM, async (_e, siteId: string, accountId?: string) => {
    const site = repo.getSiteByIdRaw(siteId)
    if (!site) return
    const item = orchestrator
      .getActiveRun()
      .manualQueue.find((q) => q.siteId === siteId && q.accountId === accountId)
    if (!item) return

    const ledgerKey = accountId ? `${site.id}::${accountId}` : site.id
    embeddedBrowser.openSite(site, {
      url: item.url,
      partition: item.partition,
      isManualCheckin: true,
      onManualKeywordDetected: (detectedStatus, message) => {
        const dailyStatus = repo.setSiteDailyStatus(
          {
            siteId: site.id,
            accountId,
            accountLabel: item.accountLabel,
            date: formatLocalDate(),
            status: detectedStatus,
            message,
            updatedAt: new Date().toISOString()
          },
          ledgerKey
        )
        orchestrator.removeFromManualQueue(siteId, accountId)
        emit({
          type: 'site_status',
          siteId: site.id,
          status: detectedStatus,
          message,
          dailyStatus,
          activeRun: orchestrator.getActiveRun()
        })
        onTrayRefresh()
      },
      onManualClosed: () => {
        onTrayRefresh()
      }
    })
  })

  ipcMain.handle(IPC_CHANNELS.CLEAR_MANUAL_QUEUE, async () => {
    orchestrator.clearManualQueue()
    onTrayRefresh()
  })

  ipcMain.handle(IPC_CHANNELS.CANCEL_RUN, async () => {
    orchestrator.cancel()
  })

  ipcMain.handle(IPC_CHANNELS.FOCUS_RUNNER_WINDOW, async () => {
    runner.focus()
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_MANUAL_SITE, async (_e, siteId: string) => {
    const site = repo.getSiteByIdRaw(siteId)
    if (!site) return
    const today = formatLocalDate()
    const current = repo.getDailyStatus(today)[site.id]
    if (current?.status !== 'success' && current?.status !== 'already_signed') {
      const dailyStatus = repo.setSiteDailyStatus({
        siteId: site.id,
        date: today,
        status: 'manual_opened',
        message: '已打开手动签到窗口，完成后可自动识别或点击标记已签',
        updatedAt: new Date().toISOString()
      })
      emit({
        type: 'site_status',
        siteId: site.id,
        status: 'manual_opened',
        message: '已打开手动签到窗口',
        dailyStatus
      })
    }

    embeddedBrowser.openSite(site, {
      isManualCheckin: true,
      onManualKeywordDetected: (detectedStatus, message) => {
        const dailyStatus = repo.setSiteDailyStatus({
          siteId: site.id,
          date: formatLocalDate(),
          status: detectedStatus,
          message,
          updatedAt: new Date().toISOString()
        })
        emit({
          type: 'site_status',
          siteId: site.id,
          status: detectedStatus,
          message,
          dailyStatus
        })
        onTrayRefresh()
      },
      onManualClosed: () => {
        const latest = repo.getDailyStatus(formatLocalDate())[site.id]
        if (latest?.status === 'manual_opened') {
          const dailyStatus = repo.setSiteDailyStatus({
            siteId: site.id,
            date: formatLocalDate(),
            status: 'idle',
            message: '已关闭手动浏览页，尚未标记今日已签到',
            updatedAt: new Date().toISOString()
          })
          emit({
            type: 'site_status',
            siteId: site.id,
            status: 'idle',
            message: '已关闭手动浏览页',
            dailyStatus
          })
        }
      }
    })
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_SITE_BROWSER, async (_e, siteId: string) => {
    const site = repo.getSiteByIdRaw(siteId)
    if (!site) return embeddedBrowser.getState()
    return embeddedBrowser.openSite(site)
  })

  ipcMain.handle(IPC_CHANNELS.EMBEDDED_BROWSER_BOUNDS, async (_e, bounds: EmbeddedBrowserBounds) => {
    embeddedBrowser.setBounds(bounds)
  })

  ipcMain.handle(IPC_CHANNELS.EMBEDDED_BROWSER_VISIBLE, async (_e, visible: boolean) => {
    embeddedBrowser.setVisible(visible)
  })

  ipcMain.handle(IPC_CHANNELS.EMBEDDED_BROWSER_NAVIGATE, async (_e, url: string) => {
    embeddedBrowser.navigate(url)
  })

  ipcMain.handle(
    IPC_CHANNELS.EMBEDDED_BROWSER_ACTION,
    async (_e, action: 'back' | 'forward' | 'reload') => {
      embeddedBrowser.performAction(action)
    }
  )

  ipcMain.handle(IPC_CHANNELS.EMBEDDED_BROWSER_PICKER, async (_e, enabled: boolean) => {
    return await embeddedBrowser.setPickerActive(Boolean(enabled))
  })

  ipcMain.handle(IPC_CHANNELS.EMBEDDED_BROWSER_CLOSE, async () => {
    await embeddedBrowser.close()
  })

  ipcMain.handle(IPC_CHANNELS.MARK_MANUAL_SIGNED, async (_e, siteId: string, alreadySigned?: boolean) => {
    const status = alreadySigned ? 'already_signed' : 'success'
    const message = alreadySigned ? '手动确认为今日已签到' : '手动确认已完成今日签到'
    const dailyStatus = repo.setSiteDailyStatus({
      siteId,
      date: formatLocalDate(),
      status,
      message,
      updatedAt: new Date().toISOString()
    })
    orchestrator.removeFromManualQueue(siteId)
    emit({
      type: 'site_status',
      siteId,
      status,
      message,
      dailyStatus,
      activeRun: orchestrator.getActiveRun()
    })
    onTrayRefresh()
  })

  ipcMain.handle(IPC_CHANNELS.CLEAR_BROWSER_CACHE, async (_e, scope: 'all' | 'cookies') => {
    await clearBrowserSessionData(scope, repo.getAllConfiguredPartitions())
    repo.clearNewApiUserIdCache()
    if (scope === 'cookies' || scope === 'all') {
      identity.markUnauthenticated('linuxdo', '已清除浏览器会话缓存')
      identity.markUnauthenticated('github', '已清除浏览器会话缓存')
    }
    onTrayRefresh()
  })

  ipcMain.handle(IPC_CHANNELS.CLEAR_LOGS, async () => {
    repo.clearLogs()
  })

  ipcMain.handle(IPC_CHANNELS.READ_EVIDENCE_IMAGE, async (_e, fileName: string) => {
    return repo.readEvidenceImageDataUrl(fileName)
  })

  ipcMain.handle(IPC_CHANNELS.EXPORT_SITES, async () => {
    return repo.exportSitesJson()
  })

  ipcMain.handle(IPC_CHANNELS.IMPORT_SITES, async (_e, jsonText: string) => {
    const result = repo.importSitesWithSummary(jsonText)
    onTrayRefresh()
    return result
  })
}
