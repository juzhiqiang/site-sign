import type { WorkflowSet } from './workflows'
export type AuthType = 'session' | 'linuxdo' | 'github' | 'password' | 'manual'
export type IdentityProvider = 'linuxdo' | 'github'
export type CheckinActionMode = 'click' | 'visit' | 'fetch' | 'steps' | 'manual'
export type SessionScope = 'shared' | 'isolated'

export type SiteRunStatus =
  | 'idle'
  | 'checking_auth'
  | 'auth_required'
  | 'navigating'
  | 'cf_waiting'
  | 'cf_manual_required'
  | 'need_manual'
  | 'logging_in'
  | 'checking_in'
  | 'manual_opened'
  | 'success'
  | 'already_signed'
  | 'failed'
  | 'unverified'
  | 'interrupted'
  | 'cancelled'

export type IdentityAuthStatus = 'unknown' | 'checking' | 'authenticated' | 'unauthenticated'

export interface LoginRule {
  oauthButtonSelector?: string
  oauthButtonText?: string
  autoApproveOAuth?: boolean
  username?: string
  /** Stored only on disk (base64 encrypted via safeStorage); never sent to renderer */
  encryptedPassword?: string
  /** Safe flag exposed to renderer */
  hasPassword?: boolean
  usernameSelector?: string
  passwordSelector?: string
  submitSelector?: string
  loggedInSelector?: string
  loginRedirectPatterns?: string[]
  /** Optional ordered UI actions executed on the login page before clicking OAuth or filling credentials */
  preLoginSteps?: PreLoginStep[]
}

/** Per-account entry for multi-account execution on a single site (sites x accounts) */
export interface ResourceEdit {
  label?: string
  unit?: string
  expiresOn?: string
  low?: number
  /** Omit to retain the existing observation. Null removes the manual observation. */
  amount?: number | null
}

export interface ResourceProfile extends Omit<ResourceEdit, 'amount'> {
  observation?: { value: number; at: string; source: 'manual' | 'query' | 'picker'; unit?: string }
}

export interface SiteAccount {
  workflows?: WorkflowSet
  resource?: ResourceProfile
  id: string
  label: string
  authType: AuthType
  /** Independent partition e.g. persist:sitesign-browser or persist:sitesign-acct-<id> */
  partition?: string
  enabled: boolean
  username?: string
  /** Stored only on disk (base64 encrypted via safeStorage); never sent to renderer */
  encryptedPassword?: string
  /** Safe flag exposed to renderer */
  hasPassword?: boolean
  oauthButtonSelector?: string
  oauthButtonText?: string
}

export type SiteAccountInput = Omit<
  SiteAccount,
  'workflows' | 'resource' | 'id' | 'encryptedPassword' | 'hasPassword'
> & {
  id?: string
  password?: string
  clearPassword?: boolean
}

/** L5 rules: fresh login, login reward, HTTP direct fast-path, idempotency */
export interface SiteRules {
  /** Force logout before login even if existing site cookie is still valid */
  requireFreshLogin?: boolean
  /** Reward is granted directly upon fresh login without clicking a check-in button */
  rewardOnLogin?: boolean
  /** Optional logout URL (e.g. /api/user/logout or /logout) */
  logoutUrl?: string
  /** Optional logout button CSS selector */
  logoutButtonSelector?: string
  /** Optional logout button label text */
  logoutButtonText?: string
  /** Clear target site cookies & localStorage on logout for clean re-login (default true when requireFreshLogin) */
  clearSiteCookiesOnLogout?: boolean
  /** Try main-process ses.fetch directly before opening BrowserWindow for non-CF API sites */
  directHttpEnabled?: boolean
  /** Override global idempotent skip-if-done-today policy */
  idempotentSkipToday?: boolean
}

/** Balance snapshot reading rule */
export interface BalanceVerifyRule {
  enabled: boolean
  mode: 'fetch_json' | 'dom_selector'
  /** Relative or absolute URL for fetch_json, e.g. /api/user/self */
  url?: string
  method?: 'GET' | 'POST'
  /** Dot path into JSON response, e.g. data.quota or balance */
  jsonPath?: string
  /** CSS selector for dom_selector mode */
  selector?: string
  /** Optional divisor for raw quota units (e.g. 500000 for New-API USD quota) */
  unitDivisor?: number
  /** Unit display label (e.g. USD, 积分) */
  unitLabel?: string
  extractNewApiUserHeader?: boolean
  /** Deprecated compatibility field. Balance movement no longer affects check-in status. */
  requirePositiveDelta?: boolean
}

