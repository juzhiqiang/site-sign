import type { WorkflowSet, WorkflowRun, WorkflowReport, WorkflowStep } from './workflows'
import type {
  AppSettings,
  AppSnapshot,
  AppUpdateState,
  BackupConflictPolicy,
  BackupPreview,
  EmbeddedBrowserActionType,
  EmbeddedBrowserAutoLoginResult,
  EmbeddedBrowserBounds,
  EmbeddedBrowserSessionActionType,
  EmbeddedBrowserSessionInfo,
  EmbeddedBrowserState,
  IdentityProvider,
  IdentityState,
  LiveProgressEvent,
  PromptItem,
  PromptUpsertInput,
  ResourceEdit,
  RunRecord,
  SelectorHighlightResult,
  SiteConfig,
  SiteRunResult,
  SiteUpsertInput
} from './types'

export const IPC_CHANNELS = {
  CONFIRM_WORKFLOW_REDIRECT: 'sitesign:confirm-workflow-redirect',
  START_WORKFLOW_CAPTURE: 'sitesign:start-workflow-capture',
  PREVIEW_WORKFLOW_TARGET: 'sitesign:preview-workflow-target',
  SAVE_WORKFLOWS: 'sitesign:save-workflows',
  RUN_WORKFLOW: 'sitesign:run-workflow',
  GET_SNAPSHOT: 'sitesign:get-snapshot',
  SAVE_PICKED_BALANCE: 'sitesign:save-picked-balance',
  EDIT_RESOURCE: 'sitesign:edit-resource',
  REFRESH_RESOURCE: 'sitesign:refresh-resource',
  UPSERT_SITE: 'sitesign:upsert-site',
  DELETE_SITE: 'sitesign:delete-site',
  UPSERT_PROMPT: 'sitesign:upsert-prompt',
  DELETE_PROMPT: 'sitesign:delete-prompt',
  TOGGLE_SITE: 'sitesign:toggle-site',
  TOGGLE_SITE_AUTO_CHECKIN: 'sitesign:toggle-site-auto-checkin',
  TOGGLE_SITES_AUTO_CHECKIN: 'sitesign:toggle-sites-auto-checkin',
  UPDATE_SETTINGS: 'sitesign:update-settings',
  CHECK_IDENTITY: 'sitesign:check-identity',
  CHECK_ALL_IDENTITIES: 'sitesign:check-all-identities',
  OPEN_IDENTITY_LOGIN: 'sitesign:open-identity-login',
  RUN_ALL: 'sitesign:run-all',
  RUN_SINGLE: 'sitesign:run-single',
  RUN_SELECTED: 'sitesign:run-selected',
  RUN_ACCOUNT: 'sitesign:run-account',
  TOGGLE_SELECTED: 'sitesign:toggle-selected',
  EXPORT_BACKUP: 'sitesign:export-backup',
  PREVIEW_BACKUP: 'sitesign:preview-backup',
  IMPORT_BACKUP: 'sitesign:import-backup',
  RESTORE_CHECKPOINT: 'sitesign:restore-checkpoint',
  DRY_RUN_SITE: 'sitesign:dry-run-site',
  RESUME_SKIPPED: 'sitesign:resume-skipped',
  CLEAR_SKIPPED_SITES: 'sitesign:clear-skipped-sites',
  OPEN_MANUAL_QUEUE_ITEM: 'sitesign:open-manual-queue-item',
  CLEAR_MANUAL_QUEUE: 'sitesign:clear-manual-queue',
  CANCEL_RUN: 'sitesign:cancel-run',
  FOCUS_RUNNER_WINDOW: 'sitesign:focus-runner-window',
  OPEN_MANUAL_SITE: 'sitesign:open-manual-site',
  OPEN_SITE_BROWSER: 'sitesign:open-site-browser',
  EMBEDDED_BROWSER_BOUNDS: 'sitesign:embedded-browser-bounds',
  EMBEDDED_BROWSER_VISIBLE: 'sitesign:embedded-browser-visible',
  EMBEDDED_BROWSER_NAVIGATE: 'sitesign:embedded-browser-navigate',
  EMBEDDED_BROWSER_ACTION: 'sitesign:embedded-browser-action',
  EMBEDDED_BROWSER_PICKER: 'sitesign:embedded-browser-picker',
  EMBEDDED_BROWSER_HIGHLIGHT: 'sitesign:embedded-browser-highlight',
  EMBEDDED_BROWSER_RECORDING: 'sitesign:embedded-browser-recording',
  EMBEDDED_BROWSER_RECORDING_EDIT: 'sitesign:embedded-browser-recording-edit',
  EMBEDDED_BROWSER_SWITCH_TAB: 'sitesign:embedded-browser-switch-tab',
  EMBEDDED_BROWSER_CLOSE_TAB: 'sitesign:embedded-browser-close-tab',
  EMBEDDED_BROWSER_FIND: 'sitesign:embedded-browser-find',
  EMBEDDED_BROWSER_SESSION_INFO: 'sitesign:embedded-browser-session-info',
  EMBEDDED_BROWSER_SESSION_ACTION: 'sitesign:embedded-browser-session-action',
  EMBEDDED_BROWSER_AUTO_LOGIN: 'sitesign:embedded-browser-auto-login',
  EMBEDDED_BROWSER_CLOSE: 'sitesign:embedded-browser-close',
  DEBUG_CLICK: 'sitesign:debug-click',
  MARK_MANUAL_SIGNED: 'sitesign:mark-manual-signed',
  CLEAR_BROWSER_CACHE: 'sitesign:clear-browser-cache',
  CLEAR_LOGS: 'sitesign:clear-logs',
  GET_RUN_DETAIL: 'sitesign:get-run-detail',
  READ_EVIDENCE_IMAGE: 'sitesign:read-evidence-image',
  EXPORT_SITES: 'sitesign:export-sites',
  IMPORT_SITES: 'sitesign:import-sites',
  CHECK_FOR_UPDATES: 'sitesign:check-for-updates',
  DOWNLOAD_UPDATE: 'sitesign:download-update',
  CANCEL_UPDATE_DOWNLOAD: 'sitesign:cancel-update-download',
  INSTALL_UPDATE: 'sitesign:install-update',
  OPEN_RELEASE_PAGE: 'sitesign:open-release-page',
  DISMISS_UPDATE_NOTICE: 'sitesign:dismiss-update-notice',
  PROGRESS_EVENT: 'sitesign:progress-event'
} as const

