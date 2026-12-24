import { useState } from 'react'
import { guidedSite } from '../../../shared/guided'
import type { SiteConfig, SiteUpsertInput } from '../../../shared/types'

export function GuidedSetup({
  sites,
  create,
  open
}: {
  sites: SiteConfig[]
  create: (input: SiteUpsertInput) => Promise<SiteConfig>
  open: (id: string) => Promise<void>
}) {
  const [expanded, setExpanded] = useState(false)
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [existing, setExisting] = useState<SiteConfig>()
  async function submit(force = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const input = guidedSite(address, name)
      const match = sites.find((s) => s.siteUrl === input.siteUrl)
      if (match && !force) {
        setExisting(match)
        return
      }
      const saved = await create(input)
      await open(saved.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="shell-band">
      <div className="rule-tools">
        {!expanded ? (
          <div className="rule-controls">
            <button
              type="button"
              data-testid="btn-guided-setup"
              className="btn-secondary"
              onClick={() => setExpanded(true)}
            >
              演示接入
            </button>
            <span>粘贴网址，登录后演示一次签到</span>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <strong>用演示添加站点</strong> ·
            每个新站独立保存登录状态。网址会移除查询参数，请填写登录后使用的站点地址。
            <div className="rule-controls">
              <input
                className="text-input"
                required
                aria-label="接入网址"
                placeholder="example.com"
                autoComplete="off"
                value={address}
                onChange={(e) => {
                  setExisting(undefined)
                  setAddress(e.target.value)
                }}
              />
              <input
                className="text-input"
                aria-label="站点名称（选填）"
                placeholder="名称（选填）"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              {existing ? (
                <>
                  <span>该网址已存在</span>
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-secondary"
                    onClick={() => void open(existing.id)}
                  >
                    打开 {existing.name}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-secondary"
                    onClick={() => void submit(true)}
                  >
                    另建独立站点
                  </button>
                </>
              ) : (
                <button disabled={busy} className="btn-primary">
                  创建并打开
                </button>
              )}
              <button
                type="button"
                className="btn-ghost"
                disabled={busy}
                onClick={() => {
                  setExpanded(false)
                  setError('')
                  setExisting(undefined)
                  setAddress('')
                  setName('')
                }}
              >
                取消
              </button>
              {error && <span role="alert">{error}</span>}
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
