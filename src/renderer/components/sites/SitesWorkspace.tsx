import { useEffect, useMemo, useRef, useState } from 'react'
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
  activeRun: ActiveRunState
  onAddSite: (preset?: SitePreset) => void
  onEditSite: (site: SiteConfig) => void
  onDeleteSite: (site: SiteConfig) => void
  onToggleSite: (siteId: string, enabled: boolean) => void
  onRunSingle: (siteId: string) => void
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
  activeRun,
  onAddSite,
  onEditSite,
  onDeleteSite,
  onToggleSite,
  onRunSingle,
  onOpenSite,
  onOpenManualSite,
  onMarkManualSigned
}: SitesWorkspaceProps) {
  const [filter, setFilter] = useState<FilterKey>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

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
  const filteredSites =
    filter === 'all'
      ? searchMatchedSites
      : searchMatchedSites.filter((s) => s.authType === filter)
  const healthBySiteId = useMemo(
    () => new Map(computeSiteHealthSummaries(sites, runs, today, 7).map((h) => [h.siteId, h])),
    [sites, runs, today]
  )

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
              const count =
                item.key === 'all'
                  ? searchMatchedSites.length
                  : searchMatchedSites.filter((s) => s.authType === item.key).length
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
                <th className="col-toggle">启用</th>
                <th className="col-name">站点名称</th>
                <th className="col-auth">认证方式</th>
                <th className="col-status">今日状态</th>
                <th className="col-result">最近执行与结果</th>
                <th className="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredSites.map((site) => (
                <SiteTableRow
                  key={site.id}
                  site={site}
                  dailyStatus={dailyStatus}
                  activeRun={activeRun}
                  health={healthBySiteId.get(site.id)}
                  onToggleSite={onToggleSite}
                  onRunSingle={onRunSingle}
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
