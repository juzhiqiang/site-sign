import crypto from 'crypto'
import fs from 'fs'
import fsPromises from 'fs/promises'
import path from 'path'
import { formatLocalDate } from '../../shared/date'
import {
  aggregateSiteDailyStatus,
  collectPartitionsFromSites,
  isHttpOrHttpsUrl,
  normalizeUrlForDedup
} from '../../shared/site-utils'
import {
  DEFAULT_SETTINGS,
  type BackupConflictPolicy,
  type BackupPreview,
  type RunRecoveryState,
  type AppSettings,
  type RunRecord,
  type SiteConfig,
  type SiteDailyStatus,
  type SiteTemplateSource,
  type SiteUpsertInput
} from '../../shared/types'
import {
  ensureDir,
  readJsonFile,
  writeJsonAtomic,
  writeJsonAtomicAsync,
  flushPendingJsonWrites,
  getJsonStoreWarnings
} from './json-store'
import { createElectronSecretCipher, type SecretCipher } from './secrets'
import { parseBackup, redactSecrets } from '../../shared/backup-utils'
import { isRecord, validateSettingsPatch, validateSiteInput } from '../../shared/validation-utils'
import { sanitizeTemplateSource } from '../../shared/template-utils'

interface DailyStatusStore {
  byDate: Record<string, Record<string, SiteDailyStatus>>
  lastScheduledKeys: string[]
  newApiUserIds?: Record<string, string>
}

interface MigrationCheckpoint {
  sites: SiteConfig[]
  settings: AppSettings
  pending?: boolean
}

const isText = (value: unknown): boolean => typeof value === 'string'
const isNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value)
const isBoolean = (value: unknown): boolean => typeof value === 'boolean'
const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(isText)
const optional = (
  record: Record<string, unknown>,
  key: string,
  validate: (value: unknown) => boolean
): boolean => record[key] === undefined || validate(record[key])
const textFields = (record: Record<string, unknown>, keys: string[]): boolean =>
  keys.every((key) => isText(record[key]))
const optionalTexts = (record: Record<string, unknown>, keys: string[]): boolean =>
  keys.every((key) => optional(record, key, isText))
const recordValues = (value: unknown, validate: (entry: unknown) => boolean): boolean =>
  isRecord(value) && Object.values(value).every(validate)
const authTypes = new Set(['linuxdo', 'github', 'password', 'manual'])
const runStatuses = new Set([
  'idle',
  'checking_auth',
  'auth_required',
  'navigating',
  'cf_waiting',
  'cf_manual_required',
  'need_manual',
  'logging_in',
  'checking_in',
  'manual_opened',
  'success',
  'already_signed',
  'failed',
  'unverified',
  'interrupted',
  'cancelled'
])

function isSafeBaselineField(key: string, value: unknown): boolean {
  if (
    [
      'cfAutoWaitSeconds',
      'settleDelayMs',
      'unitDivisor',
      'softTimeoutSeconds',
      'hardTimeoutSeconds',
      'idleTimeoutSeconds',
      'ms'
    ].includes(key)
  )
    return isNumber(value)
  if (
    [
      'autoApproveOAuth',
      'extractNewApiUserHeader',
      'requireFreshLogin',
      'rewardOnLogin',
      'clearSiteCookiesOnLogout',
      'directHttpEnabled',
      'idempotentSkipToday',
      'enabled',
      'requirePositiveDelta',
      'deferToManualQueue',
      'waitCf',
      'optional',
      'copyToClipboard'
    ].includes(key)
  )
    return isBoolean(value)
  if (
    [
      'loginRedirectPatterns',
      'successKeywords',
      'alreadySignedKeywords',
      'failureKeywords',
      'keywords'
    ].includes(key)
  )
    return isTextList(value)
  if (key === 'responseAssertion')
    return (
      isRecord(value) &&
      isText(value.jsonPath) &&
      (value.equals === null ||
        isText(value.equals) ||
        isNumber(value.equals) ||
        isBoolean(value.equals))
    )
  return isText(value)
}

