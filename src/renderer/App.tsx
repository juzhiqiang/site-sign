import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { computeSiteHealthSummaries } from '../shared/health-utils'
import { hasAutoCheckinTarget } from '../shared/site-utils'
import { buildPreLoginStepFromPicked } from '../shared/selector-utils'
import type {
  EmbeddedBrowserActionType,
  EmbeddedBrowserSessionActionType,
  PickedElementResult,
  PreLoginStep,
  RecipeStep,
  SiteConfig,
  SitePreset,
  SiteUpsertInput
} from '../shared/types'
import { ActionBanner } from './components/ActionBanner'
import { AppSidebar } from './components/AppSidebar'
import type { SettingsCategoryId } from './components/settings/settings-search'
import { SitesWorkspace } from './components/sites/SitesWorkspace'
import { TopBar, type AppView, type ThemePreference } from './components/TopBar'
import { getSiteStatusMeta } from './components/status-meta'
import { useAppStore } from './hooks/useAppStore'

const EmbeddedBrowserView = lazy(() =>
  import('./components/EmbeddedBrowserView').then((m) => ({ default: m.EmbeddedBrowserView }))
)
const LogsView = lazy(() =>
  import('./components/logs/LogsView').then((m) => ({ default: m.LogsView }))
)
const SettingsView = lazy(() =>
  import('./components/settings/SettingsView').then((m) => ({ default: m.SettingsView }))
)
const SiteDrawer = lazy(() =>
  import('./components/site-drawer/SiteDrawer').then((m) => ({ default: m.SiteDrawer }))
)

const THEME_STORAGE_KEY = 'sitesign-theme'

function readInitialTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // ignore storage errors
  }
  return 'system'
}

