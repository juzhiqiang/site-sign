import { version } from '../../../package.json'
import {
  attemptState,
  requiresReconciliation,
  hasPendingRetry,
  holdScheduledTask
} from './retry-policy'
import crypto from 'crypto'
import { getTaskConflictKeys, runConflictAwarePool } from '../../shared/concurrency-utils'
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
  SiteUpsertInput,
  StepLogEntry
} from '../../shared/types'
import { getPartitionForSite } from '../../shared/session-utils'
import {
  canAutomate,
  isAutomatedCheckin,
  hasAutoCapableAccount,
  countConsecutiveSiteFaultDays,
  formatLedgerKey,
  hasAutoCheckinTarget
} from '../../shared/site-utils'
import type { AppRepository } from '../storage/repository'
import {
  makeImmediateDryRunResult,
  prepareDryRunTarget,
  resolveDryRunPassword
} from './dry-run-builder'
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
  private readonly idleWaiters = new Set<() => void>()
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
    const recovery = this.repo.getRecoveryState()
    if (recovery && recovery.date !== formatLocalDate()) this.repo.setRecoveryState(undefined)
    else this.activeRun.manualQueue = recovery?.manualQueue ?? []
  }

  getActiveRun(): ActiveRunState {
    return {
      ...this.activeRun,
      activeSiteIds: this.activeRun.activeSiteIds ? [...this.activeRun.activeSiteIds] : undefined,
      activeSiteNames: this.activeRun.activeSiteNames
        ? [...this.activeRun.activeSiteNames]
        : undefined,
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
      this.persistManualQueue()
    }
  }

  clearManualQueue(): void {
    if (this.activeRun.manualQueue.length === 0) return
    this.activeRun.manualQueue = []
    this.persistManualQueue()
    this.emit({ type: 'state', activeRun: this.getActiveRun() })
  }

  private pruneSkippedProviders(): boolean {
    const enabledSiteIds = new Set(
      this.repo
        .getSitesReadonly()
        .filter((s) => s.enabled)
        .map((s) => s.id)
    )
    let changed = false
    for (const provider of ['linuxdo', 'github'] as IdentityProvider[]) {
      const prev = this.activeRun.skippedByProvider[provider]
      const next = prev.filter((id) => enabledSiteIds.has(id))
      if (next.length !== prev.length) {
        this.activeRun.skippedByProvider[provider] = next
        changed = true
      }
      if (next.length === 0 && this.activeRun.readyToResumeProviders.includes(provider)) {
        this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
          (p) => p !== provider
        )
        changed = true
      }
    }
    return changed
  }

  clearSkipped(provider?: IdentityProvider): void {
    const targets: IdentityProvider[] = provider ? [provider] : ['linuxdo', 'github']
    let changed = false
    for (const p of targets) {
      if (this.activeRun.skippedByProvider[p].length > 0) {
        this.activeRun.skippedByProvider[p] = []
        changed = true
      }
      if (this.activeRun.readyToResumeProviders.includes(p)) {
        this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
          (item) => item !== p
        )
        changed = true
      }
    }
    if (changed) {
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
    }
  }

  removeSkippedSite(siteId: string, provider?: IdentityProvider): void {
    const targets: IdentityProvider[] = provider ? [provider] : ['linuxdo', 'github']
    let changed = false
    for (const p of targets) {
      const prev = this.activeRun.skippedByProvider[p]
      const next = prev.filter((id) => id !== siteId)
      if (next.length !== prev.length) {
        this.activeRun.skippedByProvider[p] = next
        changed = true
      }
      if (next.length === 0 && this.activeRun.readyToResumeProviders.includes(p)) {
        this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
          (item) => item !== p
        )
        changed = true
      }
    }
    if (changed) {
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
    }
  }

  onIdentityUpdated(states: Record<IdentityProvider, IdentityState>): void {
    let changed = this.pruneSkippedProviders()
    for (const provider of ['linuxdo', 'github'] as IdentityProvider[]) {
      const skipped = this.activeRun.skippedByProvider[provider]
      if (states[provider].status === 'authenticated' && skipped.length > 0) {
        if (!this.activeRun.readyToResumeProviders.includes(provider)) {
          this.activeRun.readyToResumeProviders.push(provider)
          changed = true
        }
      } else if (states[provider].status !== 'authenticated' || skipped.length === 0) {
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
    if (!this.activeRun.running) return
    if (this.activeRun.cancelling && this.abortController?.signal.aborted) return
    this.activeRun.cancelling = true
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort()
    }
    this.emit({ type: 'state', activeRun: this.getActiveRun() })
  }

  private notifyIdleWaiters(): void {
    if (this.activeRun.running || this.idleWaiters.size === 0) return
    const waiters = [...this.idleWaiters]
    this.idleWaiters.clear()
    for (const resolve of waiters) {
      resolve()
    }
  }

  async waitForIdle(timeoutMs: number = 30_000): Promise<void> {
    if (!this.activeRun.running) return
    await new Promise<void>((resolve, reject) => {
      const onIdle = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.idleWaiters.delete(onIdle)
        reject(new Error('任务尚未取消，请稍后重试退出'))
      }, timeoutMs)
      this.idleWaiters.add(onIdle)
    })
  }

  private persistManualQueue(): void {
    const recovery = this.repo.getRecoveryState()
    if (recovery) {
      void this.repo
        .setRecoveryStateAsync({ ...recovery, manualQueue: this.activeRun.manualQueue })
        .catch(() => {})
    }
  }

  async runSelected(siteIds: string[], failedOnly = false): Promise<RunRecord | null> {
    const selected = new Set(siteIds)
    const sites = this.repo.getSitesRaw().filter((site) => site.enabled && selected.has(site.id))
    return await this.runSites(sites, 'selected', {
      resetSkipped: false,
      resetManualQueue: false,
      failedOnly
    })
  }

  async runAccount(siteId: string, accountId: string): Promise<RunRecord | null> {
    const site = this.repo.getSiteByIdRaw(siteId)
    if (
      !site?.enabled ||
      !site.accounts?.some(
        (account) => account.id === accountId && account.enabled && canAutomate(account)
      )
    )
      throw new Error('账号不存在、已停用或需要手动签到')
    return await this.runSites([site], 'manual_single', {
      resetSkipped: false,
      resetManualQueue: false,
      ledgerKeys: new Set([formatLedgerKey(siteId, accountId)])
    })
  }

  async resumeInterrupted(): Promise<RunRecord | null> {
    const recovery = this.repo.getRecoveryState()
    if (!recovery?.targets.length || this.activeRun.running) return null
    if (recovery.date !== formatLocalDate()) {
      this.repo.setRecoveryState(undefined)
      return null
    }
    const completed = new Set(recovery.completedKeys)
    const priorLedger = this.repo.getDailyStatus(recovery.date)
    const reconcileKeys = new Set(
      recovery.targets
        .filter((target) => {
          const key = formatLedgerKey(target.siteId, target.accountId)
          return (
            target.phase === 'started' ||
            (!target.phase &&
              ['checking_in', 'logging_in', 'navigating', 'interrupted', 'unverified'].includes(
                priorLedger[key]?.status ?? 'idle'
              ))
          )
        })
        .map((target) => formatLedgerKey(target.siteId, target.accountId))
    )
    const recoveryBaselines = new Map(
      recovery.targets.map((target) => [
        formatLedgerKey(target.siteId, target.accountId),
        target.balanceBefore
      ])
    )
    const ledgerKeys = new Set(
      recovery.targets
        .map((target) => formatLedgerKey(target.siteId, target.accountId))
        .filter((key) => !completed.has(key))
    )
    const siteIds = new Set(recovery.targets.map((target) => target.siteId))
    const sites = this.repo.getSitesRaw().filter((site) => site.enabled && siteIds.has(site.id))
    return await this.runSites(sites, 'recovery', {
      resetSkipped: false,
      resetManualQueue: false,
      ledgerKeys,
      reconcileKeys,
      recoveryBaselines
    })
  }

  async runAll(trigger: RunRecord['trigger'] = 'manual_all'): Promise<RunRecord | null> {
    const sites = this.repo.getSitesRaw().filter((s) => hasAutoCheckinTarget(s))
    return await this.runSites(sites, trigger, { resetSkipped: true, resetManualQueue: false })
  }

  async runSingle(siteId: string): Promise<RunRecord | null> {
    const site = this.repo.getSiteByIdRaw(siteId)
    if (!site) return null
    const hasAutoAccount = hasAutoCapableAccount(site)
    if (!hasAutoAccount) return null
    return await this.runSites([site], 'manual_single', {
      resetSkipped: false,
      resetManualQueue: false
    })
  }

  /**
   * Dry-run a site configuration in a visible runner window without mutating
   * sites.json, daily-status.json, or runs.json.
   */
  async withWorkflowDebug<T>(
    site: SiteConfig,
    execute: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    if (this.isRunning()) throw Error('请等待当前任务完成')
    const controller = new AbortController()
    this.abortController = controller
    const previous = this.activeRun
    this.activeRun = {
      ...previous,
      running: true,
      cancelling: false,
      runId: 'workflow-' + crypto.randomUUID(),
      currentSiteId: site.id,
      currentSiteName: '流程测试 · ' + site.name,
      currentStatus: 'checking_in'
    }
    try {
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
      return await execute(controller.signal)
    } finally {
      this.activeRun = previous
      this.abortController = null
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
      this.notifyIdleWaiters()
    }
  }

  async dryRunSite(input: SiteUpsertInput): Promise<SiteRunResult> {
    const startedAt = new Date().toISOString()
    const siteId = input.id?.trim() || 'dry-run-temp'
    const siteName = input.name?.trim() || '试运行站点'

    const immediate = (
      status: SiteRunStatus,
      message: string,
      authType: SiteConfig['authType'] = input.authType
    ): SiteRunResult =>
      makeImmediateDryRunResult({ siteId, siteName, startedAt, status, message, authType })

    if (this.activeRun.running) {
      return immediate('failed', '当前已有签到任务正在执行，请等待完成后再试运行')
    }

    const prepared = prepareDryRunTarget(input, startedAt)
    if (!prepared.ok) {
      return immediate('failed', prepared.error)
    }

    const { tempSite, activeAutoAccount, effectiveAuthType, displayName } = prepared.target
    const settings = this.repo.getSettings()
    const controller = new AbortController()
    const signal = controller.signal
    const dryRunId = `dry-run-${crypto.randomUUID()}`
    this.abortController = controller
    this.activeRun.running = true
    this.activeRun.cancelling = false
    this.activeRun.runId = dryRunId
    this.activeRun.currentSiteId = tempSite.id
    this.activeRun.currentSiteName = `试运行 · ${displayName}`
    this.activeRun.currentStatus = 'checking_auth'
    this.activeRun.cfManualSiteId = undefined
    this.activeRun.cfManualSiteName = undefined
    this.activeRun.cfManualMessage = undefined

    try {
      this.emit({ type: 'state', activeRun: this.getActiveRun() })
      const resolvedPassword = await resolveDryRunPassword(this.repo, input.id, prepared.target)

      if (signal.aborted) return immediate('cancelled', '已取消试运行')
      if (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') {
        const label = effectiveAuthType === 'linuxdo' ? 'Linux.do' : 'GitHub'
        this.activeRun.currentStatus = 'checking_auth'
        this.activeRun.currentSiteName = `试运行预检 · ${label}`
        this.emit({ type: 'state', activeRun: this.getActiveRun() })

        const identityState = await this.identity.checkProvider(effectiveAuthType, {
          force: false,
          cacheMs: 5 * 60_000,
          cfAutoWaitSeconds: settings.cfAutoWaitSeconds,
          cfManualTimeoutSeconds: settings.cfManualTimeoutSeconds,
          autoHideAfterCf: settings.autoHideAfterCf,
          alwaysShowWindow: true,
          signal
        })

        if (signal.aborted) return immediate('cancelled', '已取消试运行')
        if (identityState.status !== 'authenticated') {
          return immediate(
            'auth_required',
            `${label} 未登录或已掉登，无法试运行，请先登录 ${label}`,
            effectiveAuthType
          )
        }
      }

      this.activeRun.currentSiteName = `试运行 · ${displayName}`
      this.activeRun.currentStatus = 'navigating'
      this.emit({ type: 'state', activeRun: this.getActiveRun() })

      return await this.runner.executeAutoSite({
        site: tempSite,
        account: activeAutoAccount,
        password: resolvedPassword,
        settings,
        signal,
        forceVisible: true,
        evidenceDir: this.repo.getEvidenceDir(),
        deferToManualQueue: false,
        otherAccountPartitions: [],
        onStatus: (status: SiteRunStatus) => {
          this.activeRun.currentStatus = status
          if (status !== 'cf_manual_required' && this.activeRun.cfManualSiteId === tempSite.id) {
            this.activeRun.cfManualSiteId = undefined
            this.activeRun.cfManualSiteName = undefined
            this.activeRun.cfManualMessage = undefined
          }
          this.emit({ type: 'state', activeRun: this.getActiveRun() })
        },
        onLog: () => {
          // Dry-run logs are returned inside SiteRunResult without polluting main run logs
        },
        onCfManualRequired: (targetSite, reason) => {
          if (signal.aborted) return
          this.activeRun.cfManualSiteId = targetSite.id
          this.activeRun.cfManualSiteName = `试运行 · ${displayName}`
          this.activeRun.cfManualMessage = reason
          this.emit({ type: 'state', activeRun: this.getActiveRun() })
        },
        onProviderSessionInvalidated: (provider, reason) => {
          this.identity.markUnauthenticated(provider, reason)
        }
      })
    } finally {
      if (this.activeRun.runId === dryRunId && this.abortController === controller) {
        this.activeRun.running = false
        this.activeRun.cancelling = false
        this.activeRun.runId = undefined
        this.activeRun.currentSiteId = undefined
        this.activeRun.currentSiteName = undefined
        this.activeRun.currentStatus = undefined
        this.activeRun.cfManualSiteId = undefined
        this.activeRun.cfManualSiteName = undefined
        this.activeRun.cfManualMessage = undefined
        this.abortController = null
        this.emit({ type: 'state', activeRun: this.getActiveRun() })
        this.notifyIdleWaiters()
      }
    }
  }

  async runDueRecovery(now = Date.now()): Promise<RunRecord | null> {
    if (this.activeRun.running) return null
    const checkpoint = this.repo.getRecoveryState()
    if (checkpoint?.targets.length && checkpoint.date === formatLocalDate()) return null
    const settings = this.repo.getSettings()
    const today = formatLocalDate()
    const ledger = this.repo.getDailyStatus(today)
    const sites = this.repo.getSitesRaw().filter(hasAutoCheckinTarget)
    const ledgerKeys = new Set<string>()
    for (const task of this.expandTasks(sites)) {
      const prev = ledger[task.ledgerKey]
      if (
        !prev ||
        prev.date !== today ||
        prev.submitted ||
        prev.updatedAt < task.site.updatedAt ||
        (prev.scheduledOrigin && !settings.scheduleEnabled)
      )
        continue
      if (
        hasPendingRetry(prev, task.site.updatedAt, today) &&
        Date.parse(prev.nextRetryAt) <= now
      ) {
        ledgerKeys.add(task.ledgerKey)
      }
      const provider = task.effectiveAuthType
      if (
        settings.autoResumeIdentity &&
        prev.status === 'auth_required' &&
        prev.recoveryReason === 'identity' &&
        !prev.identityRetried &&
        (provider === 'linuxdo' || provider === 'github') &&
        this.identity.getStates()[provider].status === 'authenticated'
      ) {
        ledgerKeys.add(task.ledgerKey)
      }
    }
    if (!ledgerKeys.size) return null
    return this.runSites(sites, 'auto_retry', {
      ledgerKeys,
      resetSkipped: false,
      resetManualQueue: false
    })
  }

  async resumeSkipped(provider?: IdentityProvider): Promise<RunRecord | null> {
    this.pruneSkippedProviders()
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

    const sites = this.repo.getSitesRaw().filter((s) => s.enabled && targetIds.has(s.id))
    if (sites.length === 0 || this.expandTasks(sites).length === 0) {
      for (const p of providers) {
        this.clearSkipped(p)
      }
      return null
    }
    const ledger = this.repo.getDailyStatus(formatLocalDate())
    const ledgerKeys = new Set(
      this.expandTasks(sites)
        .filter(
          (task) =>
            providers.some((p) => p === task.effectiveAuthType) &&
            ledger[task.ledgerKey]?.status === 'auth_required'
        )
        .map((t) => t.ledgerKey)
    )
    return await this.runSites(sites, 'resume_skipped', {
      ledgerKeys,
      resetSkipped: false,
      resetManualQueue: false
    })
  }

  private startPreflightChecks(params: {
    runnableTasks: ExecutionTask[]
    trigger: RunRecord['trigger']
    settings: AppSettings
    signal: AbortSignal
    failedProviders: Set<IdentityProvider>
  }): {
    providerValidity: Record<IdentityProvider, boolean>
    providerPromises: Map<IdentityProvider, Promise<boolean>>
  } {
    const { runnableTasks, trigger, settings, signal, failedProviders } = params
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
    const providerPromises = new Map<IdentityProvider, Promise<boolean>>()

    if (neededProviders.size === 0 || signal.aborted) {
      return { providerValidity, providerPromises }
    }

    const providerList = [...neededProviders]
    const labels = providerList.map((p) => (p === 'linuxdo' ? 'Linux.do' : 'GitHub')).join(' & ')
    this.activeRun.currentStatus = 'checking_auth'
    this.activeRun.currentSiteName = `预检 ${labels} 登录状态`
    this.emit({ type: 'state', activeRun: this.getActiveRun() })

    const isScheduled = trigger === 'scheduled' || trigger === 'catchup'
    for (const provider of providerList) {
      const checkPromise = (async (): Promise<boolean> => {
        if (signal.aborted) return false
        const state = await this.identity.checkProvider(provider, {
          force: isScheduled,
          cacheMs: trigger === 'manual_single' ? 5 * 60_000 : 90_000,
          cfAutoWaitSeconds: settings.cfAutoWaitSeconds,
          cfManualTimeoutSeconds: settings.cfManualTimeoutSeconds,
          autoHideAfterCf: settings.autoHideAfterCf,
          alwaysShowWindow: settings.showRunnerWindowAlways,
          signal
        })
        if (signal.aborted) return false

        const isAuthed = state.status === 'authenticated'
        providerValidity[provider] = isAuthed
        if (!isAuthed) {
          failedProviders.add(provider)
        } else {
          this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
            (p) => p !== provider
          )
        }
        return isAuthed
      })()
      providerPromises.set(provider, checkPromise)
    }

    return { providerValidity, providerPromises }
  }

  private hasAuthRequiredSibling(
    site: SiteConfig,
    provider: IdentityProvider,
    currentAccountId: string | undefined,
    today: string
  ): boolean {
    if (!site.accounts?.length) return false
    const ledger = this.repo.getDailyStatus(today)
    return site.accounts.some(
      (account) =>
        account.enabled &&
        account.authType === provider &&
        account.id !== currentAccountId &&
        ledger[formatLedgerKey(site.id, account.id)]?.status === 'auth_required'
    )
  }

  private isTaskHttpFastPathEligible(task: ExecutionTask): boolean {
    const { site, ledgerKey } = task
    if ((task.account ?? site).workflows?.mode === 'custom') return false
    if (site.rules?.requireFreshLogin || site.rules?.rewardOnLogin) return false
    const directVerifyCompatible =
      !site.verify?.enabled || (site.verify.mode === 'fetch_json' && Boolean(site.verify.url))
    if (!directVerifyCompatible) return false
    const cachedUid = this.repo.getCachedNewApiUserId(ledgerKey)
    if (
      site.rules?.directHttpEnabled &&
      site.checkinRule.mode === 'fetch' &&
      site.checkinRule.fetchUrl
    ) {
      const needsUid = Boolean(
        site.checkinRule.extractNewApiUserHeader ||
        (site.verify?.enabled && site.verify.extractNewApiUserHeader)
      )
      return !needsUid || Boolean(cachedUid)
    }
    if (site.checkinRule.mode === 'click') {
      const learned = this.repo.getLearnedFastPath(ledgerKey)
      if (!learned) return false
      const needsUid = Boolean(
        learned.extractNewApiUserHeader ||
        (site.verify?.enabled && site.verify.extractNewApiUserHeader)
      )
      return !needsUid || Boolean(cachedUid)
    }
    return false
  }

  private autoPauseConsecutiveSiteFaults(results: SiteRunResult[], today: string): void {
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
  }

  private expandTasks(sites: SiteConfig[]): ExecutionTask[] {
    const tasks: ExecutionTask[] = []
    for (const site of sites) {
      if (site.accounts && site.accounts.length > 0) {
        const activeAccounts = site.accounts.filter((a) => a.enabled && canAutomate(a))
        const allPartitions = activeAccounts.map((a) => getPartitionForSite(site, a))
        for (const account of activeAccounts) {
          const ownPartition = getPartitionForSite(site, account)
          tasks.push({
            site,
            account,
            effectiveAuthType: account.authType,
            ledgerKey: formatLedgerKey(site.id, account.id),
            displayName: `${site.name} (${account.label})`,
            otherAccountPartitions: allPartitions.filter((p) => p !== ownPartition)
          })
        }
      } else if (canAutomate(site)) {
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
    options: {
      resetSkipped: boolean
      resetManualQueue: boolean
      ledgerKeys?: Set<string>
      failedOnly?: boolean
      reconcileKeys?: Set<string>
      recoveryBaselines?: Map<string, number | undefined>
    }
  ): Promise<RunRecord | null> {
    if (this.activeRun.running) {
      return null
    }

    const settings: AppSettings = this.repo.getSettings()
    const today = formatLocalDate()
    const runId = crypto.randomUUID()
    const startedAt = new Date().toISOString()
    const results: SiteRunResult[] = []
    const isBatchTrigger =
      trigger === 'manual_all' ||
      trigger === 'scheduled' ||
      trigger === 'catchup' ||
      trigger === 'selected' ||
      trigger === 'recovery' ||
      trigger === 'auto_retry' ||
      trigger === 'resume_skipped'
    const ledger = this.repo.getDailyStatus(today)
    const tasks = this.expandTasks(sites).filter(
      (task) =>
        !(
          (task.account ?? task.site).workflows?.mode !== 'custom' &&
          task.site.authType === 'session' &&
          task.site.trial?.state === 'pending' &&
          task.site.trial.date >= today &&
          trigger !== 'recovery'
        ) &&
        (!['scheduled', 'catchup'].includes(trigger) ||
          (!holdScheduledTask(ledger[task.ledgerKey], task.site.updatedAt, today) &&
            !(
              (task.account ?? task.site).workflows?.mode === 'custom' &&
              ledger[task.ledgerKey]?.businessRejected
            ))) &&
        (!options.ledgerKeys || options.ledgerKeys.has(task.ledgerKey)) &&
        (!options.failedOnly ||
          ['failed', 'unverified', 'interrupted', 'cancelled'].includes(
            ledger[task.ledgerKey]?.status ?? 'idle'
          ))
    )
    if (tasks.length === 0) return null

    // Persist before acquiring the busy state so a failed checkpoint leaves the app usable.
    this.repo.setRecoveryState({
      runId,
      trigger,
      date: today,
      startedAt,
      targets: tasks.map((task) => ({
        siteId: task.site.id,
        accountId: task.account?.id,
        phase:
          options.reconcileKeys?.has(task.ledgerKey) ||
          (trigger !== 'recovery' && requiresReconciliation(ledger[task.ledgerKey]))
            ? 'started'
            : 'pending',
        balanceBefore:
          options.recoveryBaselines?.get(task.ledgerKey) ?? ledger[task.ledgerKey]?.balance?.before
      })),
      completedKeys: [],
      manualQueue: this.activeRun.manualQueue
    })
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
    this.activeRun.cancelling = false
    this.activeRun.runId = runId
    this.activeRun.currentSiteId = undefined
    this.activeRun.currentSiteName = undefined
    this.activeRun.currentStatus = undefined
    this.activeRun.cfManualSiteId = undefined
    this.activeRun.cfManualSiteName = undefined
    this.activeRun.cfManualMessage = undefined
    this.emit({ type: 'state', activeRun: this.getActiveRun() })

    const failedProviders = new Set<IdentityProvider>()
    const authBlockedSiteProviders = new Set<string>()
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
          if (task.effectiveAuthType === 'linuxdo' || task.effectiveAuthType === 'github') {
            this.activeRun.skippedByProvider[task.effectiveAuthType] =
              this.activeRun.skippedByProvider[task.effectiveAuthType].filter(
                (id) => id !== task.site.id
              )
          }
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
            skippedIdempotent: true,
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

      // Start provider pre-flight before dispatch. Waiting tasks don't reserve an execution slot.
      const { providerValidity, providerPromises } = this.startPreflightChecks({
        runnableTasks,
        trigger,
        settings,
        signal,
        failedProviders
      })

      // 2. Dual-lane conflict-aware scheduling:
      //    - HTTP fast-path lane runs up to 16 distinct hosts concurrently (~0 MB extra Renderer RAM)
      //    - Browser fallback lane stays bounded by batchConcurrency (1..3)
      //    - Same-host tasks always serialize across both lanes
      const browserConcurrency = isBatchTrigger
        ? Math.max(1, Math.min(3, settings.batchConcurrency ?? 2))
        : 1

      const activeTasks = new Map<
        string,
        { siteId: string; displayName: string; status: SiteRunStatus }
      >()

      const syncActiveSummary = (): void => {
        const list = [...activeTasks.values()]
        if (list.length === 0) {
          this.activeRun.activeSiteIds = undefined
          this.activeRun.activeSiteNames = undefined
          this.activeRun.currentSiteId = undefined
          this.activeRun.currentSiteName = undefined
          this.activeRun.currentStatus = undefined
          return
        }
        this.activeRun.activeSiteIds = [...new Set(list.map((t) => t.siteId))]
        this.activeRun.activeSiteNames = list.map((t) => t.displayName)
        this.activeRun.currentSiteId = list[0].siteId
        this.activeRun.currentSiteName =
          list.length > 1 ? `${list[0].displayName} 等 ${list.length} 站并行` : list[0].displayName
        this.activeRun.currentStatus = list[0].status
      }

      const poolResults = await runConflictAwarePool({
        items: runnableTasks,
        maxConcurrency: browserConcurrency,
        getConflictKeys: (task) => getTaskConflictKeys(task.site, task.account),
        getLane: isBatchTrigger
          ? (task) => (this.isTaskHttpFastPathEligible(task) ? 'http' : 'browser')
          : undefined,
        laneLimits: isBatchTrigger ? { http: 16, browser: browserConcurrency } : undefined,
        getPrerequisite: (task) => {
          const provider = task.effectiveAuthType
          return provider === 'linuxdo' || provider === 'github'
            ? providerPromises.get(provider)
            : undefined
        },
        signal,
        worker: async (task): Promise<SiteRunResult | undefined> => {
          const { site, account, effectiveAuthType, ledgerKey, displayName } = task
          const taskStartedAt = new Date().toISOString()
          const taskStartedMs = Date.now()

          // Lazy provider gate: only tasks depending on linuxdo/github wait for their provider pre-flight
          if (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') {
            const pendingCheck = providerPromises.get(effectiveAuthType)
            if (pendingCheck) {
              await pendingCheck
            }
            if (signal.aborted) return undefined
          }

          // Strict gating: if dependent provider is unauthenticated, skip without navigating
          if (
            (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') &&
            !requiresReconciliation(todayLedger[ledgerKey]) &&
            !options.reconcileKeys?.has(ledgerKey) &&
            !providerValidity[effectiveAuthType]
          ) {
            const provider = effectiveAuthType
            const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
            const reason = `${label} 未登录或已掉登，已跳过自动签到，请先登录 ${label}`
            const nowIso = new Date().toISOString()

            authBlockedSiteProviders.add(`${site.id}::${provider}`)
            if (!this.activeRun.skippedByProvider[provider].includes(site.id)) {
              this.activeRun.skippedByProvider[provider].push(site.id)
            }
            totalSkippedForAuth += 1

            const skippedRes: SiteRunResult = {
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
            }

            const skipState = attemptState(
              todayLedger[ledgerKey],
              skippedRes,
              trigger,
              signal.aborted
            )
            Object.assign(skippedRes, skipState)
            const dailyStatusPatch = this.repo.setSiteDailyStatusPatch(
              {
                ...skipState,
                siteId: site.id,
                accountId: account?.id,
                accountLabel: account?.label,
                date: today,
                status: 'auth_required',
                message: reason,
                updatedAt: nowIso,
                durationMs: 0
              },
              ledgerKey,
              { deferFlush: isBatchTrigger }
            )

            this.emit({
              type: 'site_status',
              siteId: site.id,
              status: 'auth_required',
              message: reason,
              dailyStatusPatch,
              activeRun: this.getActiveRun()
            })
            await this.repo
              .recordTaskCompletedAsync(
                runId,
                ledgerKey,
                today,
                dailyStatusPatch,
                this.activeRun.manualQueue
              )
              .catch(() => {})
            return skippedRes
          }

          // Task passed pre-flight gate (or is an independent password task)
          activeTasks.set(ledgerKey, {
            siteId: site.id,
            displayName,
            status: 'navigating'
          })
          syncActiveSummary()
          this.emit({ type: 'state', activeRun: this.getActiveRun() })

          const password =
            effectiveAuthType === 'password'
              ? await this.repo.decryptSitePasswordAsync(site.id, account?.id)
              : undefined

          const shouldDeferManual =
            isBatchTrigger &&
            (trigger === 'auto_retry' ||
              settings.deferCfToManualQueue ||
              site.challenge?.deferToManualQueue === true)

          let result: SiteRunResult
          const shouldReconcile =
            options.reconcileKeys?.has(ledgerKey) ||
            (trigger !== 'recovery' && requiresReconciliation(todayLedger[ledgerKey]))
          let trial = false
          try {
            // WAL progress is a crash-recovery aid; a write failure must not fail the task.
            await this.repo.recordTaskPhaseStartedAsync(runId, ledgerKey).catch(() => {})
            let executionSite = site
            if (
              !shouldReconcile &&
              ['scheduled', 'manual_single', 'manual_all', 'selected', 'catchup'].includes(
                trigger
              ) &&
              !signal.aborted &&
              (account ?? site).workflows?.mode !== 'custom' &&
              site.checkinRule.mode === 'manual' &&
              site.trial?.state === 'pending' &&
              site.trial.date < today &&
              site.trial.accountId === account?.id &&
              !['success', 'already_signed', 'need_manual', 'manual_opened'].includes(
                todayLedger[ledgerKey]?.status ?? 'idle'
              )
            ) {
              const changedSite = this.repo.setTrialState(site, 'attempted')
              if (changedSite) {
                trial = true
                this.emit({ type: 'state', changedSite })
                executionSite = {
                  ...site,
                  steps: site.trial.steps,
                  checkinRule: { ...site.checkinRule, mode: 'steps' }
                }
              }
            }
            result = await this.runner.executeAutoSite({
              site: executionSite,
              account,
              password,
              settings,
              signal,
              recoveryOnly: shouldReconcile,
              recoveryBalanceBefore:
                options.recoveryBaselines?.get(ledgerKey) ??
                todayLedger[ledgerKey]?.balance?.before,
              onBalanceBaseline: (balanceBefore) => {
                void this.repo
                  .recordTaskBalanceBaselineAsync(runId, ledgerKey, balanceBefore)
                  .catch(() => {})
              },
              evidenceDir: this.repo.getEvidenceDir(),
              deferToManualQueue: shouldDeferManual,
              otherAccountPartitions: task.otherAccountPartitions,
              cachedNewApiUserId: this.repo.getCachedNewApiUserId(ledgerKey),
              onNewApiUserIdDiscovered: (userId) => {
                this.repo.setCachedNewApiUserId(ledgerKey, userId)
              },
              learnedFastPath: this.repo.getLearnedFastPath(ledgerKey),
              onLearnedFastPathDiscovered: (fp) => {
                this.repo.setLearnedFastPath(ledgerKey, fp)
              },
              onLearnedFastPathInvalidated: () => {
                this.repo.clearLearnedFastPath(ledgerKey)
              },
              onStatus: (status: SiteRunStatus, message: string) => {
                activeTasks.set(ledgerKey, { siteId: site.id, displayName, status })
                syncActiveSummary()
                if (status !== 'cf_manual_required' && this.activeRun.cfManualSiteId === site.id) {
                  this.activeRun.cfManualSiteId = undefined
                  this.activeRun.cfManualSiteName = undefined
                  this.activeRun.cfManualMessage = undefined
                }
                const dailyStatusPatch = this.repo.setSiteDailyStatusPatch(
                  {
                    siteId: site.id,
                    accountId: account?.id,
                    accountLabel: account?.label,
                    date: today,
                    status,
                    message,
                    updatedAt: new Date().toISOString()
                  },
                  ledgerKey,
                  { deferFlush: true }
                )
                this.emit({
                  type: 'site_status',
                  siteId: site.id,
                  status,
                  message,
                  dailyStatusPatch,
                  activeRun: this.getActiveRun()
                })
              },
              onLog: (entry: StepLogEntry) => {
                this.emit({ type: 'log', siteId: site.id, log: entry })
              },
              onCfManualRequired: (targetSite, reason) => {
                if (signal.aborted) return
                this.activeRun.cfManualSiteId = targetSite.id
                this.activeRun.cfManualSiteName = displayName
                this.activeRun.cfManualMessage = reason
                this.emit({ type: 'state', activeRun: this.getActiveRun() })
                this.notifier?.onCfManualRequired(displayName, reason)
              },
              onProviderSessionInvalidated: (provider, reason) => {
                providerValidity[provider] = false
                failedProviders.add(provider)
                authBlockedSiteProviders.add(`${site.id}::${provider}`)
                this.identity.markUnauthenticated(provider, reason)
                if (!this.activeRun.skippedByProvider[provider].includes(site.id)) {
                  this.activeRun.skippedByProvider[provider].push(site.id)
                }
              }
            })
          } catch (error) {
            // Isolate an unexpected task failure so the rest of the batch still finishes and records.
            const aborted = signal.aborted
            const finishedAt = new Date().toISOString()
            const detail = error instanceof Error ? error.message : String(error)
            const message = aborted
              ? '已取消本次签到'
              : detail === 'CANCELLED'
                ? '任务在执行中被中断，请确认站点状态'
                : `任务执行异常：${detail}`
            result = {
              siteId: site.id,
              siteName: site.name,
              accountId: account?.id,
              accountLabel: account?.label,
              authType: effectiveAuthType,
              status: aborted ? 'cancelled' : 'failed',
              message,
              startedAt: taskStartedAt,
              finishedAt,
              durationMs: Date.now() - taskStartedMs,
              submitted: trial || shouldReconcile,
              businessRejected: trial,
              logs: [
                {
                  timestamp: finishedAt,
                  level: 'error',
                  phase: aborted ? 'cancelled' : 'failed',
                  message
                }
              ]
            }
          } finally {
            activeTasks.delete(ledgerKey)
            if (this.activeRun.cfManualSiteId === site.id) {
              this.activeRun.cfManualSiteId = undefined
              this.activeRun.cfManualSiteName = undefined
              this.activeRun.cfManualMessage = undefined
            }
            syncActiveSummary()
          }

          if (
            (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') &&
            result.status === 'auth_required'
          ) {
            authBlockedSiteProviders.add(`${site.id}::${effectiveAuthType}`)
          }
          if (
            result.status !== 'auth_required' &&
            result.status !== 'cancelled' &&
            (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') &&
            !authBlockedSiteProviders.has(`${site.id}::${effectiveAuthType}`) &&
            !this.hasAuthRequiredSibling(site, effectiveAuthType, account?.id, today)
          ) {
            this.activeRun.skippedByProvider[effectiveAuthType] = this.activeRun.skippedByProvider[
              effectiveAuthType
            ].filter((id) => id !== site.id)
            if (this.activeRun.skippedByProvider[effectiveAuthType].length === 0) {
              this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
                (p) => p !== effectiveAuthType
              )
            }
          }

          if (trial) {
            if (
              result.status === 'success' &&
              result.submitted &&
              (result.verification === 'action_verified' ||
                result.verification === 'balance_verified')
            ) {
              const changedSite = this.repo.setTrialState(site, 'verified')
              if (changedSite) this.emit({ type: 'state', changedSite })
            } else if (result.status === 'failed' && !result.submitted) {
              result.status = 'need_manual'
              result.message = '候选规则未通过，转人工。' + result.message
            }
          }
          const state = attemptState(todayLedger[ledgerKey], result, trigger, signal.aborted)
          Object.assign(result, state)
          if (
            result.status === 'need_manual' ||
            result.status === 'unverified' ||
            (result.status === 'interrupted' && (shouldReconcile || result.deferredUrl))
          ) {
            const item: ManualQueueItem = {
              siteId: site.id,
              siteName: site.name,
              accountId: account?.id,
              accountLabel: account?.label,
              partition: result.deferredPartition || getPartitionForSite(site, account),
              url: result.deferredUrl || site.checkinUrl || site.siteUrl,
              reason: result.message,
              stage: state.submitted ? 'after_submit' : 'before_submit',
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
            this.activeRun.manualQueue = this.activeRun.manualQueue.filter(
              (q) => !(q.siteId === site.id && q.accountId === account?.id)
            )
          }

          const dailyStatusPatch = this.repo.setSiteDailyStatusPatch(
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
              ...state,
              verification: result.verification
            },
            ledgerKey,
            { deferFlush: isBatchTrigger }
          )

          this.emit({
            type: 'site_status',
            siteId: site.id,
            status: result.status,
            message: result.message,
            dailyStatusPatch,
            activeRun: this.getActiveRun()
          })

          // Persist durable progress in a single ~200B WAL append; full JSON compaction runs once at batch end.
          await this.repo
            .recordTaskCompletedAsync(
              runId,
              ledgerKey,
              today,
              dailyStatusPatch,
              this.activeRun.manualQueue
            )
            .catch(() => {})
          return result
        }
      })

      for (const res of poolResults) {
        if (res) results.push(res)
      }
      if (providerPromises.size > 0) {
        await Promise.allSettled([...providerPromises.values()])
      }

      if (signal.aborted) {
        for (const task of tasks) {
          const entry = this.repo.getDailyStatus(today)[task.ledgerKey]
          if (entry?.nextRetryAt || entry?.recoveryReason === 'identity') {
            this.repo.setSiteDailyStatusPatch(
              { ...entry, nextRetryAt: undefined, identityRetried: true },
              task.ledgerKey,
              { deferFlush: true }
            )
          }
        }
      }
      if (!settings.notifyExceptionsOnly && failedProviders.size > 0 && totalSkippedForAuth > 0) {
        this.notifier?.onAuthExpired([...failedProviders], totalSkippedForAuth)
      }

      if (!settings.notifyExceptionsOnly && newlyQueuedManual.length > 0) {
        this.notifier?.onManualQueueSummary?.(newlyQueuedManual)
      }

      const runRecord: RunRecord = {
        id: runId,
        appVersion: version,
        autoTargets:
          trigger === 'auto_retry'
            ? tasks
                .filter(
                  (t) =>
                    ledger[t.ledgerKey]?.scheduledOrigin && isAutomatedCheckin(t.site, t.account)
                )
                .map((t) => t.ledgerKey)
            : trigger === 'scheduled' || trigger === 'catchup'
              ? tasks.filter((t) => isAutomatedCheckin(t.site, t.account)).map((t) => t.ledgerKey)
              : undefined,
        trigger,
        date: today,
        startedAt,
        finishedAt: new Date().toISOString(),
        results
      }
      this.repo.addRun(runRecord)
      await this.repo.flushAsync()
      await this.repo.setRecoveryStateAsync({
        runId,
        trigger,
        date: today,
        startedAt,
        targets: [],
        completedKeys: [],
        manualQueue: this.activeRun.manualQueue
      })
      await this.repo.clearRunWalAsync()

      // Auto-pause sites that suffer a provider-side OAuth client fault (e.g. unauthorized_client) on 3 consecutive days
      this.autoPauseConsecutiveSiteFaults(results, today)

      this.notifier?.onRunComplete(runRecord)

      return runRecord
    } finally {
      this.activeRun.running = false
      this.activeRun.cancelling = false
      this.activeRun.activeSiteIds = undefined
      if (signal.aborted) {
        await this.repo
          .updateRecoveryStateAsync(runId, (recovery) => ({
            ...recovery,
            targets: [],
            completedKeys: [],
            manualQueue: this.activeRun.manualQueue
          }))
          .catch(() => {})
        await this.repo.clearRunWalAsync().catch(() => {})
      }
      this.activeRun.activeSiteNames = undefined
      this.activeRun.currentSiteId = undefined
      this.activeRun.currentSiteName = undefined
      this.activeRun.currentStatus = undefined
      this.activeRun.cfManualSiteId = undefined
      this.activeRun.cfManualSiteName = undefined
      this.activeRun.cfManualMessage = undefined
      this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
        (p) => this.activeRun.skippedByProvider[p].length > 0 && !failedProviders.has(p)
      )
      this.abortController = null
      this.repo.flushDailyAsync()

      const latestRun = this.repo.getRuns()[0]
      this.emit({
        type: 'run_finished',
        activeRun: this.getActiveRun(),
        dailyStatus: this.repo.getDailyStatus(today),
        runRecord: latestRun?.id === runId ? latestRun : undefined
      })
      this.notifyIdleWaiters()
    }
  }
}