function isSafeTemplateBaseline(baseline: Record<string, unknown>): boolean {
  return (
    optional(baseline, 'cfAutoWaitSeconds', isNumber) &&
    ['loginRule', 'checkinRule', 'rules', 'verify', 'challenge'].every((key) =>
      optional(
        baseline,
        key,
        (group) =>
          isRecord(group) &&
          Object.entries(group).every(([field, value]) => isSafeBaselineField(field, value))
      )
    ) &&
    optional(
      baseline,
      'steps',
      (steps) =>
        Array.isArray(steps) &&
        steps.every(
          (step) =>
            isRecord(step) &&
            Object.entries(step).every(([key, value]) => isSafeBaselineField(key, value))
        )
    )
  )
}

function isTemplateSource(value: unknown): boolean {
  if (!(
    isRecord(value) &&
    typeof value.presetId === 'string' &&
    Boolean(value.presetId.trim()) &&
    isNumber(value.version) &&
    Number.isInteger(value.version) &&
    (value.version as number) >= 1 &&
    isRecord(value.baseline) &&
    ['loginRule', 'checkinRule', 'rules', 'verify', 'challenge'].every((key) =>
      optional(value.baseline as Record<string, unknown>, key, isRecord)
    ) &&
    optional(
      value.baseline,
      'steps',
      (steps) => Array.isArray(steps) && steps.every((step) => isRecord(step) && isText(step.type))
    )
  ))
    return false
  // The shared allowlist strips secrets, but must not clone object-valued selectors or assertions.
  return isSafeTemplateBaseline(
    sanitizeTemplateSource(value as unknown as SiteTemplateSource).baseline
  )
}

function safeTemplateSource(source: SiteTemplateSource): SiteTemplateSource {
  if (!isTemplateSource(source)) throw new Error('模板来源元信息无效')
  const safe = sanitizeTemplateSource(source)
  // Empty legacy groups carry no secrets and preserve portable baseline round trips.
  for (const key of ['loginRule', 'checkinRule', 'rules', 'verify', 'challenge']) {
    if (isRecord(source.baseline[key]) && safe.baseline[key] === undefined) safe.baseline[key] = {}
  }
  return safe
}

function parseRepositoryBackup(jsonText: string): ReturnType<typeof parseBackup> {
  const parsed = parseBackup(jsonText)
  for (const site of parsed.sites) {
    if (site.template !== undefined) site.template = safeTemplateSource(site.template)
  }
  return parsed
}

function isStoredAccount(value: unknown): boolean {
  return (
    isRecord(value) &&
    textFields(value, ['id', 'label', 'authType']) &&
    authTypes.has(value.authType as string) &&
    isBoolean(value.enabled) &&
    optionalTexts(value, [
      'partition',
      'username',
      'encryptedPassword',
      'oauthButtonSelector',
      'oauthButtonText'
    ])
  )
}

function isStoredSite(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !textFields(value, ['id', 'name', 'siteUrl', 'authType', 'createdAt', 'updatedAt']) ||
    !authTypes.has(value.authType as string) ||
    !isBoolean(value.enabled) ||
    !isHttpOrHttpsUrl(value.siteUrl as string) ||
    !isRecord(value.loginRule) ||
    !isRecord(value.checkinRule)
  )
    return false
  return (
    optional(value, 'autoCheckin', isBoolean) &&
    optionalTexts(value, ['partition', 'sessionScope', 'notes']) &&
    ['loginUrl', 'checkinUrl'].every((key) =>
      optional(value, key, (url) => typeof url === 'string' && (!url || isHttpOrHttpsUrl(url)))
    ) &&
    optional(value, 'cfAutoWaitSeconds', isNumber) &&
    optionalTexts(value.loginRule, [
      'encryptedPassword',
      'username',
      'oauthButtonSelector',
      'oauthButtonText',
      'usernameSelector',
      'passwordSelector',
      'submitSelector',
      'loggedInSelector'
    ]) &&
    optional(value.loginRule, 'loginRedirectPatterns', isTextList) &&
    optional(
      value.loginRule,
      'preLoginSteps',
      (steps) => Array.isArray(steps) && steps.every((step) => isRecord(step) && isText(step.type))
    ) &&
    ['click', 'visit', 'fetch', 'steps', 'manual'].includes(String(value.checkinRule.mode)) &&
    ['successKeywords', 'alreadySignedKeywords', 'failureKeywords'].every((key) =>
      optional(value.checkinRule as Record<string, unknown>, key, isTextList)
    ) &&
    optionalTexts(value.checkinRule, [
      'buttonSelector',
      'buttonText',
      'fetchUrl',
      'fetchMethod',
      'fetchBody'
    ]) &&
    optional(value.checkinRule, 'fetchHeaders', (headers) => recordValues(headers, isText)) &&
    optional(
      value,
      'accounts',
      (accounts) => Array.isArray(accounts) && accounts.every(isStoredAccount)
    ) &&
    ['rules', 'verify', 'challenge'].every((key) => optional(value, key, isRecord)) &&
    optional(
      value,
      'steps',
      (steps) => Array.isArray(steps) && steps.every((step) => isRecord(step) && isText(step.type))
    ) &&
    optional(value, 'template', isTemplateSource)
  )
}

