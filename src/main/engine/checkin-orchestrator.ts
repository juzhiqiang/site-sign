import crypto from 'crypto'
import { formatLocalDate } from '../../shared/date'
import type {
  ActiveRunState,
  AppSettings,
  IdentityProvider,
  IdentityState,
  LiveProgressEvent,
  ManualQueueItem,
  RunRecord,
  SiteAccount,
  SiteConfig,
  SiteRunResult,
  SiteRunStatus,
  StepLogEntry
} from '../../shared/types'
import { getPartitionForSite } from '../../shared/session-utils'
import { countConsecutiveSiteFaultDays } from '../../shared/site-utils'
import type { AppRepository } from '../storage/repository'
import type { SiteExecutionContext } from './site-executor'

export interface IdentityCheckerPort {
  checkProvider(
    provider: IdentityProvider,
    options?: {
      force?: boolean
      cacheMs?: number
      cfAutoWaitSeconds?: number
      cfManualTimeoutSeconds?: number
      autoHideAfterCf?: boolean
      alwaysShowWindow?: boolean
      signal?: AbortSignal
    }
  ): Promise<IdentityState>
  getStates(): Record<IdentityProvider, IdentityState>
  markUnauthenticated(provider: IdentityProvider, reason: string): IdentityState
}

export interface SiteRunnerPort {
  executeAutoSite(ctx: SiteExecutionContext): Promise<SiteRunResult>
}

export interface OrchestratorNotifier {
  onAuthExpired(providers: IdentityProvider[], skippedCount: number): void
  onCfManualRequired(siteName: string, reason: string): void
  onManualQueueSummary?: (items: ManualQueueItem[]) => void
  onRunComplete(run: RunRecord): void
}

interface ExecutionTask {
  site: SiteConfig
  account?: SiteAccount
  effectiveAuthType: SiteConfig['authType']
  ledgerKey: string
  displayName: string
  otherAccountPartitions: string[]
}

export class CheckinOrchestrator {
  private readonly repo: AppRepository
  private readonly identity: IdentityCheckerPort
  private readonly runner: SiteRunnerPort
  private readonly emit: (event: LiveProgressEvent) => void
  private readonly notifier?: OrchestratorNotifier
  private readonly onAutoOpenManualItem?: (item: ManualQueueItem) => void

  private abortController: AbortController | null = null
  private activeRun: ActiveRunState = {
    running: false,
    skippedByProvider: { linuxdo: [], github: [] },
    readyToResumeProviders: [],
    manualQueue: []
  }

  constructor(params: {
    repo: AppRepository
    identity: IdentityCheckerPort
    runner: SiteRunnerPort
    emit: (event: LiveProgressEvent) => void
    notifier?: OrchestratorNotifier
    onAutoOpenManualItem?: (item: ManualQueueItem) => void
  }) {
    this.repo = params.repo
    this.identity = params.identity
    this.runner = params.runner
    this.emit = params.emit
    this.notifier = params.notifier
    this.onAutoOpenManualItem = params.onAutoOpenManualItem
  }

  getActiveRun(): ActiveRunState {
    return {
      ...this.activeRun,
      skippedByProvider: {
        linuxdo: [...this.activeRun.skippedByProvider.linuxdo],
        github: [...this.activeRun.skippedByProvider.github]
      },
      readyToResumeProviders: [...this.activeRun.readyToResumeProviders],
      manualQueue: this.activeRun.manualQueue.map((item) => ({ ...item }))
    }
  }

  isRunning(): boolean {
    return this.activeRun.running
  }

  removeFromManualQueue(siteId: string, accountId?: string): void {
    const before = this.activeRun.manualQueue.length
    this.activeRun.manualQueue = this.activeRun.manualQueue.filter(
      (item) => !(item.siteId === siteId && item.accountId === accountId)
    )
    if (this.activeRun.manualQueue.length !== before) {
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
    }
  }

  clearManualQueue(): void {
    if (this.activeRun.manualQueue.length === 0) return
    this.activeRun.manualQueue = []
    this.emit({ type: 'state', activeRun: this.getActiveRun() })
  }

