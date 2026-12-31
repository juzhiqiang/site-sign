import { useState } from 'react'
import { ArrowUpRight, Wallet, RefreshCw, SlidersHorizontal } from 'lucide-react'
import type { SiteConfig } from '../../../shared/types'
import { balanceQuery, type ResourceRow } from '../../../shared/resources'
import { getSiteStatusMeta } from '../status-meta'
import { formatBalance, resourceName, resourceWarnings } from './resource-display'
import '../../styles/resources.css'

const source = { manual: '手录', query: '查询', picker: '网页拾取', checkin: '签到读取' }
const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    year: 'numeric'
  })
const filters = ['全部', '需关注', '即将到期', '余额不足', '未记录', '已停用'] as const
function matches(row: ResourceRow, filter: string) {
  switch (filter) {
    case '需关注':
      return row.enabled && row.attention
    case '即将到期':
      return row.enabled && row.expiry === 'soon'
    case '余额不足':
      return row.enabled && row.low
    case '未记录':
      return row.enabled && row.value === undefined
    case '已停用':
      return !row.enabled
    default:
      return true
  }
}
interface Props {
  active: boolean
  rows: ResourceRow[]
  matchedRows: ResourceRow[]
  running: boolean
  open: (id: string, account?: string) => Promise<void>
  edit: (s: SiteConfig) => void
  editBalance: (key: string) => void
  changed: (s: SiteConfig) => void
}

export function ResourceCenter({
  active,
  rows,
  matchedRows,
  running,
  open,
  edit,
  editBalance,
  changed
}: Props) {
  const [filter, setFilter] = useState<string>('全部')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [unit, setUnit] = useState('')
  if (!active) return null
  const units = [...new Set(rows.map((r) => r.unit).filter((x): x is string => !!x))]
  const selectedUnit = units.includes(unit) ? unit : ''
  const scoped = selectedUnit ? matchedRows.filter((r) => r.unit === selectedUnit) : matchedRows
  const visible = scoped.filter((row) => matches(row, filter))
  const enabled = rows.filter((r) => r.enabled)
  const refresh = async (row: ResourceRow) => {
    if (busy) return
    setBusy(row.key)
    setNotice('')
    try {
      changed(await window.siteSignApi.refreshResource(row.site.id, row.account?.id))
      setNotice(resourceName(row) + ' · 余额已刷新')
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="resource-view" data-testid="resource-center">
      <div className="resource-toolbar">
        <div className="segmented" role="group" aria-label="按资源状态筛选">
          {filters.map((f) => (
            <button
              key={f}
              className="segmented-item tabular"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {f} {scoped.filter((r) => matches(r, f)).length}
            </button>
          ))}
        </div>
        <select
          className="text-input"
          aria-label="筛选单位"
          value={selectedUnit}
          onChange={(e) => setUnit(e.target.value)}
        >
          <option value="">全部单位</option>
          {units.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </div>
      {notice && (
        <p role="status" className="resource-note">
          {notice}
        </p>
      )}
      <div className="resource-list">
        {visible.map((row) => {
          const { site, account, profile, snapshot: reading } = row
          const meta = getSiteStatusMeta(row.status)
          const workflows = (account ?? site).workflows
          const balanceFlow =
            workflows?.mode === 'custom' &&
            workflows.balance.some((step) => !step.disabled && step.action === 'balance')
          return (
            <article className="resource-item" key={row.key} data-testid={'resource-' + row.key}>
              <div className="resource-line">
                <div>
                  <strong>{resourceName(row)}</strong>
                  <span>{profile.label || new URL(site.siteUrl).hostname}</span>
                  <span className={'status-cell ' + meta.tone} title={row.last?.message}>
                    {row.enabled ? (row.status ? meta.label : '无签到记录') : '已停用'}
                    {row.last ? ' · ' + dateTime(row.last.at) : ''}
                  </span>
                </div>
                <div>
                  <strong className="tabular">{formatBalance(row)}</strong>
                  <span>
                    {reading
                      ? source[reading.source] + ' · ' + dateTime(reading.at)
                      : balanceFlow
                        ? '已配置自定义查余额流程'
                        : site.verify?.enabled && site.verify.mode === 'dom_selector'
                          ? '已设网页验账，可打开站点重新拾取余额'
                          : '可手录或配置验账'}
                  </span>
                  {reading && balanceFlow && <span>已配置自定义查余额流程</span>}
                </div>
                <div>
                  {resourceWarnings(row).map((warning) => (
                    <b key={warning}>{warning}</b>
                  ))}
                  <span>{profile.expiresOn ? '到期 ' + profile.expiresOn : '未设置到期日'}</span>
                </div>
                <div className="resource-actions">
                  <button className="btn-secondary" onClick={() => void open(site.id, account?.id)}>
                    <ArrowUpRight size={14} />
                    打开
                  </button>
                  <button
                    className="btn-ghost"
                    aria-label="编辑资源"
                    aria-haspopup="dialog"
                    disabled={!!busy}
                    onClick={() => editBalance(row.key)}
                  >
                    <SlidersHorizontal size={14} />
                    登记
                  </button>
                  {balanceQuery(site) ? (
                    <button
                      className="btn-ghost"
                      disabled={!row.enabled || !!busy || running}
                      onClick={() => void refresh(row)}
                    >
                      <RefreshCw size={14} />
                      {busy === row.key ? '处理中' : '刷新余额'}
                    </button>
                  ) : balanceFlow ? (
                    <button
                      className="btn-ghost"
                      disabled={!row.enabled}
                      onClick={() => void open(site.id, account?.id)}
                    >
                      <ArrowUpRight size={14} />
                      打开站点运行流程
                    </button>
                  ) : (
                    <button className="btn-ghost" onClick={() => edit(site)}>
                      验账设置
                    </button>
                  )}
                </div>
              </div>
            </article>
          )
        })}
        {!visible.length && (
          <div className="resource-empty">
            <Wallet size={27} />
            {rows.length ? '没有符合筛选的资源' : '添加站点后，账号会自动出现在这里'}
          </div>
        )}
      </div>
      <p className="resource-note">
        启用账号中已有余额记录 {enabled.filter((r) => r.value !== undefined).length} /{' '}
        {enabled.length}。余额为最近一次记录，刷新余额不会触发签到。
      </p>
    </div>
  )
}
