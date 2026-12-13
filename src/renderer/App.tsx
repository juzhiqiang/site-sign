import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { hasAutoCheckinTarget } from '../shared/site-utils'
import { buildPreLoginStepFromPicked } from '../shared/selector-utils'
import type { PickedElementResult, SiteConfig, SitePreset, SiteUpsertInput } from '../shared/types'
import { ActionBanner } from './components/ActionBanner'
import { IdentityHealthStrip } from './components/IdentityHealthStrip'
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

  const handleCycleTheme = (): void => {
    setTheme((prev) => {
      if (prev === 'system') return systemDark ? 'light' : 'dark'
      if (prev === 'light') return 'dark'
      return 'light'
    })
  }

  const {
    setEmbeddedBrowserVisible,
    toggleSite,
    runSingle,
    deleteSite,
    openSiteInBrowser,
    openManualSite,
    markManualSigned
  } = store

  const handleOpenAddSite = useCallback((preset?: SitePreset): void => {
    setEditingSite(null)
    setDrawerPreset(preset ?? null)
    setDrawerSession((n) => n + 1)
    setDrawerOpen(true)
  }, [])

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
    async (siteId: string): Promise<void> => {
      await openSiteInBrowser(siteId)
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
  const embeddedSiteId = store.snapshot?.embeddedBrowser?.siteId
  const prevEmbeddedOpenRef = useRef(false)
  const prevEmbeddedSiteIdRef = useRef<string | undefined>(undefined)

  // Automatically switch to the embedded browser tab when main process opens a site (e.g. after auto-login+manual handoff)
  useEffect(() => {
    const openedNow = embeddedOpen && !prevEmbeddedOpenRef.current
    const switchedWhileOpen =
      embeddedOpen && Boolean(embeddedSiteId) && embeddedSiteId !== prevEmbeddedSiteIdRef.current
    if (openedNow || switchedWhileOpen) {
      setActiveView('browser')
    }
    prevEmbeddedOpenRef.current = embeddedOpen
    prevEmbeddedSiteIdRef.current = embeddedSiteId
  }, [embeddedOpen, embeddedSiteId])

  // Keep native WebContentsView hidden whenever drawer is open or user switches to another tab
  useEffect(() => {
    if (!embeddedOpen) return
    const shouldShow = activeView === 'browser' && !drawerOpen
    void setEmbeddedBrowserVisible(shouldShow)
  }, [activeView, drawerOpen, embeddedOpen, setEmbeddedBrowserVisible])

  const handleSelectView = (nextView: AppView): void => {
    setActiveView(nextView)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  if (store.loading || !store.snapshot) {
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

  const { snapshot } = store
  const interfaceRun = store.runPending
    ? { ...snapshot.activeRun, running: true }
    : snapshot.activeRun
  const messageMeta = getSiteStatusMeta(store.stateMessage?.status)
  const hasEnabledAutoSites = snapshot.sites.some((s) => hasAutoCheckinTarget(s))

  const handleOpenManualQueueEmbedded = async (
    siteId: string,
    accountId?: string
  ): Promise<void> => {
    await store.openManualQueueItem(siteId, accountId)
    setActiveView('browser')
  }

  const handleCloseEmbeddedBrowser = async (): Promise<void> => {
    await store.closeEmbeddedBrowser()
    setActiveView('sites')
  }

  const handleApplyPickedElement = async (
    siteId: string,
    target:
      | 'checkin_button'
      | 'oauth_button'
      | 'logged_in_selector'
      | 'append_step'
      | 'append_pre_login_step',
    picked: PickedElementResult
  ): Promise<void> => {
    const site = snapshot.sites.find((s) => s.id === siteId)
    if (!site) return

    const basePayload: SiteUpsertInput = {
      id: site.id,
      name: site.name,
      siteUrl: site.siteUrl,
      loginUrl: site.loginUrl,
      checkinUrl: site.checkinUrl,
      authType: site.authType,
      enabled: site.enabled,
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
    }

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

  return (
    <div className="app-shell">
      <TopBar
        activeView={activeView}
        onSelectView={handleSelectView}
        today={snapshot.today}
        activeRun={interfaceRun}
        hasEnabledAutoSites={hasEnabledAutoSites}
        hasEmbeddedBrowser={snapshot.embeddedBrowser.open}
        embeddedSiteName={snapshot.embeddedBrowser.siteName}
        effectiveTheme={effectiveTheme}
        onToggleTheme={handleCycleTheme}
        onRunAll={() => void store.runAll()}
        onCancelRun={() => void store.cancelRun()}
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
          <IdentityHealthStrip
            identities={snapshot.identities}
            sites={snapshot.sites}
            dailyStatus={snapshot.dailyStatus}
            nextScheduledTime={snapshot.nextScheduledTime}
            running={snapshot.activeRun.running}
            onCheckIdentity={(p) => void store.checkIdentity(p)}
            onOpenLogin={(p) => void store.openIdentityLogin(p)}
          />

          <ActionBanner
            activeRun={snapshot.activeRun}
            onFocusRunner={() => void store.focusRunnerWindow()}
            onCancelRun={() => void store.cancelRun()}
            onOpenLogin={(p) => void store.openIdentityLogin(p)}
            onResumeSkipped={(p) => void store.resumeSkipped(p)}
            onDismissSkipped={(p) => void store.clearSkippedSites(p)}
            onOpenManualQueueItem={(siteId, accountId) =>
              void handleOpenManualQueueEmbedded(siteId, accountId)
            }
            onClearManualQueue={() => void store.clearManualQueue()}
          />
        </div>
      )}

      {activeView === 'sites' && (
        <SitesWorkspace
          sites={snapshot.sites}
          runs={snapshot.runs}
          today={snapshot.today}
          dailyStatus={snapshot.dailyStatus}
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
      )}

      <Suspense fallback={null}>
        {activeView === 'browser' && snapshot.embeddedBrowser.open && (
          <EmbeddedBrowserView
            browser={snapshot.embeddedBrowser}
            sites={snapshot.sites}
            dailyStatus={snapshot.dailyStatus}
            onBackToSites={() => setActiveView('sites')}
            onSelectSite={(id) => void handleOpenSiteEmbedded(id)}
            onNavigate={(url) => void store.navigateEmbeddedBrowser(url)}
            onAction={(action) => void store.embeddedBrowserAction(action)}
            onTogglePicker={(enabled) => void store.setEmbeddedBrowserPicker(enabled)}
            onApplyPicked={handleApplyPickedElement}
            onClose={() => void handleCloseEmbeddedBrowser()}
            onMarkManualSigned={(id) => void store.markManualSigned(id)}
            onBoundsChange={(bounds) => void store.setEmbeddedBrowserBounds(bounds)}
          />
        )}

        {activeView === 'logs' && (
          <LogsView
            sites={snapshot.sites}
            runs={snapshot.runs}
            today={snapshot.today}
            dailyStatus={snapshot.dailyStatus}
            activeRun={snapshot.activeRun}
            liveLogs={store.liveLogs}
            onClearLogs={() => void store.clearLogs()}
            onRunSingle={(id) => void store.runSingle(id)}
            onEditSite={handleOpenEditSite}
          />
        )}

        {activeView === 'settings' && (
          <SettingsView
            settings={snapshot.settings}
            onUpdateSettings={store.updateSettings}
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
            onClose={() => setDrawerOpen(false)}
            onSave={store.upsertSite}
            onDryRun={store.dryRunSite}
          />
        )}
      </Suspense>
    </div>
  )
}