  onIdentityUpdated(states: Record<IdentityProvider, IdentityState>): void {
    let changed = false
    for (const provider of ['linuxdo', 'github'] as IdentityProvider[]) {
      const skipped = this.activeRun.skippedByProvider[provider]
      if (states[provider].status === 'authenticated' && skipped.length > 0) {
        if (!this.activeRun.readyToResumeProviders.includes(provider)) {
          this.activeRun.readyToResumeProviders.push(provider)
          changed = true
        }
      } else if (states[provider].status !== 'authenticated') {
        const beforeLen = this.activeRun.readyToResumeProviders.length
        this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
          (p) => p !== provider
        )
        if (this.activeRun.readyToResumeProviders.length !== beforeLen) changed = true
      }
    }
    if (changed) {
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
    }
  }

  cancel(): void {
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort()
    }
  }

  async runAll(trigger: RunRecord['trigger'] = 'manual_all'): Promise<RunRecord | null> {
    const sites = this.repo.getSitesRaw().filter((s) => {
      if (!s.enabled) return false
      if (s.accounts && s.accounts.length > 0) {
        return s.accounts.some((a) => a.enabled && a.authType !== 'manual')
      }
      return s.authType !== 'manual'
    })
    return await this.runSites(sites, trigger, { resetSkipped: true, resetManualQueue: true })
  }

  async runSingle(siteId: string): Promise<RunRecord | null> {
    const site = this.repo.getSiteByIdRaw(siteId)
    if (!site) return null
    const hasAutoAccount =
      site.accounts && site.accounts.length > 0
        ? site.accounts.some((a) => a.enabled && a.authType !== 'manual')
        : site.authType !== 'manual'
    if (!hasAutoAccount) return null
    return await this.runSites([site], 'manual_single', {
      resetSkipped: false,
      resetManualQueue: false
    })
  }

  async resumeSkipped(provider?: IdentityProvider): Promise<RunRecord | null> {
    const providers: IdentityProvider[] = provider
      ? [provider]
      : (['linuxdo', 'github'] as IdentityProvider[]).filter(
          (p) => this.activeRun.skippedByProvider[p].length > 0
        )

    const targetIds = new Set<string>()
    for (const p of providers) {
      for (const id of this.activeRun.skippedByProvider[p]) {
        targetIds.add(id)
      }
    }

    const sites = this.repo.getSitesRaw().filter((s) => targetIds.has(s.id))
    if (sites.length === 0) return null
    return await this.runSites(sites, 'resume_skipped', {
      resetSkipped: false,
      resetManualQueue: false
    })
  }

  private expandTasks(sites: SiteConfig[]): ExecutionTask[] {
    const tasks: ExecutionTask[] = []
    for (const site of sites) {
      if (site.accounts && site.accounts.length > 0) {
        const activeAccounts = site.accounts.filter((a) => a.enabled && a.authType !== 'manual')
        const allPartitions = activeAccounts.map((a) => getPartitionForSite(site, a))
        for (const account of activeAccounts) {
          const ownPartition = getPartitionForSite(site, account)
          tasks.push({
            site,
            account,
            effectiveAuthType: account.authType,
            ledgerKey: `${site.id}::${account.id}`,
            displayName: `${site.name} (${account.label})`,
            otherAccountPartitions: allPartitions.filter((p) => p !== ownPartition)
          })
        }
      } else if (site.authType !== 'manual') {
        tasks.push({
          site,
          effectiveAuthType: site.authType,
          ledgerKey: site.id,
          displayName: site.name,
          otherAccountPartitions: []
        })
      }
    }
    return tasks
  }

  private async runSites(
    sites: SiteConfig[],
    trigger: RunRecord['trigger'],
    options: { resetSkipped: boolean; resetManualQueue: boolean }
  ): Promise<RunRecord | null> {
    if (this.activeRun.running) {
      return null
    }

    const settings: AppSettings = this.repo.getSettings()
    const today = formatLocalDate()
    const runId = crypto.randomUUID()
    const startedAt = new Date().toISOString()
    const results: SiteRunResult[] = []
    const isBatchTrigger = trigger === 'manual_all' || trigger === 'scheduled' || trigger === 'catchup'
    const tasks = this.expandTasks(sites)

    this.abortController = new AbortController()
    const signal = this.abortController.signal

    if (options.resetSkipped) {
      this.activeRun.skippedByProvider = { linuxdo: [], github: [] }
      this.activeRun.readyToResumeProviders = []
    }
    if (options.resetManualQueue) {
      this.activeRun.manualQueue = []
    }

    this.activeRun.running = true
    this.activeRun.runId = runId
    this.activeRun.currentSiteId = undefined
    this.activeRun.currentSiteName = undefined
    this.activeRun.currentStatus = undefined
    this.activeRun.cfManualSiteId = undefined
    this.activeRun.cfManualSiteName = undefined
    this.activeRun.cfManualMessage = undefined
    this.emit({ type: 'state', activeRun: this.getActiveRun() })

    const failedProviders = new Set<IdentityProvider>()
    let totalSkippedForAuth = 0
    const newlyQueuedManual: ManualQueueItem[] = []

    try {
      const todayLedger = this.repo.getDailyStatus(today)

      // Determine which tasks will actually run (excluding idempotent already-done tasks in batch mode)
      const runnableTasks: ExecutionTask[] = []
      for (const task of tasks) {
        const allowIdempotentSkip =
          isBatchTrigger &&
          (task.site.rules?.idempotentSkipToday ?? settings.idempotentSkipDoneToday)
        const existing = todayLedger[task.ledgerKey]
        if (
          allowIdempotentSkip &&
          (existing?.status === 'success' || existing?.status === 'already_signed')
        ) {
          const nowIso = new Date().toISOString()
          const msg = '今日已完成签到，按状态账本幂等跳过'
          results.push({
            siteId: task.site.id,
            siteName: task.site.name,
            accountId: task.account?.id,
            accountLabel: task.account?.label,
            authType: task.effectiveAuthType,
            status: 'already_signed',
            message: msg,
            startedAt: nowIso,
            finishedAt: nowIso,
            durationMs: 0,
            balance: existing.balance,
            logs: [{ timestamp: nowIso, level: 'info', phase: 'already_signed', message: msg }]
          })
          continue
        }
        runnableTasks.push(task)
      }

      // 1. Stage-0 Pre-flight check strictly for required OAuth providers present in runnable queue
      const neededProviders = new Set<IdentityProvider>()
      for (const t of runnableTasks) {
        if (t.effectiveAuthType === 'linuxdo' || t.effectiveAuthType === 'github') {
          neededProviders.add(t.effectiveAuthType)
        }
      }

      const providerValidity: Record<IdentityProvider, boolean> = {
        linuxdo: true,
        github: true
      }

      for (const provider of neededProviders) {
        if (signal.aborted) break
        const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
        this.activeRun.currentStatus = 'checking_auth'
        this.activeRun.currentSiteName = `预检 ${label} 登录状态`
        this.emit({ type: 'state', activeRun: this.getActiveRun() })

        const isScheduled = trigger === 'scheduled' || trigger === 'catchup'
        const state = await this.identity.checkProvider(provider, {
          force: isScheduled,
          cacheMs: trigger === 'manual_single' ? 5 * 60_000 : 90_000,
          cfAutoWaitSeconds: settings.cfAutoWaitSeconds,
          cfManualTimeoutSeconds: settings.cfManualTimeoutSeconds,
          autoHideAfterCf: settings.autoHideAfterCf,
          alwaysShowWindow: settings.showRunnerWindowAlways,
          signal
        })

        const isAuthed = state.status === 'authenticated'
        providerValidity[provider] = isAuthed
        if (!isAuthed) {
          failedProviders.add(provider)
        } else {
          this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
            (p) => p !== provider
          )
        }
      }

      // 2. Process sites x accounts sequentially (concurrency = 1)
      for (const task of runnableTasks) {
        if (signal.aborted) break
        const { site, account, effectiveAuthType, ledgerKey, displayName } = task

        // Strict gating: if dependent provider is unauthenticated, skip without navigating
        if (
          (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') &&
          !providerValidity[effectiveAuthType]
        ) {
          const provider = effectiveAuthType
          const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
          const reason = `${label} 未登录或已掉登，已跳过自动签到，请先登录 ${label}`
          const nowIso = new Date().toISOString()

          if (!this.activeRun.skippedByProvider[provider].includes(site.id)) {
            this.activeRun.skippedByProvider[provider].push(site.id)
          }
          totalSkippedForAuth += 1

          results.push({
            siteId: site.id,
            siteName: site.name,
            accountId: account?.id,
            accountLabel: account?.label,
            authType: effectiveAuthType,
            status: 'auth_required',
            message: reason,
            startedAt: nowIso,
            finishedAt: nowIso,
            durationMs: 0,
            logs: [
              {
                timestamp: nowIso,
                level: 'warn',
                phase: 'auth_required',
                message: reason
              }
            ]
          })

          const dailyStatus = this.repo.setSiteDailyStatus(
            {
              siteId: site.id,
              accountId: account?.id,
              accountLabel: account?.label,
              date: today,
              status: 'auth_required',
              message: reason,
              updatedAt: nowIso,
              durationMs: 0
            },
            ledgerKey
          )

          this.emit({
            type: 'site_status',
            siteId: site.id,
            status: 'auth_required',
            message: reason,
            dailyStatus,
            activeRun: this.getActiveRun()
          })
          continue
        }

        // Task passed pre-flight gate (or is an independent password task)
        this.activeRun.currentSiteId = site.id
        this.activeRun.currentSiteName = displayName
        this.activeRun.currentStatus = 'navigating'
        this.activeRun.cfManualSiteId = undefined
        this.activeRun.cfManualSiteName = undefined
        this.activeRun.cfManualMessage = undefined
        this.emit({ type: 'state', activeRun: this.getActiveRun() })

        const password =
          effectiveAuthType === 'password'
            ? this.repo.decryptSitePassword(site.id, account?.id)
            : undefined

        const shouldDeferManual =
          isBatchTrigger &&
          (site.challenge?.deferToManualQueue ?? settings.deferCfToManualQueue)

        const result = await this.runner.executeAutoSite({
          site,
          account,
          password,
          settings,
          signal,
          evidenceDir: this.repo.getEvidenceDir(),
          deferToManualQueue: shouldDeferManual,
          otherAccountPartitions: task.otherAccountPartitions,
          onStatus: (status: SiteRunStatus, message: string) => {
            this.activeRun.currentStatus = status
            if (status !== 'cf_manual_required' && this.activeRun.cfManualSiteId === site.id) {
              this.activeRun.cfManualSiteId = undefined
              this.activeRun.cfManualSiteName = undefined
              this.activeRun.cfManualMessage = undefined
            }
            const dailyStatus = this.repo.setSiteDailyStatus(
              {
                siteId: site.id,
                accountId: account?.id,
                accountLabel: account?.label,
                date: today,
                status,
                message,
                updatedAt: new Date().toISOString()
              },
              ledgerKey
            )
            this.emit({
              type: 'site_status',
              siteId: site.id,
              status,
              message,
              dailyStatus,
              activeRun: this.getActiveRun()
            })
          },
          onLog: (entry: StepLogEntry) => {
            this.emit({ type: 'log', siteId: site.id, log: entry })
          },
          onCfManualRequired: (targetSite, reason) => {
            this.activeRun.cfManualSiteId = targetSite.id
            this.activeRun.cfManualSiteName = displayName
            this.activeRun.cfManualMessage = reason
            this.emit({ type: 'state', activeRun: this.getActiveRun() })
            this.notifier?.onCfManualRequired(displayName, reason)
          },
          onProviderSessionInvalidated: (provider, reason) => {
            providerValidity[provider] = false
            failedProviders.add(provider)
            this.identity.markUnauthenticated(provider, reason)
            if (!this.activeRun.skippedByProvider[provider].includes(site.id)) {
              this.activeRun.skippedByProvider[provider].push(site.id)
            }
          }
        })

        results.push(result)

        if (result.status === 'need_manual') {
          const item: ManualQueueItem = {
            siteId: site.id,
            siteName: site.name,
            accountId: account?.id,
            accountLabel: account?.label,
            partition: result.deferredPartition || getPartitionForSite(site, account),
            url: result.deferredUrl || site.checkinUrl || site.siteUrl,
            reason: result.message,
            queuedAt: result.finishedAt
          }
          const exists = this.activeRun.manualQueue.some(
            (q) => q.siteId === item.siteId && q.accountId === item.accountId
          )
          if (!exists) {
            this.activeRun.manualQueue.push(item)
          }
          newlyQueuedManual.push(item)
          // For single-site auto-login+manual runs, immediately open the logged-in page in the embedded browser
          if (trigger === 'manual_single' && site.checkinRule.mode === 'manual') {
            this.onAutoOpenManualItem?.(item)
          }
        } else if (result.status === 'success' || result.status === 'already_signed') {
          if (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') {
            this.activeRun.skippedByProvider[effectiveAuthType] = this.activeRun.skippedByProvider[
              effectiveAuthType
            ].filter((id) => id !== site.id)
          }
          this.activeRun.manualQueue = this.activeRun.manualQueue.filter(
            (q) => !(q.siteId === site.id && q.accountId === account?.id)
          )
        }

        const dailyStatus = this.repo.setSiteDailyStatus(
          {
            siteId: site.id,
            accountId: account?.id,
            accountLabel: account?.label,
            date: today,
            status: result.status,
            message: result.message,
            updatedAt: result.finishedAt,
            durationMs: result.durationMs,
            balance: result.balance,
            siteFault: result.siteFault,
            verification: result.verification
          },
          ledgerKey
        )

        this.emit({
          type: 'site_status',
          siteId: site.id,
          status: result.status,
          message: result.message,
          dailyStatus,
          activeRun: this.getActiveRun()
        })
      }

      if (failedProviders.size > 0 && totalSkippedForAuth > 0) {
        this.notifier?.onAuthExpired([...failedProviders], totalSkippedForAuth)
      }

      if (newlyQueuedManual.length > 0) {
        this.notifier?.onManualQueueSummary?.(newlyQueuedManual)
      }

      const runRecord: RunRecord = {
        id: runId,
        trigger,
        date: today,
        startedAt,
        finishedAt: new Date().toISOString(),
        results
      }
      this.repo.addRun(runRecord)

      // Auto-pause sites that suffer a provider-side OAuth client fault (e.g. unauthorized_client) on 3 consecutive days
      const checkedFaultSites = new Set<string>()
      for (const res of results) {
        if (!res.siteFault || checkedFaultSites.has(res.siteId)) continue
        checkedFaultSites.add(res.siteId)
        const streakDays = countConsecutiveSiteFaultDays(this.repo.getRuns(), res.siteId)
        if (streakDays >= 3) {
          const rawSite = this.repo.getSiteByIdRaw(res.siteId)
          if (rawSite?.enabled) {
            this.repo.toggleSite(res.siteId, false)
            const pauseMsg = `连续 ${streakDays} 天命中目标站 OAuth 故障 (${res.siteFault.code})，已自动暂停`
            this.repo.setSiteDailyStatus({
              siteId: res.siteId,
              date: today,
              status: 'failed',
              message: pauseMsg,
              updatedAt: new Date().toISOString(),
              siteFault: res.siteFault
            })
          }
        }
      }

      this.notifier?.onRunComplete(runRecord)

      return runRecord
    } finally {
      this.activeRun.running = false
      this.activeRun.currentSiteId = undefined
      this.activeRun.currentSiteName = undefined
      this.activeRun.currentStatus = undefined
      this.activeRun.cfManualSiteId = undefined
      this.activeRun.cfManualSiteName = undefined
      this.activeRun.cfManualMessage = undefined
      this.abortController = null

      const latestRun = this.repo.getRuns()[0]
      this.emit({
        type: 'run_finished',
        activeRun: this.getActiveRun(),
        dailyStatus: this.repo.getDailyStatus(today),
        runRecord: latestRun?.id === runId ? latestRun : undefined
      })
    }
  }
}
