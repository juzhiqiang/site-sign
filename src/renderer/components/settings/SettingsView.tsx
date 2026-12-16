import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Bell, Clock, Database, Search, ShieldCheck, Sparkles, X } from 'lucide-react'
import { hasAutoCapableAccount, isSiteAutoCheckinEnabled } from '../../../shared/site-utils'
import type { AppSettings, AppUpdateState, SiteConfig } from '../../../shared/types'
import { CloudflareSettingsSection } from './CloudflareSettingsSection'
import { DataMaintenanceSection } from './DataMaintenanceSection'
import { ScheduleSettingsSection } from './ScheduleSettingsSection'
import { TrayNotificationSection } from './TrayNotificationSection'
import { UpdateSettingsSection } from './UpdateSettingsSection'
import {
  countCategoryMatches,
  SETTINGS_CATEGORIES,
  type SettingsCategoryId
} from './settings-search'

interface SettingsViewProps {
  settings: AppSettings
  sites: SiteConfig[]
  update: AppUpdateState
  running: boolean
  initialCategory?: SettingsCategoryId
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onToggleSiteAutoCheckin: (siteId: string, autoCheckin: boolean) => Promise<void>
  onToggleSitesAutoCheckin: (siteIds: string[], autoCheckin: boolean) => Promise<void>
  onCheckForUpdates: () => Promise<AppUpdateState>
  onDownloadUpdate: () => Promise<AppUpdateState>
  onCancelUpdateDownload: () => Promise<AppUpdateState>
  onInstallUpdate: () => Promise<{ launched: boolean; mode: 'installer' | 'folder' }>
  onOpenReleasePage: () => Promise<void>
  onClearBrowserCache: (scope: 'all' | 'cookies') => Promise<void>
  onRefreshSnapshot: () => Promise<void>
}

function CategoryIcon({ id }: { id: SettingsCategoryId }) {
  switch (id) {
    case 'schedule':
      return <Clock size={16} strokeWidth={1.85} aria-hidden="true" />
    case 'engine':
      return <ShieldCheck size={16} strokeWidth={1.85} aria-hidden="true" />
    case 'tray':
      return <Bell size={16} strokeWidth={1.85} aria-hidden="true" />
    case 'data':
      return <Database size={16} strokeWidth={1.85} aria-hidden="true" />
    case 'update':
      return <Sparkles size={16} strokeWidth={1.85} aria-hidden="true" />
  }
}