export function App() {
  const store = useAppStore()
  const [activeView, setActiveView] = useState<AppView>('sites')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerSession, setDrawerSession] = useState(0)
  const [editingSite, setEditingSite] = useState<SiteConfig | null>(null)
  const [drawerPreset, setDrawerPreset] = useState<SitePreset | null>(null)
  const [settingsSectionReq, setSettingsSectionReq] = useState<{
    id: SettingsCategoryId
    seq: number
  } | null>(null)
  const [theme, setTheme] = useState<ThemePreference>(readInitialTheme)
  const [systemDark, setSystemDark] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  )

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent): void => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'system') {
      delete root.dataset.theme
      try {
        localStorage.removeItem(THEME_STORAGE_KEY)
      } catch {}
    } else {
      root.dataset.theme = theme
      try {
        localStorage.setItem(THEME_STORAGE_KEY, theme)
      } catch {}
    }
  }, [theme])

  const effectiveTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme

  const handleCycleTheme = useCallback((): void => {
    setTheme((prev) => {
      if (prev === 'system') return systemDark ? 'light' : 'dark'
      if (prev === 'light') return 'dark'
      return 'light'
    })
  }, [systemDark])

  const {
    setEmbeddedBrowserVisible,
    toggleSite,
    runSingle,
    deleteSite,
    openSiteInBrowser,
    openManualSite,
    markManualSigned,
    runAll,
    cancelRun,
    checkIdentity,
    openIdentityLogin,
    focusRunnerWindow,
    resumeSkipped,
    clearSkippedSites,
    openManualQueueItem,
    clearManualQueue,
    closeEmbeddedBrowser,
    clearLogs,
    navigateEmbeddedBrowser,
    embeddedBrowserAction,
    setEmbeddedBrowserPicker,
    highlightEmbeddedBrowserSelector,
    setEmbeddedBrowserRecording,
    editEmbeddedBrowserRecording,
    switchEmbeddedBrowserTab,
    closeEmbeddedBrowserTab,
    findInEmbeddedBrowser,
    getEmbeddedBrowserSessionInfo,
    embeddedBrowserSessionAction,
    setEmbeddedBrowserBounds,
    downloadUpdate,
    cancelUpdateDownload,
    installUpdate,
    dismissUpdateNotice
  } = store

  const handleOpenAddSite = useCallback((preset?: SitePreset): void => {
    setEditingSite(null)
    setDrawerPreset(preset ?? null)
    setDrawerSession((n) => n + 1)
    setDrawerOpen(true)
  }, [])

  const handleTopBarAddSite = useCallback((): void => {
    handleOpenAddSite()
  }, [handleOpenAddSite])

  const handleOpenEditSite = useCallback((site: SiteConfig): void => {
    setDrawerPreset(null)
    setEditingSite(site)
    setDrawerSession((n) => n + 1)
    setDrawerOpen(true)
  }, [])

  const handleDeleteSite = useCallback(
    (site: SiteConfig): void => {
      if (window.confirm(`确定要删除签到站点「${site.name}」吗？此操作无法撤销。`)) {
        void deleteSite(site.id)
      }
    },
    [deleteSite]
  )

  const handleToggleSite = useCallback(
    (id: string, enabled: boolean): void => {
      void toggleSite(id, enabled)
    },
    [toggleSite]
  )

  const handleRunSingle = useCallback(
    (id: string): void => {
      void runSingle(id)
    },
    [runSingle]
  )

  const handleMarkManualSigned = useCallback(
    (id: string): void => {
      void markManualSigned(id)
    },
    [markManualSigned]
  )

  const handleOpenSiteEmbedded = useCallback(
    async (siteId: string, accountId?: string): Promise<void> => {
      await openSiteInBrowser(siteId, accountId)
      setActiveView('browser')
    },
    [openSiteInBrowser]
  )

  const handleOpenManualEmbedded = useCallback(
    async (siteId: string): Promise<void> => {
      await openManualSite(siteId)
      setActiveView('browser')
    },
    [openManualSite]
  )

  const embeddedOpen = Boolean(store.snapshot?.embeddedBrowser?.open)
  const embeddedActiveTabId = store.snapshot?.embeddedBrowser?.activeTabId
  const prevEmbeddedOpenRef = useRef(false)
  const prevEmbeddedTabIdRef = useRef<string | undefined>(undefined)

  // Automatically switch to the embedded browser tab when main process opens a site (e.g. after auto-login+manual handoff)
  useEffect(() => {
    const openedNow = embeddedOpen && !prevEmbeddedOpenRef.current
    const switchedWhileOpen =
      embeddedOpen &&
      Boolean(embeddedActiveTabId) &&
      embeddedActiveTabId !== prevEmbeddedTabIdRef.current
    if (openedNow || switchedWhileOpen) {
      setActiveView('browser')
    }
    prevEmbeddedOpenRef.current = embeddedOpen
    prevEmbeddedTabIdRef.current = embeddedActiveTabId
  }, [embeddedOpen, embeddedActiveTabId])

  // Keep native WebContentsView hidden whenever drawer is open or user switches to another tab
  useEffect(() => {
    if (!embeddedOpen) return
    const shouldShow = activeView === 'browser' && !drawerOpen
    void setEmbeddedBrowserVisible(shouldShow)
  }, [activeView, drawerOpen, embeddedOpen, setEmbeddedBrowserVisible])

  const handleSelectView = useCallback((nextView: AppView): void => {
    if (nextView === 'settings') {
      setSettingsSectionReq(null)
    }
    setActiveView(nextView)
  }, [])

  // Keep the site workbench mounted while other views are shown (search, filter, selection
  // stay intact) and restore its scroll position when the user comes back from a page.
  const sitesScrollRef = useRef(0)
  const activeViewRef = useRef<AppView>('sites')
  useEffect(() => {
    const onScroll = (): void => {
      if (activeViewRef.current === 'sites') sitesScrollRef.current = window.scrollY
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useLayoutEffect(() => {
    activeViewRef.current = activeView
    window.scrollTo({
      top: activeView === 'sites' ? sitesScrollRef.current : 0,
      behavior: 'instant'
    })
  }, [activeView])

  const handleCloseDrawer = useCallback((): void => {
    setDrawerOpen(false)
  }, [])

  const handleBackToSites = useCallback((): void => {
    setActiveView('sites')
  }, [])

  const handleRunAll = useCallback((): void => {
    void runAll()
  }, [runAll])

  const handleCancelRun = useCallback((): void => {
    void cancelRun()
  }, [cancelRun])

  const handleCheckIdentity = useCallback(
    (p: 'linuxdo' | 'github'): void => {
      void checkIdentity(p)
    },
    [checkIdentity]
  )

  const handleOpenLogin = useCallback(
    (p: 'linuxdo' | 'github'): void => {
      void openIdentityLogin(p)
    },
    [openIdentityLogin]
  )

  const handleFocusRunner = useCallback((): void => {
    void focusRunnerWindow()
  }, [focusRunnerWindow])

  const handleResumeSkipped = useCallback(
    (p?: 'linuxdo' | 'github'): void => {
      void resumeSkipped(p)
    },
    [resumeSkipped]
  )

  const handleDismissSkipped = useCallback(
    (p?: 'linuxdo' | 'github'): void => {
      void clearSkippedSites(p)
    },
    [clearSkippedSites]
  )

  const handleOpenManualQueueEmbedded = useCallback(
    (siteId: string, accountId?: string): void => {
      void openManualQueueItem(siteId, accountId).then(() => setActiveView('browser'))
    },
    [openManualQueueItem]
  )

  const handleClearManualQueue = useCallback((): void => {
    void clearManualQueue()
  }, [clearManualQueue])

  const handleCloseEmbeddedBrowser = useCallback((): void => {
    void closeEmbeddedBrowser().then(() => setActiveView('sites'))
  }, [closeEmbeddedBrowser])

  const handleClearLogs = useCallback((): void => {
    void clearLogs()
  }, [clearLogs])

  const handleDownloadUpdate = useCallback((): void => {
    void downloadUpdate()
  }, [downloadUpdate])

  const handleCancelUpdateDownload = useCallback((): void => {
    void cancelUpdateDownload()
  }, [cancelUpdateDownload])

  const handleInstallUpdate = useCallback((): void => {
    void installUpdate()
  }, [installUpdate])

  const handleViewUpdateDetails = useCallback((): void => {
    setSettingsSectionReq((prev) => ({ id: 'update', seq: (prev?.seq ?? 0) + 1 }))
    setActiveView('settings')
  }, [])

  const handleDismissUpdate = useCallback((): void => {
    void dismissUpdateNotice()
  }, [dismissUpdateNotice])

  const handleNavigateEmbedded = useCallback(
    (url: string): void => {
      void navigateEmbeddedBrowser(url)
    },
    [navigateEmbeddedBrowser]
  )

  const handleEmbeddedAction = useCallback(
    (action: EmbeddedBrowserActionType): void => {
      void embeddedBrowserAction(action)
    },
    [embeddedBrowserAction]
  )

  const handleTogglePicker = useCallback(
    (enabled: boolean): void => {
      void setEmbeddedBrowserPicker(enabled)
    },
    [setEmbeddedBrowserPicker]
  )

  const handleToggleRecording = useCallback(
    (enabled: boolean): void => {
      void setEmbeddedBrowserRecording(enabled)
    },
    [setEmbeddedBrowserRecording]
  )

  const handleEditRecording = useCallback(
    (action: 'undo' | 'clear'): void => {
      void editEmbeddedBrowserRecording(action)
    },
    [editEmbeddedBrowserRecording]
  )

  const handleSwitchTab = useCallback(
    (tabId: string): void => {
      void switchEmbeddedBrowserTab(tabId)
    },
    [switchEmbeddedBrowserTab]
  )

  const handleCloseTab = useCallback(
    (tabId: string): void => {
      void closeEmbeddedBrowserTab(tabId).then((nextState) => {
        if (!nextState.open) {
          setActiveView('sites')
        }
      })
    },
    [closeEmbeddedBrowserTab]
  )

  const handleFindInPage = useCallback(
    (query: string, options?: { forward?: boolean; findNext?: boolean }): void => {
      void findInEmbeddedBrowser(query, options)
    },
    [findInEmbeddedBrowser]
  )

  const handleSessionAction = useCallback(
    (action: EmbeddedBrowserSessionActionType) => embeddedBrowserSessionAction(action),
    [embeddedBrowserSessionAction]
  )

  const handleBoundsChange = useCallback(
    (bounds: { x: number; y: number; width: number; height: number }): void => {
      void setEmbeddedBrowserBounds(bounds)
    },
    [setEmbeddedBrowserBounds]
  )

  const snapshot = store.snapshot
  const snapshotSites = snapshot?.sites
  const snapshotRuns = snapshot?.runs
  const snapshotToday = snapshot?.today
  const interfaceRun = useMemo(() => {
    if (!snapshot) return null
    return store.runPending ? { ...snapshot.activeRun, running: true } : snapshot.activeRun
  }, [snapshot, store.runPending])

  const hasEnabledAutoSites = useMemo(
    () => (snapshotSites ? snapshotSites.some((s) => hasAutoCheckinTarget(s)) : false),
    [snapshotSites]
  )

  const healthSummaries = useMemo(() => {
    if (!snapshotSites || !snapshotRuns || !snapshotToday) return []
    return computeSiteHealthSummaries(
      snapshotSites,
      snapshotRuns,
      snapshotToday,
      7,
      store.doneDailyStatus
    )
  }, [snapshotSites, snapshotRuns, snapshotToday, store.doneDailyStatus])

  const healthBySiteId = useMemo(
    () => new Map(healthSummaries.map((h) => [h.siteId, h])),
    [healthSummaries]
  )

  const attentionCount = useMemo(
    () => healthSummaries.filter((h) => h.needsAttention).length,
    [healthSummaries]
  )

  const hasUpdateAvailable = Boolean(
    snapshot?.update &&
      (snapshot.update.status === 'available' || snapshot.update.status === 'downloaded')
  )

  if (store.loading || !snapshot || !interfaceRun) {
    return (
      <div className="app-shell">
        <div className="workspace">
          <p className="field-hint">
            {store.error ? `加载失败: ${store.error}` : '正在初始化工作台...'}
          </p>
        </div>
      </div>
    )
  }

  const messageMeta = getSiteStatusMeta(store.stateMessage?.status)

  const buildSiteUpsertPayload = (site: SiteConfig): SiteUpsertInput => ({
    id: site.id,
    name: site.name,
    siteUrl: site.siteUrl,
    loginUrl: site.loginUrl,
    checkinUrl: site.checkinUrl,
    authType: site.authType,
    enabled: site.enabled,
    autoCheckin: site.autoCheckin,
    sessionScope: site.sessionScope,
    partition: site.partition,
    cfAutoWaitSeconds: site.cfAutoWaitSeconds,
    notes: site.notes,
    template: site.template,
    loginRule: {
      oauthButtonSelector: site.loginRule.oauthButtonSelector,
      oauthButtonText: site.loginRule.oauthButtonText,
      autoApproveOAuth: site.loginRule.autoApproveOAuth,
      username: site.loginRule.username,
      usernameSelector: site.loginRule.usernameSelector,
      passwordSelector: site.loginRule.passwordSelector,
      submitSelector: site.loginRule.submitSelector,
      loggedInSelector: site.loginRule.loggedInSelector,
      loginRedirectPatterns: site.loginRule.loginRedirectPatterns,
      preLoginSteps: site.loginRule.preLoginSteps
        ? site.loginRule.preLoginSteps.map((st) => ({ ...st }))
        : undefined
    },
    checkinRule: { ...site.checkinRule },
    accounts: site.accounts?.map((a) => ({
      id: a.id,
      label: a.label,
      authType: a.authType,
      partition: a.partition,
      enabled: a.enabled,
      username: a.username,
      oauthButtonSelector: a.oauthButtonSelector,
      oauthButtonText: a.oauthButtonText
    })),
    rules: site.rules ? { ...site.rules } : undefined,
    verify: site.verify ? { ...site.verify } : undefined,
    challenge: site.challenge ? { ...site.challenge } : undefined,
    steps: site.steps ? site.steps.map((st) => ({ ...st })) : undefined
  })

  const handleApplyPickedElement = async (
    siteId: string,
    target:
      | 'checkin_button'
      | 'oauth_button'
      | 'logged_in_selector'
      | 'balance_selector'
      | 'append_step'
      | 'append_pre_login_step',
    picked: PickedElementResult
  ): Promise<void> => {
    const site = snapshot.sites.find((s) => s.id === siteId)
    if (!site) return

    const basePayload = buildSiteUpsertPayload(site)
    const shortText = picked.text.trim().length <= 24 ? picked.text.trim() : ''
    if (target === 'checkin_button') {
      basePayload.checkinRule.buttonSelector = picked.selector
      if (shortText) {
        basePayload.checkinRule.buttonText = shortText
      }
    } else if (target === 'oauth_button') {
      basePayload.loginRule.oauthButtonSelector = picked.selector
      if (shortText) {
        basePayload.loginRule.oauthButtonText = shortText
      }
    } else if (target === 'logged_in_selector') {
      basePayload.loginRule.loggedInSelector = picked.selector
    } else if (target === 'balance_selector') {
      basePayload.verify = {
        ...site.verify,
        enabled: true,
        mode: 'dom_selector',
        selector: picked.selector,
        requirePositiveDelta: site.verify?.requirePositiveDelta ?? true
      }
    } else if (target === 'append_step') {
      basePayload.checkinRule.mode = 'steps'
      basePayload.steps = [...(basePayload.steps ?? []), picked.suggestedStep]
    } else if (target === 'append_pre_login_step') {
      basePayload.loginRule.preLoginSteps = [
        ...(basePayload.loginRule.preLoginSteps ?? []),
        buildPreLoginStepFromPicked(picked)
      ]
    }

    await store.upsertSite(basePayload)
  }

  const handleSaveRecordedSteps = async (
    siteId: string,
    target: 'steps' | 'preLoginSteps',
    recorded: RecipeStep[]
  ): Promise<void> => {
    const site = snapshot.sites.find((s) => s.id === siteId)
    if (!site || recorded.length === 0) return

    const basePayload = buildSiteUpsertPayload(site)
    if (target === 'steps') {
      basePayload.checkinRule.mode = 'steps'
      basePayload.steps = [...(basePayload.steps ?? []), ...recorded]
    } else {
      const converted: PreLoginStep[] = []
      for (const st of recorded) {
        if (st.type === 'click') {
          converted.push({ type: 'click', selector: st.selector, text: st.text })
        } else if (st.type === 'fill') {
          converted.push({ type: 'fill', selector: st.selector, value: st.value })
        } else if (st.type === 'wait') {
          converted.push({ type: 'wait', ms: st.ms })
        }
      }
      if (converted.length === 0) return
      basePayload.loginRule.preLoginSteps = [
        ...(basePayload.loginRule.preLoginSteps ?? []),
        ...converted
      ]
    }
    await store.upsertSite(basePayload)
  }

  const viewTitle =
    activeView === 'sites'
      ? '站点签到列表'
      : activeView === 'logs'
        ? '执行日志与历史批次'
        : activeView === 'settings'
          ? '定时与系统设置'
          : snapshot.embeddedBrowser.siteName || '内置浏览'

  const viewSubtitle =
    activeView === 'sites'
      ? `${snapshot.sites.length} 个站点`
      : activeView === 'logs'
        ? `${snapshot.runs.length} 条记录`
        : undefined

  return (
    <div className="app-shell">
      <AppSidebar
        activeView={activeView}
        onSelectView={handleSelectView}
        today={snapshot.today}
        sites={snapshot.sites}
        identities={snapshot.identities}
        dailyStatus={store.doneDailyStatus}
        nextScheduledTime={snapshot.nextScheduledTime}
        running={interfaceRun.running}
        hasEmbeddedBrowser={snapshot.embeddedBrowser.open}
        embeddedSiteName={snapshot.embeddedBrowser.siteName}
        attentionCount={attentionCount}
        hasUpdateAvailable={hasUpdateAvailable}
        onCheckIdentity={handleCheckIdentity}
        onOpenLogin={handleOpenLogin}
      />

      <div className="app-main">
        <TopBar
          activeView={activeView}
          title={viewTitle}
          subtitle={viewSubtitle}
          activeRun={interfaceRun}
          hasEnabledAutoSites={hasEnabledAutoSites}
          effectiveTheme={effectiveTheme}
          onToggleTheme={handleCycleTheme}
          onAddSite={handleTopBarAddSite}
          onRunAll={handleRunAll}
          onCancelRun={handleCancelRun}
        />

        {store.error && (
          <div className="app-notice action-banner danger" role="alert">
            操作失败：{store.error}
          </div>
        )}
        {(snapshot.storageWarnings ?? []).map((warning, index) => (
          <div key={`${index}-${warning}`} className="app-notice action-banner warn" role="alert">
            存储警告：{warning}
          </div>
        ))}
        {store.stateMessage && (
          <div className={`app-notice action-banner ${messageMeta.tone}`} role="status">
            <span>{store.stateMessage.message}</span>
          </div>
        )}

        {activeView !== 'browser' && (
          <div className="shell-band">
            <ActionBanner
              activeRun={snapshot.activeRun}
              update={snapshot.update}
              onFocusRunner={handleFocusRunner}
              onCancelRun={handleCancelRun}
              onOpenLogin={handleOpenLogin}
              onResumeSkipped={handleResumeSkipped}
              onDismissSkipped={handleDismissSkipped}
              onOpenManualQueueItem={handleOpenManualQueueEmbedded}
              onClearManualQueue={handleClearManualQueue}
              onDownloadUpdate={handleDownloadUpdate}
              onCancelUpdateDownload={handleCancelUpdateDownload}
              onInstallUpdate={handleInstallUpdate}
              onViewUpdateDetails={handleViewUpdateDetails}
              onDismissUpdate={handleDismissUpdate}
            />
          </div>
        )}

        <SitesWorkspace
          hidden={activeView !== 'sites'}
          sites={snapshot.sites}
          runs={snapshot.runs}
          today={snapshot.today}
          dailyStatus={snapshot.dailyStatus}
          doneDailyStatus={store.doneDailyStatus}
          healthBySiteId={healthBySiteId}
          activeRun={interfaceRun}
          onAddSite={handleOpenAddSite}
          onEditSite={handleOpenEditSite}
          onDeleteSite={handleDeleteSite}
          onToggleSite={handleToggleSite}
          onRunSingle={handleRunSingle}
          onRunSelected={store.runSelected}
          onRunAccount={store.runAccount}
          onToggleSelected={store.toggleSelected}
          onOpenSite={handleOpenSiteEmbedded}
          onOpenManualSite={handleOpenManualEmbedded}
          onMarkManualSigned={handleMarkManualSigned}
        />

        <Suspense fallback={null}>
          {activeView === 'browser' && snapshot.embeddedBrowser.open && (
            <EmbeddedBrowserView
              browser={snapshot.embeddedBrowser}
              sites={snapshot.sites}
              dailyStatus={snapshot.dailyStatus}
              onBackToSites={handleBackToSites}
              onSelectSite={handleOpenSiteEmbedded}
              onSwitchTab={handleSwitchTab}
              onCloseTab={handleCloseTab}
              onNavigate={handleNavigateEmbedded}
              onAction={handleEmbeddedAction}
              onFindInPage={handleFindInPage}
              onTogglePicker={handleTogglePicker}
              onHighlightSelector={highlightEmbeddedBrowserSelector}
              onToggleRecording={handleToggleRecording}
              onEditRecording={handleEditRecording}
              onSaveRecordedSteps={handleSaveRecordedSteps}
              onApplyPicked={handleApplyPickedElement}
              onLoadSessionInfo={getEmbeddedBrowserSessionInfo}
              onSessionAction={handleSessionAction}
              onClose={handleCloseEmbeddedBrowser}
              onMarkManualSigned={handleMarkManualSigned}
              onBoundsChange={handleBoundsChange}
            />
          )}

          {activeView === 'logs' && (
            <LogsView
              sites={snapshot.sites}
              runs={snapshot.runs}
              today={snapshot.today}
              dailyStatus={store.doneDailyStatus}
              healthSummaries={healthSummaries}
              activeRun={snapshot.activeRun}
              onClearLogs={handleClearLogs}
              onRunSingle={handleRunSingle}
              onEditSite={handleOpenEditSite}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              key={settingsSectionReq ? `req-${settingsSectionReq.seq}` : 'default'}
              settings={snapshot.settings}
              sites={snapshot.sites}
              update={snapshot.update}
              running={interfaceRun.running}
              initialCategory={settingsSectionReq?.id ?? 'schedule'}
              onUpdateSettings={store.updateSettings}
              onToggleSiteAutoCheckin={store.toggleSiteAutoCheckin}
              onToggleSitesAutoCheckin={store.toggleSitesAutoCheckin}
              onCheckForUpdates={store.checkForUpdates}
              onDownloadUpdate={store.downloadUpdate}
              onCancelUpdateDownload={store.cancelUpdateDownload}
              onInstallUpdate={store.installUpdate}
              onOpenReleasePage={store.openReleasePage}
              onClearBrowserCache={store.clearBrowserCache}
              onRefreshSnapshot={store.refreshSnapshot}
            />
          )}

          {(drawerOpen || drawerSession > 0) && (
            <SiteDrawer
              open={drawerOpen}
              sessionKey={drawerSession}
              editingSite={editingSite}
              initialPreset={drawerPreset}
              isAnyRunActive={interfaceRun.running}
              isCancelling={Boolean(interfaceRun.cancelling)}
              onClose={handleCloseDrawer}
              onSave={store.upsertSite}
              onDryRun={store.dryRunSite}
              onCancelRun={handleCancelRun}
            />
          )}
        </Suspense>
      </div>
    </div>
  )
}