/** Three-stage ChallengeWatcher timeout policy (soft / hard / idle) */
export interface ChallengeRule {
  /** Silent wait before escalating to manual confirmation (seconds) */
  softTimeoutSeconds?: number
  /** Hard total timeout for challenge resolution (seconds) */
  hardTimeoutSeconds?: number
  /** Escalate early when challenge page stays idle/unchanged for this many seconds */
  idleTimeoutSeconds?: number
  /** Queue manual CF confirmation into need_manual queue instead of blocking subsequent sites */
  deferToManualQueue?: boolean
}

/** Recipe DSL step (L2 Recipe 解释器) */
export type RecipeStep =
  | { type: 'goto'; url: string; waitCf?: boolean }
  | { type: 'wait'; ms: number }
  | {
      type: 'click'
      selector?: string
      text?: string
      optional?: boolean
      alternatives?: string[]
      signedSelector?: string
    }
  | {
      type: 'extract_text'
      /** CSS selector to read innerText/textContent from (prefers visible match) */
      selector: string
      /** Variable name to store extracted text (defaults to 'copied', usable as {{copied}} in fill/fetch) */
      saveAs?: string
      /** Optional JavaScript regex; if it has a capture group, group 1 is saved, else full match */
      regex?: string
      /** Also copy extracted text to system clipboard */
      copyToClipboard?: boolean
    }
  | { type: 'fill'; selector: string; value: string }
  | {
      type: 'fetch'
      url: string
      method?: 'GET' | 'POST'
      headers?: Record<string, string>
      body?: string
      extractNewApiUserHeader?: boolean
    }
  | { type: 'logout' }
  | { type: 'login' }
  | { type: 'run_workflow'; flow: 'login' | 'checkin' | 'balance' }
  | { type: 'assert_text'; keywords: string[] }

/** Allowed UI steps executed before OAuth/password login (excludes recursive login/logout/check-in steps) */
export type PreLoginStep = Extract<
  RecipeStep,
  { type: 'goto' | 'wait' | 'click' | 'extract_text' | 'fill' }
>

export interface JsonResponseAssertion {
  jsonPath: string
  equals: string | number | boolean | null
}

export interface SiteTemplateSource {
  presetId: string
  version: number
  baseline: Record<string, unknown>
}

export interface CheckinRule {
  mode: CheckinActionMode
  buttonSelector?: string
  buttonText?: string
  fetchUrl?: string
  fetchMethod?: 'GET' | 'POST'
  fetchHeaders?: Record<string, string>
  fetchBody?: string
  responseAssertion?: JsonResponseAssertion
  statusQuery?: JsonResponseAssertion & { url: string }
  /** Optional header extracted from localStorage, e.g. New-Api-User from user.id */
  extractNewApiUserHeader?: boolean
  successKeywords: string[]
  alreadySignedKeywords: string[]
  failureKeywords?: string[]
  /** Extra wait milliseconds after page ready before acting */
  settleDelayMs?: number
}

export interface CheckinTrial {
  date: string
  accountId?: string
  state: 'pending' | 'attempted' | 'verified'
  steps: Extract<RecipeStep, { type: 'click' }>[]
}
export interface SiteConfig {
  workflows?: WorkflowSet
  resource?: ResourceProfile
  trial?: CheckinTrial
  previousRule?: Pick<SiteConfig, 'checkinRule' | 'steps' | 'verify' | 'checkinUrl'>
  id: string
  name: string
  siteUrl: string
  loginUrl?: string
  checkinUrl?: string
  authType: AuthType
  enabled: boolean
  /** Whether this site participates in scheduled / catch-up / Run All automatic check-in (default: true) */
  autoCheckin?: boolean
  sessionScope?: SessionScope
  /** Optional explicit partition override (e.g. persist:ag-github) */
  partition?: string
  cfAutoWaitSeconds?: number
  notes?: string
  template?: SiteTemplateSource
  loginRule: LoginRule
  checkinRule: CheckinRule
  /** Optional multi-account list; empty/omitted uses site-level default account */
  accounts?: SiteAccount[]
  /** Optional advanced rules (fresh login, direct HTTP, reward on login) */
  rules?: SiteRules
  /** Optional balance snapshot reader configuration */
  verify?: BalanceVerifyRule
  /** Optional per-site soft/hard/idle challenge timeouts */
  challenge?: ChallengeRule
  /** Optional ordered recipe DSL steps (used when checkinRule.mode === 'steps' or explicitly set) */
  steps?: RecipeStep[]
  createdAt: string
  updatedAt: string
}

