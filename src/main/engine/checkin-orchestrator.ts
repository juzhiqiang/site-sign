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
  countConsecutiveSiteFaultDays,
  hasAutoCheckinTarget,
  isHttpOrHttpsUrl
} from '../../shared/site-utils'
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
    this.activeRun.manualQueue = this.repo.getRecoveryState()?.manualQueue ?? []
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

  async waitForIdle(): Promise<void> {
    if (!this.activeRun.running) return
    await new Promise<void>((resolve, reject) => {
      const onIdle = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.idleWaiters.delete(onIdle)
        reject(new Error('任务尚未取消，请稍后重试退出'))
      }, 30_000)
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
        (account) => account.id === accountId && account.enabled && account.authType !== 'manual'
      )
    )
      throw new Error('账号不存在、已停用或需要手动签到')
    return await this.runSites([site], 'manual_single', {
      resetSkipped: false,
      resetManualQueue: false,
      ledgerKeys: new Set([siteId + '::' + accountId])
    })
  }

  async resumeInterrupted(): Promise<RunRecord | null> {
    const recovery = this.repo.getRecoveryState()
    if (!recovery?.targets.length || this.activeRun.running) return null
    const completed = new Set(recovery.completedKeys)
    const priorLedger = this.repo.getDailyStatus(recovery.date)
    const reconcileKeys = new Set(
      recovery.targets
        .filter((target) => {
          const key = target.accountId ? target.siteId + '::' + target.accountId : target.siteId
          return (
            target.phase === 'started' ||
            (!target.phase &&
              ['checking_in', 'logging_in', 'navigating', 'interrupted', 'unverified'].includes(
                priorLedger[key]?.status ?? 'idle'
              ))
          )
        })
        .map((target) =>
          target.accountId ? target.siteId + '::' + target.accountId : target.siteId
        )
    )
    const recoveryBaselines = new Map(
      recovery.targets.map((target) => [
        target.accountId ? target.siteId + '::' + target.accountId : target.siteId,
        target.balanceBefore
      ])
    )
    const ledgerKeys = new Set(
      recovery.targets
        .map((target) =>
          target.accountId ? target.siteId + '::' + target.accountId : target.siteId
        )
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

  /**
   * Dry-run a site configuration in a visible runner window without mutating
   * sites.json, daily-status.json, or runs.json.
   */
  async dryRunSite(input: SiteUpsertInput): Promise<SiteRunResult> {
    const startedAt = new Date().toISOString()
    const siteId = input.id?.trim() || 'dry-run-temp'
    const siteName = input.name?.trim() || '试运行站点'

    const makeImmediateResult = (
      status: SiteRunStatus,
      message: string,
      authType: SiteConfig['authType'] = input.authType
    ): SiteRunResult => {
      const nowIso = new Date().toISOString()
      return {
        siteId,
        siteName,
        authType,
        status,
        message,
        startedAt,
        finishedAt: nowIso,
        durationMs: 0,
        logs: [
          {
            timestamp: nowIso,
            level: status === 'failed' ? 'error' : 'warn',
            phase: status,
            message
          }
        ]
      }
    }

    if (this.activeRun.running) {
      return makeImmediateResult('failed', '当前已有签到任务正在执行，请等待完成后再试运行')
    }

    const trimmedSiteUrl = (input.siteUrl ?? '').trim()
    if (!isHttpOrHttpsUrl(trimmedSiteUrl)) {
      return makeImmediateResult('failed', '站点主地址必须为有效的 http:// 或 https:// URL')
    }
    const trimmedLoginUrl = input.loginUrl?.trim() || undefined
    if (trimmedLoginUrl && !isHttpOrHttpsUrl(trimmedLoginUrl)) {
      return makeImmediateResult('failed', '登录页地址必须为有效的 http:// 或 https:// URL')
    }
    const trimmedCheckinUrl = input.checkinUrl?.trim() || undefined
    if (trimmedCheckinUrl && !isHttpOrHttpsUrl(trimmedCheckinUrl)) {
      return makeImmediateResult('failed', '签到页地址必须为有效的 http:// 或 https:// URL')
    }

    const normalizedAccounts: SiteAccount[] | undefined = input.accounts
      ? input.accounts
          .filter((a) => a && typeof a.label === 'string' && a.label.trim().length > 0)
          .map((a, idx) => ({
            id: a.id || `dry-run-acct-${idx + 1}`,
            label: a.label.trim(),
            authType: a.authType,
            partition: a.partition?.trim() || undefined,
            enabled: a.enabled ?? true,
            username: a.username?.trim() || undefined,
            oauthButtonSelector: a.oauthButtonSelector?.trim() || undefined,
            oauthButtonText: a.oauthButtonText?.trim() || undefined
          }))
      : undefined

    const activeAutoAccountInput = input.accounts?.find(
      (a) => a && a.label.trim().length > 0 && (a.enabled ?? true) && a.authType !== 'manual'
    )
    const activeAutoAccount = activeAutoAccountInput
      ? normalizedAccounts?.find(
          (a) =>
            (activeAutoAccountInput.id && a.id === activeAutoAccountInput.id) ||
            a.label === activeAutoAccountInput.label.trim()
        )
      : undefined

    const effectiveAuthType = activeAutoAccount?.authType ?? input.authType
    if (effectiveAuthType === 'manual') {
      return makeImmediateResult(
        'failed',
        '纯手动打开站点无需自动试运行，请保存后直接通过内置浏览器打开'
      )
    }

    const { password: rawInputPassword, clearPassword, ...restLoginRule } = input.loginRule
    const sessionScope =
      input.authType === 'linuxdo' || input.authType === 'github'
        ? 'shared'
        : (input.sessionScope ?? 'shared')

    const tempSite: SiteConfig = {
      id: siteId,
      name: siteName,
      siteUrl: trimmedSiteUrl,
      loginUrl: trimmedLoginUrl,
      checkinUrl: trimmedCheckinUrl,
      authType: input.authType,
      enabled: input.enabled,
      sessionScope,
      partition: input.partition?.trim() || undefined,
      cfAutoWaitSeconds: input.cfAutoWaitSeconds,
      notes: input.notes?.trim() || undefined,
      loginRule: {
        ...restLoginRule
      },
      checkinRule: {
        ...input.checkinRule,
        successKeywords: (input.checkinRule.successKeywords ?? [])
          .map((k) => k.trim())
          .filter(Boolean),
        alreadySignedKeywords: (input.checkinRule.alreadySignedKeywords ?? [])
          .map((k) => k.trim())
          .filter(Boolean),
        failureKeywords: (input.checkinRule.failureKeywords ?? [])
          .map((k) => k.trim())
          .filter(Boolean)
      },
      accounts:
        normalizedAccounts && normalizedAccounts.length > 0 ? normalizedAccounts : undefined,
      rules: input.rules ? { ...input.rules } : undefined,
      verify: input.verify ? { ...input.verify } : undefined,
      challenge: input.challenge ? { ...input.challenge } : undefined,
      steps:
        input.steps && input.steps.length > 0 ? input.steps.map((st) => ({ ...st })) : undefined,
      createdAt: startedAt,
      updatedAt: startedAt
    }

    const settings = this.repo.getSettings()
    const displayName = activeAutoAccount ? `${siteName} (${activeAutoAccount.label})` : siteName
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
      let resolvedPassword: string | undefined
      if (effectiveAuthType === 'password') {
        if (activeAutoAccountInput) {
          if (activeAutoAccountInput.clearPassword) {
            resolvedPassword = ''
          } else if (
            typeof activeAutoAccountInput.password === 'string' &&
            activeAutoAccountInput.password.length > 0
          ) {
            resolvedPassword = activeAutoAccountInput.password
          } else if (input.id && activeAutoAccountInput.id) {
            resolvedPassword = await this.repo.decryptSitePasswordAsync(
              input.id,
              activeAutoAccountInput.id
            )
          }
        } else {
          if (clearPassword) {
            resolvedPassword = ''
          } else if (typeof rawInputPassword === 'string' && rawInputPassword.length > 0) {
            resolvedPassword = rawInputPassword
          } else if (input.id) {
            resolvedPassword = await this.repo.decryptSitePasswordAsync(input.id)
          }
        }
      }

      if (signal.aborted) return makeImmediateResult('cancelled', '已取消试运行')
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

        if (signal.aborted) return makeImmediateResult('cancelled', '已取消试运行')
        if (identityState.status !== 'authenticated') {
          return makeImmediateResult(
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
      trigger === 'recovery'
    const ledger = this.repo.getDailyStatus(today)
    const tasks = this.expandTasks(sites).filter(
      (task) =>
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
          (trigger !== 'recovery' &&
            ['unverified', 'interrupted'].includes(ledger[task.ledgerKey]?.status ?? 'idle'))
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

      if (neededProviders.size > 0 && !signal.aborted) {
        const providerList = [...neededProviders]
        const labels = providerList
          .map((p) => (p === 'linuxdo' ? 'Linux.do' : 'GitHub'))
          .join(' & ')
        this.activeRun.currentStatus = 'checking_auth'
        this.activeRun.currentSiteName = `预检 ${labels} 登录状态`
        this.emit({ type: 'state', activeRun: this.getActiveRun() })

        const isScheduled = trigger === 'scheduled' || trigger === 'catchup'
        await Promise.all(
          providerList.map(async (provider) => {
            if (signal.aborted) return
            const state = await this.identity.checkProvider(provider, {
              force: isScheduled,
              cacheMs: trigger === 'manual_single' ? 5 * 60_000 : 90_000,
              cfAutoWaitSeconds: settings.cfAutoWaitSeconds,
              cfManualTimeoutSeconds: settings.cfManualTimeoutSeconds,
              autoHideAfterCf: settings.autoHideAfterCf,
              alwaysShowWindow: settings.showRunnerWindowAlways,
              signal
            })
            if (signal.aborted) return

            const isAuthed = state.status === 'authenticated'
            providerValidity[provider] = isAuthed
            if (!isAuthed) {
              failedProviders.add(provider)
            } else {
              this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
                (p) => p !== provider
              )
            }
          })
        )
      }

      // 2. Process sites x accounts with conflict-aware concurrency
      //    (distinct hosts & distinct session partitions may run concurrently up to batchConcurrency;
      //     same host or same partition strictly serialize)
      const maxConcurrency = isBatchTrigger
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
        maxConcurrency,
        getConflictKeys: (task) => getTaskConflictKeys(task.site, task.account),
        shouldPauseDispatch: () => Boolean(this.activeRun.cfManualSiteId),
        signal,
        worker: async (task): Promise<SiteRunResult> => {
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

            const dailyStatusPatch = this.repo.setSiteDailyStatusPatch(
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
            isBatchTrigger && (site.challenge?.deferToManualQueue ?? settings.deferCfToManualQueue)

          let result: SiteRunResult
          const shouldReconcile =
            options.reconcileKeys?.has(ledgerKey) ||
            (trigger !== 'recovery' &&
              ['unverified', 'interrupted'].includes(todayLedger[ledgerKey]?.status ?? 'idle'))
          try {
            await this.repo.updateRecoveryStateAsync(runId, (checkpoint) => {
              let changed = false
              const targets = checkpoint.targets.map((target) => {
                const targetKey = target.accountId
                  ? target.siteId + '::' + target.accountId
                  : target.siteId
                if (targetKey === ledgerKey && target.phase !== 'started') {
                  changed = true
                  return { ...target, phase: 'started' as const }
                }
                return target
              })
              return changed ? { ...checkpoint, targets } : checkpoint
            })
            result = await this.runner.executeAutoSite({
              site,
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
                  .updateRecoveryStateAsync(runId, (balanceCheckpoint) => {
                    let changed = false
                    const targets = balanceCheckpoint.targets.map((target) => {
                      const targetKey = target.accountId
                        ? target.siteId + '::' + target.accountId
                        : target.siteId
                      if (targetKey === ledgerKey && target.balanceBefore !== balanceBefore) {
                        changed = true
                        return { ...target, balanceBefore }
                      }
                      return target
                    })
                    return changed ? { ...balanceCheckpoint, targets } : balanceCheckpoint
                  })
                  .catch(() => {})
              },
              evidenceDir: this.repo.getEvidenceDir(),
              deferToManualQueue: shouldDeferManual,
              otherAccountPartitions: task.otherAccountPartitions,
              cachedNewApiUserId: this.repo.getCachedNewApiUserId(ledgerKey),
              onNewApiUserIdDiscovered: (userId) => {
                this.repo.setCachedNewApiUserId(ledgerKey, userId)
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
            result.status !== 'auth_required' &&
            result.status !== 'cancelled' &&
            (effectiveAuthType === 'linuxdo' || effectiveAuthType === 'github') &&
            !authBlockedSiteProviders.has(`${site.id}::${effectiveAuthType}`)
          ) {
            this.activeRun.skippedByProvider[effectiveAuthType] =
              this.activeRun.skippedByProvider[effectiveAuthType].filter((id) => id !== site.id)
            if (this.activeRun.skippedByProvider[effectiveAuthType].length === 0) {
              this.activeRun.readyToResumeProviders = this.activeRun.readyToResumeProviders.filter(
                (p) => p !== effectiveAuthType
              )
            }
          }

          if (
            result.status === 'need_manual' ||
            (shouldReconcile && result.status === 'interrupted')
          ) {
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

          // The ledger must survive a crash before the checkpoint excludes this target.
          await this.repo.flushDailyOnlyAsync()
          await this.repo.updateRecoveryStateAsync(runId, (checkpoint) => ({
            ...checkpoint,
            completedKeys: [...new Set([...checkpoint.completedKeys, ledgerKey])],
            manualQueue: this.activeRun.manualQueue
          }))
          return result
        }
      })

      for (const res of poolResults) {
        if (res) results.push(res)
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
