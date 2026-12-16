import type {
  AppSettings,
  AppSnapshot,
  AppUpdateState,
  BackupConflictPolicy,
  BackupPreview,
  EmbeddedBrowserBounds,
  EmbeddedBrowserState,
  IdentityProvider,
  IdentityState,
  LiveProgressEvent,
  SiteConfig,
  SiteRunResult,
  SiteUpsertInput
} from './types'

export const IPC_CHANNELS = {
  GET_SNAPSHOT: 'sitesign:get-snapshot',
  UPSERT_SITE: 'sitesign:upsert-site',
  DELETE_SITE: 'sitesign:delete-site',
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
  EMBEDDED_BROWSER_CLOSE: 'sitesign:embedded-browser-close',
  MARK_MANUAL_SIGNED: 'sitesign:mark-manual-signed',
  CLEAR_BROWSER_CACHE: 'sitesign:clear-browser-cache',
  CLEAR_LOGS: 'sitesign:clear-logs',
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
  getSnapshot(): Promise<AppSnapshot>
  upsertSite(input: SiteUpsertInput): Promise<SiteConfig>
  deleteSite(siteId: string): Promise<void>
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
  openSiteInBrowser(siteId: string): Promise<EmbeddedBrowserState>
  setEmbeddedBrowserBounds(bounds: EmbeddedBrowserBounds): Promise<void>
  setEmbeddedBrowserVisible(visible: boolean): Promise<void>
  navigateEmbeddedBrowser(url: string): Promise<void>
  embeddedBrowserAction(action: 'back' | 'forward' | 'reload'): Promise<void>
  setEmbeddedBrowserPicker(enabled: boolean): Promise<EmbeddedBrowserState>
  closeEmbeddedBrowser(): Promise<void>
  markManualSigned(siteId: string, alreadySigned?: boolean): Promise<void>
  clearBrowserCache(scope: 'all' | 'cookies'): Promise<void>
  clearLogs(): Promise<void>
  readEvidenceImage(fileName: string): Promise<string | null>
  exportSites(): Promise<string>
  exportBackup(): Promise<string>
  previewBackup(jsonText: string): Promise<BackupPreview>
  importBackup(jsonText: string, policy: BackupConflictPolicy): Promise<{ imported: number; updated: number }>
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