/** Input payload from renderer when creating/updating a site */
export interface SiteUpsertInput {
  trialRequest?: { action: 'stage' | 'discard' | 'approve'; accountId?: string }
  id?: string
  name: string
  siteUrl: string
  loginUrl?: string
  checkinUrl?: string
  authType: AuthType
  enabled: boolean
  /** Whether this site participates in scheduled / catch-up / Run All automatic check-in (default: true) */
  autoCheckin?: boolean
  sessionScope?: SessionScope
  partition?: string
  cfAutoWaitSeconds?: number
  notes?: string
  template?: SiteTemplateSource
  loginRule: Omit<LoginRule, 'encryptedPassword' | 'hasPassword'> & {
    /** Plaintext password provided only on create/update; omitted or empty keeps existing password */
    password?: string
    clearPassword?: boolean
  }
  checkinRule: CheckinRule
  accounts?: SiteAccountInput[]
  rules?: SiteRules
  verify?: BalanceVerifyRule
  challenge?: ChallengeRule
  steps?: RecipeStep[]
}

export interface IdentityState {
  provider: IdentityProvider
  status: IdentityAuthStatus
  username?: string
  checkedAt?: string
  error?: string
}

export interface StepLogEntry {
  timestamp: string
  level: 'info' | 'warn' | 'error'
  phase: SiteRunStatus
  message: string
}

export interface BalanceSnapshot {
  before?: number
  after?: number
  delta?: number
  unit?: string
}

export interface FailureEvidence {
  capturedAt: string
  url: string
  title?: string
  /** Safe basename inside <dataDir>/evidence/ */
  screenshotFile?: string
  alerts?: string[]
  visibleButtons?: string[]
  bodySnippet?: string
}

export interface SiteFaultInfo {
  code: string
  label: string
}

/** Learned HTTP check-in endpoint observed automatically during a successful browser click run */
export interface LearnedFastPath {
  url: string
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  extractNewApiUserHeader?: boolean
  learnedAt: string
}

export type VerificationLevel = 'balance_verified' | 'action_verified' | 'passive_unverified'

export interface AttemptState {
  businessRejected?: boolean
  submitted?: boolean
  retryCount?: number
  nextRetryAt?: string
  recoveryReason?: 'network' | 'timeout' | 'identity' | 'rule' | 'manual' | 'uncertain'
  identityRetried?: boolean
  scheduledOrigin?: boolean
}

export interface SiteDailyStatus extends AttemptState {
  siteId: string
  accountId?: string
  accountLabel?: string
  date: string
  status: SiteRunStatus
  message: string
  updatedAt: string
  durationMs?: number
  balance?: BalanceSnapshot
  siteFault?: SiteFaultInfo
  verification?: VerificationLevel
  /** True when skipped idempotently because today's ledger already marked the account done */
  skippedIdempotent?: boolean
}

export interface SiteRunResult extends AttemptState {
  siteId: string
  siteName: string
  accountId?: string
  accountLabel?: string
  authType: AuthType
  status: SiteRunStatus
  message: string
  startedAt: string
  finishedAt: string
  durationMs: number
  logs: StepLogEntry[]
  balance?: BalanceSnapshot
  evidence?: FailureEvidence
  siteFault?: SiteFaultInfo
  verification?: VerificationLevel
  /** True when skipped idempotently because today's ledger already marked the account done */
  skippedIdempotent?: boolean
  /** True when execution deferred to the manual queue (need_manual) */
  deferredUrl?: string
  deferredPartition?: string
}

export interface RunRecord {
  autoTargets?: string[]
  appVersion?: string
  id: string
  trigger:
    | 'manual_all'
    | 'manual_single'
    | 'manual_mark'
    | 'resume_skipped'
    | 'scheduled'
    | 'catchup'
    | 'selected'
    | 'recovery'
    | 'auto_retry'
  date: string
  startedAt: string
  finishedAt?: string
  results: SiteRunResult[]
  /** True in snapshot summaries when historical step logs were omitted and should be fetched on demand */
  logsOmitted?: boolean
}

export interface ManualQueueItem {
  siteId: string
  siteName: string
  accountId?: string
  accountLabel?: string
  partition: string
  url: string
  reason: string
  queuedAt: string
  stage?: 'before_submit' | 'after_submit' | 'unknown'
}

