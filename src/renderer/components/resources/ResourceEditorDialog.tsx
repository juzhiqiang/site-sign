import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ResourceRow } from '../../../shared/resources'
import type { SiteConfig } from '../../../shared/types'
import { formatBalance, resourceName } from './resource-display'

interface Props {
  row: ResourceRow
  changed: (site: SiteConfig) => void
  close: () => void
}

export function ResourceEditorDialog({ row, changed, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  const { profile, site } = row
  const [clear, setClear] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const value = (key: string) => String(data.get(key) ?? '').trim()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const saved = await window.siteSignApi.editResource(site.id, row.account?.id, {
        label: value('label'),
        unit: value('unit') || site.verify?.unitLabel,
        expiresOn: value('expiry') || undefined,
        low: value('low') ? Number(value('low')) : undefined,
        amount: clear ? null : value('amount') ? Number(value('amount')) : undefined
      })
      changed(saved)
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="resource-dialog"
      aria-labelledby="resource-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <h2 id="resource-title">登记资源 · {resourceName(row)}</h2>
      <p className="resource-note">
        {row.value === undefined ? '余额未记录' : '当前余额 ' + formatBalance(row)}
      </p>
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
          <input
            className="text-input"
            type="date"
            name="expiry"
            defaultValue={profile.expiresOn}
          />
        </label>
        <div className="resource-note">
          {profile.observation && (
            <label>
              <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />{' '}
              清除本地登记值，回到签到记录
            </label>
          )}
          信息仅保存在本机。更改单位时请重新登记余额。请勿填写密钥。
        </div>
        {error && (
          <div role="alert" className="resource-error">
            {error}
          </div>
        )}
        <div className="resource-actions">
          <button className="btn-primary" disabled={busy}>
            保存资源
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={close}>
            取消
          </button>
        </div>
      </form>
    </dialog>
  )
}
