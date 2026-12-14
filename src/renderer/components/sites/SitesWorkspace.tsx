import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Search, X } from 'lucide-react'
import { computeSiteHealthSummaries } from '../../../shared/health-utils'
import { matchesSiteSearch } from '../../../shared/site-utils'
import type {
  ActiveRunState,
  AuthType,
  RunRecord,
  SiteConfig,
  SiteDailyStatus,
  SitePreset
} from '../../../shared/types'
import { SitesEmptyState } from './SitesEmptyState'
import { SiteTableRow } from './SiteTableRow'

type FilterKey = 'all' | AuthType

interface SitesWorkspaceProps {
  sites: SiteConfig[]
  runs: RunRecord[]
  today: string
  dailyStatus: Record<string, SiteDailyStatus>
  doneDailyStatus?: Record<string, SiteDailyStatus>
  activeRun: ActiveRunState
  onAddSite: (preset?: SitePreset) => void
  onEditSite: (site: SiteConfig) => void
  onDeleteSite: (site: SiteConfig) => void
  onToggleSite: (siteId: string, enabled: boolean) => void
  onRunSingle: (siteId: string) => void
  onRunSelected: (siteIds: string[], failedOnly: boolean) => void
  onRunAccount: (siteId: string, accountId: string) => void
  onToggleSelected: (siteIds: string[], enabled: boolean) => void
  onOpenSite: (siteId: string) => void
  onOpenManualSite: (siteId: string) => void
  onMarkManualSigned: (siteId: string) => void
}

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'linuxdo', label: 'Linux.do' },
  { key: 'github', label: 'GitHub' },
  { key: 'password', label: '账号密码' },
  { key: 'manual', label: '手动签到' }
]

export function SitesWorkspace({
  sites,
  runs,
  today,
  dailyStatus,
  doneDailyStatus,
  activeRun,
  onAddSite,
  onEditSite,
  onDeleteSite,
  onToggleSite,
  onRunSingle,
  onRunSelected,
  onRunAccount,
  onToggleSelected,
  onOpenSite,
  onOpenManualSite,
  onMarkManualSigned
}: SitesWorkspaceProps) {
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
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const searchMatchedSites = useMemo(
    () => (searchQuery.trim() ? sites.filter((s) => matchesSiteSearch(s, searchQuery)) : sites),
    [sites, searchQuery]
  )
  const filterCounts = useMemo(() => {
    const counts: Record<FilterKey, number> = {
      all: searchMatchedSites.length,
      linuxdo: 0,
      github: 0,
      password: 0,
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
      new Map(
        computeSiteHealthSummaries(sites, runs, today, 7, healthDailyStatus).map((h) => [
          h.siteId,
          h
        ])
      ),
    [sites, runs, today, healthDailyStatus]
  )
  const selectedSites = sites.filter((site) => selectedIds.has(site.id))
  const selectedSiteIds = selectedSites.map((site) => site.id)
  const visibleSelectedCount = filteredSites.filter((site) => selectedIds.has(site.id)).length
  const allVisibleSelected =
    filteredSites.length > 0 && visibleSelectedCount === filteredSites.length
  useEffect(() => {
    if (selectAllRef.current)
      selectAllRef.current.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected
  }, [visibleSelectedCount, allVisibleSelected])

  return (
    <main className="workspace">
      <div className="workspace-header">
        <h1 className="page-title">站点签到列表</h1>

        <div className="workspace-controls">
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
              placeholder="搜索站点 / 域名 / 备注 (Ctrl+K)"
              aria-label="搜索已添加的站点"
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
                <X size={14} strokeWidth={2} />
              </button>
            )}
          </div>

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

          <button
            type="button"
            className="btn-secondary"
            onClick={() => onAddSite()}
            data-testid="btn-add-site"
          >
            <Plus size={15} strokeWidth={2} />
            <span>添加站点</span>
          </button>
        </div>
      </div>

      <div className="bulk-actions" aria-label="选中站点批量操作">
        <div className="bulk-scope" role="status">
          <strong>已选 {selectedSites.length} 个站点</strong>
          <span>
            {selectedSites.length
              ? `范围：${selectedSites.map((s) => s.name).join('、')}`
              : '勾选站点后操作；表头仅选择当前筛选结果'}
          </span>
          {selectedSites.length > visibleSelectedCount && (
            <span>含 {selectedSites.length - visibleSelectedCount} 个当前筛选隐藏的站点</span>
          )}
        </div>
        <div className="bulk-action-buttons">
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedSites.length || activeRun.running}
            onClick={() => onRunSelected(selectedSiteIds, false)}
          >
            运行选中站点
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedSites.length || activeRun.running}
            title="仅重试选中站点中失败、未验证、中断或取消的启用账号，成功账号不重跑"
            onClick={() => onRunSelected(selectedSiteIds, true)}
          >
            仅重试失败账号
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedSites.length || activeRun.running}
            onClick={() => onToggleSelected(selectedSiteIds, true)}
          >
            启用选中
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!selectedSites.length || activeRun.running}
            onClick={() => onToggleSelected(selectedSiteIds, false)}
          >
            停用选中
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={!selectedSites.length}
            onClick={() => setSelectedIds(new Set())}
          >
            清空选择
          </button>
        </div>
        <span className="field-hint">
          执行仅包含选中站点中的启用自动账号；仅失败模式排除成功账号。启停操作仅修改选中站点开关。
        </span>
      </div>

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
                  站点名称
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
                  key={site.id}
                  site={site}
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
    </main>
  )
}