export interface RunRecoveryState {
  runId: string
  trigger: RunRecord['trigger']
  date: string
  startedAt: string
  targets: Array<{
    siteId: string
    accountId?: string
    phase?: 'pending' | 'started'
    balanceBefore?: number
  }>
  completedKeys: string[]
  manualQueue: ManualQueueItem[]
}

export interface PromptItem {
  id: string
  title: string
  content: string
  tags?: string[]
  pinned?: boolean
  /** Optional linked site ID; omitted for standalone global AI prompts */
  siteId?: string
  createdAt: string
  updatedAt: string
}

export interface PromptUpsertInput {
  id?: string
  title: string
  content: string
  tags?: string[]
  pinned?: boolean
  siteId?: string
}

export interface BackupPreview {
  version: number
  entries: Array<{ name: string; siteUrl: string; action: 'add' | 'update' }>
  promptEntries?: Array<{ title: string; action: 'add' | 'update' }>
  settingsChanged: boolean
  errors: string[]
}

export type BackupConflictPolicy = 'update' | 'skip'

export interface AppSettings {
  scheduleEnabled: boolean
  scheduleTimes: string[]
  catchUpMissedSchedule: boolean
  minimizeToTrayOnClose: boolean
  openAtLogin: boolean
  notifyOnComplete: boolean
  notifyExceptionsOnly?: boolean
  autoResumeIdentity?: boolean
  notifyOnAttention: boolean
  /** Legacy/soft silent wait seconds before manual escalation */
  cfAutoWaitSeconds: number
  /** Hard manual/challenge timeout seconds */
  cfManualTimeoutSeconds: number
  /** Idle challenge timeout seconds before early escalation */
  cfIdleTimeoutSeconds: number
  autoHideAfterCf: boolean
  showRunnerWindowAlways: boolean
  logRetentionDays: number
  /** Stage-0 background identity keep-alive interval in minutes (0 disables) */
  identityKeepAliveMinutes: number
  /** Skip sites/accounts already succeeded today during batch runs */
  idempotentSkipDoneToday: boolean
  /** Defer manual CF challenges into a consolidated need_manual queue during batch runs */
  deferCfToManualQueue: boolean
  /** Max parallel sites across distinct hosts & session partitions during batch runs (1..3) */
  batchConcurrency: number
  /** Automatically check GitHub Releases for newer app versions after startup */
  autoCheckUpdateOnStartup: boolean
}

export type UpdateStatus =
  'idle' | 'checking' | 'up_to_date' | 'available' | 'downloading' | 'downloaded' | 'error'

export interface UpdateAssetInfo {
  name: string
  downloadUrl: string
  size: number
  kind: 'nsis' | 'portable' | 'dmg' | 'appimage' | 'deb' | 'other'
}

export interface UpdateReleaseEntry {
  version: string
  name: string
  publishedAt?: string
  notes: string
}

export interface AppUpdateState {
  status: UpdateStatus
  currentVersion: string
  latestVersion?: string
  releaseUrl?: string
  releaseName?: string
  releaseNotes?: string
  /** Ordered newest-first list of releases newer than currentVersion (latest + intermediate versions) */
  releaseHistory?: UpdateReleaseEntry[]
  publishedAt?: string
  asset?: UpdateAssetInfo
  downloadedBytes?: number
  totalBytes?: number
  progressPercent?: number
  downloadedPath?: string
  dismissed?: boolean
  checkedAt?: string
  error?: string
}

export interface ActiveRunState {
  running: boolean
  /** True once user requested cancellation and the orchestrator is unwinding in-flight tasks */
  cancelling?: boolean
  runId?: string
  currentSiteId?: string
  currentSiteName?: string
  currentStatus?: SiteRunStatus
  /** Site IDs currently executing in parallel (populated during concurrent batch runs) */
  activeSiteIds?: string[]
  /** Display names currently executing in parallel */
  activeSiteNames?: string[]
  cfManualSiteId?: string
  cfManualSiteName?: string
  cfManualMessage?: string
  skippedByProvider: Record<IdentityProvider, string[]>
  /** Providers that just recovered login while skipped sites are waiting to resume */
  readyToResumeProviders: IdentityProvider[]
  /** Consolidated need_manual queue accumulated during a run */
  manualQueue: ManualQueueItem[]
}

export interface PickedElementResult {
  inspectionOnly?: boolean
  selector: string
  alternatives: string[]
  tagName: string
  text: string
  inputType?: string
  isStable: boolean
  warning?: string
  suggestedStep: RecipeStep
}

export interface EmbeddedBrowserTabInfo {
  tabId: string
  siteId: string
  siteName: string
  accountId?: string
  accountLabel?: string
  partition: string
  url: string
  title: string
  loading: boolean
  isManualCheckin?: boolean
}

