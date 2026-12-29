import {
  validateWorkflows,
  type WorkflowSet,
  type WorkflowRun,
  type WorkflowStep
} from '../../shared/workflows'
import { workflowTarget } from '../engine/workflow-targets'
import { runWorkflow } from '../engine/workflow-runner'
import { navigateWorkflowPage, workflowPage } from '../engine/workflow-page'
import { workflowOriginError } from '../../shared/workflow-origin'
import { requiresReconciliation } from '../engine/retry-policy'
import { balanceQuery } from '../../shared/resources'
import { getPartitionForSite } from '../../shared/session-utils'
import { getConfiguredBrowserSession } from '../session/browser-session'
import { readBalanceDirectHttp } from '../engine/balance-verifier'
import { app, dialog, ipcMain } from 'electron'
import { formatLocalDate, getNextScheduledTime } from '../../shared/date'
import { IPC_CHANNELS } from '../../shared/ipc'
import { formatLedgerKey } from '../../shared/site-utils'
import type {
  AppSettings,
  AppSnapshot,
  EmbeddedBrowserActionType,
  EmbeddedBrowserBounds,
  EmbeddedBrowserSessionActionType,
  IdentityProvider,
  LiveProgressEvent,
  PromptUpsertInput,
  ResourceEdit,
  SiteUpsertInput
} from '../../shared/types'
import { isTrustedSender, validateIpcArguments } from './validation'
import type { CheckinOrchestrator } from '../engine/checkin-orchestrator'
import type { EmbeddedBrowserManager } from '../engine/embedded-browser'
import { recordManualCompletion } from '../engine/manual-completion'
import type { RunnerWindowManager } from '../engine/runner-window'
import { clearBrowserSessionData } from '../session/browser-session'
import type { IdentityManager } from '../session/identity-manager'
import type { AppRepository } from '../storage/repository'
import type { AppUpdater } from '../utils/app-updater'

