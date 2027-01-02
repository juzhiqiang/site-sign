import {
  canUpdateWorkflowOrigin,
  rebaseSiteUrl,
  rebaseWorkflow
} from '../../shared/workflow-origin'
import crypto from 'crypto'
import { lessonUrl } from '../../shared/guided'
import { validateWorkflows, type WorkflowSet } from '../../shared/workflows'
import { validateResourceEdit } from '../../shared/resources'
import path from 'path'
import { redactSecrets } from '../../shared/backup-utils'
import { formatLocalDate } from '../../shared/date'
import { normalizePromptTags, sortPrompts } from '../../shared/prompt-utils'
import {
  aggregateSiteDailyStatus,
  collectPartitionsFromSites,
  formatLedgerKey,
  isHttpOrHttpsUrl,
  normalizeUrlForDedup
} from '../../shared/site-utils'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type BackupConflictPolicy,
  type BackupPreview,
  type LearnedFastPath,
  type ManualQueueItem,
  type PromptItem,
  type PromptUpsertInput,
  type ResourceEdit,
  type ResourceProfile,
  type RunRecord,
  type RunRecoveryState,
  type SiteConfig,
  type SiteDailyStatus,
  type SiteUpsertInput
} from '../../shared/types'
import {
  validatePromptInput,
  validateSettingsPatch,
  validateSiteInput
} from '../../shared/validation-utils'
import {
  pruneOrphanedEvidenceAsync as pruneOrphanedEvidenceFilesAsync,
  pruneOrphanedEvidenceSync,
  readEvidenceImageDataUrlAsync as readEvidenceDataUrlAsync
} from './evidence-store'
import {
  ensureDir,
  flushPendingJsonWrites,
  getJsonStoreWarnings,
  readJsonFile,
  writeJsonAtomic,
  writeJsonAtomicAsync
} from './json-store'
import { appendRunWalEntry, clearRunWalFile, clearRunWalFileSync, replayRunWal } from './run-wal'
import { createElectronSecretCipher, type SecretCipher } from './secrets'
import {
  isDailyStore,
  isMigrationCheckpoint,
  isRecoveryState,
  isStoredPrompts,
  isStoredRuns,
  isStoredSettings,
  isStoredSites,
  parseRepositoryBackup,
  safeTemplateSource,
  type MigrationCheckpoint
} from './storage-validators'

interface DailyStatusStore {
  byDate: Record<string, Record<string, SiteDailyStatus>>
  lastScheduledKeys: string[]
  newApiUserIds?: Record<string, string>
  learnedFastPaths?: Record<string, LearnedFastPath>
}

const MAX_RUNS = 300
const MAX_LOGS_PER_SITE_RESULT = 80
const MAX_LOG_MESSAGE_LENGTH = 500
const SNAPSHOT_FULL_LOGS_RUNS = 20

export class AppRepository {
  private readonly dataDir: string
  private readonly evidenceDir: string
  private readonly sitesPath: string
  private readonly promptsPath: string
  private readonly settingsPath: string
  private readonly dailyPath: string
  private readonly runsPath: string
  private readonly walPath: string
  private readonly cipher: SecretCipher

  private sites: SiteConfig[] = []
  private prompts: PromptItem[] = []
  private settings: AppSettings = { ...DEFAULT_SETTINGS }
  private dailyStore: DailyStatusStore = { byDate: {}, lastScheduledKeys: [] }
  private runs: RunRecord[] = []
  private dailyFlushTimer: NodeJS.Timeout | null = null
  private dailyDirty = false
  private runsDirty = false
  private dailyRevision = 0
  private runsRevision = 0
  private dailyInFlightRevision = 0
  private runsInFlightRevision = 0
  private dailyInFlightPromise: Promise<void> | null = null
  private recovery?: RunRecoveryState
  private storageWarnings: string[] = []

  constructor(dataDir: string, cipher?: SecretCipher) {
    this.dataDir = dataDir
    this.evidenceDir = path.join(dataDir, 'evidence')
    this.sitesPath = path.join(dataDir, 'sites.json')
    this.promptsPath = path.join(dataDir, 'prompts.json')
    this.settingsPath = path.join(dataDir, 'settings.json')
    this.dailyPath = path.join(dataDir, 'daily-status.json')
    this.runsPath = path.join(dataDir, 'runs.json')
    this.walPath = path.join(dataDir, 'run-journal.wal')
    this.cipher = cipher ?? createElectronSecretCipher(dataDir)
    ensureDir(this.dataDir)
    this.loadAll()
  }

  private loadAll(): void {
    this.sites = readJsonFile<SiteConfig[]>(this.sitesPath, [], isStoredSites)
    this.prompts = sortPrompts(readJsonFile<PromptItem[]>(this.promptsPath, [], isStoredPrompts))
    const savedSettings = readJsonFile<Partial<AppSettings>>(
      this.settingsPath,
      {},
      isStoredSettings
    )
    this.settings = { ...DEFAULT_SETTINGS, ...savedSettings }
    const savedDaily = readJsonFile<Partial<DailyStatusStore>>(this.dailyPath, {}, isDailyStore)
    this.dailyStore = {
      byDate: savedDaily.byDate ?? {},
      lastScheduledKeys: savedDaily.lastScheduledKeys ?? [],
      newApiUserIds: savedDaily.newApiUserIds ?? {},
      learnedFastPaths: savedDaily.learnedFastPaths ?? {}
    }
    this.runs = readJsonFile<RunRecord[]>(this.runsPath, [], isStoredRuns)
    this.recovery =
      readJsonFile<RunRecoveryState | null | undefined>(
        path.join(this.dataDir, 'recovery.json'),
        undefined,
        isRecoveryState
      ) ?? undefined
    const walReplay = replayRunWal(this.walPath, this.dailyStore, this.recovery)
    if (walReplay.replayedDaily) {
      writeJsonAtomic(this.dailyPath, this.dailyStore, true, true)
      this.dailyRevision += 1
      this.dailyInFlightRevision = this.dailyRevision
    }
    if (walReplay.replayedRecovery && this.recovery) {
      writeJsonAtomic(path.join(this.dataDir, 'recovery.json'), this.recovery, true, true)
    }
    if (walReplay.replayedDaily || walReplay.replayedRecovery) {
      clearRunWalFileSync(this.walPath)
    }
    const checkpoint = readJsonFile<MigrationCheckpoint | undefined>(
      path.join(this.dataDir, 'migration-checkpoint.json'),
      undefined,
      isMigrationCheckpoint
    )
    if (checkpoint?.pending) {
      this.sites = checkpoint.sites
      this.settings = { ...DEFAULT_SETTINGS, ...checkpoint.settings }
      writeJsonAtomic(this.sitesPath, this.sites, false, true)
      if (checkpoint.prompts !== undefined) {
        this.prompts = sortPrompts(checkpoint.prompts)
        writeJsonAtomic(this.promptsPath, this.prompts, false, true)
      }
      writeJsonAtomic(this.settingsPath, this.settings, false, true)
      writeJsonAtomic(
        path.join(this.dataDir, 'migration-checkpoint.json'),
        {
          ...checkpoint,
          pending: false
        },
        false,
        true
      )
      this.storageWarnings.push('上次配置迁移未完成，已恢复迁移前检查点')
    }
    this.pruneOldRecords(false)
    // Defer orphaned evidence cleanup on startup so cold boot never blocks on readdirSync.
    void this.pruneOrphanedEvidenceAsync()
  }