const isStoredSites = (value: unknown): boolean => Array.isArray(value) && value.every(isStoredSite)

function isStoredSettings(value: unknown): boolean {
  if (!isRecord(value)) return false
  // Existing settings are checked for shape, not the newer IPC bounds or unknown-key policy.
  return Object.entries(DEFAULT_SETTINGS).every(([key, initial]) =>
    optional(
      value,
      key,
      Array.isArray(initial) ? isTextList : typeof initial === 'number' ? isNumber : isBoolean
    )
  )
}

function isDailyEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    textFields(value, ['siteId', 'date', 'status', 'message', 'updatedAt']) &&
    runStatuses.has(value.status as string) &&
    optionalTexts(value, ['accountId', 'accountLabel', 'verification']) &&
    optional(value, 'durationMs', isNumber) &&
    optional(
      value,
      'balance',
      (balance) =>
        isRecord(balance) &&
        ['before', 'after', 'delta'].every((key) => optional(balance, key, isNumber)) &&
        optional(balance, 'unit', isText)
    )
  )
}

function isDailyStore(value: unknown): boolean {
  return (
    isRecord(value) &&
    optional(value, 'byDate', (dates) =>
      recordValues(dates, (entries) => recordValues(entries, isDailyEntry))
    ) &&
    optional(value, 'lastScheduledKeys', isTextList) &&
    optional(value, 'newApiUserIds', (ids) => recordValues(ids, isText))
  )
}

function isStoredRuns(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (run) =>
        isRecord(run) &&
        textFields(run, ['id', 'trigger', 'date', 'startedAt']) &&
        optional(run, 'finishedAt', isText) &&
        Array.isArray(run.results) &&
        run.results.every(
          (result) =>
            isRecord(result) &&
            textFields(result, [
              'siteId',
              'siteName',
              'authType',
              'status',
              'message',
              'startedAt',
              'finishedAt'
            ]) &&
            runStatuses.has(result.status as string) &&
            isNumber(result.durationMs) &&
            optionalTexts(result, ['accountId', 'accountLabel']) &&
            Array.isArray(result.logs) &&
            result.logs.every(
              (log) => isRecord(log) && textFields(log, ['timestamp', 'level', 'phase', 'message'])
            )
        )
    )
  )
}

function isRecoveryState(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) &&
      textFields(value, ['runId', 'trigger', 'date', 'startedAt']) &&
      Array.isArray(value.targets) &&
      value.targets.every(
        (target) =>
          isRecord(target) &&
          isText(target.siteId) &&
          optionalTexts(target, ['accountId']) &&
          optional(target, 'phase', (phase) => phase === 'pending' || phase === 'started') &&
          optional(target, 'balanceBefore', isNumber)
      ) &&
      isTextList(value.completedKeys) &&
      Array.isArray(value.manualQueue) &&
      value.manualQueue.every(
        (item) =>
          isRecord(item) &&
          textFields(item, ['siteId', 'siteName', 'partition', 'url', 'reason', 'queuedAt']) &&
          optionalTexts(item, ['accountId', 'accountLabel', 'stage'])
      ))
  )
}