export function registerIpcHandlers(deps: {
  repo: AppRepository
  identity: IdentityManager
  orchestrator: CheckinOrchestrator
  runner: RunnerWindowManager
  embeddedBrowser: EmbeddedBrowserManager
  updater: AppUpdater
  emit: (event: LiveProgressEvent) => void
  onTrayRefresh: () => void
  getMainWindow: () => Electron.BrowserWindow | null
}): void {
  const { repo, identity, orchestrator, runner, embeddedBrowser, updater, emit, onTrayRefresh } =
    deps
  const reportRunError = (error: unknown): void => {
    emit({
      type: 'state',
      message: error instanceof Error ? error.message : '执行异常，请查看日志',
      activeRun: orchestrator.getActiveRun()
    })
  }
  const handle: typeof ipcMain.handle = (channel, listener): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      const main = deps.getMainWindow()
      if (
        !main ||
        main.isDestroyed() ||
        !isTrustedSender(
          event.sender.id,
          main.webContents.id,
          event.senderFrame === main.webContents.mainFrame
        )
      )
        throw new Error('拒绝非主界面 IPC 请求')
      validateIpcArguments(channel, args)
      return await listener(event, ...args)
    })
  }

  const buildSnapshot = (): AppSnapshot => {
    const today = formatLocalDate()
    const settings = repo.getSettings()
    return {
      today,
      sites: repo.getSitesForRenderer(),
      prompts: repo.getPrompts(),
      settings,
      identities: identity.getStates(),
      dailyStatus: repo.getDailyStatus(today),
      activeRun: orchestrator.getActiveRun(),
      runs: repo.getRunsForSnapshot(),
      nextScheduledTime: settings.scheduleEnabled
        ? getNextScheduledTime(settings.scheduleTimes)
        : undefined,
      embeddedBrowser: embeddedBrowser.getState(),
      update: updater.getState(),
      recovery: repo.getRecoveryState(),
      storageWarnings: repo.getStorageWarnings()
    }
  }

  handle(IPC_CHANNELS.GET_SNAPSHOT, () => buildSnapshot())

  handle(
    IPC_CHANNELS.EDIT_RESOURCE,
    (_e, siteId: string, accountId: string | undefined, edit: ResourceEdit) =>
      repo.editResource(siteId, accountId, edit)
  )
  let refreshingResource = false
  handle(IPC_CHANNELS.REFRESH_RESOURCE, async (_e, siteId: string, accountId?: string) => {
    if (orchestrator.isRunning() || refreshingResource) throw new Error('请等待当前任务完成')
    const site = repo.getSitesReadonly().find((s) => s.id === siteId)
    const account = site?.accounts?.find((a) => a.id === accountId)
    if (!site?.enabled || (site.accounts?.length ? !account?.enabled : accountId !== undefined))
      throw new Error('站点或账号不可用')
    const key = formatLedgerKey(siteId, accountId)
    const rule = balanceQuery(site, repo.getLearnedFastPath(key))
    if (!rule) throw new Error('请先配置同源只读余额 GET 接口')
    refreshingResource = true
    try {
      const amount = await readBalanceDirectHttp(
        getConfiguredBrowserSession(getPartitionForSite(site, account)),
        site.siteUrl,
        rule,
        repo.getCachedNewApiUserId(key),
        undefined,
        6000
      )
      if (amount === undefined) throw new Error('未读到余额，请检查接口与登录状态')
      if (orchestrator.isRunning() || repo.getSitesReadonly().find((s) => s.id === siteId) !== site)
        throw new Error('站点状态已变化，请重新刷新')
      const { label, unit, expiresOn, low } = (account ?? site).resource ?? {}
      return repo.editResource(
        siteId,
        accountId,
        { label, unit: rule.unitLabel || unit, expiresOn, low, amount },
        'query'
      )
    } finally {
      refreshingResource = false
    }
  })

  handle(
    IPC_CHANNELS.SAVE_PICKED_BALANCE,
    async (_e, tabId: string, revision: number, selector: string) => {
      const { siteId } = embeddedBrowser.getState()
      const site = repo.getSitesReadonly().find((s) => s.id === siteId)
      if (!site) throw new Error('请重新打开站点')
      const { accountId, amount } = await embeddedBrowser.readPickedBalance(
        site,
        tabId,
        revision,
        selector
      )
      const saved = repo.savePickedBalance(site, accountId, selector, amount)
      onTrayRefresh()
      return { site: saved, amount }
    }
  )

  handle(IPC_CHANNELS.UPSERT_SITE, async (_e, input: SiteUpsertInput) => {
    const saved = await repo.upsertSiteAsync(input)
    onTrayRefresh()
    return saved
  })

  handle(IPC_CHANNELS.DELETE_SITE, (_e, siteId: string) => {
    repo.deleteSite(siteId)
    orchestrator.removeSkippedSite(siteId)
    onTrayRefresh()
  })

  handle(IPC_CHANNELS.UPSERT_PROMPT, (_e, input: PromptUpsertInput) => {
    return repo.upsertPrompt(input)
  })

  handle(IPC_CHANNELS.DELETE_PROMPT, (_e, promptId: string) => {
    repo.deletePrompt(promptId)
  })

  handle(IPC_CHANNELS.TOGGLE_SITE, (_e, siteId: string, enabled: boolean) => {
    const updated = repo.toggleSite(siteId, enabled)
    if (!enabled) orchestrator.removeSkippedSite(siteId)
    onTrayRefresh()
    return updated
  })

  handle(IPC_CHANNELS.TOGGLE_SITE_AUTO_CHECKIN, (_e, siteId: string, autoCheckin: boolean) => {
    const updated = repo.toggleSiteAutoCheckin(siteId, autoCheckin)
    if (!autoCheckin) orchestrator.removeSkippedSite(siteId)
    onTrayRefresh()
    return updated
  })

  handle(IPC_CHANNELS.TOGGLE_SITES_AUTO_CHECKIN, (_e, siteIds: string[], autoCheckin: boolean) => {
    const updated = repo.toggleSitesAutoCheckin(siteIds, autoCheckin)
    if (!autoCheckin) {
      for (const siteId of siteIds) {
        orchestrator.removeSkippedSite(siteId)
      }
    }
    onTrayRefresh()
    return updated
  })

  handle(IPC_CHANNELS.UPDATE_SETTINGS, (_e, patch: Partial<AppSettings>) => {
    const updated = repo.updateSettings(patch)
    if (typeof patch.openAtLogin === 'boolean' && app.isPackaged) {
      app.setLoginItemSettings({
        openAtLogin: updated.openAtLogin,
        args: ['--hidden']
      })
    }
    return updated
  })

  handle(IPC_CHANNELS.CHECK_IDENTITY, async (_e, provider: IdentityProvider) => {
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

  handle(IPC_CHANNELS.CHECK_ALL_IDENTITIES, async () => {
    const settings = repo.getSettings()
    const states = await identity.checkAll(true, {
      cfAutoWaitSeconds: settings.cfAutoWaitSeconds,
      cfManualTimeoutSeconds: settings.cfManualTimeoutSeconds,
      autoHideAfterCf: settings.autoHideAfterCf,
      alwaysShowWindow: settings.showRunnerWindowAlways
    })
    onTrayRefresh()
    return states
  })

  handle(IPC_CHANNELS.OPEN_IDENTITY_LOGIN, async (_e, provider: IdentityProvider) => {
    const state = await identity.openLoginWindow(provider)
    onTrayRefresh()
    return state
  })

  handle(IPC_CHANNELS.RUN_ALL, async () => {
    void orchestrator.runAll('manual_all').catch(reportRunError)
  })

  handle(IPC_CHANNELS.RUN_SINGLE, async (_e, siteId: string) => {
    void orchestrator.runSingle(siteId).catch(reportRunError)
  })

  handle(IPC_CHANNELS.RUN_SELECTED, async (_e, siteIds: string[], failedOnly?: boolean) => {
    void orchestrator.runSelected(siteIds, failedOnly).catch(reportRunError)
  })
  handle(IPC_CHANNELS.RUN_ACCOUNT, async (_e, siteId: string, accountId: string) => {
    void orchestrator.runAccount(siteId, accountId).catch(reportRunError)
  })
  handle(IPC_CHANNELS.TOGGLE_SELECTED, (_e, siteIds: string[], enabled: boolean) => {
    repo.toggleSelected(siteIds, enabled)
    if (!enabled) {
      for (const siteId of siteIds) {
        orchestrator.removeSkippedSite(siteId)
      }
    }
    onTrayRefresh()
  })
  handle(IPC_CHANNELS.EXPORT_BACKUP, () => repo.exportBackupJson())
  handle(IPC_CHANNELS.PREVIEW_BACKUP, (_e, jsonText: string) => repo.previewBackup(jsonText))
  handle(IPC_CHANNELS.IMPORT_BACKUP, (_e, jsonText: string, policy: 'update' | 'skip') => {
    if (orchestrator.isRunning()) throw new Error('执行期间请等待任务结束后迁移配置')
    const result = repo.importBackup(jsonText, policy)
    onTrayRefresh()
    return result
  })
  handle(IPC_CHANNELS.RESTORE_CHECKPOINT, () => {
    if (orchestrator.isRunning()) throw new Error('执行期间不能恢复配置')
    repo.restoreBackupCheckpoint()
    onTrayRefresh()
  })

  handle(IPC_CHANNELS.DRY_RUN_SITE, async (_e, input: SiteUpsertInput) => {
    return await orchestrator.dryRunSite(input)
  })

  handle(IPC_CHANNELS.RESUME_SKIPPED, async (_e, provider?: IdentityProvider) => {
    void orchestrator.resumeSkipped(provider).catch(reportRunError)
  })

  handle(IPC_CHANNELS.CLEAR_SKIPPED_SITES, async (_e, provider?: IdentityProvider) => {
    orchestrator.clearSkipped(provider)
  })

  handle(IPC_CHANNELS.OPEN_MANUAL_QUEUE_ITEM, async (_e, siteId: string, accountId?: string) => {
    const site = repo.getSiteByIdRaw(siteId)
    if (!site) return
    const item = orchestrator
      .getActiveRun()
      .manualQueue.find((q) => q.siteId === siteId && q.accountId === accountId)
    if (!item) return

    embeddedBrowser.openSite(site, {
      url: item.url,
      partition: item.partition,
      accountId,
      accountLabel: item.accountLabel,
      isManualCheckin: true,
      onManualKeywordDetected: (detectedStatus, message) => {
        recordManualCompletion({
          repo,
          orchestrator,
          emit,
          onTrayRefresh,
          siteId: site.id,
          accountId,
          accountLabel: item.accountLabel,
          status: detectedStatus,
          message
        })
      },
      onManualClosed: () => {
        onTrayRefresh()
      }
    })
  })

  handle(IPC_CHANNELS.CLEAR_MANUAL_QUEUE, async () => {
    orchestrator.clearManualQueue()
    onTrayRefresh()
  })

  handle(IPC_CHANNELS.CANCEL_RUN, async () => {
    orchestrator.cancel()
  })

  handle(IPC_CHANNELS.FOCUS_RUNNER_WINDOW, async () => {
    runner.focus()
  })

  handle(IPC_CHANNELS.OPEN_MANUAL_SITE, async (_e, siteId: string) => {
    const site = repo.getSiteByIdRaw(siteId)
    if (!site) return
    const today = formatLocalDate()
    const selected =
      site.accounts?.find(
        (a) =>
          a.enabled &&
          !['success', 'already_signed'].includes(
            repo.getDailyStatus(today)[formatLedgerKey(site.id, a.id)]?.status
          )
      ) ?? site.accounts?.find((a) => a.enabled)
    if (site.accounts?.length && !selected) return
    const ledgerKey = formatLedgerKey(site.id, selected?.id)
    const current = repo.getDailyStatus(today)[ledgerKey]
    if (
      !current?.submitted &&
      !['success', 'already_signed', 'interrupted', 'unverified'].includes(current?.status ?? '')
    ) {
      const dailyStatus = repo.setSiteDailyStatus(
        {
          siteId: site.id,
          date: today,
          accountId: selected?.id,
          accountLabel: selected?.label,
          status: 'manual_opened',
          message: '已打开手动签到窗口，完成后可自动识别或点击标记已签',
          updatedAt: new Date().toISOString()
        },
        ledgerKey
      )
      emit({
        type: 'site_status',
        siteId: site.id,
        status: 'manual_opened',
        message: '已打开手动签到窗口',
        dailyStatus
      })
    }

    embeddedBrowser.openSite(site, {
      accountId: selected?.id,
      isManualCheckin: true,
      onManualKeywordDetected: (detectedStatus, message) => {
        recordManualCompletion({
          repo,
          orchestrator,
          emit,
          onTrayRefresh,
          siteId: site.id,
          accountId: selected?.id,
          status: detectedStatus,
          message
        })
      },
      onManualClosed: () => {
        const latest = repo.getDailyStatus(formatLocalDate())[ledgerKey]
        if (latest?.status === 'manual_opened') {
          const dailyStatus = repo.setSiteDailyStatus({
            siteId: site.id,
            date: formatLocalDate(),
            accountId: selected?.id,
            accountLabel: selected?.label,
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

  handle(IPC_CHANNELS.OPEN_SITE_BROWSER, async (_e, siteId: string, accountId?: string) => {
    const site = repo.getSiteByIdRaw(siteId)
    if (!site) return embeddedBrowser.getState()
    return embeddedBrowser.openSite(site, accountId ? { accountId } : undefined)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_BOUNDS, async (_e, bounds: EmbeddedBrowserBounds) => {
    embeddedBrowser.setBounds(bounds)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_VISIBLE, async (_e, visible: boolean) => {
    embeddedBrowser.setVisible(visible)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_NAVIGATE, async (_e, url: string) => {
    embeddedBrowser.navigate(url)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_ACTION, async (_e, action: EmbeddedBrowserActionType) => {
    return embeddedBrowser.performAction(action)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_PICKER, async (_e, enabled: boolean) => {
    return await embeddedBrowser.setPickerActive(Boolean(enabled))
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_HIGHLIGHT, async (_e, selector: string) => {
    return await embeddedBrowser.highlightSelector(selector)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING, async (_e, enabled: boolean) => {
    return await embeddedBrowser.setRecordingActive(Boolean(enabled))
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING_EDIT, async (_e, action: 'undo' | 'clear') => {
    return embeddedBrowser.editRecording(action)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_SWITCH_TAB, async (_e, tabId: string) => {
    return embeddedBrowser.switchTab(tabId)
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_CLOSE_TAB, async (_e, tabId: string) => {
    return await embeddedBrowser.closeTab(tabId)
  })

  handle(
    IPC_CHANNELS.EMBEDDED_BROWSER_FIND,
    async (_e, query: string, options?: { forward?: boolean; findNext?: boolean }) => {
      embeddedBrowser.findInPage(query, options)
    }
  )

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_INFO, async () => {
    const st = embeddedBrowser.getState()
    const site = st.siteId ? repo.getSiteByIdRaw(st.siteId) : undefined
    return await embeddedBrowser.getSessionInfo(site)
  })

  handle(
    IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_ACTION,
    async (_e, action: EmbeddedBrowserSessionActionType) => {
      const st = embeddedBrowser.getState()
      const site = st.siteId ? repo.getSiteByIdRaw(st.siteId) : undefined
      return await embeddedBrowser.performSessionAction(action, site)
    }
  )

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN, async (_e, cancel?: boolean) => {
    if (cancel) {
      embeddedBrowser.cancelAutoLogin()
      return { ok: false, status: 'cancelled' as const, message: '已取消自动登录' }
    }
    const st = embeddedBrowser.getState()
    const site = st.siteId ? repo.getSiteByIdRaw(st.siteId) : undefined
    if (!site) {
      return { ok: false, status: 'failed' as const, message: '当前标签页未关联有效站点配置' }
    }
    const account = st.accountId ? site.accounts?.find((a) => a.id === st.accountId) : undefined
    const effectiveAuthType = account?.authType ?? site.authType
    const password =
      effectiveAuthType === 'password'
        ? await repo.decryptSitePasswordAsync(site.id, account?.id)
        : undefined
    return await embeddedBrowser.autoLoginActiveTab({
      site,
      password,
      settings: repo.getSettings(),
      onProviderSessionInvalidated: (provider, reason) => {
        identity.markUnauthenticated(provider, reason)
        onTrayRefresh()
      }
    })
  })

  handle(IPC_CHANNELS.EMBEDDED_BROWSER_CLOSE, async () => {
    await embeddedBrowser.close()
  })

  const workflowContext = (tabId: string) => {
    const { siteId } = embeddedBrowser.getState()
    const site = siteId && repo.getSitesReadonly().find((s) => s.id === siteId)
    if (!site) throw Error('请先选择站点')
    return { site, ...embeddedBrowser.workflowTarget(site, tabId) }
  }
  handle(
    IPC_CHANNELS.START_WORKFLOW_CAPTURE,
    async (_e, tabId: string, kind: 'picker' | 'recording') => {
      const { site } = workflowContext(tabId)
      await embeddedBrowser.startWorkflowCapture(site, tabId, kind)
    }
  )
  handle(IPC_CHANNELS.CONFIRM_WORKFLOW_REDIRECT, async (_e, tabId: string, origin: string) => {
    const main = deps.getMainWindow()
    if (!main || orchestrator.isRunning()) throw Error('请等待当前执行结束')
    const { site } = workflowContext(tabId)
    const observed = embeddedBrowser.confirmedRedirectTarget(site, tabId, origin)
    const choice = await dialog.showMessageBox(main, {
      type: 'warning',
      title: '确认站点地址',
      message: '将此站点的所有账号迁移到新地址？',
      detail: `原地址  ${observed.from}\n新地址  ${observed.to}\n\n将更新同源的首页、登录、签到、流程和查询地址。原有账号登录和接口请求将可在新地址执行。请确认这是你信任的站点。更新不会自动签到。`,
      buttons: ['取消', '确认更新'],
      cancelId: 0,
      defaultId: 0,
      noLink: true
    })
    if (choice.response !== 1) return false
    const current = workflowContext(tabId).site
    if (
      orchestrator.isRunning() ||
      current !== site ||
      embeddedBrowser.confirmedRedirectTarget(current, tabId, origin) !== observed
    )
      throw Error('页面或配置已变化，请重新检查')
    const changedSite = repo.updateWorkflowOrigin(site.id, origin)
    embeddedBrowser.applyWorkflowOrigin(changedSite)
    emit({ type: 'state', changedSite })
    onTrayRefresh()
    return true
  })
  handle(IPC_CHANNELS.SAVE_WORKFLOWS, (_e, tabId: string, set: WorkflowSet) => {
    if (orchestrator.isRunning()) throw Error('请等待当前执行结束')
    const { site, account } = workflowContext(tabId)
    const changedSite = repo.saveWorkflows(site.id, account?.id, set)
    emit({ type: 'state', changedSite })
    onTrayRefresh()
  })
  let debugging = false
  handle(IPC_CHANNELS.PREVIEW_WORKFLOW_TARGET, async (_e, tabId: string, step: WorkflowStep) => {
    if (debugging || orchestrator.isRunning()) throw Error('请等待当前执行结束')
    const { site, wc, guard } = workflowContext(tabId)
    embeddedBrowser.assertWorkflowVisible(tabId)
    if (wc.isLoadingMainFrame()) throw Error('请等待页面加载完成')
    const { summary } = await workflowTarget(wc, site.siteUrl, step).inspect(true)
    guard()
    return summary
  })
  handle(
    IPC_CHANNELS.RUN_WORKFLOW,
    async (_e, tabId: string, draft: WorkflowSet | null, run: WorkflowRun) => {
      if (debugging) throw Error('请等待调试结束')
      const { site, account, wc, guard } = workflowContext(tabId)
      embeddedBrowser.assertWorkflowVisible(tabId)
      const set = draft ?? (account ?? site).workflows
      if (!set || (!draft && set.mode !== 'custom')) throw Error('请先保存并启用自定义流程')
      validateWorkflows(set, site.siteUrl, false)
      const accountId = account?.id
      const key = formatLedgerKey(site.id, accountId)
      const date = formatLocalDate()
      if (account?.enabled === false) throw Error('请先启用该账号')
      return await orchestrator.withWorkflowDebug(site, async (signal) => {
        const check = () => {
          embeddedBrowser.assertWorkflowVisible(tabId)
          guard()
          if (
            date !== formatLocalDate() ||
            repo.getSitesReadonly().find((s) => s.id === site.id)?.updatedAt !== site.updatedAt
          )
            throw Error('配置或日期已改变，请重新测试')
        }
        const password =
          (account ?? site).authType === 'password'
            ? await repo.decryptSitePasswordAsync(site.id, accountId)
            : undefined
        check()
        let reserved: string | undefined
        const result = await runWorkflow(set, run, {
          signal,
          openCheckinPage: async () => {
            check()
            const error = workflowOriginError(site.siteUrl, wc.getURL())
            if (error) throw Error(error)
            await navigateWorkflowPage(wc, site.siteUrl, signal)
            check()
          },
          unit: (account ?? site).resource?.unit ?? site.verify?.unitLabel,
          perform: workflowPage({
            wc,
            signal,
            siteUrl: site.siteUrl,
            guard: check,
            password,
            username: account ? account.username : site.loginRule.username
          }),
          onTrace: (message) =>
            emit({
              type: 'log',
              siteId: site.id,
              log: {
                timestamp: new Date().toISOString(),
                level: 'info',
                phase: 'checking_in',
                message
              }
            }),
          onSubmit: () => {
            check()
            const prior = repo.getDailyStatus(date)[key]
            if (prior && ['success', 'already_signed'].includes(prior.status))
              throw Error('今日已签，已阻止重复提交')
            if (requiresReconciliation(prior)) throw Error('已提交，请核实结果后标记')
            reserved = new Date().toISOString()
            const dailyStatusPatch = repo.setSiteDailyStatusPatch(
              {
                siteId: site.id,
                accountId,
                date,
                status: 'unverified',
                submitted: true,
                updatedAt: reserved,
                verification: 'passive_unverified',
                message: '流程测试已提交，请核实签到结果'
              },
              key
            )
            emit({ type: 'site_status', siteId: site.id, dailyStatusPatch })
          }
        })
        if (
          reserved &&
          repo.getDailyStatus(date)[key]?.updatedAt === reserved &&
          (result.status === 'success' ||
            result.status === 'already_signed' ||
            result.status === 'failed')
        ) {
          const dailyStatusPatch = repo.setSiteDailyStatusPatch(
            {
              siteId: site.id,
              accountId,
              date,
              status: result.status,
              submitted: true,
              updatedAt: new Date().toISOString(),
              message: '流程测试 · ' + result.message,
              balance: result.balance,
              businessRejected: result.status === 'failed',
              verification: result.status === 'failed' ? undefined : 'action_verified'
            },
            key
          )
          emit({ type: 'site_status', siteId: site.id, dailyStatusPatch })
        }
        if (!draft && result.status === 'completed') {
          check()
          if (run.flow === 'balance') {
            const amount = result.balance?.after
            if (amount === undefined) throw Error('查余额流程中没有读到余额')
            const { label, unit, expiresOn, low } = (account ?? site).resource ?? {}
            const changedSite = repo.editResource(
              site.id,
              accountId,
              { label, unit, expiresOn, low, amount },
              'query'
            )
            emit({ type: 'state', changedSite })
            result.message = '余额 ' + amount + (result.balance?.unit ?? '') + ' · 已更新资源中心'
          } else result.message = '登录流程已执行完成'
        }
        return result
      })
    }
  )
  let lastDebug: { scope: string; index: number; updatedAt: string } | undefined
  handle(
    IPC_CHANNELS.DEBUG_CLICK,
    async (
      _e,
      tabId: string,
      phase: 'steps' | 'preLoginSteps',
      index: number,
      execute: boolean
    ) => {
      if (debugging || orchestrator.isRunning()) throw new Error('请等待当前执行结束')
      const { siteId, accountId } = embeddedBrowser.getState()
      const site = siteId && repo.getSiteByIdRaw(siteId)
      if (!site || (site.accounts?.length && !accountId)) throw new Error('请指定当前账号')
      const key = formatLedgerKey(site.id, accountId)
      const date = formatLocalDate()
      const scope = JSON.stringify([date, key, tabId, site.updatedAt])
      debugging = true
      try {
        let reserved: string | undefined
        const result = await embeddedBrowser.debugClick(tabId, site, phase, index, execute, () => {
          const active = embeddedBrowser.getState()
          const saved = repo.getSiteByIdRaw(site.id)
          if (
            orchestrator.isRunning() ||
            active.activeTabId !== tabId ||
            active.accountId !== accountId ||
            saved?.updatedAt !== site.updatedAt ||
            date !== formatLocalDate() ||
            (accountId && !site.accounts?.some((a) => a.enabled && a.id === accountId))
          )
            throw new Error('当前账号或配置已改变，请重新检查')
          if (phase !== 'steps') return
          const previous = repo.getDailyStatus(date)[key]
          if (previous && ['success', 'already_signed'].includes(previous.status))
            throw new Error('今日已签，只能检查目标')
          const continuing =
            lastDebug?.scope === scope &&
            lastDebug.updatedAt === previous?.updatedAt &&
            previous.status === 'unverified' &&
            index > lastDebug.index
          if (requiresReconciliation(previous) && !continuing)
            throw new Error('已提交，请先核实结果，不能重复调试')
          lastDebug = undefined
          reserved = new Date().toISOString()
          const dailyStatus = repo.setSiteDailyStatus(
            {
              siteId: site.id,
              accountId,
              date,
              status: 'unverified',
              submitted: true,
              verification: 'passive_unverified',
              message: '单步调试已开始，完成后请核实并标记结果',
              updatedAt: reserved
            },
            key
          )
          emit({ type: 'site_status', siteId: site.id, dailyStatus })
        })
        if (result.clicked && reserved) lastDebug = { scope, index, updatedAt: reserved }
        return result
      } finally {
        debugging = false
      }
    }
  )

  handle(
    IPC_CHANNELS.MARK_MANUAL_SIGNED,
    async (_e, siteId: string, alreadySigned?: boolean, accountId?: string) => {
      const target = repo.getSiteByIdRaw(siteId)
      if (!target || (accountId && !target.accounts?.some((a) => a.id === accountId && a.enabled)))
        throw new Error('账号不存在或已停用')
      const status = alreadySigned ? 'already_signed' : 'success'
      const message = alreadySigned ? '手动确认为今日已签到' : '手动确认已完成今日签到'
      recordManualCompletion({
        repo,
        orchestrator,
        emit,
        onTrayRefresh,
        siteId,
        accountId,
        status,
        message
      })
    }
  )

  handle(IPC_CHANNELS.CLEAR_BROWSER_CACHE, async (_e, scope: 'all' | 'cookies') => {
    await clearBrowserSessionData(scope, repo.getAllConfiguredPartitions())
    repo.clearNewApiUserIdCache()
    repo.clearAllLearnedFastPaths()
    if (scope === 'cookies' || scope === 'all') {
      identity.markUnauthenticated('linuxdo', '已清除浏览器会话缓存')
      identity.markUnauthenticated('github', '已清除浏览器会话缓存')
    }
    onTrayRefresh()
  })

  handle(IPC_CHANNELS.CLEAR_LOGS, async () => {
    repo.clearLogs()
  })

  handle(IPC_CHANNELS.GET_RUN_DETAIL, (_e, runId: string) => {
    return repo.getRunById(runId) ?? null
  })

  handle(IPC_CHANNELS.READ_EVIDENCE_IMAGE, async (_e, fileName: string) => {
    return await repo.readEvidenceImageDataUrlAsync(fileName)
  })

  handle(IPC_CHANNELS.EXPORT_SITES, async () => {
    return repo.exportSitesJson()
  })

  handle(IPC_CHANNELS.IMPORT_SITES, async (_e, jsonText: string) => {
    const result = repo.importSitesWithSummary(jsonText)
    onTrayRefresh()
    return result
  })

  handle(IPC_CHANNELS.CHECK_FOR_UPDATES, async () => {
    return await updater.checkForUpdates({ silent: false })
  })

  handle(IPC_CHANNELS.DOWNLOAD_UPDATE, async () => {
    return await updater.downloadUpdate()
  })

  handle(IPC_CHANNELS.CANCEL_UPDATE_DOWNLOAD, async () => {
    return updater.cancelDownload()
  })

  handle(IPC_CHANNELS.INSTALL_UPDATE, async () => {
    return await updater.installDownloadedUpdate()
  })

  handle(IPC_CHANNELS.OPEN_RELEASE_PAGE, async () => {
    await updater.openReleasePage()
  })

  handle(IPC_CHANNELS.DISMISS_UPDATE_NOTICE, async () => {
    return updater.dismissNotice()
  })
}