  private sanitizeSiteForRenderer(site: SiteConfig): SiteConfig {
    const { encryptedPassword, ...safeLoginRule } = site.loginRule
    return {
      ...site,
      template: site.template ? safeTemplateSource(site.template) : undefined,
      loginRule: {
        ...safeLoginRule,
        hasPassword: Boolean(encryptedPassword)
      },
      accounts: site.accounts?.map((acct) => {
        const { encryptedPassword: acctEnc, ...safeAcct } = acct
        return {
          ...safeAcct,
          hasPassword: Boolean(acctEnc)
        }
      })
    }
  }

  getSitesReadonly(): readonly SiteConfig[] {
    return this.sites
  }

  getSitesRaw(): SiteConfig[] {
    return this.sites.map((s) => ({
      ...s,
      loginRule: {
        ...s.loginRule,
        preLoginSteps: s.loginRule.preLoginSteps
          ? s.loginRule.preLoginSteps.map((st) => ({ ...st }))
          : undefined
      },
      checkinRule: { ...s.checkinRule },
      accounts: s.accounts?.map((a) => ({ ...a })),
      rules: s.rules ? { ...s.rules } : undefined,
      verify: s.verify ? { ...s.verify } : undefined,
      challenge: s.challenge ? { ...s.challenge } : undefined,
      steps: s.steps ? s.steps.map((st) => ({ ...st })) : undefined
    }))
  }

  getSitesForRenderer(): SiteConfig[] {
    return this.sites.map((s) => this.sanitizeSiteForRenderer(s))
  }

  getSiteByIdRaw(siteId: string): SiteConfig | undefined {
    const found = this.sites.find((s) => s.id === siteId)
    if (!found) return undefined
    return {
      ...found,
      loginRule: {
        ...found.loginRule,
        preLoginSteps: found.loginRule.preLoginSteps
          ? found.loginRule.preLoginSteps.map((st) => ({ ...st }))
          : undefined
      },
      checkinRule: { ...found.checkinRule },
      accounts: found.accounts?.map((a) => ({ ...a })),
      rules: found.rules ? { ...found.rules } : undefined,
      verify: found.verify ? { ...found.verify } : undefined,
      challenge: found.challenge ? { ...found.challenge } : undefined,
      steps: found.steps ? found.steps.map((st) => ({ ...st })) : undefined
    }
  }

