import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ListChecks, Search, Wallet, X } from 'lucide-react'
import { computeSiteHealthSummaries, type SiteHealthSummary } from '../../../shared/health-utils'
import { resourceRows, type ResourceRow } from '../../../shared/resources'
import { matchesSiteSearch } from '../../../shared/site-utils'
import type {
  ActiveRunState,
  AuthType,
  PromptItem,
  RunRecord,
  SiteConfig,
  SiteDailyStatus,
  SitePreset,
  SiteUpsertInput
} from '../../../shared/types'
import { ResourceCenter } from '../resources/ResourceCenter'
import { ResourceEditorDialog } from '../resources/ResourceEditorDialog'
import { GuidedSetup } from './GuidedSetup'
import { SitesEmptyState } from './SitesEmptyState'
import { SiteTableRow } from './SiteTableRow'

type FilterKey = 'all' | AuthType

interface SitesWorkspaceProps {
  /** Keep mounted but invisible while another view is active so filters, search and selection survive. */
  hidden?: boolean
  sites: SiteConfig[]
  prompts?: PromptItem[]
  runs: RunRecord[]
  today: string
  dailyStatus: Record<string, SiteDailyStatus>
  doneDailyStatus?: Record<string, SiteDailyStatus>
  healthBySiteId?: Map<string, SiteHealthSummary>
  activeRun: ActiveRunState
  onAddSite: (preset?: SitePreset) => void
  onEditSite: (site: SiteConfig) => void
  onDeleteSite: (site: SiteConfig) => void
  onToggleSite: (siteId: string, enabled: boolean) => void
  onRunSingle: (siteId: string) => void
  onRunSelected: (siteIds: string[], failedOnly: boolean) => void
  onRunAccount: (siteId: string, accountId: string) => void
  onToggleSelected: (siteIds: string[], enabled: boolean) => void
  onCreateSite: (input: SiteUpsertInput) => Promise<SiteConfig>
  onResourceChanged: (site: SiteConfig) => void
  onOpenSite: (siteId: string, accountId?: string) => Promise<void>
  onOpenManualSite: (siteId: string) => void
  onMarkManualSigned: (siteId: string, accountId?: string) => void
}

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'linuxdo', label: 'Linux.do' },
  { key: 'github', label: 'GitHub' },
  { key: 'password', label: '账号密码' },
  { key: 'session', label: '保留登录态' },
  { key: 'manual', label: '手动签到' }
]