export interface EmbeddedBrowserLoadError {
  errorCode: number
  errorDescription: string
  validatedURL: string
}

export interface EmbeddedBrowserFindState {
  active: boolean
  query: string
  activeMatchOrdinal: number
  matches: number
}

export interface EmbeddedBrowserDownloadState {
  fileName: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
  savePath?: string
}

export interface EmbeddedBrowserSessionInfo {
  partition: string
  partitionLabel: string
  siteCookieCount: number
  hasCfClearance: boolean
  cfClearanceExpiresAt?: string
  otherAccountPartitionsCount: number
}

export interface SelectorHighlightResult {
  selector: string
  matchCount: number
  frameCount: number
  error?: string
}

export type EmbeddedBrowserActionType =
  | 'back'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'zoom_in'
  | 'zoom_out'
  | 'zoom_reset'
  | 'devtools'
  | 'open_external'

export type EmbeddedBrowserSessionActionType =
  'clear_site_cookies' | 'sync_cf_clearance' | 'show_download_in_folder' | 'dismiss_download'

export interface EmbeddedBrowserAutoLoginResult {
  ok: boolean
  status: 'success' | 'already_logged_in' | 'auth_required' | 'cancelled' | 'failed'
  message: string
}

export interface EmbeddedBrowserState {
  /** Confirmable, observed main-frame redirect. Only origins cross the bridge. */
  workflowRedirect?: { from: string; to: string }
  open: boolean
  visible: boolean
  activeTabId?: string
  siteId?: string
  siteName?: string
  accountId?: string
  accountLabel?: string
  partition?: string
  url: string
  title: string
  loading: boolean
  autoLoginRunning?: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoomFactor: number
  tabs: EmbeddedBrowserTabInfo[]
  isManualCheckin?: boolean
  pickerActive?: boolean
  lastPicked?: PickedElementResult
  pickRevision?: number
  recordingStartUrl?: string
  recordingActive?: boolean
  recordedSteps?: RecipeStep[]
  find?: EmbeddedBrowserFindState
  loadError?: EmbeddedBrowserLoadError
  lastDownload?: EmbeddedBrowserDownloadState
}

export interface EmbeddedBrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface LiveProgressEvent {
  changedSite?: SiteConfig
  type:
    'state' | 'site_status' | 'log' | 'identities' | 'run_finished' | 'embedded_browser' | 'update'
  activeRun?: ActiveRunState
  siteId?: string
  status?: SiteRunStatus
  message?: string
  log?: StepLogEntry
  identities?: Record<IdentityProvider, IdentityState>
  dailyStatus?: Record<string, SiteDailyStatus>
  /** Incremental patch containing only the mutated site/account ledger keys */
  dailyStatusPatch?: Record<string, SiteDailyStatus>
  runRecord?: RunRecord
  embeddedBrowser?: EmbeddedBrowserState
  update?: AppUpdateState
}

export interface AppSnapshot {
  today: string
  sites: SiteConfig[]
  prompts: PromptItem[]
  settings: AppSettings
  identities: Record<IdentityProvider, IdentityState>
  dailyStatus: Record<string, SiteDailyStatus>
  activeRun: ActiveRunState
  runs: RunRecord[]
  nextScheduledTime?: string
  embeddedBrowser: EmbeddedBrowserState
  update: AppUpdateState
  recovery?: RunRecoveryState
  storageWarnings?: string[]
}

export interface SitePreset {
  id: string
  name: string
  summary: string
  authType: AuthType
  template: Omit<SiteUpsertInput, 'id'>
  version?: number
}

export const DEFAULT_SETTINGS: AppSettings = {
  scheduleEnabled: true,
  scheduleTimes: ['09:00'],
  catchUpMissedSchedule: true,
  minimizeToTrayOnClose: true,
  openAtLogin: false,
  notifyOnComplete: true,
  notifyExceptionsOnly: false,
  autoResumeIdentity: false,
  notifyOnAttention: true,
  cfAutoWaitSeconds: 12,
  cfManualTimeoutSeconds: 180,
  cfIdleTimeoutSeconds: 20,
  autoHideAfterCf: true,
  showRunnerWindowAlways: false,
  logRetentionDays: 30,
  identityKeepAliveMinutes: 30,
  idempotentSkipDoneToday: true,
  deferCfToManualQueue: false,
  batchConcurrency: 2,
  autoCheckUpdateOnStartup: true
}