  private buildSiteRecord(
    input: SiteUpsertInput,
    existing: SiteConfig | undefined,
    preparedPasswords?: { site?: string; accounts: Array<string | undefined> }
  ): SiteConfig {
    validateSiteInput(input)
    const template = input.template !== undefined ? safeTemplateSource(input.template) : undefined
    const trimmedSiteUrl = input.siteUrl.trim()
    if (!isHttpOrHttpsUrl(trimmedSiteUrl)) {
      throw new Error('站点主地址必须为有效的 http:// 或 https:// URL')
    }
    const trimmedLoginUrl = input.loginUrl?.trim() || undefined
    if (trimmedLoginUrl && !isHttpOrHttpsUrl(trimmedLoginUrl)) {
      throw new Error('登录页地址必须为有效的 http:// 或 https:// URL')
    }
    const trimmedCheckinUrl = input.checkinUrl?.trim() || undefined
    if (trimmedCheckinUrl && !isHttpOrHttpsUrl(trimmedCheckinUrl)) {
      throw new Error('签到页地址必须为有效的 http:// 或 https:// URL')
    }

    const now = new Date().toISOString()
    const { password, clearPassword, ...restLoginRule } = input.loginRule
    let encryptedPassword = existing?.loginRule.encryptedPassword
    if (clearPassword || input.authType !== 'password') {
      encryptedPassword = undefined
    } else if (typeof password === 'string' && password.length > 0) {
      encryptedPassword = preparedPasswords?.site ?? this.cipher.encrypt(password)
    }

    const sessionScope =
      input.authType === 'linuxdo' || input.authType === 'github'
        ? 'shared'
        : (input.sessionScope ?? 'shared')

    // Match the same URL identity used for import dedup so trailing slashes or
    // letter case differences never silently discard local workflows or resources.
    const sameSiteAddress =
      Boolean(existing) &&
      normalizeUrlForDedup(existing!.siteUrl) === normalizeUrlForDedup(trimmedSiteUrl)

    const existingAccounts = existing?.accounts ?? []
    const normalizedAccounts = input.accounts
      ? input.accounts
          .filter((a) => a && typeof a.label === 'string' && a.label.trim().length > 0)
          .map((a, index) => {
            const acctId = a.id || crypto.randomUUID()
            const prev = existingAccounts.find((ea) => ea.id === acctId)
            let acctEncrypted = prev?.encryptedPassword
            if (a.clearPassword || a.authType !== 'password') {
              acctEncrypted = undefined
            } else if (typeof a.password === 'string' && a.password.length > 0) {
              acctEncrypted = preparedPasswords?.accounts[index] ?? this.cipher.encrypt(a.password)
            }
            return {
              id: acctId,
              workflows: sameSiteAddress ? prev?.workflows : undefined,
              resource:
                sameSiteAddress && prev?.username === (a.username?.trim() || undefined)
                  ? prev?.resource
                  : undefined,
              label: a.label.trim(),
              authType: a.authType,
              partition: a.partition?.trim() || undefined,
              enabled: a.enabled ?? true,
              username: a.username?.trim() || undefined,
              encryptedPassword: acctEncrypted,
              oauthButtonSelector: a.oauthButtonSelector?.trim() || undefined,
              oauthButtonText: a.oauthButtonText?.trim() || undefined
            }
          })
      : undefined

    return {
      id: existing?.id ?? crypto.randomUUID(),
      workflows: sameSiteAddress && !input.accounts?.length ? existing?.workflows : undefined,
      resource:
        sameSiteAddress &&
        existing?.loginRule.username === restLoginRule.username &&
        !input.accounts?.length
          ? existing?.resource
          : undefined,
      name: input.name.trim(),
      siteUrl: trimmedSiteUrl,
      loginUrl: trimmedLoginUrl,
      checkinUrl: trimmedCheckinUrl,
      authType: input.authType,
      enabled: input.enabled,
      autoCheckin: input.autoCheckin === false ? false : undefined,
      sessionScope: input.authType === 'session' ? 'isolated' : sessionScope,
      partition: input.partition?.trim() || undefined,
      cfAutoWaitSeconds: input.cfAutoWaitSeconds,
      notes: input.notes?.trim() || undefined,
      template,
      loginRule: {
        ...restLoginRule,
        preLoginSteps:
          restLoginRule.preLoginSteps && restLoginRule.preLoginSteps.length > 0
            ? restLoginRule.preLoginSteps.map((st) => ({ ...st }))
            : undefined,
        encryptedPassword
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
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }
  }

  updateWorkflowOrigin(siteId: string, origin: string): SiteConfig {
    const index = this.sites.findIndex((s) => s.id === siteId)
    const site = this.sites[index]
    if (!site || !canUpdateWorkflowOrigin(site.siteUrl, origin)) throw Error('站点地址变更无效')
    // A normal upsert intentionally clears workflows on a URL change. This path
    // preserves the original record and commits all owners in one atomic write.
    const next = structuredClone(site)
    const move = (raw: string) => rebaseSiteUrl(raw, site.siteUrl, origin)
    next.siteUrl = move(site.siteUrl)
    if (new URL(next.siteUrl).origin !== origin) throw Error('站点地址格式无效')
    if (next.loginUrl) next.loginUrl = move(next.loginUrl)
    if (next.rules?.logoutUrl) next.rules.logoutUrl = move(next.rules.logoutUrl)
    for (const step of next.loginRule.preLoginSteps ?? []) {
      if (step.type === 'goto') step.url = move(step.url)
    }
    for (const config of [next, next.previousRule]) {
      if (!config) continue
      if (config.checkinUrl) config.checkinUrl = move(config.checkinUrl)
      if (config.verify?.url) config.verify.url = move(config.verify.url)
      const rule = config.checkinRule
      if (rule.fetchUrl) rule.fetchUrl = move(rule.fetchUrl)
      if (rule.statusQuery) rule.statusQuery.url = move(rule.statusQuery.url)
      for (const step of config.steps ?? []) {
        if (step.type === 'goto' || step.type === 'fetch') step.url = move(step.url)
      }
    }
    for (const owner of [next, ...(next.accounts ?? [])]) {
      if (!owner.workflows) continue
      owner.workflows = rebaseWorkflow(owner.workflows, site.siteUrl, origin)
      validateWorkflows(owner.workflows, next.siteUrl, true, 'stored')
    }
    next.updatedAt = new Date().toISOString()
    if (!isStoredSites([next])) throw Error('更新后的站点配置无效，未保存更改')
    return this.commitSiteRecord(next, index)
  }

  saveWorkflows(siteId: string, accountId: string | undefined, input: WorkflowSet): SiteConfig {
    const site = this.sites.find((s) => s.id === siteId)
    if (!site) throw Error('站点不存在')
    const account = site.accounts?.find((a) => a.id === accountId)
    if (site.accounts?.length ? !account : accountId !== undefined) throw Error('请指定当前账号')
    validateWorkflows(input, site.siteUrl)
    const workflows = structuredClone(input)
    const record = account
      ? { ...site, accounts: site.accounts!.map((a) => (a === account ? { ...a, workflows } : a)) }
      : { ...site, workflows }
    record.updatedAt = new Date().toISOString()
    const next = this.sites.map((s) => (s === site ? record : s))
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return this.sanitizeSiteForRenderer(record)
  }

  editResource(
    siteId: string,
    accountId: string | undefined,
    edit: ResourceEdit,
    source: 'manual' | 'query' = 'manual'
  ): SiteConfig {
    validateResourceEdit(edit)
    const site = this.sites.find((s) => s.id === siteId)
    if (!site) throw new Error('站点不存在')
    const account = site.accounts?.find((a) => a.id === accountId)
    if (site.accounts?.length ? !account : accountId !== undefined)
      throw new Error('请指定正确账号')
    const previous = (account ?? site).resource
    const unit = edit.unit?.trim() || site.verify?.unitLabel?.trim() || undefined
    const resource: ResourceProfile = {
      label: edit.label?.trim() || undefined,
      low: edit.low,
      expiresOn: edit.expiresOn,
      unit,
      observation:
        edit.amount === undefined
          ? previous?.observation
          : edit.amount === null
            ? undefined
            : {
                source,
                unit,
                value: edit.amount,
                at: new Date().toISOString()
              }
    }
    const saved = account
      ? { ...site, accounts: site.accounts!.map((a) => (a === account ? { ...a, resource } : a)) }
      : { ...site, resource }
    const next = this.sites.map((s) => (s === site ? saved : s))
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return this.sanitizeSiteForRenderer(saved)
  }

  upsertSite(
    input: SiteUpsertInput,
    preparedPasswords?: { site?: string; accounts: Array<string | undefined> }
  ): SiteConfig {
    const existingIndex = input.id ? this.sites.findIndex((s) => s.id === input.id) : -1
    const existing = existingIndex >= 0 ? this.sites[existingIndex] : undefined
    const record = this.buildSiteRecord(input, existing, preparedPasswords)
    if (input.trialRequest) {
      const { action, accountId } = input.trialRequest
      if (
        !existing ||
        existing.checkinRule.mode !== 'manual' ||
        record.checkinRule.mode !== 'manual' ||
        record.siteUrl !== existing.siteUrl
      )
        throw new Error('仅支持原半自动站点')
      const guided = existing.authType === 'session' && !existing.accounts?.length
      if (action === 'stage') {
        if (guided) {
          if (
            record.authType !== 'session' ||
            record.accounts?.length ||
            record.partition !== existing.partition
          )
            throw new Error('请保持演示账号和会话不变')
          const start = lessonUrl(record.checkinUrl || record.siteUrl, record.siteUrl)
          if (!start) throw new Error('请选择本站签到页')
          record.checkinUrl = start
          record.autoCheckin = true
        }
        if (
          record.accounts?.length
            ? !record.accounts.some(
                (a) => a.id === accountId && a.enabled && a.authType !== 'manual'
              )
            : accountId !== undefined || record.authType === 'manual'
        )
          throw new Error('请先选择自动登录账号')
        const steps = (record.steps ?? []).filter((s) => s.type === 'click')
        if (
          !steps.length ||
          steps.length !== record.steps?.length ||
          steps.some((s) => !s.selector?.trim() && !s.text?.trim())
        )
          throw new Error('候选规则仅支持明确的签到点击')
        if (
          !record.verify?.enabled &&
          !record.checkinRule.successKeywords.length &&
          !record.checkinRule.statusQuery
        )
          throw new Error('需要成功提示、状态查询或验账')
        record.trial = { state: 'pending', date: formatLocalDate(), accountId, steps }
        record.steps = undefined
      } else if (action === 'approve') {
        if (existing.trial?.state !== 'verified') throw new Error('请先完成候选验证')
        Object.assign(record, existing, {
          trial: undefined,
          steps: existing.trial.steps,
          autoCheckin: guided ? true : existing.autoCheckin,
          updatedAt: record.updatedAt,
          checkinRule: { ...existing.checkinRule, mode: 'steps' }
        })
      } else {
        record.steps = undefined
        if (guided) record.autoCheckin = false
      }
    }
    return this.commitSiteRecord(record, existingIndex)
  }

  savePickedBalance(
    site: SiteConfig,
    accountId: string | undefined,
    selector: string,
    amount: number | undefined
  ): SiteConfig {
    const index = this.sites.indexOf(site)
    if (index < 0) throw new Error('配置已变化，请重新拾取')
    const account = site.accounts?.find((a) => a.id === accountId)
    if (site.accounts?.length ? !account : accountId !== undefined)
      throw new Error('请先打开具体账号再拾取')
    if (!selector.trim() || (amount !== undefined && !Number.isFinite(amount)))
      throw new Error('请重新拾取余额')
    const now = new Date().toISOString()
    const record: SiteConfig = {
      ...site,
      updatedAt: now,
      verify: {
        enabled: true,
        mode: 'dom_selector',
        selector,
        unitLabel: site.verify?.unitLabel,
        unitDivisor: site.verify?.mode === 'dom_selector' ? site.verify.unitDivisor : undefined,
        requirePositiveDelta: false
      }
    }
    if (amount !== undefined) {
      const profile = (account ?? site).resource
      const resource: ResourceProfile = {
        ...profile,
        observation: {
          source: 'picker',
          value: amount,
          at: now,
          unit: site.verify?.unitLabel || profile?.unit
        }
      }
      if (account)
        record.accounts = site.accounts!.map((a) => (a === account ? { ...a, resource } : a))
      else record.resource = resource
    }
    return this.commitSiteRecord(record, index)
  }

  private commitSiteRecord(record: SiteConfig, existingIndex: number): SiteConfig {
    const existing = this.sites[existingIndex]
    if (existing && existing.siteUrl === record.siteUrl) {
      const { checkinRule, steps, verify, checkinUrl } = existing
      const proof = this.runs.some(
        (run) =>
          run.trigger !== 'manual_mark' &&
          run.results.some(
            (r) =>
              r.siteId === existing.id &&
              r.startedAt >= existing.updatedAt &&
              r.status === 'success' &&
              (r.verification === 'action_verified' || r.verification === 'balance_verified')
          )
      )
      const prior = { checkinRule, steps, verify, checkinUrl }
      const changed =
        JSON.stringify(prior) !==
        JSON.stringify({
          checkinRule: record.checkinRule,
          steps: record.steps,
          verify: record.verify,
          checkinUrl: record.checkinUrl
        })
      record.previousRule =
        proof && changed && checkinRule.mode !== 'manual' ? prior : existing.previousRule
    }

    const nextSites = [...this.sites]
    if (existingIndex >= 0) {
      nextSites[existingIndex] = record
    } else {
      nextSites.push(record)
    }

    writeJsonAtomic(this.sitesPath, nextSites, false, true)
    this.sites = nextSites
    return this.sanitizeSiteForRenderer(record)
  }

  // Persist the reservation before interacting with the page. A crash must never re-arm a trial.
  setTrialState(site: SiteConfig, state: 'attempted' | 'verified'): SiteConfig | undefined {
    const current = this.sites.find((s) => s.id === site.id)
    if (
      !current?.trial ||
      current.updatedAt !== site.updatedAt ||
      current.trial.state !== (state === 'attempted' ? 'pending' : 'attempted')
    )
      return
    const saved = {
      ...current,
      autoCheckin:
        current.authType === 'session' && !current.accounts?.length ? false : current.autoCheckin,
      trial: { ...current.trial, state }
    }
    const next = this.sites.map((s) => (s === current ? saved : s))
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return this.sanitizeSiteForRenderer(saved)
  }

  async upsertSiteAsync(input: SiteUpsertInput): Promise<SiteConfig> {
    validateSiteInput(input)
    if (input.template !== undefined) safeTemplateSource(input.template)
    const encrypt = async (password?: string): Promise<string | undefined> =>
      password
        ? await (this.cipher.encryptAsync?.(password) ?? this.cipher.encrypt(password))
        : undefined
    const site = await encrypt(input.loginRule.password)
    const accounts = await Promise.all(
      (input.accounts ?? []).map((account) => encrypt(account.password))
    )
    return this.upsertSite(input, { site, accounts })
  }

  async decryptSitePasswordAsync(siteId: string, accountId?: string): Promise<string> {
    const site = this.sites.find((item) => item.id === siteId)
    const encoded = accountId
      ? site?.accounts?.find((account) => account.id === accountId)?.encryptedPassword
      : site?.loginRule.encryptedPassword
    if (!encoded) return ''
    try {
      return await (this.cipher.decryptAsync?.(encoded) ?? this.cipher.decrypt(encoded))
    } catch {
      this.storageWarnings.push('凭证解密失败，请重新配置账号密码')
      return ''
    }
  }

  getAllConfiguredPartitions(): string[] {
    return collectPartitionsFromSites(this.sites)
  }

  deleteSite(siteId: string): void {
    const next = this.sites.filter((s) => s.id !== siteId)
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    // Preserve user prompts when a linked site is removed by turning them into standalone global prompts
    if (this.prompts.some((p) => p.siteId === siteId)) {
      const nextPrompts = this.prompts.map((p) =>
        p.siteId === siteId ? { ...p, siteId: undefined } : p
      )
      writeJsonAtomic(this.promptsPath, nextPrompts, false, true)
      this.prompts = nextPrompts
    }
  }

  getPrompts(): PromptItem[] {
    return this.prompts.map((p) => ({
      ...p,
      tags: p.tags ? [...p.tags] : undefined
    }))
  }

  upsertPrompt(input: PromptUpsertInput): PromptItem {
    validatePromptInput(input)
    const now = new Date().toISOString()
    const existingIndex = input.id ? this.prompts.findIndex((p) => p.id === input.id) : -1
    const existing = existingIndex >= 0 ? this.prompts[existingIndex] : undefined
    const cleanTags = normalizePromptTags(input.tags)
    const trimmedSiteId = input.siteId?.trim() || undefined
    const validSiteId =
      trimmedSiteId && this.sites.some((s) => s.id === trimmedSiteId) ? trimmedSiteId : undefined

    const record: PromptItem = {
      id: existing?.id ?? crypto.randomUUID(),
      title: input.title.trim(),
      content: input.content.replace(/\r\n/g, '\n').trim(),
      tags: cleanTags.length > 0 ? cleanTags : undefined,
      pinned: input.pinned ? true : undefined,
      siteId: validSiteId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }

    const next = [...this.prompts]
    if (existingIndex >= 0) {
      next[existingIndex] = record
    } else {
      next.push(record)
    }
    const sorted = sortPrompts(next)
    writeJsonAtomic(this.promptsPath, sorted, false, true)
    this.prompts = sorted
    return { ...record, tags: record.tags ? [...record.tags] : undefined }
  }

  deletePrompt(promptId: string): void {
    const next = this.prompts.filter((p) => p.id !== promptId)
    if (next.length === this.prompts.length) return
    writeJsonAtomic(this.promptsPath, next, false, true)
    this.prompts = next
  }

  toggleSite(siteId: string, enabled: boolean): SiteConfig {
    const idx = this.sites.findIndex((s) => s.id === siteId)
    if (idx < 0) throw new Error(`站点不存在: ${siteId}`)
    const next = this.sites.map((site, index) =>
      index === idx ? { ...site, enabled, updatedAt: new Date().toISOString() } : site
    )
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return this.sanitizeSiteForRenderer(this.sites[idx])
  }

  toggleSiteAutoCheckin(siteId: string, autoCheckin: boolean): SiteConfig {
    const idx = this.sites.findIndex((s) => s.id === siteId)
    if (idx < 0) throw new Error(`站点不存在: ${siteId}`)
    const normalized = autoCheckin ? undefined : false
    const next = this.sites.map((site, index) =>
      index === idx
        ? { ...site, autoCheckin: normalized, updatedAt: new Date().toISOString() }
        : site
    )
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return this.sanitizeSiteForRenderer(this.sites[idx])
  }

  toggleSitesAutoCheckin(siteIds: string[], autoCheckin: boolean): SiteConfig[] {
    const ids = new Set(siteIds)
    const existingIds = new Set(this.sites.map((site) => site.id))
    if (siteIds.some((id) => !existingIds.has(id))) throw new Error('部分站点已不存在，请刷新列表')
    const normalized = autoCheckin ? undefined : false
    const now = new Date().toISOString()
    const next = this.sites.map((site) =>
      ids.has(site.id) ? { ...site, autoCheckin: normalized, updatedAt: now } : site
    )
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return next.filter((site) => ids.has(site.id)).map((site) => this.sanitizeSiteForRenderer(site))
  }

  getSettings(): AppSettings {
    return { ...this.settings, scheduleTimes: [...this.settings.scheduleTimes] }
  }

  toggleSelected(siteIds: string[], enabled: boolean): void {
    const ids = new Set(siteIds)
    const existingIds = new Set(this.sites.map((site) => site.id))
    if (siteIds.some((id) => !existingIds.has(id))) throw new Error('部分站点已不存在，请刷新列表')
    const next = this.sites.map((site) =>
      ids.has(site.id) ? { ...site, enabled, updatedAt: new Date().toISOString() } : site
    )
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.saveSettings(patch)
    this.pruneOldRecords()
    return this.getSettings()
  }

  private saveSettings(patch: Partial<AppSettings>): void {
    validateSettingsPatch(patch)
    const next = {
      ...this.settings,
      ...patch,
      scheduleTimes: patch.scheduleTimes
        ? [...new Set(patch.scheduleTimes.map((t) => t.trim()).filter(Boolean))].sort()
        : this.settings.scheduleTimes
    }
    writeJsonAtomic(this.settingsPath, next, false, true)
    this.settings = next
  }

  getDailyStatus(date: string = formatLocalDate()): Record<string, SiteDailyStatus> {
    return { ...(this.dailyStore.byDate[date] ?? {}) }
  }

  private enqueueDailyWrite(): Promise<void> {
    const rev = this.dailyRevision
    this.dailyInFlightRevision = rev
    const writePromise = writeJsonAtomicAsync(this.dailyPath, this.dailyStore, true, true)
      .then(() => {
        if (this.dailyRevision === rev) this.dailyDirty = false
      })
      .catch((error) => {
        if (this.dailyInFlightRevision === rev) this.dailyInFlightRevision = 0
        this.dailyDirty = true
        throw error
      })
      .finally(() => {
        if (this.dailyInFlightPromise === writePromise) {
          this.dailyInFlightPromise = null
        }
      })
    this.dailyInFlightPromise = writePromise
    return writePromise
  }

  private enqueueRunsWrite(): Promise<void> {
    const rev = this.runsRevision
    this.runsInFlightRevision = rev
    return writeJsonAtomicAsync(this.runsPath, this.runs, true, true)
      .then(() => {
        if (this.runsRevision === rev) this.runsDirty = false
      })
      .catch((error) => {
        if (this.runsInFlightRevision === rev) this.runsInFlightRevision = 0
        this.runsDirty = true
        throw error
      })
  }

  private scheduleDailyFlush(immediate: boolean): void {
    this.dailyDirty = true
    this.dailyRevision += 1
    if (this.dailyFlushTimer) {
      clearTimeout(this.dailyFlushTimer)
      this.dailyFlushTimer = null
    }
    const flushNow = (): void => {
      if (!this.dailyDirty || this.dailyInFlightRevision === this.dailyRevision) return
      void this.enqueueDailyWrite().catch(() => {
        this.storageWarnings.push('今日状态保存失败，请检查磁盘后重试')
      })
    }
    if (immediate) {
      flushNow()
    } else {
      this.dailyFlushTimer = setTimeout(() => {
        this.dailyFlushTimer = null
        flushNow()
      }, 1200)
    }
  }

  flushDailyAsync(): void {
    if (this.dailyDirty) {
      this.scheduleDailyFlush(true)
    }
  }

  async flushDailyOnlyAsync(): Promise<void> {
    while (this.dailyDirty) {
      if (this.dailyFlushTimer) {
        clearTimeout(this.dailyFlushTimer)
        this.dailyFlushTimer = null
      }
      if (this.dailyInFlightRevision === this.dailyRevision && this.dailyInFlightPromise) {
        await this.dailyInFlightPromise
      } else {
        await this.enqueueDailyWrite()
      }
    }
  }

  flushSync(): void {
    if (this.dailyFlushTimer) {
      clearTimeout(this.dailyFlushTimer)
      this.dailyFlushTimer = null
    }
    if (this.dailyDirty) {
      writeJsonAtomic(this.dailyPath, this.dailyStore, true, true)
      this.dailyDirty = false
      this.dailyInFlightRevision = this.dailyRevision
    }
    if (this.runsDirty) {
      writeJsonAtomic(this.runsPath, this.runs, true, true)
      this.runsDirty = false
      this.runsInFlightRevision = this.runsRevision
    }
  }

  async flushAsync(): Promise<void> {
    do {
      if (this.dailyFlushTimer) {
        clearTimeout(this.dailyFlushTimer)
        this.dailyFlushTimer = null
      }
      const writes: Promise<void>[] = []
      if (this.dailyDirty && this.dailyInFlightRevision !== this.dailyRevision) {
        writes.push(this.enqueueDailyWrite())
      }
      if (this.runsDirty && this.runsInFlightRevision !== this.runsRevision) {
        writes.push(this.enqueueRunsWrite())
      }
      await Promise.all(writes)
      await flushPendingJsonWrites()
      // Producers may mutate while an awaited write is in flight. Drain their newest snapshot too.
    } while (this.dailyDirty || this.runsDirty)
  }

  /**
   * Update daily ledger and return ONLY the 1-2 mutated entries for lightweight incremental IPC.
   */
  setSiteDailyStatusPatch(
    status: SiteDailyStatus,
    ledgerKey?: string,
    options?: { deferFlush?: boolean }
  ): Record<string, SiteDailyStatus> {
    if (!this.dailyStore.byDate[status.date]) {
      this.dailyStore.byDate[status.date] = {}
    }
    const dayBucket = this.dailyStore.byDate[status.date]
    const key = ledgerKey || formatLedgerKey(status.siteId, status.accountId)
    dayBucket[key] = status
    const patch: Record<string, SiteDailyStatus> = { [key]: status }
    // Compute an honest aggregate status onto siteId when using multi-account keys so failures are never masked
    if (key !== status.siteId) {
      const site = this.sites.find((s) => s.id === status.siteId)
      const aggregated = site ? aggregateSiteDailyStatus(site, dayBucket) : undefined
      dayBucket[status.siteId] = aggregated ?? status
      patch[status.siteId] = dayBucket[status.siteId]
    }
    const isTransient =
      status.status === 'checking_auth' ||
      status.status === 'navigating' ||
      status.status === 'logging_in' ||
      status.status === 'checking_in' ||
      status.status === 'cf_waiting' ||
      status.status === 'cf_manual_required'
    this.scheduleDailyFlush(!isTransient && !options?.deferFlush)
    return patch
  }

  setSiteDailyStatus(status: SiteDailyStatus, ledgerKey?: string): Record<string, SiteDailyStatus> {
    this.setSiteDailyStatusPatch(status, ledgerKey)
    return this.getDailyStatus(status.date)
  }

  hasTriggeredScheduleKey(key: string): boolean {
    return this.dailyStore.lastScheduledKeys.includes(key)
  }

  markScheduleKeyTriggered(key: string): void {
    if (!this.dailyStore.lastScheduledKeys.includes(key)) {
      this.dailyStore.lastScheduledKeys.push(key)
      if (this.dailyStore.lastScheduledKeys.length > 60) {
        this.dailyStore.lastScheduledKeys = this.dailyStore.lastScheduledKeys.slice(-60)
      }
      this.scheduleDailyFlush(true)
    }
  }

  getCachedNewApiUserId(ledgerKey: string): string | undefined {
    return this.dailyStore.newApiUserIds?.[ledgerKey]
  }

  setCachedNewApiUserId(ledgerKey: string, userId: string): void {
    const clean = userId.trim()
    if (!clean) return
    if (!this.dailyStore.newApiUserIds) {
      this.dailyStore.newApiUserIds = {}
    }
    if (this.dailyStore.newApiUserIds[ledgerKey] === clean) return
    this.dailyStore.newApiUserIds[ledgerKey] = clean
    this.scheduleDailyFlush(false)
  }

  clearNewApiUserIdCache(): void {
    if (!this.dailyStore.newApiUserIds || Object.keys(this.dailyStore.newApiUserIds).length === 0) {
      return
    }
    this.dailyStore.newApiUserIds = {}
    this.scheduleDailyFlush(true)
  }

  getLearnedFastPath(ledgerKey: string): LearnedFastPath | undefined {
    const fp = this.dailyStore.learnedFastPaths?.[ledgerKey]
    return fp ? { ...fp, headers: fp.headers ? { ...fp.headers } : undefined } : undefined
  }

  setLearnedFastPath(ledgerKey: string, fastPath: LearnedFastPath): void {
    if (!this.dailyStore.learnedFastPaths) {
      this.dailyStore.learnedFastPaths = {}
    }
    const prev = this.dailyStore.learnedFastPaths[ledgerKey]
    if (
      prev &&
      prev.url === fastPath.url &&
      prev.method === fastPath.method &&
      prev.body === fastPath.body &&
      prev.extractNewApiUserHeader === fastPath.extractNewApiUserHeader
    ) {
      return
    }
    this.dailyStore.learnedFastPaths[ledgerKey] = fastPath
    this.scheduleDailyFlush(false)
  }

  clearLearnedFastPath(ledgerKey: string): void {
    if (!this.dailyStore.learnedFastPaths || !(ledgerKey in this.dailyStore.learnedFastPaths)) {
      return
    }
    delete this.dailyStore.learnedFastPaths[ledgerKey]
    this.scheduleDailyFlush(false)
  }

  clearAllLearnedFastPaths(): void {
    if (
      !this.dailyStore.learnedFastPaths ||
      Object.keys(this.dailyStore.learnedFastPaths).length === 0
    ) {
      return
    }
    this.dailyStore.learnedFastPaths = {}
    this.scheduleDailyFlush(true)
  }

  getRuns(): RunRecord[] {
    return this.runs
  }

  getRunById(runId: string): RunRecord | undefined {
    return this.runs.find((run) => run.id === runId)
  }

  /**
   * Keep step logs for recent runs so the Logs view opens instantaneously, while omitting
   * heavy `logs[]` arrays from older historical runs to shrink GET_SNAPSHOT IPC payload.
   * Older runs remain fully hydrated on demand via `GET_RUN_DETAIL`.
   */
  getRunsForSnapshot(fullLogsCount: number = SNAPSHOT_FULL_LOGS_RUNS): RunRecord[] {
    if (this.runs.length <= fullLogsCount) return this.runs
    return this.runs.map((run, index) => {
      if (index < fullLogsCount) return run
      const hasAnyLogs = run.results.some((res) => res.logs.length > 0)
      if (!hasAnyLogs) return run
      return {
        ...run,
        logsOmitted: true,
        results: run.results.map((res) => (res.logs.length > 0 ? { ...res, logs: [] } : res))
      }
    })
  }

  private boundRunRecord(run: RunRecord): RunRecord {
    return {
      ...run,
      results: run.results.map((res) => {
        let boundedLogs = res.logs
        if (boundedLogs.length > MAX_LOGS_PER_SITE_RESULT) {
          boundedLogs = [boundedLogs[0], ...boundedLogs.slice(-(MAX_LOGS_PER_SITE_RESULT - 1))]
        }
        const trimmedLogs = boundedLogs.map((entry) =>
          entry.message.length > MAX_LOG_MESSAGE_LENGTH
            ? { ...entry, message: `${entry.message.slice(0, MAX_LOG_MESSAGE_LENGTH)}…` }
            : entry
        )
        const evidence =
          res.evidence?.bodySnippet && res.evidence.bodySnippet.length > 300
            ? { ...res.evidence, bodySnippet: res.evidence.bodySnippet.slice(0, 300) }
            : res.evidence
        return {
          ...res,
          logs: trimmedLogs,
          evidence
        }
      })
    }
  }

  addRun(run: RunRecord): void {
    this.runs.unshift(this.boundRunRecord(run))
    this.pruneOldRecords(false)
    this.runsDirty = true
    this.runsRevision += 1
    void this.enqueueRunsWrite().catch(() => {
      this.storageWarnings.push('历史日志保存失败，请检查磁盘后重试')
    })
  }

  getEvidenceDir(): string {
    return this.evidenceDir
  }

  async readEvidenceImageDataUrlAsync(fileName: string): Promise<string | null> {
    return await readEvidenceDataUrlAsync(this.evidenceDir, fileName)
  }

  clearLogs(): void {
    writeJsonAtomic(this.runsPath, [], true, true)
    this.runs = []
    this.runsDirty = false
    this.runsRevision += 1
    this.runsInFlightRevision = this.runsRevision
    this.pruneOrphanedEvidence()
  }

  exportSitesJson(): string {
    const safeSites = this.getSitesForRenderer().map((s) => ({
      name: s.name,
      siteUrl: s.siteUrl,
      loginUrl: s.loginUrl,
      checkinUrl: s.checkinUrl,
      authType: s.authType,
      enabled: s.enabled,
      autoCheckin: s.autoCheckin,
      sessionScope: s.sessionScope,
      partition: s.partition,
      cfAutoWaitSeconds: s.cfAutoWaitSeconds,
      notes: s.notes,
      template: s.template,
      loginRule: {
        oauthButtonSelector: s.loginRule.oauthButtonSelector,
        oauthButtonText: s.loginRule.oauthButtonText,
        autoApproveOAuth: s.loginRule.autoApproveOAuth,
        username: s.loginRule.username,
        usernameSelector: s.loginRule.usernameSelector,
        passwordSelector: s.loginRule.passwordSelector,
        submitSelector: s.loginRule.submitSelector,
        loggedInSelector: s.loginRule.loggedInSelector,
        loginRedirectPatterns: s.loginRule.loginRedirectPatterns
      },
      checkinRule: s.checkinRule,
      accounts: s.accounts?.map((a) => ({
        id: a.id,
        label: a.label,
        authType: a.authType,
        partition: a.partition,
        enabled: a.enabled,
        username: a.username,
        oauthButtonSelector: a.oauthButtonSelector,
        oauthButtonText: a.oauthButtonText
      })),
      rules: s.rules,
      verify: s.verify,
      challenge: s.challenge,
      steps: s.steps
    }))
    return JSON.stringify(
      redactSecrets({ version: 1, exportedAt: new Date().toISOString(), sites: safeSites }),
      null,
      2
    )
  }

  importSitesWithSummary(jsonText: string): { imported: number; updated: number } {
    return this.importBackup(jsonText, 'update')
  }

  private importValidatedSites(
    list: SiteUpsertInput[],
    policy: BackupConflictPolicy
  ): { imported: number; updated: number } {
    let imported = 0
    let updated = 0
    const nextSites = [...this.sites]
    const dedupKey = (authType: string, name: string, siteUrl: string): string =>
      `${authType}\0${name.trim()}\0${normalizeUrlForDedup(siteUrl)}`
    const indexByDedup = new Map<string, number>()
    for (let i = 0; i < nextSites.length; i += 1) {
      const s = nextSites[i]
      indexByDedup.set(dedupKey(s.authType, s.name, s.siteUrl), i)
    }

    for (const item of list) {
      if (!item || typeof item.name !== 'string' || typeof item.siteUrl !== 'string') continue
      if (!['linuxdo', 'github', 'password', 'manual'].includes(item.authType)) continue
      if (!isHttpOrHttpsUrl(item.siteUrl)) continue
      if (item.loginUrl && !isHttpOrHttpsUrl(item.loginUrl)) continue
      if (item.checkinUrl && !isHttpOrHttpsUrl(item.checkinUrl)) continue

      const trimmedName = item.name.trim()
      const key = dedupKey(item.authType, trimmedName, item.siteUrl)
      const existingIndex = indexByDedup.get(key)
      const existing = existingIndex !== undefined ? nextSites[existingIndex] : undefined
      if (existing && policy === 'skip') continue

      const record = this.buildSiteRecord(
        {
          id: existing?.id,
          name: trimmedName,
          siteUrl: item.siteUrl,
          loginUrl: item.loginUrl,
          checkinUrl: item.checkinUrl,
          authType: item.authType,
          enabled: item.enabled ?? true,
          autoCheckin: item.autoCheckin,
          sessionScope: item.sessionScope,
          partition: item.partition,
          cfAutoWaitSeconds: item.cfAutoWaitSeconds,
          notes: item.notes,
          template: item.template,
          loginRule: item.loginRule ?? {},
          checkinRule: item.checkinRule ?? {
            mode: 'click',
            successKeywords: ['签到成功'],
            alreadySignedKeywords: ['已签到']
          },
          accounts: item.accounts,
          rules: item.rules,
          verify: item.verify,
          challenge: item.challenge,
          steps: item.steps
        },
        existing
      )
      if (existingIndex !== undefined) {
        nextSites[existingIndex] = record
        updated += 1
      } else {
        indexByDedup.set(key, nextSites.length)
        nextSites.push(record)
        imported += 1
      }
    }

    if (imported > 0 || updated > 0) {
      writeJsonAtomic(this.sitesPath, nextSites, false, true)
      this.sites = nextSites
    }
    return { imported, updated }
  }

  getStorageWarnings(): string[] {
    return [...new Set([...getJsonStoreWarnings(), ...this.storageWarnings])].slice(-20)
  }

  getRecoveryState(): RunRecoveryState | undefined {
    return this.recovery ? structuredClone(this.recovery) : undefined
  }

  setRecoveryState(state?: RunRecoveryState): void {
    writeJsonAtomic(path.join(this.dataDir, 'recovery.json'), state ?? null, true, true)
    this.recovery = state ? structuredClone(state) : undefined
  }

  async setRecoveryStateAsync(state?: RunRecoveryState): Promise<void> {
    const cloned = state ? structuredClone(state) : undefined
    this.recovery = cloned
    await writeJsonAtomicAsync(path.join(this.dataDir, 'recovery.json'), cloned ?? null, true, true)
  }

  async updateRecoveryStateAsync(
    runId: string,
    updater: (current: RunRecoveryState) => RunRecoveryState
  ): Promise<void> {
    if (!this.recovery || this.recovery.runId !== runId) return
    const next = updater(this.recovery)
    if (next === this.recovery) return
    this.recovery = next
    await writeJsonAtomicAsync(path.join(this.dataDir, 'recovery.json'), next, true, true)
  }

  async recordTaskPhaseStartedAsync(runId: string, ledgerKey: string): Promise<void> {
    if (!this.recovery || this.recovery.runId !== runId) return
    let changed = false
    const targets = this.recovery.targets.map((target) => {
      const targetKey = formatLedgerKey(target.siteId, target.accountId)
      if (targetKey === ledgerKey && target.phase !== 'started') {
        changed = true
        return { ...target, phase: 'started' as const }
      }
      return target
    })
    if (!changed) return
    this.recovery = { ...this.recovery, targets }
    await appendRunWalEntry(this.walPath, { op: 'phase', runId, key: ledgerKey, phase: 'started' })
  }

  async recordTaskBalanceBaselineAsync(
    runId: string,
    ledgerKey: string,
    balanceBefore: number
  ): Promise<void> {
    if (!this.recovery || this.recovery.runId !== runId) return
    let changed = false
    const targets = this.recovery.targets.map((target) => {
      const targetKey = formatLedgerKey(target.siteId, target.accountId)
      if (targetKey === ledgerKey && target.balanceBefore !== balanceBefore) {
        changed = true
        return { ...target, balanceBefore }
      }
      return target
    })
    if (!changed) return
    this.recovery = { ...this.recovery, targets }
    await appendRunWalEntry(this.walPath, { op: 'baseline', runId, key: ledgerKey, balanceBefore })
  }

  async recordTaskCompletedAsync(
    runId: string,
    ledgerKey: string,
    date: string,
    dailyPatch: Record<string, SiteDailyStatus>,
    manualQueue: ManualQueueItem[]
  ): Promise<void> {
    if (this.recovery && this.recovery.runId === runId) {
      const completedKeys = this.recovery.completedKeys.includes(ledgerKey)
        ? this.recovery.completedKeys
        : [...this.recovery.completedKeys, ledgerKey]
      this.recovery = { ...this.recovery, completedKeys, manualQueue }
    }
    await appendRunWalEntry(this.walPath, {
      op: 'complete',
      runId,
      key: ledgerKey,
      date,
      dailyPatch,
      manualQueue
    })
  }

  async clearRunWalAsync(): Promise<void> {
    await clearRunWalFile(this.walPath)
  }

  private importValidatedPrompts(
    list: PromptUpsertInput[],
    policy: BackupConflictPolicy
  ): { imported: number; updated: number } {
    let imported = 0
    let updated = 0
    const now = new Date().toISOString()
    const nextPrompts = [...this.prompts]
    const indexByTitle = new Map<string, number>()
    for (let i = 0; i < nextPrompts.length; i += 1) {
      indexByTitle.set(nextPrompts[i].title.trim().toLowerCase(), i)
    }
    const validSiteIds = new Set(this.sites.map((s) => s.id))

    for (const item of list) {
      const title = item.title.trim()
      const content = item.content.replace(/\r\n/g, '\n').trim()
      if (!title || !content) continue
      const key = title.toLowerCase()
      const existingIndex = indexByTitle.get(key)
      const existing = existingIndex !== undefined ? nextPrompts[existingIndex] : undefined
      if (existing && policy === 'skip') continue

      const tags = normalizePromptTags(item.tags)
      const trimmedSiteId = item.siteId?.trim() || undefined
      const siteId = trimmedSiteId && validSiteIds.has(trimmedSiteId) ? trimmedSiteId : undefined

      const record: PromptItem = {
        id: existing?.id ?? crypto.randomUUID(),
        title,
        content,
        tags: tags.length > 0 ? tags : undefined,
        pinned: item.pinned ? true : undefined,
        siteId,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      }
      if (existingIndex !== undefined) {
        nextPrompts[existingIndex] = record
        updated += 1
      } else {
        indexByTitle.set(key, nextPrompts.length)
        nextPrompts.push(record)
        imported += 1
      }
    }

    if (imported > 0 || updated > 0) {
      const sorted = sortPrompts(nextPrompts)
      writeJsonAtomic(this.promptsPath, sorted, false, true)
      this.prompts = sorted
    }
    return { imported, updated }
  }

  exportBackupJson(): string {
    const { sites } = JSON.parse(this.exportSitesJson()) as { sites: SiteUpsertInput[] }
    const prompts = this.getPrompts().map((p) => ({
      title: p.title,
      content: p.content,
      tags: p.tags,
      pinned: p.pinned,
      siteId: p.siteId
    }))
    return JSON.stringify(
      {
        version: 2,
        exportedAt: new Date().toISOString(),
        sites,
        prompts,
        settings: this.getSettings()
      },
      null,
      2
    )
  }

  previewBackup(jsonText: string): BackupPreview {
    try {
      const parsed = parseRepositoryBackup(jsonText)
      const existingTitles = new Set(this.prompts.map((p) => p.title.trim().toLowerCase()))
      const promptEntries = parsed.prompts?.map((prompt) => ({
        title: prompt.title.trim(),
        action: (existingTitles.has(prompt.title.trim().toLowerCase()) ? 'update' : 'add') as
          'add' | 'update'
      }))
      return {
        version: parsed.version,
        entries: parsed.sites.map((site) => ({
          name: site.name,
          siteUrl: site.siteUrl,
          action: this.sites.some(
            (existing) =>
              existing.name.trim() === site.name.trim() &&
              existing.authType === site.authType &&
              normalizeUrlForDedup(existing.siteUrl) === normalizeUrlForDedup(site.siteUrl)
          )
            ? 'update'
            : 'add'
        })),
        promptEntries: promptEntries && promptEntries.length > 0 ? promptEntries : undefined,
        settingsChanged: Boolean(parsed.settings),
        errors: []
      }
    } catch (error) {
      return {
        version: 0,
        entries: [],
        settingsChanged: false,
        errors: [error instanceof Error ? error.message : '备份格式无效']
      }
    }
  }

  importBackup(
    jsonText: string,
    policy: BackupConflictPolicy
  ): { imported: number; updated: number } {
    const parsed = parseRepositoryBackup(jsonText)
    const trackPrompts = parsed.prompts !== undefined || this.prompts.length > 0
    const previous: MigrationCheckpoint = {
      sites: structuredClone(this.sites),
      prompts: trackPrompts ? structuredClone(this.prompts) : undefined,
      settings: this.getSettings(),
      pending: true
    }
    const checkpointPath = path.join(this.dataDir, 'migration-checkpoint.json')
    writeJsonAtomic(checkpointPath, previous, false, true)
    let result: { imported: number; updated: number }
    try {
      result = this.importValidatedSites(parsed.sites, policy)
      if (parsed.prompts && parsed.prompts.length > 0) {
        const promptResult = this.importValidatedPrompts(parsed.prompts, policy)
        result = {
          imported: result.imported + promptResult.imported,
          updated: result.updated + promptResult.updated
        }
      }
      if (parsed.settings) this.saveSettings(parsed.settings)
      writeJsonAtomic(checkpointPath, { ...previous, pending: false }, false, true)
    } catch (error) {
      this.sites = previous.sites
      if (previous.prompts !== undefined) this.prompts = previous.prompts
      this.settings = previous.settings
      try {
        writeJsonAtomic(this.sitesPath, this.sites, false, true)
        if (previous.prompts !== undefined) {
          writeJsonAtomic(this.promptsPath, this.prompts, false, true)
        }
        writeJsonAtomic(this.settingsPath, this.settings, false, true)
        writeJsonAtomic(checkpointPath, { ...previous, pending: false }, false, true)
      } catch {
        this.storageWarnings.push('迁移回滚尚未落盘，下次启动将从检查点恢复')
      }
      throw error
    }
    try {
      this.pruneOldRecords()
    } catch {
      this.storageWarnings.push('迁移已完成，历史记录清理失败，将在下次启动重试')
    }
    return result
  }

  restoreBackupCheckpoint(): void {
    const checkpointPath = path.join(this.dataDir, 'migration-checkpoint.json')
    const checkpoint = readJsonFile<MigrationCheckpoint | undefined>(
      checkpointPath,
      undefined,
      isMigrationCheckpoint
    )
    if (!checkpoint) throw new Error('没有可恢复的迁移检查点')
    writeJsonAtomic(checkpointPath, { ...checkpoint, pending: true }, false, true)
    writeJsonAtomic(this.sitesPath, checkpoint.sites, false, true)
    if (checkpoint.prompts !== undefined) {
      writeJsonAtomic(this.promptsPath, checkpoint.prompts, false, true)
    }
    const restoredSettings = { ...DEFAULT_SETTINGS, ...checkpoint.settings }
    writeJsonAtomic(this.settingsPath, restoredSettings, false, true)
    writeJsonAtomic(checkpointPath, { ...checkpoint, pending: false }, false, true)
    this.sites = structuredClone(checkpoint.sites)
    if (checkpoint.prompts !== undefined) {
      this.prompts = sortPrompts(structuredClone(checkpoint.prompts))
    }
    this.settings = restoredSettings
  }

  private pruneOldRecords(forceEvidenceScan: boolean = false): void {
    const retentionDays = Math.max(1, this.settings.logRetentionDays || 30)
    const cutoff = Date.now() - retentionDays * 86_400_000
    const nextRuns = this.runs
      .filter((r) => new Date(r.startedAt).getTime() >= cutoff)
      .slice(0, MAX_RUNS)
    const runsPruned = nextRuns.length !== this.runs.length
    if (runsPruned) {
      writeJsonAtomic(this.runsPath, nextRuns, true, true)
      this.runs = nextRuns
      this.runsRevision += 1
      this.runsInFlightRevision = this.runsRevision
    }

    const cutoffDate = formatLocalDate(new Date(cutoff))
    const byDate = Object.fromEntries(
      Object.entries(this.dailyStore.byDate).filter(([dateKey]) => dateKey >= cutoffDate)
    )
    if (Object.keys(byDate).length !== Object.keys(this.dailyStore.byDate).length) {
      const nextDaily = { ...this.dailyStore, byDate }
      writeJsonAtomic(this.dailyPath, nextDaily, true, true)
      this.dailyStore = nextDaily
      this.dailyRevision += 1
      this.dailyInFlightRevision = this.dailyRevision
    }
    if (runsPruned || forceEvidenceScan) {
      this.pruneOrphanedEvidence()
    }
  }

  private pruneOrphanedEvidence(): void {
    pruneOrphanedEvidenceSync(this.evidenceDir, this.runs)
  }

  private async pruneOrphanedEvidenceAsync(): Promise<void> {
    await pruneOrphanedEvidenceFilesAsync(this.evidenceDir, this.runs)
  }
}