export function SettingsView({
  settings,
  sites,
  update,
  running,
  initialCategory = 'schedule',
  onUpdateSettings,
  onToggleSiteAutoCheckin,
  onToggleSitesAutoCheckin,
  onCheckForUpdates,
  onDownloadUpdate,
  onCancelUpdateDownload,
  onInstallUpdate,
  onOpenReleasePage,
  onClearBrowserCache,
  onRefreshSnapshot
}: SettingsViewProps) {
  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>(initialCategory)
  const [searchQuery, setSearchQuery] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)
  const feedbackTimerRef = useRef<number | null>(null)
  const tabButtonRefs = useRef<Partial<Record<SettingsCategoryId, HTMLButtonElement | null>>>({})

  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current)
      }
    },
    []
  )

  const flash = (msg: string): void => {
    setFeedback(msg)
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null)
      feedbackTimerRef.current = null
    }, 3500)
  }

  const autoStats = useMemo(() => {
    const capable = sites.filter((s) => hasAutoCapableAccount(s))
    const participating = capable.filter((s) => isSiteAutoCheckinEnabled(s)).length
    return { participating, total: capable.length }
  }, [sites])

  const hasUpdateAttention =
    update.status === 'available' ||
    update.status === 'downloading' ||
    update.status === 'downloaded'

  const trimmedQuery = searchQuery.trim()
  const isSearching = trimmedQuery.length > 0
  const matchCounts = useMemo(() => countCategoryMatches(trimmedQuery), [trimmedQuery])
  const totalMatches = useMemo(
    () => Object.values(matchCounts).reduce((sum, n) => sum + n, 0),
    [matchCounts]
  )

  const getCategoryMetaBadge = (
    id: SettingsCategoryId
  ): { text: string; accent?: boolean } | null => {
    if (isSearching) {
      const n = matchCounts[id]
      return n > 0 ? { text: `${n}`, accent: true } : null
    }
    switch (id) {
      case 'schedule':
        if (!settings.scheduleEnabled) return { text: '未开启' }
        return { text: `${autoStats.participating}/${autoStats.total}` }
      case 'engine':
        return { text: `${settings.batchConcurrency ?? 2} 路` }
      case 'tray':
        return { text: settings.minimizeToTrayOnClose ? '托盘' : '常规' }
      case 'data':
        return { text: `${settings.logRetentionDays} 天` }
      case 'update':
        if (hasUpdateAttention && update.latestVersion) {
          return { text: `v${update.latestVersion}`, accent: true }
        }
        return { text: `v${update.currentVersion}` }
    }
  }

  const handleSelectCategory = (id: SettingsCategoryId): void => {
    setActiveCategory(id)
    if (isSearching) {
      setSearchQuery('')
    }
  }

  const handleNavKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    currentIndex: number
  ): void => {
    const count = SETTINGS_CATEGORIES.length
    let nextIndex: number | null = null
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % count
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + count) % count
    } else if (e.key === 'Home') {
      nextIndex = 0
    } else if (e.key === 'End') {
      nextIndex = count - 1
    }
    if (nextIndex === null) return
    e.preventDefault()
    const target = SETTINGS_CATEGORIES[nextIndex]
    handleSelectCategory(target.id)
    const btn = tabButtonRefs.current[target.id]
    btn?.focus()
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  const activeCategoryMeta =
    SETTINGS_CATEGORIES.find((c) => c.id === activeCategory) ?? SETTINGS_CATEGORIES[0]

  const renderCategoryContent = (id: SettingsCategoryId, query: string) => {
    switch (id) {
      case 'schedule':
        return (
          <ScheduleSettingsSection
            settings={settings}
            sites={sites}
            running={running}
            searchQuery={query}
            onUpdateSettings={onUpdateSettings}
            onToggleSiteAutoCheckin={onToggleSiteAutoCheckin}
            onToggleSitesAutoCheckin={onToggleSitesAutoCheckin}
            onFlash={flash}
          />
        )
      case 'engine':
        return (
          <CloudflareSettingsSection
            settings={settings}
            searchQuery={query}
            onUpdateSettings={onUpdateSettings}
          />
        )
      case 'tray':
        return (
          <TrayNotificationSection
            settings={settings}
            searchQuery={query}
            onUpdateSettings={onUpdateSettings}
          />
        )
      case 'data':
        return (
          <DataMaintenanceSection
            settings={settings}
            searchQuery={query}
            onUpdateSettings={onUpdateSettings}
            onClearBrowserCache={onClearBrowserCache}
            onRefreshSnapshot={onRefreshSnapshot}
            onFlash={flash}
          />
        )
      case 'update':
        return (
          <UpdateSettingsSection
            settings={settings}
            update={update}
            searchQuery={query}
            onUpdateSettings={onUpdateSettings}
            onCheckForUpdates={onCheckForUpdates}
            onDownloadUpdate={onDownloadUpdate}
            onCancelUpdateDownload={onCancelUpdateDownload}
            onInstallUpdate={onInstallUpdate}
            onOpenReleasePage={onOpenReleasePage}
            onFlash={flash}
          />
        )
    }
  }

  return (
    <main className="workspace workspace-settings">
      <div className="workspace-header settings-workspace-header">
        <h1 className="page-title">定时与系统设置</h1>
        {feedback && (
          <span className="inline-feedback" role="status">
            {feedback}
          </span>
        )}
      </div>

      <div className="settings-layout">
        <aside className="settings-sidebar" aria-label="设置分类与搜索">
          <div className="settings-search-box">
            <Search size={14} strokeWidth={2} className="settings-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="settings-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索设置项..."
              aria-label="搜索设置项"
              data-testid="input-settings-search"
            />
            {isSearching && (
              <button
                type="button"
                className="settings-search-clear"
                aria-label="清除搜索"
                onClick={() => setSearchQuery('')}
              >
                <X size={13} strokeWidth={2} />
              </button>
            )}
          </div>

          <div
            className="settings-nav-list"
            role="tablist"
            aria-label="设置分类"
          >
            {SETTINGS_CATEGORIES.map((category, idx) => {
              const selected = !isSearching && activeCategory === category.id
              const badge = getCategoryMetaBadge(category.id)
              const dimmed = isSearching && matchCounts[category.id] === 0

              return (
                <button
                  key={category.id}
                  ref={(el) => {
                    tabButtonRefs.current[category.id] = el
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${category.id}`}
                  aria-selected={selected}
                  tabIndex={selected || (isSearching && idx === 0) ? 0 : -1}
                  className={`settings-nav-item${dimmed ? ' is-dimmed' : ''}`}
                  data-testid={`settings-nav-${category.id}`}
                  onClick={() => handleSelectCategory(category.id)}
                  onKeyDown={(e) => handleNavKeyDown(e, idx)}
                >
                  <span className="settings-nav-left">
                    <span className="settings-nav-icon">
                      <CategoryIcon id={category.id} />
                    </span>
                    <span className="settings-nav-label">{category.label}</span>
                  </span>
                  {badge && (
                    <span
                      className={`settings-nav-badge tabular${badge.accent ? ' is-accent' : ''}`}
                    >
                      {badge.text}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </aside>

        <div className="settings-content">
          {isSearching ? (
            <div className="settings-search-results" data-testid="settings-search-results">
              <div className="settings-pane-header">
                <div>
                  <h2 className="settings-pane-title">
                    搜索结果：{trimmedQuery}
                  </h2>
                  <p className="settings-pane-desc tabular">
                    共找到 {totalMatches} 项匹配设置
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setSearchQuery('')}
                >
                  清除搜索
                </button>
              </div>

              {totalMatches === 0 ? (
                <div className="settings-card settings-search-empty">
                  <p className="settings-pane-desc">
                    没有找到包含「{trimmedQuery}」的设置项，可尝试搜索「定时」「并发」「超时」「保留」「Cookie」「更新」。
                  </p>
                </div>
              ) : (
                <div className="settings-search-groups">
                  {SETTINGS_CATEGORIES.filter((cat) => matchCounts[cat.id] > 0).map((cat) => (
                    <div key={cat.id} className="settings-search-group">
                      <div className="settings-search-group-label">
                        <CategoryIcon id={cat.id} />
                        <span>{cat.label}</span>
                      </div>
                      {renderCategoryContent(cat.id, trimmedQuery)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div
              role="tabpanel"
              aria-labelledby={`settings-tab-${activeCategoryMeta.id}`}
              className="settings-tabpanel"
              data-testid={`settings-panel-${activeCategoryMeta.id}`}
            >
              <div className="settings-pane-header">
                <div>
                  <h2 className="settings-pane-title">{activeCategoryMeta.label}</h2>
                  <p className="settings-pane-desc">{activeCategoryMeta.description}</p>
                </div>
              </div>
              {renderCategoryContent(activeCategoryMeta.id, '')}
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