export interface SiteSignApi {
  confirmWorkflowRedirect(tabId: string, origin: string): Promise<boolean>
  startWorkflowCapture(tabId: string, kind: 'picker' | 'recording'): Promise<void>
  previewWorkflowTarget(tabId: string, step: WorkflowStep): Promise<string>
  saveWorkflows(tabId: string, workflows: WorkflowSet): Promise<void>
  runSavedWorkflow(tabId: string, flow: 'login' | 'balance'): Promise<WorkflowReport>
  testWorkflow(tabId: string, workflows: WorkflowSet, run: WorkflowRun): Promise<WorkflowReport>
  getSnapshot(): Promise<AppSnapshot>
  savePickedBalance(
    tabId: string,
    revision: number,
    selector: string
  ): Promise<{ site: SiteConfig; amount?: number }>
  editResource(
    siteId: string,
    accountId: string | undefined,
    edit: ResourceEdit
  ): Promise<SiteConfig>
  refreshResource(siteId: string, accountId?: string): Promise<SiteConfig>
  upsertSite(input: SiteUpsertInput): Promise<SiteConfig>
  deleteSite(siteId: string): Promise<void>
  upsertPrompt(input: PromptUpsertInput): Promise<PromptItem>
  deletePrompt(promptId: string): Promise<void>
  toggleSite(siteId: string, enabled: boolean): Promise<SiteConfig>
  toggleSiteAutoCheckin(siteId: string, autoCheckin: boolean): Promise<SiteConfig>
  toggleSitesAutoCheckin(siteIds: string[], autoCheckin: boolean): Promise<SiteConfig[]>
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  checkIdentity(provider: IdentityProvider): Promise<IdentityState>
  checkAllIdentities(): Promise<Record<IdentityProvider, IdentityState>>
  openIdentityLogin(provider: IdentityProvider): Promise<IdentityState>
  runAll(): Promise<void>
  runSingle(siteId: string): Promise<void>
  runSelected(siteIds: string[], failedOnly?: boolean): Promise<void>
  runAccount(siteId: string, accountId: string): Promise<void>
  toggleSelected(siteIds: string[], enabled: boolean): Promise<void>
  dryRunSite(input: SiteUpsertInput): Promise<SiteRunResult>
  resumeSkipped(provider?: IdentityProvider): Promise<void>
  clearSkippedSites(provider?: IdentityProvider): Promise<void>
  openManualQueueItem(siteId: string, accountId?: string): Promise<void>
  clearManualQueue(): Promise<void>
  cancelRun(): Promise<void>
  focusRunnerWindow(): Promise<void>
  openManualSite(siteId: string): Promise<void>
  openSiteInBrowser(siteId: string, accountId?: string): Promise<EmbeddedBrowserState>
  setEmbeddedBrowserBounds(bounds: EmbeddedBrowserBounds): Promise<void>
  setEmbeddedBrowserVisible(visible: boolean): Promise<void>
  navigateEmbeddedBrowser(url: string): Promise<void>
  embeddedBrowserAction(action: EmbeddedBrowserActionType): Promise<EmbeddedBrowserState>
  setEmbeddedBrowserPicker(enabled: boolean): Promise<EmbeddedBrowserState>
  highlightEmbeddedBrowserSelector(selector: string): Promise<SelectorHighlightResult>
  setEmbeddedBrowserRecording(enabled: boolean): Promise<EmbeddedBrowserState>
  editEmbeddedBrowserRecording(action: 'undo' | 'clear'): Promise<EmbeddedBrowserState>
  switchEmbeddedBrowserTab(tabId: string): Promise<EmbeddedBrowserState>
  closeEmbeddedBrowserTab(tabId: string): Promise<EmbeddedBrowserState>
  findInEmbeddedBrowser(
    query: string,
    options?: { forward?: boolean; findNext?: boolean }
  ): Promise<void>
  getEmbeddedBrowserSessionInfo(): Promise<EmbeddedBrowserSessionInfo | null>
  embeddedBrowserSessionAction(
    action: EmbeddedBrowserSessionActionType
  ): Promise<{ ok: boolean; message: string; sessionInfo?: EmbeddedBrowserSessionInfo | null }>
  embeddedBrowserAutoLogin(cancel?: boolean): Promise<EmbeddedBrowserAutoLoginResult>
  closeEmbeddedBrowser(): Promise<void>
  debugClick(
    tabId: string,
    phase: 'steps' | 'preLoginSteps',
    index: number,
    execute: boolean
  ): Promise<{ count: number; clicked: boolean; matchedLabel?: string }>
  markManualSigned(siteId: string, alreadySigned?: boolean, accountId?: string): Promise<void>
  clearBrowserCache(scope: 'all' | 'cookies'): Promise<void>
  clearLogs(): Promise<void>
  getRunDetail(runId: string): Promise<RunRecord | null>
  readEvidenceImage(fileName: string): Promise<string | null>
  exportSites(): Promise<string>
  exportBackup(): Promise<string>
  previewBackup(jsonText: string): Promise<BackupPreview>
  importBackup(
    jsonText: string,
    policy: BackupConflictPolicy
  ): Promise<{ imported: number; updated: number }>
  restoreBackupCheckpoint(): Promise<void>
  importSites(jsonText: string): Promise<{ imported: number; updated?: number }>
  checkForUpdates(): Promise<AppUpdateState>
  downloadUpdate(): Promise<AppUpdateState>
  cancelUpdateDownload(): Promise<AppUpdateState>
  installUpdate(): Promise<{ launched: boolean; mode: 'installer' | 'folder' }>
  openReleasePage(): Promise<void>
  dismissUpdateNotice(): Promise<AppUpdateState>
  onProgress(listener: (event: LiveProgressEvent) => void): () => void
}
