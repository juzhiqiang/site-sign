import { useMemo, useState, type FormEvent } from 'react'
import { ArrowUpRight, Wallet, RefreshCw, SlidersHorizontal } from 'lucide-react'
import type { AppSnapshot, ResourceEdit, SiteConfig } from '../../../shared/types'
import {
  balanceQuery,
  resourceRows,
  resourceTotals,
  type ResourceRow
} from '../../../shared/resources'
import { getSiteStatusMeta } from '../status-meta'
import '../../styles/resources.css'

const amount = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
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
function ResourceForm({
  row,
  save,
  close,
  busy
}: {
  row: ResourceRow
  save: (edit: ResourceEdit) => void
  close: () => void
  busy: boolean
}) {
  const { profile, site } = row
  const [clear, setClear] = useState(false)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const value = (key: string) => String(data.get(key) ?? '').trim()
    save({
      label: value('label'),
      unit: value('unit') || site.verify?.unitLabel,
      expiresOn: value('expiry') || undefined,
      low: value('low') ? Number(value('low')) : undefined,
      amount: clear ? null : value('amount') ? Number(value('amount')) : undefined
    })
  }
  return (
    <form className="resource-form" onSubmit={submit}>
      <label>
        资源用途
        <input
          className="text-input"
          name="label"
          maxLength={64}
          defaultValue={profile.label}
          placeholder="例如绘图或模型调用"
        />
      </label>
      <label>
        手动登记余额
        <input
          className="text-input"
          type="number"
          step="any"
          name="amount"
          placeholder="留空保留原记录"
          disabled={clear}
        />
      </label>
      <label>
        单位
        <input
          className="text-input"
          name="unit"
          maxLength={16}
          defaultValue={site.verify?.unitLabel || profile.unit || row.unit}
          readOnly={!!site.verify?.unitLabel}
          placeholder="积分、USD 等"
        />
      </label>
      <label>
        余额预警线
        <input
          className="text-input"
          type="number"
          step="any"
          min="0"
          name="low"
          defaultValue={profile.low}
          placeholder="低于或等于时提醒"
        />
      </label>
      <label>
        到期日
        <input className="text-input" type="date" name="expiry" defaultValue={profile.expiresOn} />
      </label>
      <div className="resource-actions">
        <button className="btn-primary" disabled={busy}>
          保存资源
        </button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={close}>
          取消
        </button>
      </div>
      <div className="resource-note">
        {profile.observation && (
          <label>
            <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />{' '}
            清除本地登记值，回到签到记录
          </label>
        )}
        信息仅保存在本机。更改单位时请重新登记余额，旧记录保留原单位。手录与刷新不计入收益。请勿填写密钥。
      </div>
    </form>
  )
}
interface Props {
  snapshot: AppSnapshot
  open: (id: string, account?: string) => Promise<void>
  edit: (s: SiteConfig) => void
  changed: (s: SiteConfig) => void
}
export function ResourceCenter({ snapshot, open, edit, changed }: Props) {
  const { sites, runs, dailyStatus, today } = snapshot
  const rows = useMemo(
    () => resourceRows(sites, runs, dailyStatus, today),
    [sites, runs, dailyStatus, today]
  )
  const totals = resourceTotals(rows)
  const [filter, setFilter] = useState<string>('全部')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [unit, setUnit] = useState('')
  const units = [...new Set(rows.map((r) => r.unit).filter((x): x is string => !!x))]
  const visible = rows.filter(
    (row) =>
      matches(row, filter) &&
      (!unit || unit === row.unit) &&
      [
        row.site.name,
        new URL(row.site.siteUrl).hostname,
        row.profile.label,
        row.account?.label,
        row.unit
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.toLowerCase().trim())
  )
  const enabled = rows.filter((r) => r.enabled)
  const update = async (row: ResourceRow, fields?: ResourceEdit) => {
    if (busy) return
    setBusy(row.key)
    setNotice('')
    try {
      const s = fields
        ? await window.siteSignApi.editResource(row.site.id, row.account?.id, fields)
        : await window.siteSignApi.refreshResource(row.site.id, row.account?.id)
      changed(s)
      setEditing('')
      setNotice(row.site.name + (fields ? ' · 已保存' : ' · 余额已刷新'))
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }
  return (
    <main className="workspace resource-view" data-testid="resource-center">
      <div className="resource-summary">
        <div>
          <span>已有余额记录</span>
          <strong>
            {enabled.filter((r) => r.value !== undefined).length} / {enabled.length} 个账号
          </strong>
        </div>
        <div>
          <span>今日已验账收益</span>
          <strong>
            {totals.map((t) => '+' + amount(t.today) + ' ' + t.unit).join(' · ') || '暂无记录'}
          </strong>
        </div>
        <div>
          <span>近 7 天已验账收益</span>
          <strong>
            {totals.map((t) => '+' + amount(t.week) + ' ' + t.unit).join(' · ') || '暂无记录'}
          </strong>
        </div>
      </div>
      <div className="resource-toolbar">
        <input
          type="search"
          className="text-input"
          aria-label="搜索资源"
          placeholder="搜索用途、站点、账号"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="text-input"
          aria-label="筛选单位"
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
        >
          <option value="">全部单位</option>
          {units.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
        <div className="resource-actions">
          {filters.map((f) => (
            <button
              key={f}
              className="btn-ghost"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {f} {rows.filter((r) => matches(r, f)).length}
            </button>
          ))}
        </div>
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
          return (
            <article className="resource-item" key={row.key} data-testid={'resource-' + row.key}>
              <div className="resource-line">
                <div>
                  <strong>
                    {site.name}
                    {account ? ' · ' + account.label : ''}
                  </strong>
                  <span>{profile.label || new URL(site.siteUrl).hostname}</span>
                  <span className={'status-cell ' + meta.tone} title={row.last?.message}>
                    {row.enabled ? (row.status ? meta.label : '无签到记录') : '已停用'}
                    {row.last ? ' · ' + dateTime(row.last.at) : ''}
                  </span>
                </div>
                <div>
                  <strong className="tabular">
                    {row.value === undefined
                      ? '余额未记录'
                      : amount(row.value) + ' ' + (row.unit || '')}
                  </strong>
                  <span>
                    {reading
                      ? source[reading.source] + ' · ' + dateTime(reading.at)
                      : site.verify?.enabled && site.verify.mode === 'dom_selector'
                        ? '已设网页验账，可打开站点重新拾取余额'
                        : '可手录或配置验账'}
                  </span>
                  <span>
                    {row.creditedDays
                      ? '近 7 天 +' +
                        amount(row.week) +
                        ' ' +
                        (row.unit ?? '') +
                        ' · ' +
                        row.creditedDays +
                        ' 天到账'
                      : '近 7 天暂无验账收益'}
                  </span>
                </div>
                <div>
                  {row.low && <b>余额不足</b>}
                  {row.stale && <b>余额超过 7 天未更新</b>}
                  {row.expiry === 'soon' && <b>7 天内到期</b>}
                  {row.expiry === 'expired' && <b>已过期</b>}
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
                    aria-expanded={editing === row.key}
                    disabled={!!busy}
                    onClick={() => setEditing(editing === row.key ? '' : row.key)}
                  >
                    <SlidersHorizontal size={14} />
                    登记
                  </button>
                  {balanceQuery(site) ? (
                    <button
                      className="btn-ghost"
                      disabled={!row.enabled || !!busy || snapshot.activeRun.running}
                      onClick={() => void update(row)}
                    >
                      <RefreshCw size={14} />
                      {busy === row.key ? '处理中' : '刷新余额'}
                    </button>
                  ) : (
                    <button className="btn-ghost" onClick={() => edit(site)}>
                      验账设置
                    </button>
                  )}
                </div>
              </div>
              {editing === row.key && (
                <ResourceForm
                  row={row}
                  busy={!!busy}
                  save={(fields) => void update(row, fields)}
                  close={() => setEditing('')}
                />
              )}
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
        余额为最近一次记录，可能已变化。顶部只汇总启用账号的已标单位收益，按账号每天记一次，依据保留的本地日志。
      </p>
    </main>
  )
}