function SitesWorkspaceInner({
  hidden = false,
  sites,
  prompts,
  runs,
  today,
  dailyStatus,
  doneDailyStatus,
  healthBySiteId: precomputedHealthBySiteId,
  activeRun,
  onAddSite,
  onEditSite,
  onDeleteSite,
  onToggleSite,
  onRunSingle,
  onRunSelected,
  onRunAccount,
  onToggleSelected,
  onCreateSite,
  onResourceChanged,
  onOpenSite,
  onOpenManualSite,
  onMarkManualSigned
}: SitesWorkspaceProps) {
  const [view, setView] = useState<'checkins' | 'resources'>('checkins')
  const [editingKey, setEditingKey] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const selectAllRef = useRef<HTMLInputElement>(null)
  const onSelectSite = useCallback((siteId: string, selected: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (selected) next.add(siteId)
      else next.delete(siteId)
      return next
    })
  }, [])

  useEffect(() => {
    if (hidden || editingKey) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hidden, editingKey])

  const promptSearchTextBySiteId = useMemo(() => {
    const map = new Map<string, string>()
    if (!prompts || prompts.length === 0) return map
    for (const p of prompts) {
      if (!p.siteId) continue
      const chunk = [p.title, p.content, ...(p.tags ?? [])].join(' ')
      const prev = map.get(p.siteId)
      map.set(p.siteId, prev ? `${prev} ${chunk}` : chunk)
    }
    return map
  }, [prompts])

  const rows = useMemo(
    () => resourceRows(sites, runs, dailyStatus, today),
    [sites, runs, dailyStatus, today]
  )
  const resourcesBySite = useMemo(() => {
    const groups = new Map<string, ResourceRow[]>()
    for (const row of rows) {
      const group = groups.get(row.site.id)
      if (group) group.push(row)
      else groups.set(row.site.id, [row])
    }
    return groups
  }, [rows])
  const editing = editingKey ? rows.find((row) => row.key === editingKey) : undefined

  // Match one account at a time so a sibling's name cannot match another account's balance.
  const matchedRows = useMemo(() => {
    if (!searchQuery.trim()) return rows
    return rows.filter(({ site, account, profile, unit }) =>
      matchesSiteSearch(
        account ? { ...site, accounts: [account] } : site,
        searchQuery,
        [promptSearchTextBySiteId.get(site.id), profile.label, unit].join(' ')
      )
    )
  }, [rows, searchQuery, promptSearchTextBySiteId])
  const searchMatchedSites = useMemo(() => {
    if (matchedRows === rows) return sites
    const ids = new Set(matchedRows.map((row) => row.site.id))
    return sites.filter((site) => ids.has(site.id))
  }, [sites, rows, matchedRows])
  const filterCounts = useMemo(() => {
    const counts: Record<FilterKey, number> = {
      all: searchMatchedSites.length,
      linuxdo: 0,
      github: 0,
      password: 0,
      session: 0,
      manual: 0
    }
    for (const s of searchMatchedSites) {
      counts[s.authType] = (counts[s.authType] ?? 0) + 1
    }
    return counts
  }, [searchMatchedSites])
  const filteredSites = useMemo(
    () =>
      filter === 'all'
        ? searchMatchedSites
        : searchMatchedSites.filter((s) => s.authType === filter),
    [searchMatchedSites, filter]
  )
  const healthDailyStatus = doneDailyStatus ?? dailyStatus
  const healthBySiteId = useMemo(
    () =>
      precomputedHealthBySiteId ??
      new Map(
        computeSiteHealthSummaries(sites, runs, today, 7, healthDailyStatus).map((h) => [
          h.siteId,
          h
        ])
      ),
    [precomputedHealthBySiteId, sites, runs, today, healthDailyStatus]
  )
  const selectedSites = useMemo(
    () => sites.filter((site) => selectedIds.has(site.id)),
    [sites, selectedIds]
  )
  const selectedSiteIds = useMemo(() => selectedSites.map((site) => site.id), [selectedSites])
  const visibleSelectedCount = useMemo(
    () => filteredSites.filter((site) => selectedIds.has(site.id)).length,
    [filteredSites, selectedIds]
  )
  const allVisibleSelected =
    filteredSites.length > 0 && visibleSelectedCount === filteredSites.length
  useEffect(() => {
    if (selectAllRef.current)
      selectAllRef.current.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected
  }, [visibleSelectedCount, allVisibleSelected])

  return (
    <main className="workspace" hidden={hidden}>
      <div className="workspace-toolbar">
        <div className="workspace-tabs" role="tablist" aria-label="工作台视图">
          <button
            type="button"
            role="tab"
            id="checkins-tab"
            aria-controls="checkins-panel"
            aria-selected={view === 'checkins'}
            onClick={() => setView('checkins')}
          >
            <ListChecks size={16} aria-hidden="true" />
            签到管理
          </button>
          <button
            type="button"
            role="tab"
            id="resources-tab"
            aria-controls="resources-panel"
            aria-selected={view === 'resources'}
            onClick={() => setView('resources')}
          >
            <Wallet size={16} aria-hidden="true" />
            资源管理
          </button>
        </div>
        <div className="site-search-box">
          <Search size={14} strokeWidth={2} className="site-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            className="site-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault()
                setSearchQuery('')
              }
            }}
            placeholder="搜索站点、账号、用途 (Ctrl+K)"
            aria-label="搜索站点、账号或资源"
            data-testid="input-site-search"
          />
          {searchQuery && (
            <button
              type="button"
              className="site-search-clear"
              onClick={() => {
                setSearchQuery('')
                searchInputRef.current?.focus()
              }}
              aria-label="清空搜索"
              data-testid="btn-clear-site-search"
            >
              <X size={13} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
      <section
        role="tabpanel"
        id="checkins-panel"
        aria-labelledby="checkins-tab"
        hidden={view !== 'checkins'}
      >
        <div className="workspace-toolbar">
          <div className="segmented" role="tablist" aria-label="按认证方式筛选">
            {FILTERS.map((item) => {
              const count = filterCounts[item.key]
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  className="segmented-item tabular"
                  aria-selected={filter === item.key}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label} ({count})
                </button>
              )
            })}
          </div>
          {!hidden && <GuidedSetup sites={sites} create={onCreateSite} open={onOpenSite} />}
        </div>

        {selectedSites.length > 0 && (
          <div className="bulk-actions" aria-label="选中站点批量操作">
            <div className="bulk-scope" role="status">
              <strong>已选 {selectedSites.length} 个站点</strong>
              <span className="bulk-scope-detail">
                {selectedSites.map((s) => s.name).join('、')}
              </span>
              {selectedSites.length > visibleSelectedCount && (
                <span className="bulk-scope-detail">
                  含 {selectedSites.length - visibleSelectedCount} 个当前筛选隐藏的站点
                </span>
              )}
            </div>
            <div className="bulk-action-buttons">
              <button
                type="button"
                className="btn-primary"
                disabled={activeRun.running}
                title="运行选中站点中已启用的自动账号"
                onClick={() => onRunSelected(selectedSiteIds, false)}
              >
                运行选中站点
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={activeRun.running}
                title="仅重试选中站点中失败、未验证、中断或取消的启用账号，成功账号不重跑"
                onClick={() => onRunSelected(selectedSiteIds, true)}
              >
                仅重试失败账号
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={activeRun.running}
                onClick={() => onToggleSelected(selectedSiteIds, true)}
              >
                启用选中
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={activeRun.running}
                onClick={() => onToggleSelected(selectedSiteIds, false)}
              >
                停用选中
              </button>
              <button type="button" className="btn-ghost" onClick={() => setSelectedIds(new Set())}>
                清空选择
              </button>
            </div>
          </div>
        )}

        <div className="table-shell" tabIndex={0} role="region" aria-label="站点签到列表">
          {filteredSites.length === 0 ? (
            <SitesEmptyState
              hasAnySites={sites.length > 0}
              searchQuery={searchQuery}
              onClearSearch={() => {
                setSearchQuery('')
                setFilter('all')
              }}
              onAddSite={onAddSite}
            />
          ) : (
            <table className="sites-table">
              <thead>
                <tr>
                  <th scope="col" className="col-select">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      className="site-checkbox"
                      checked={allVisibleSelected}
                      aria-label="选择当前筛选的全部站点"
                      onChange={(e) => {
                        const checked = e.target.checked
                        setSelectedIds((prev) => {
                          const next = new Set(prev)
                          for (const site of filteredSites) {
                            if (checked) next.add(site.id)
                            else next.delete(site.id)
                          }
                          return next
                        })
                      }}
                    />
                  </th>
                  <th scope="col" className="col-toggle">
                    启用
                  </th>
                  <th scope="col" className="col-name">
                    站点
                  </th>
                  <th scope="col" className="col-auth">
                    认证方式
                  </th>
                  <th scope="col" className="col-status">
                    今日状态
                  </th>
                  <th scope="col" className="col-result">
                    最近执行与结果
                  </th>
                  <th scope="col" className="col-actions">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredSites.map((site) => (
                  <SiteTableRow
                    today={today}
                    key={site.id}
                    site={site}
                    resources={resourcesBySite.get(site.id)!}
                    onEditBalance={setEditingKey}
                    selected={selectedIds.has(site.id)}
                    onSelectSite={onSelectSite}
                    dailyStatus={dailyStatus}
                    activeRun={activeRun}
                    health={healthBySiteId.get(site.id)}
                    onToggleSite={onToggleSite}
                    onRunSingle={onRunSingle}
                    onRunAccount={onRunAccount}
                    onOpenSite={onOpenSite}
                    onOpenManualSite={onOpenManualSite}
                    onMarkManualSigned={onMarkManualSigned}
                    onEditSite={onEditSite}
                    onDeleteSite={onDeleteSite}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      <section
        role="tabpanel"
        id="resources-panel"
        aria-labelledby="resources-tab"
        hidden={view !== 'resources'}
      >
        <ResourceCenter
          active={view === 'resources'}
          rows={rows}
          matchedRows={matchedRows}
          running={activeRun.running}
          open={onOpenSite}
          edit={onEditSite}
          editBalance={setEditingKey}
          changed={onResourceChanged}
        />
      </section>
      {editing && !hidden && (
        <ResourceEditorDialog
          key={editing.key}
          row={editing}
          changed={onResourceChanged}
          close={() => setEditingKey('')}
        />
      )}
    </main>
  )
}

export const SitesWorkspace = memo(SitesWorkspaceInner, (prev, next) =>
  Boolean(prev.hidden && next.hidden)
)
