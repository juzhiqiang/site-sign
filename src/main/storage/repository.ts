import crypto from 'crypto'
import fs from 'fs'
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
  type AppSettings,
  type RunRecord,
  type SiteConfig,
  type SiteDailyStatus,
  type SiteUpsertInput
} from '../../shared/types'
import { ensureDir, readJsonFile, writeJsonAtomic, writeJsonAtomicAsync } from './json-store'
import { createElectronSecretCipher, type SecretCipher } from './secrets'

interface DailyStatusStore {
  byDate: Record<string, Record<string, SiteDailyStatus>>
  lastScheduledKeys: string[]
  newApiUserIds?: Record<string, string>
}

const MAX_RUNS = 300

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
    this.sites = readJsonFile<SiteConfig[]>(this.sitesPath, [])
    const savedSettings = readJsonFile<Partial<AppSettings>>(this.settingsPath, {})
    this.settings = { ...DEFAULT_SETTINGS, ...savedSettings }
    const savedDaily = readJsonFile<Partial<DailyStatusStore>>(this.dailyPath, {})
    this.dailyStore = {
      byDate: savedDaily.byDate ?? {},
      lastScheduledKeys: savedDaily.lastScheduledKeys ?? [],
      newApiUserIds: savedDaily.newApiUserIds ?? {}
    }
    this.runs = readJsonFile<RunRecord[]>(this.runsPath, [])
    this.pruneOldRecords()
  }

  private sanitizeSiteForRenderer(site: SiteConfig): SiteConfig {
    const { encryptedPassword, ...safeLoginRule } = site.loginRule
    return {
      ...site,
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

  getSitesRaw(): SiteConfig[] {
    return this.sites.map((s) => ({
      ...s,
      loginRule: { ...s.loginRule },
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
      loginRule: { ...found.loginRule },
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

  upsertSite(input: SiteUpsertInput): SiteConfig {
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
    const existingIndex = input.id ? this.sites.findIndex((s) => s.id === input.id) : -1
    const existing = existingIndex >= 0 ? this.sites[existingIndex] : undefined

    const { password, clearPassword, ...restLoginRule } = input.loginRule
    let encryptedPassword = existing?.loginRule.encryptedPassword
    if (clearPassword || input.authType !== 'password') {
      encryptedPassword = undefined
    } else if (typeof password === 'string' && password.length > 0) {
      encryptedPassword = this.cipher.encrypt(password)
    }

    const sessionScope =
      input.authType === 'linuxdo' || input.authType === 'github'
        ? 'shared'
        : input.sessionScope ?? 'shared'

    const existingAccounts = existing?.accounts ?? []
    const normalizedAccounts = input.accounts
      ? input.accounts
          .filter((a) => a && typeof a.label === 'string' && a.label.trim().length > 0)
          .map((a) => {
            const acctId = a.id || crypto.randomUUID()
            const prev = existingAccounts.find((ea) => ea.id === acctId)
            let acctEncrypted = prev?.encryptedPassword
            if (a.clearPassword || a.authType !== 'password') {
              acctEncrypted = undefined
            } else if (typeof a.password === 'string' && a.password.length > 0) {
              acctEncrypted = this.cipher.encrypt(a.password)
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

    const record: SiteConfig = {
      id: existing?.id ?? crypto.randomUUID(),
      name: input.name.trim(),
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
        ...restLoginRule,
        encryptedPassword
      },
      checkinRule: {
        ...input.checkinRule,
        successKeywords: (input.checkinRule.successKeywords ?? []).map((k) => k.trim()).filter(Boolean),
        alreadySignedKeywords: (input.checkinRule.alreadySignedKeywords ?? [])
          .map((k) => k.trim())
          .filter(Boolean),
        failureKeywords: (input.checkinRule.failureKeywords ?? []).map((k) => k.trim()).filter(Boolean)
      },
      accounts: normalizedAccounts && normalizedAccounts.length > 0 ? normalizedAccounts : undefined,
      rules: input.rules ? { ...input.rules } : undefined,
      verify: input.verify ? { ...input.verify } : undefined,
      challenge: input.challenge ? { ...input.challenge } : undefined,
      steps: input.steps && input.steps.length > 0 ? input.steps.map((st) => ({ ...st })) : undefined,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }

    if (existingIndex >= 0) {
      this.sites[existingIndex] = record
    } else {
      this.sites.push(record)
    }

    writeJsonAtomic(this.sitesPath, this.sites)
    return this.sanitizeSiteForRenderer(record)
  }

  getAllConfiguredPartitions(): string[] {
    return collectPartitionsFromSites(this.sites)
  }

  deleteSite(siteId: string): void {
    this.sites = this.sites.filter((s) => s.id !== siteId)
    writeJsonAtomic(this.sitesPath, this.sites)
  }

  toggleSite(siteId: string, enabled: boolean): SiteConfig {
    const idx = this.sites.findIndex((s) => s.id === siteId)
    if (idx < 0) throw new Error(`站点不存在: ${siteId}`)
    this.sites[idx] = {
      ...this.sites[idx],
      enabled,
      updatedAt: new Date().toISOString()
    }
    writeJsonAtomic(this.sitesPath, this.sites)
    return this.sanitizeSiteForRenderer(this.sites[idx])
  }

  getSettings(): AppSettings {
    return { ...this.settings, scheduleTimes: [...this.settings.scheduleTimes] }
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      scheduleTimes: patch.scheduleTimes
        ? [...new Set(patch.scheduleTimes.map((t) => t.trim()).filter(Boolean))].sort()
        : this.settings.scheduleTimes
    }
    writeJsonAtomic(this.settingsPath, this.settings)
    this.pruneOldRecords()
    return this.getSettings()
  }

  getDailyStatus(date: string = formatLocalDate()): Record<string, SiteDailyStatus> {
    return { ...(this.dailyStore.byDate[date] ?? {}) }
  }

  private scheduleDailyFlush(immediate: boolean): void {
    this.dailyDirty = true
    if (this.dailyFlushTimer) {
      clearTimeout(this.dailyFlushTimer)
      this.dailyFlushTimer = null
    }
    const flushNow = (): void => {
      this.dailyDirty = false
      void writeJsonAtomicAsync(this.dailyPath, this.dailyStore, true)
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

  flushSync(): void {
    if (this.dailyFlushTimer) {
      clearTimeout(this.dailyFlushTimer)
      this.dailyFlushTimer = null
    }
    if (this.dailyDirty) {
      this.dailyDirty = false
      writeJsonAtomic(this.dailyPath, this.dailyStore, true)
    }
    if (this.runsDirty) {
      this.runsDirty = false
      writeJsonAtomic(this.runsPath, this.runs, true)
    }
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
    const key = ledgerKey || (status.accountId ? `${status.siteId}::${status.accountId}` : status.siteId)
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

  addRun(run: RunRecord): void {
    this.runs.unshift(run)
    this.pruneOldRecords()
    this.runsDirty = true
    void writeJsonAtomicAsync(this.runsPath, this.runs, true).then(() => {
      this.runsDirty = false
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

  clearLogs(): void {
    this.runs = []
    writeJsonAtomic(this.runsPath, this.runs, true)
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
      sessionScope: s.sessionScope,
      partition: s.partition,
      cfAutoWaitSeconds: s.cfAutoWaitSeconds,
      notes: s.notes,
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
    return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), sites: safeSites }, null, 2)
  }

  importSitesWithSummary(jsonText: string): { imported: number; updated: number } {
    const parsed = JSON.parse(jsonText) as { sites?: SiteUpsertInput[] } | SiteUpsertInput[]
    const list = Array.isArray(parsed) ? parsed : parsed.sites
    if (!Array.isArray(list)) {
      throw new Error('导入文件格式无效，缺少 sites 数组')
    }
    let imported = 0
    let updated = 0
    for (const item of list) {
      if (!item || typeof item.name !== 'string' || typeof item.siteUrl !== 'string') continue
      if (!['linuxdo', 'github', 'password', 'manual'].includes(item.authType)) continue
      if (!isHttpOrHttpsUrl(item.siteUrl)) continue
      if (item.loginUrl && !isHttpOrHttpsUrl(item.loginUrl)) continue
      if (item.checkinUrl && !isHttpOrHttpsUrl(item.checkinUrl)) continue

      const normalizedUrl = normalizeUrlForDedup(item.siteUrl)
      const trimmedName = item.name.trim()
      const existing = this.sites.find(
        (s) =>
          s.authType === item.authType &&
          s.name.trim() === trimmedName &&
          normalizeUrlForDedup(s.siteUrl) === normalizedUrl
      )

      this.upsertSite({
        id: existing?.id,
        name: trimmedName,
        siteUrl: item.siteUrl,
        loginUrl: item.loginUrl,
        checkinUrl: item.checkinUrl,
        authType: item.authType,
        enabled: item.enabled ?? true,
        sessionScope: item.sessionScope,
        partition: item.partition,
        cfAutoWaitSeconds: item.cfAutoWaitSeconds,
        notes: item.notes,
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
      })
      if (existing) {
        updated += 1
      } else {
        imported += 1
      }
    }
    return { imported, updated }
  }

  importSitesJson(jsonText: string): number {
    const res = this.importSitesWithSummary(jsonText)
    return res.imported + res.updated
  }

  private pruneOldRecords(): void {
    const retentionDays = Math.max(1, this.settings.logRetentionDays || 30)
    const cutoff = Date.now() - retentionDays * 86_400_000
    const beforeRuns = this.runs.length
    this.runs = this.runs
      .filter((r) => new Date(r.startedAt).getTime() >= cutoff)
      .slice(0, MAX_RUNS)
    if (this.runs.length !== beforeRuns) {
      writeJsonAtomic(this.runsPath, this.runs)
    }

    const cutoffDate = formatLocalDate(new Date(cutoff))
    let prunedDaily = false
    for (const dateKey of Object.keys(this.dailyStore.byDate)) {
      if (dateKey < cutoffDate) {
        delete this.dailyStore.byDate[dateKey]
        prunedDaily = true
      }
    }
    if (prunedDaily) {
      writeJsonAtomic(this.dailyPath, this.dailyStore)
    }
    this.pruneOrphanedEvidence()
  }

  private pruneOrphanedEvidence(): void {
    try {
      if (!fs.existsSync(this.evidenceDir)) return
      const referenced = new Set<string>()
      for (const run of this.runs) {
        for (const res of run.results) {
          if (res.evidence?.screenshotFile) {
            referenced.add(res.evidence.screenshotFile)
          }
        }
      }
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
}