function isMigrationCheckpoint(value: unknown): boolean {
  return (
    isRecord(value) &&
    isStoredSites(value.sites) &&
    isStoredSettings(value.settings) &&
    optional(value, 'pending', isBoolean)
  )
}

const MAX_RUNS = 300
const MAX_LOGS_PER_SITE_RESULT = 80
const MAX_LOG_MESSAGE_LENGTH = 500
const SNAPSHOT_FULL_LOGS_RUNS = 20

export class AppRepository {
  private readonly dataDir: string
  private readonly evidenceDir: string
  private readonly sitesPath: string
  private readonly settingsPath: string
  private readonly dailyPath: string
  private readonly runsPath: string
  private readonly cipher: SecretCipher

  private sites: SiteConfig[] = []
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
    this.settingsPath = path.join(dataDir, 'settings.json')
    this.dailyPath = path.join(dataDir, 'daily-status.json')
    this.runsPath = path.join(dataDir, 'runs.json')
    this.cipher = cipher ?? createElectronSecretCipher(dataDir)
    ensureDir(this.dataDir)
    this.loadAll()
  }

  private loadAll(): void {
    this.sites = readJsonFile<SiteConfig[]>(this.sitesPath, [], isStoredSites)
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
      newApiUserIds: savedDaily.newApiUserIds ?? {}
    }
    this.runs = readJsonFile<RunRecord[]>(this.runsPath, [], isStoredRuns)
    this.recovery =
      readJsonFile<RunRecoveryState | null | undefined>(
        path.join(this.dataDir, 'recovery.json'),
        undefined,
        isRecoveryState
      ) ?? undefined
    const checkpoint = readJsonFile<MigrationCheckpoint | undefined>(
      path.join(this.dataDir, 'migration-checkpoint.json'),
      undefined,
      isMigrationCheckpoint
    )
    if (checkpoint?.pending) {
      this.sites = checkpoint.sites
      this.settings = { ...DEFAULT_SETTINGS, ...checkpoint.settings }
      writeJsonAtomic(this.sitesPath, this.sites, false, true)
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

  decryptSitePassword(siteId: string, accountId?: string): string {
    const site = this.sites.find((s) => s.id === siteId)
    if (!site) return ''
    if (accountId && site.accounts) {
      const acct = site.accounts.find((a) => a.id === accountId)
      if (!acct?.encryptedPassword) return ''
      try {
        return this.cipher.decrypt(acct.encryptedPassword)
      } catch {
        return ''
      }
    }
    if (!site.loginRule.encryptedPassword) return ''
    try {
      return this.cipher.decrypt(site.loginRule.encryptedPassword)
    } catch {
      return ''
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
      name: input.name.trim(),
      siteUrl: trimmedSiteUrl,
      loginUrl: trimmedLoginUrl,
      checkinUrl: trimmedCheckinUrl,
      authType: input.authType,
      enabled: input.enabled,
      autoCheckin: input.autoCheckin === false ? false : undefined,
      sessionScope,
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

  upsertSite(
    input: SiteUpsertInput,
    preparedPasswords?: { site?: string; accounts: Array<string | undefined> }
  ): SiteConfig {
    const existingIndex = input.id ? this.sites.findIndex((s) => s.id === input.id) : -1
    const existing = existingIndex >= 0 ? this.sites[existingIndex] : undefined
    const record = this.buildSiteRecord(input, existing, preparedPasswords)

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
    if (siteIds.some((id) => !existingIds.has(id)))
      throw new Error('部分站点已不存在，请刷新列表')
    const normalized = autoCheckin ? undefined : false
    const now = new Date().toISOString()
    const next = this.sites.map((site) =>
      ids.has(site.id) ? { ...site, autoCheckin: normalized, updatedAt: now } : site
    )
    writeJsonAtomic(this.sitesPath, next, false, true)
    this.sites = next
    return next
      .filter((site) => ids.has(site.id))
      .map((site) => this.sanitizeSiteForRenderer(site))
  }

  getSettings(): AppSettings {
    return { ...this.settings, scheduleTimes: [...this.settings.scheduleTimes] }
  }

  toggleSelected(siteIds: string[], enabled: boolean): void {
    const ids = new Set(siteIds)
    const existingIds = new Set(this.sites.map((site) => site.id))
    if (siteIds.some((id) => !existingIds.has(id)))
      throw new Error('部分站点已不存在，请刷新列表')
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
    const key =
      ledgerKey || (status.accountId ? `${status.siteId}::${status.accountId}` : status.siteId)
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

  readEvidenceImageDataUrl(fileName: string): string | null {
    if (!fileName || fileName !== path.basename(fileName)) return null
    if (!/^[a-zA-Z0-9._-]+\.png$/.test(fileName)) return null
    const fullPath = path.join(this.evidenceDir, fileName)
    try {
      if (!fs.existsSync(fullPath)) return null
      const buf = fs.readFileSync(fullPath)
      return `data:image/png;base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  }

  async readEvidenceImageDataUrlAsync(fileName: string): Promise<string | null> {
    if (!fileName || fileName !== path.basename(fileName)) return null
    if (!/^[a-zA-Z0-9._-]+\.png$/.test(fileName)) return null
    const fullPath = path.join(this.evidenceDir, fileName)
    try {
      const buf = await fsPromises.readFile(fullPath)
      return `data:image/png;base64,${buf.toString('base64')}`
    } catch {
      return null
    }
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

  exportBackupJson(): string {
    const { sites } = JSON.parse(this.exportSitesJson()) as { sites: SiteUpsertInput[] }
    return JSON.stringify(
      { version: 2, exportedAt: new Date().toISOString(), sites, settings: this.getSettings() },
      null,
      2
    )
  }

  previewBackup(jsonText: string): BackupPreview {
    try {
      const parsed = parseRepositoryBackup(jsonText)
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
    const previous = {
      sites: structuredClone(this.sites),
      settings: this.getSettings(),
      pending: true
    }
    const checkpointPath = path.join(this.dataDir, 'migration-checkpoint.json')
    writeJsonAtomic(checkpointPath, previous, false, true)
    let result: { imported: number; updated: number }
    try {
      result = this.importValidatedSites(parsed.sites, policy)
      if (parsed.settings) this.saveSettings(parsed.settings)
      writeJsonAtomic(checkpointPath, { ...previous, pending: false }, false, true)
    } catch (error) {
      this.sites = previous.sites
      this.settings = previous.settings
      try {
        writeJsonAtomic(this.sitesPath, this.sites, false, true)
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
    const restoredSettings = { ...DEFAULT_SETTINGS, ...checkpoint.settings }
    writeJsonAtomic(this.settingsPath, restoredSettings, false, true)
    writeJsonAtomic(checkpointPath, { ...checkpoint, pending: false }, false, true)
    this.sites = structuredClone(checkpoint.sites)
    this.settings = restoredSettings
  }

  importSitesJson(jsonText: string): number {
    const res = this.importSitesWithSummary(jsonText)
    return res.imported + res.updated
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

  private collectReferencedEvidence(): Set<string> {
    const referenced = new Set<string>()
    for (const run of this.runs) {
      for (const res of run.results) {
        if (res.evidence?.screenshotFile) {
          referenced.add(res.evidence.screenshotFile)
        }
      }
    }
    return referenced
  }

  private pruneOrphanedEvidence(): void {
    try {
      if (!fs.existsSync(this.evidenceDir)) return
      const referenced = this.collectReferencedEvidence()
      const files = fs.readdirSync(this.evidenceDir)
      for (const file of files) {
        if (!file.endsWith('.png') || referenced.has(file)) continue
        try {
          fs.unlinkSync(path.join(this.evidenceDir, file))
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // ignore missing evidence directory
    }
  }

  private async pruneOrphanedEvidenceAsync(): Promise<void> {
    try {
      const files = await fsPromises.readdir(this.evidenceDir)
      const referenced = this.collectReferencedEvidence()
      const removals: Promise<void>[] = []
      for (const file of files) {
        if (!file.endsWith('.png') || referenced.has(file)) continue
        removals.push(fsPromises.unlink(path.join(this.evidenceDir, file)).catch(() => {}))
      }
      if (removals.length > 0) {
        await Promise.all(removals)
      }
    } catch {
      // ignore missing evidence directory
    }
  }
}
