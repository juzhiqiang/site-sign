import { useState } from 'react'
import { Check, ExternalLink, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { formatLocalTimeWithSeconds } from '../../shared/date'
import { SITE_PRESETS } from '../../shared/presets'
import { aggregateSiteDailyStatus, hasAutoCheckinTarget } from '../../shared/site-utils'
import type {
  ActiveRunState,
  AuthType,
  SiteConfig,
  SiteDailyStatus,
  SitePreset
} from '../../shared/types'
import { getAuthTypeLabel, getSiteStatusMeta } from './status-meta'

type FilterKey = 'all' | AuthType

interface SitesWorkspaceProps {
  sites: SiteConfig[]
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

  const filteredSites = filter === 'all' ? sites : sites.filter((s) => s.authType === filter)

  return (
    <main className="workspace">
      <div className="workspace-header">
        <h1 className="page-title">站点签到列表</h1>

        <div className="workspace-controls">
          <div className="segmented" role="tablist" aria-label="按认证方式筛选">
            {FILTERS.map((item) => {
              const count =
                item.key === 'all'
                  ? sites.length
                  : sites.filter((s) => s.authType === item.key).length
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
          <div className="empty-state">
            <h2 className="empty-title">
              {sites.length === 0 ? '尚未配置任何签到站点' : '当前筛选分类下暂无站点'}
            </h2>
            <p className="empty-desc">
              {sites.length === 0
                ? '支持 Linux.do 登录、GitHub 登录、账号密码自动签到以及手动签到入口。可从下方预设快速开始。'
                : '可以切换顶部分段筛选查看全部站点，或点击添加新的签到站点。'}
            </p>
            {sites.length === 0 && (
              <div className="preset-quick-list">
                {SITE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="btn-secondary"
                    onClick={() => onAddSite(preset)}
                  >
                    <Plus size={14} strokeWidth={1.8} />
                    <span>{preset.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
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
              {filteredSites.map((site) => {
                const record = aggregateSiteDailyStatus(site, dailyStatus)
                const isRunningThis = activeRun.running && activeRun.currentSiteId === site.id
                const effectiveStatus = isRunningThis
                  ? activeRun.currentStatus ?? record?.status
                  : record?.status
                const statusMeta = getSiteStatusMeta(effectiveStatus)
                const isManual =
                  site.accounts && site.accounts.length > 0
                    ? !hasAutoCheckinTarget({ ...site, enabled: true })
                    : site.authType === 'manual'
                const isDone = effectiveStatus === 'success' || effectiveStatus === 'already_signed'
                const enabledAccounts = (site.accounts ?? []).filter((a) => a.enabled)

                return (
                  <tr
                    key={site.id}
                    className={!site.enabled ? 'row-disabled' : undefined}
                    data-testid={`site-row-${site.id}`}
                  >
                    <td>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={site.enabled}
                        aria-label={`启用或停用 ${site.name}`}
                        className="switch"
                        onClick={() => onToggleSite(site.id, !site.enabled)}
                      >
                        <span className="switch-thumb" />
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="site-cell-trigger"
                        onClick={() => (isManual ? onOpenManualSite(site.id) : onOpenSite(site.id))}
                        title={`在内置浏览器中打开 ${site.name}`}
                        data-testid={`site-open-title-${site.id}`}
                      >
                        <span className="site-cell-name">{site.name}</span>
                        <span className="site-cell-url">{site.checkinUrl || site.siteUrl}</span>
                      </button>
                    </td>
                    <td>
                      <span className="auth-plain">{getAuthTypeLabel(site.authType)}</span>
                      {site.authType === 'password' && site.loginRule.username && (
                        <span className="auth-sub">{site.loginRule.username}</span>
                      )}
                      {site.authType !== 'manual' && (
                        <span className="auth-sub">
                          {site.checkinRule.mode === 'manual'
                            ? '自动登录+手动签到'
                            : site.checkinRule.mode === 'steps'
                              ? '步骤链 DSL'
                              : site.checkinRule.mode === 'fetch'
                                ? site.rules?.directHttpEnabled
                                  ? 'HTTP 直连/接口'
                                  : '页内接口签到'
                                : site.checkinRule.mode === 'visit'
                                  ? '每日访问签到'
                                  : '点击按钮签到'}
                          {site.rules?.requireFreshLogin ? ' · 退登重进' : ''}
                          {site.accounts && site.accounts.length > 0 ? ` · ${site.accounts.length} 账号` : ''}
                        </span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`status-cell ${statusMeta.tone}`}
                        data-testid={`site-status-${site.id}`}
                      >
                        {statusMeta.label}
                      </span>
                    </td>
                    <td>
                      <div className="result-summary" title={record?.message || '今日尚未执行'}>
                        {record?.message || '今日尚未执行'}
                      </div>
                      {record?.updatedAt && (
                        <div className="result-time tabular">
                          {formatLocalTimeWithSeconds(record.updatedAt)}
                          {record.balance?.delta !== undefined && (
                            <span style={{ marginLeft: '8px', color: 'var(--accent-primary)', fontWeight: 600 }}>
                              {record.balance.delta > 0 ? '+' : ''}
                              {record.balance.delta}
                              {record.balance.unit ? ` ${record.balance.unit}` : ''}
                            </span>
                          )}
                        </div>
                      )}
                      {enabledAccounts.length > 0 && (
                        <div className="account-status-chips">
                          {enabledAccounts.map((acct) => {
                            const acctRec = dailyStatus[`${site.id}::${acct.id}`]
                            const acctMeta = getSiteStatusMeta(acctRec?.status)
                            return (
                              <span
                                key={acct.id}
                                className={`account-status-chip ${acctMeta.tone}`}
                                title={acctRec?.message || `${acct.label}: ${acctMeta.label}`}
                              >
                                {acct.label}: {acctMeta.label}
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="row-actions">
                        {isManual ? (
                          <>
                            <button
                              type="button"
                              className="btn-ghost"
                              onClick={() => onOpenManualSite(site.id)}
                              data-testid={`btn-manual-open-${site.id}`}
                            >
                              <ExternalLink size={14} strokeWidth={1.8} />
                              <span>打开签到</span>
                            </button>
                            {!isDone && (
                              <button
                                type="button"
                                className="btn-ghost"
                                onClick={() => onMarkManualSigned(site.id)}
                                data-testid={`btn-manual-mark-${site.id}`}
                              >
                                <Check size={14} strokeWidth={2} />
                                <span>标记已签</span>
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn-ghost"
                              disabled={activeRun.running}
                              onClick={() => onRunSingle(site.id)}
                              data-testid={`btn-run-single-${site.id}`}
                            >
                              <Play size={14} strokeWidth={1.8} />
                              <span>签到</span>
                            </button>
                            <button
                              type="button"
                              className="btn-ghost"
                              onClick={() => onOpenSite(site.id)}
                              aria-label={`打开 ${site.name}`}
                              title={`在内置浏览器中打开 ${site.name}`}
                              data-testid={`btn-open-site-${site.id}`}
                            >
                              <ExternalLink size={14} strokeWidth={1.8} />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => onEditSite(site)}
                          aria-label={`编辑 ${site.name}`}
                          data-testid={`btn-edit-${site.id}`}
                        >
                          <Pencil size={14} strokeWidth={1.8} />
                        </button>
                        <button
                          type="button"
                          className="btn-ghost btn-ghost-danger"
                          disabled={activeRun.running}
                          onClick={() => onDeleteSite(site)}
                          aria-label={`删除 ${site.name}`}
                          data-testid={`btn-delete-${site.id}`}
                        >
                          <Trash2 size={14} strokeWidth={1.8} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}
