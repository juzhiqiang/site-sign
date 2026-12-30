import { memo } from 'react'
import { AlertTriangle, Check, ExternalLink, Pencil, Play, Trash2 } from 'lucide-react'
import { formatLocalTimeWithSeconds } from '../../../shared/date'
import { formatBalance, resourceName, resourceWarnings } from '../resources/resource-display'
import type { ResourceRow } from '../../../shared/resources'
import type { SiteHealthSummary } from '../../../shared/health-utils'
import {
  canAutomate,
  aggregateSiteDailyStatus,
  formatLedgerKey,
  hasAutoCapableAccount
} from '../../../shared/site-utils'
import type { ActiveRunState, SiteConfig, SiteDailyStatus } from '../../../shared/types'
import { getAuthTypeLabel, getSiteStatusMeta, getVerificationBadge } from '../status-meta'

interface SiteTableRowProps {
  today: string
  site: SiteConfig
  resources: ResourceRow[]
  onEditBalance: (key: string) => void
  selected: boolean
  onSelectSite: (siteId: string, selected: boolean) => void
  dailyStatus: Record<string, SiteDailyStatus>
  activeRun: ActiveRunState
  health?: SiteHealthSummary
  onToggleSite: (siteId: string, enabled: boolean) => void
  onRunSingle: (siteId: string) => void
  onRunAccount: (siteId: string, accountId: string) => void
  onOpenSite: (siteId: string) => void
  onOpenManualSite: (siteId: string) => void
  onMarkManualSigned: (siteId: string, accountId?: string) => void
  onEditSite: (site: SiteConfig) => void
  onDeleteSite: (site: SiteConfig) => void
}

function getCheckinModeSummary(site: SiteConfig): string {
  switch (site.checkinRule.mode) {
    case 'manual':
      return '自动登录+手动签到'
    case 'steps':
      return '步骤链 DSL'
    case 'fetch':
      return site.rules?.directHttpEnabled ? 'HTTP 直连/接口' : '页内接口签到'
    case 'visit':
      return '每日访问签到'
    default:
      return '点击按钮签到'
  }
}

