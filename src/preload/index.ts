import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type SiteSignApi } from '../shared/ipc'
import type { LiveProgressEvent } from '../shared/types'

const api: SiteSignApi = {
  confirmWorkflowRedirect: (tabId, origin) =>
    ipcRenderer.invoke(IPC_CHANNELS.CONFIRM_WORKFLOW_REDIRECT, tabId, origin),
  startWorkflowCapture: (tabId, kind) =>
    ipcRenderer.invoke(IPC_CHANNELS.START_WORKFLOW_CAPTURE, tabId, kind),
  previewWorkflowTarget: (tabId, step) =>
    ipcRenderer.invoke(IPC_CHANNELS.PREVIEW_WORKFLOW_TARGET, tabId, step),
  saveWorkflows: (tabId, set) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_WORKFLOWS, tabId, set),
  runSavedWorkflow: (tabId, flow) =>
    ipcRenderer.invoke(IPC_CHANNELS.RUN_WORKFLOW, tabId, null, { flow }),
  testWorkflow: (tabId, set, run) => ipcRenderer.invoke(IPC_CHANNELS.RUN_WORKFLOW, tabId, set, run),
  getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.GET_SNAPSHOT),
  savePickedBalance: (tabId, revision, selector) =>
    ipcRenderer.invoke(IPC_CHANNELS.SAVE_PICKED_BALANCE, tabId, revision, selector),
  editResource: (siteId, accountId, edit) =>
    ipcRenderer.invoke(IPC_CHANNELS.EDIT_RESOURCE, siteId, accountId, edit),
  refreshResource: (siteId, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.REFRESH_RESOURCE, siteId, accountId),
  upsertSite: (input) => ipcRenderer.invoke(IPC_CHANNELS.UPSERT_SITE, input),
  deleteSite: (siteId) => ipcRenderer.invoke(IPC_CHANNELS.DELETE_SITE, siteId),
  upsertPrompt: (input) => ipcRenderer.invoke(IPC_CHANNELS.UPSERT_PROMPT, input),
  deletePrompt: (promptId) => ipcRenderer.invoke(IPC_CHANNELS.DELETE_PROMPT, promptId),
  toggleSite: (siteId, enabled) => ipcRenderer.invoke(IPC_CHANNELS.TOGGLE_SITE, siteId, enabled),
  toggleSiteAutoCheckin: (siteId, autoCheckin) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOGGLE_SITE_AUTO_CHECKIN, siteId, autoCheckin),
  toggleSitesAutoCheckin: (siteIds, autoCheckin) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOGGLE_SITES_AUTO_CHECKIN, siteIds, autoCheckin),
  updateSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_SETTINGS, patch),
  checkIdentity: (provider) => ipcRenderer.invoke(IPC_CHANNELS.CHECK_IDENTITY, provider),
  checkAllIdentities: () => ipcRenderer.invoke(IPC_CHANNELS.CHECK_ALL_IDENTITIES),
  openIdentityLogin: (provider) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_IDENTITY_LOGIN, provider),
  runAll: () => ipcRenderer.invoke(IPC_CHANNELS.RUN_ALL),
  runSingle: (siteId) => ipcRenderer.invoke(IPC_CHANNELS.RUN_SINGLE, siteId),
  runSelected: (siteIds, failedOnly) =>
    ipcRenderer.invoke(IPC_CHANNELS.RUN_SELECTED, siteIds, failedOnly),
  runAccount: (siteId, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.RUN_ACCOUNT, siteId, accountId),
  toggleSelected: (siteIds, enabled) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOGGLE_SELECTED, siteIds, enabled),
  dryRunSite: (input) => ipcRenderer.invoke(IPC_CHANNELS.DRY_RUN_SITE, input),
  resumeSkipped: (provider) => ipcRenderer.invoke(IPC_CHANNELS.RESUME_SKIPPED, provider),
  clearSkippedSites: (provider) => ipcRenderer.invoke(IPC_CHANNELS.CLEAR_SKIPPED_SITES, provider),
  openManualQueueItem: (siteId, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_MANUAL_QUEUE_ITEM, siteId, accountId),
  clearManualQueue: () => ipcRenderer.invoke(IPC_CHANNELS.CLEAR_MANUAL_QUEUE),
  cancelRun: () => ipcRenderer.invoke(IPC_CHANNELS.CANCEL_RUN),
  focusRunnerWindow: () => ipcRenderer.invoke(IPC_CHANNELS.FOCUS_RUNNER_WINDOW),
  openManualSite: (siteId) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_MANUAL_SITE, siteId),
  openSiteInBrowser: (siteId, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_SITE_BROWSER, siteId, accountId),
  setEmbeddedBrowserBounds: (bounds) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_BOUNDS, bounds),
  setEmbeddedBrowserVisible: (visible) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_VISIBLE, visible),
  navigateEmbeddedBrowser: (url) => ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_NAVIGATE, url),
  embeddedBrowserAction: (action) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_ACTION, action),
  setEmbeddedBrowserPicker: (enabled) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_PICKER, enabled),
  highlightEmbeddedBrowserSelector: (selector) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_HIGHLIGHT, selector),
  setEmbeddedBrowserRecording: (enabled) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING, enabled),
  editEmbeddedBrowserRecording: (action) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING_EDIT, action),
  switchEmbeddedBrowserTab: (tabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_SWITCH_TAB, tabId),
  closeEmbeddedBrowserTab: (tabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_CLOSE_TAB, tabId),
  findInEmbeddedBrowser: (query, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_FIND, query, options),
  getEmbeddedBrowserSessionInfo: () =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_INFO),
  embeddedBrowserSessionAction: (action) =>
    ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_ACTION, action),
  embeddedBrowserAutoLogin: (cancel) =>
    cancel === undefined
      ? ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN)
      : ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN, cancel),
  closeEmbeddedBrowser: () => ipcRenderer.invoke(IPC_CHANNELS.EMBEDDED_BROWSER_CLOSE),
  debugClick: (tab, phase, index, execute) =>
    ipcRenderer.invoke(IPC_CHANNELS.DEBUG_CLICK, tab, phase, index, execute),
  markManualSigned: (siteId, alreadySigned, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MARK_MANUAL_SIGNED, siteId, alreadySigned, accountId),
  clearBrowserCache: (scope) => ipcRenderer.invoke(IPC_CHANNELS.CLEAR_BROWSER_CACHE, scope),
  clearLogs: () => ipcRenderer.invoke(IPC_CHANNELS.CLEAR_LOGS),
  getRunDetail: (runId) => ipcRenderer.invoke(IPC_CHANNELS.GET_RUN_DETAIL, runId),
  readEvidenceImage: (fileName) => ipcRenderer.invoke(IPC_CHANNELS.READ_EVIDENCE_IMAGE, fileName),
  exportSites: () => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_SITES),
  exportBackup: () => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_BACKUP),
  previewBackup: (jsonText) => ipcRenderer.invoke(IPC_CHANNELS.PREVIEW_BACKUP, jsonText),
  importBackup: (jsonText, policy) =>
    ipcRenderer.invoke(IPC_CHANNELS.IMPORT_BACKUP, jsonText, policy),
  restoreBackupCheckpoint: () => ipcRenderer.invoke(IPC_CHANNELS.RESTORE_CHECKPOINT),
  importSites: (jsonText) => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_SITES, jsonText),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.CHECK_FOR_UPDATES),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_UPDATE),
  cancelUpdateDownload: () => ipcRenderer.invoke(IPC_CHANNELS.CANCEL_UPDATE_DOWNLOAD),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.INSTALL_UPDATE),
  openReleasePage: () => ipcRenderer.invoke(IPC_CHANNELS.OPEN_RELEASE_PAGE),
  dismissUpdateNotice: () => ipcRenderer.invoke(IPC_CHANNELS.DISMISS_UPDATE_NOTICE),
  onProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: LiveProgressEvent): void => {
      listener(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.PROGRESS_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.PROGRESS_EVENT, handler)
    }
  }
}

contextBridge.exposeInMainWorld('siteSignApi', api)