function formatDisplayUrl(rawUrl: string): string {
  return rawUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

function getSiteMonogram(site: SiteConfig): { char: string; tone: number } {
  const trimmed = site.name.trim()
  let char = trimmed ? trimmed.charAt(0).toUpperCase() : 'S'
  if (!trimmed) {
    try {
      const host = new URL(site.siteUrl).hostname.replace(/^www\./i, '')
      if (host) char = host.charAt(0).toUpperCase()
    } catch {
      // keep fallback
    }
  }
  let hash = 0
  const seed = site.id || site.name
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return { char, tone: hash % 6 }
}

function isRowRunning(siteId: string, activeRun: ActiveRunState): boolean {
  if (!activeRun.running) return false
  return activeRun.activeSiteIds
    ? activeRun.activeSiteIds.includes(siteId)
    : activeRun.currentSiteId === siteId
}

function areSiteRowPropsEqual(prev: SiteTableRowProps, next: SiteTableRowProps): boolean {
  if (prev.site !== next.site || prev.onEditBalance !== next.onEditBalance) return false
  if (
    prev.resources !== next.resources &&
    prev.resources.some((row, index) => {
      const nextRow = next.resources[index]
      return (
        row.value !== nextRow.value ||
        row.unit !== nextRow.unit ||
        row.low !== nextRow.low ||
        row.expiry !== nextRow.expiry ||
        row.stale !== nextRow.stale
      )
    })
  )
    return false
  if (prev.selected !== next.selected) return false
  if (
    prev.health?.consecutiveFailures !== next.health?.consecutiveFailures ||
    prev.health?.lastFailureReason !== next.health?.lastFailureReason
  ) {
    return false
  }
  if (prev.activeRun.running !== next.activeRun.running) return false

  const prevRunning = isRowRunning(prev.site.id, prev.activeRun)
  const nextRunning = isRowRunning(next.site.id, next.activeRun)
  if (prevRunning !== nextRunning) return false
  if (nextRunning && prev.activeRun.currentStatus !== next.activeRun.currentStatus) return false

  if (prev.dailyStatus[prev.site.id] !== next.dailyStatus[next.site.id]) return false
  const accounts = next.site.accounts
  if (accounts && accounts.length > 0) {
    for (const acct of accounts) {
      if (!acct.enabled) continue
      const key = formatLedgerKey(next.site.id, acct.id)
      if (prev.dailyStatus[key] !== next.dailyStatus[key]) return false
    }
  }

  return (
    prev.onToggleSite === next.onToggleSite &&
    prev.onRunSingle === next.onRunSingle &&
    prev.onRunAccount === next.onRunAccount &&
    prev.onSelectSite === next.onSelectSite &&
    prev.today === next.today &&
    prev.onOpenSite === next.onOpenSite &&
    prev.onOpenManualSite === next.onOpenManualSite &&
    prev.onMarkManualSigned === next.onMarkManualSigned &&
    prev.onEditSite === next.onEditSite &&
    prev.onDeleteSite === next.onDeleteSite
  )
}

function BalanceButton({ row, edit }: { row: ResourceRow; edit: (key: string) => void }) {
  const label = row.value === undefined ? '登记余额' : '余额 ' + formatBalance(row)
  const warnings = row.enabled ? resourceWarnings(row) : []
  return (
    <button
      type="button"
      className="result-balance tabular"
      aria-label={'登记余额 ' + resourceName(row)}
      aria-description={[label, ...warnings].join('，')}
      aria-haspopup="dialog"
      onClick={() => edit(row.key)}
    >
      {label}
      {warnings.map((warning) => (
        <span key={warning}>{warning}</span>
      ))}
    </button>
  )
}

function SiteTableRowInner({
  today,
  site,
  resources,
  onEditBalance,
  selected,
  onSelectSite,
  dailyStatus,
  activeRun,
  health,
  onToggleSite,
  onRunSingle,
  onRunAccount,
  onOpenSite,
  onOpenManualSite,
  onMarkManualSigned,
  onEditSite,
  onDeleteSite
}: SiteTableRowProps) {
  const enabledAccounts = (site.accounts ?? []).filter((a) => a.enabled)
  const aggregate = aggregateSiteDailyStatus(site, dailyStatus)
  const unresolved = enabledAccounts
    .map((a) => dailyStatus[formatLedgerKey(site.id, a.id)])
    .find((r) => r?.status === 'unverified' || r?.status === 'interrupted')
  const record =
    unresolved && (aggregate?.status === 'success' || aggregate?.status === 'already_signed')
      ? {
          ...unresolved,
          message: `${unresolved.accountLabel ?? '账号'}: ${unresolved.message}`,
          balance: undefined,
          verification: undefined
        }
      : aggregate
  const isRunningThis =
    activeRun.running &&
    (activeRun.activeSiteIds
      ? activeRun.activeSiteIds.includes(site.id)
      : activeRun.currentSiteId === site.id)
  const hasFailStreak = Boolean(site.enabled && health && health.consecutiveFailures >= 2)
  const effectiveStatus = isRunningThis
    ? (record?.status ?? activeRun.currentStatus)
    : record?.status
  const statusMeta = getSiteStatusMeta(
    effectiveStatus,
    isRunningThis ? undefined : record?.siteFault
  )
  const verificationBadge =
    !isRunningThis &&
    ['success', 'already_signed', 'unverified', 'interrupted'].includes(effectiveStatus ?? '')
      ? getVerificationBadge(record?.verification, record?.status)
      : null
  const guided =
    site.workflows?.mode !== 'custom' &&
    site.authType === 'session' &&
    !site.accounts?.length &&
    site.checkinRule.mode === 'manual'
  const isManual = !hasAutoCapableAccount(site)
  const isExcludedFromAuto = !isManual && site.autoCheckin === false
  const isDone = effectiveStatus === 'success' || effectiveStatus === 'already_signed'
  const monogram = getSiteMonogram(site)
  const fullUrl = site.checkinUrl || site.siteUrl

  const rowClassName =
    [!site.enabled ? 'row-disabled' : '', hasFailStreak ? 'row-attention' : '']
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <tr className={rowClassName} data-testid={`site-row-${site.id}`}>
      <td>
        <input
          type="checkbox"
          className="site-checkbox"
          checked={selected}
          aria-label={`选择站点 ${site.name}`}
          onChange={(e) => onSelectSite(site.id, e.target.checked)}
        />
      </td>
      <td>
        <button
          type="button"
          role="switch"
          aria-checked={site.enabled}
          aria-label={`启用或停用 ${site.name}`}
          className="switch"
          disabled={activeRun.running}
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
          title={`在内置浏览器中打开 ${site.name} (${fullUrl})`}
          data-testid={`site-open-title-${site.id}`}
        >
          <span className={`site-avatar tone-${monogram.tone}`} aria-hidden="true">
            {monogram.char}
          </span>
          <span className="site-cell-text">
            <span className="site-cell-name">{site.name}</span>
            <span className="site-cell-url">{formatDisplayUrl(fullUrl)}</span>
          </span>
        </button>
        {(hasFailStreak || isExcludedFromAuto) && (
          <div className="site-inline-badges">
            {isExcludedFromAuto && (
              <span
                className="site-no-auto-badge"
                title="已设为不参与定时自动签到与一键全部签到，仍可手动单点签到或勾选运行"
                data-testid={`site-no-auto-badge-${site.id}`}
              >
                不自动
              </span>
            )}
            {hasFailStreak && health && (
              <span
                className="health-streak-pill danger tabular"
                title={`近 7 天连续失败 ${health.consecutiveFailures} 次${health.lastFailureReason ? `: ${health.lastFailureReason}` : ''}`}
                data-testid={`health-streak-badge-${site.id}`}
              >
                <AlertTriangle size={12} strokeWidth={2.2} />
                连败 {health.consecutiveFailures} 次
              </span>
            )}
          </div>
        )}
      </td>
      <td>
        <span className="auth-plain">{getAuthTypeLabel(site.authType)}</span>
        {site.authType === 'password' && site.loginRule.username && (
          <span className="auth-sub">{site.loginRule.username}</span>
        )}
        {!isManual && (
          <span className="auth-sub">
            {site.workflows?.mode === 'custom'
              ? '自定义流程'
              : site.accounts?.some((a) => a.workflows?.mode === 'custom')
                ? '按账号编排'
                : getCheckinModeSummary(site)}
            {site.rules?.requireFreshLogin ? ' · 退登重进' : ''}
            {site.accounts && site.accounts.length > 0 ? ` · ${site.accounts.length} 账号` : ''}
          </span>
        )}
      </td>
      <td>
        <span className={`status-cell ${statusMeta.tone}`} data-testid={`site-status-${site.id}`}>
          <span className={`status-dot ${statusMeta.tone}`} aria-hidden="true" />
          <span>{statusMeta.label}</span>
        </span>
      </td>
      <td>
        <div className="result-summary" title={record?.message || '今日尚未执行'}>
          {record?.message || '今日尚未执行'}
        </div>
        {record?.updatedAt && (
          <div className="result-time tabular">
            {formatLocalTimeWithSeconds(record.updatedAt)}
            {verificationBadge && (
              <span
                className={`verify-inline-note ${verificationBadge.tone}`}
                title={
                  record.verification === 'balance_verified'
                    ? '已读取签到后的当前余额'
                    : verificationBadge.tone === 'verified'
                      ? '已确认签到结果'
                      : '缺少可靠的业务确认，请核对今日状态或余额'
                }
              >
                {verificationBadge.label}
              </span>
            )}
          </div>
        )}
        {!site.accounts?.length && <BalanceButton row={resources[0]} edit={onEditBalance} />}
        {enabledAccounts.length > 0 && (
          <div className="account-status-chips">
            {resources.map((row) => {
              const acct = row.account
              if (!acct?.enabled) return null
              const acctRec = dailyStatus[row.key]
              const acctMeta = getSiteStatusMeta(acctRec?.status)
              return (
                <span
                  key={acct.id}
                  className={`account-status-chip ${acctMeta.tone}`}
                  title={acctRec?.message || `${acct.label}: ${acctMeta.label}`}
                >
                  <span className={`status-dot ${acctMeta.tone}`} aria-hidden="true" />
                  <span>
                    {acct.label}: {acctMeta.label}
                  </span>
                  <BalanceButton row={row} edit={onEditBalance} />
                  {site.enabled &&
                    (isManual || !canAutomate(acct)) &&
                    !['success', 'already_signed'].includes(acctRec?.status ?? '') && (
                      <button
                        type="button"
                        className="btn-ghost account-retry"
                        disabled={activeRun.running}
                        aria-label={'标记 ' + acct.label + ' 已签'}
                        onClick={() => onMarkManualSigned(site.id, acct.id)}
                      >
                        标记已签
                      </button>
                    )}
                  {site.enabled &&
                    canAutomate(acct) &&
                    acctRec &&
                    ['failed', 'unverified', 'interrupted', 'cancelled'].includes(
                      acctRec.status
                    ) && (
                      <button
                        type="button"
                        className="btn-ghost account-retry"
                        disabled={activeRun.running}
                        aria-label={`仅重试 ${site.name} 的账号 ${acct.label}`}
                        title="仅执行此账号，其他成功账号不重跑"
                        onClick={() => onRunAccount(site.id, acct.id)}
                      >
                        重试此账号
                      </button>
                    )}
                </span>
              )
            })}
          </div>
        )}
      </td>
      <td>
        <div className="row-actions">
          {guided ? (
            <>
              <button className="btn-ghost row-primary-action" onClick={() => onOpenSite(site.id)}>
                {site.trial?.state === 'verified'
                  ? '确认启用'
                  : site.trial?.state === 'attempted'
                    ? '重新演示'
                    : site.trial
                      ? '待验证'
                      : '继续演示'}
              </button>
              {site.trial?.state === 'pending' && site.trial.date < today && (
                <button
                  disabled={activeRun.running}
                  className="btn-ghost row-primary-action"
                  onClick={() => onRunSingle(site.id)}
                >
                  验证
                </button>
              )}
            </>
          ) : isManual ? (
            <>
              <button
                type="button"
                className="btn-ghost row-primary-action"
                onClick={() => onOpenManualSite(site.id)}
                data-testid={`btn-manual-open-${site.id}`}
              >
                <ExternalLink size={14} strokeWidth={1.85} />
                <span>打开签到</span>
              </button>
              {!site.accounts?.length && !isDone && (
                <button
                  type="button"
                  className="btn-ghost row-primary-action"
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
                className="btn-ghost row-primary-action"
                disabled={activeRun.running}
                onClick={() => onRunSingle(site.id)}
                data-testid={`btn-run-single-${site.id}`}
              >
                <Play size={13} strokeWidth={2} />
                <span>签到</span>
              </button>
              <button
                type="button"
                className="btn-ghost row-icon-btn"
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
            className="btn-ghost row-icon-btn"
            onClick={() => onEditSite(site)}
            aria-label={`编辑 ${site.name}`}
            title={`编辑 ${site.name}`}
            data-testid={`btn-edit-${site.id}`}
          >
            <Pencil size={14} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className="btn-ghost row-icon-btn btn-ghost-danger"
            disabled={activeRun.running}
            onClick={() => onDeleteSite(site)}
            aria-label={`删除 ${site.name}`}
            title={`删除 ${site.name}`}
            data-testid={`btn-delete-${site.id}`}
          >
            <Trash2 size={14} strokeWidth={1.8} />
          </button>
        </div>
      </td>
    </tr>
  )
}

export const SiteTableRow = memo(SiteTableRowInner, areSiteRowPropsEqual)
