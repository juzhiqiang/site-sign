import { useState, type ChangeEvent } from 'react'
import type { BackupPreview, BackupConflictPolicy } from '../../../shared/types'
import { Download, Trash2, Upload } from 'lucide-react'
import { SettingsSectionCard } from './SettingRow'

interface DataMaintenanceSectionProps {
  onClearBrowserCache: (scope: 'all' | 'cookies') => Promise<void>
  onRefreshSnapshot: () => Promise<void>
  onFlash: (msg: string) => void
}

export function DataMaintenanceSection({
  onClearBrowserCache,
  onRefreshSnapshot,
  onFlash
}: DataMaintenanceSectionProps) {
  const [preview, setPreview] = useState<BackupPreview | null>(null)
  const [source, setSource] = useState('')
  const [policy, setPolicy] = useState<BackupConflictPolicy>('update')
  const [busy, setBusy] = useState(false)
  const [restoreRequested, setRestoreRequested] = useState(false)
  const download = (json: string, name: string): void => {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  const cancelPreview = (): void => {
    setPreview(null)
    setSource('')
  }
  const commitImport = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.siteSignApi.importBackup(source, policy)
      await onRefreshSnapshot()
      onFlash(`迁移完成：新增 ${result.imported}，更新 ${result.updated}；可恢复迁移前检查点`)
      cancelPreview()
    } catch (error) {
      onFlash(error instanceof Error ? error.message : '迁移失败，已尝试回滚')
    } finally {
      setBusy(false)
    }
  }
  const handleExport = async (): Promise<void> => {
    const json = await window.siteSignApi.exportSites()
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `sitesign-sites-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    onFlash('已导出站点配置 JSON（不含已加密密码）')
  }

  const handleImport = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const next = await window.siteSignApi.previewBackup(text)
      setSource(text)
      setPreview(next)
      setRestoreRequested(false)
    } catch (err) {
      onFlash(err instanceof Error ? err.message : '导入失败，请检查文件格式')
    } finally {
      e.target.value = ''
    }
  }

  return (
    <SettingsSectionCard title="会话维护与配置导入导出" cardClassName="settings-card-actions">
      <div className="settings-actions-row">
        <button type="button" className="btn-secondary" onClick={() => void handleExport()}>
          <Download size={14} strokeWidth={1.8} />
          <span>导出站点配置</span>
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={async () => {
            try {
              download(
                await window.siteSignApi.exportBackup(),
                `sitesign-backup-${new Date().toISOString().slice(0, 10)}.json`
              )
              onFlash('已导出站点与设置，不包含密码和登录态')
            } catch (error) {
              onFlash(error instanceof Error ? error.message : '备份失败')
            }
          }}
        >
          <Download size={14} />
          <span>备份站点与设置</span>
        </button>

        <label className="btn-secondary" style={{ cursor: 'pointer' }}>
          <Upload size={14} strokeWidth={1.8} />
          <span>导入站点配置</span>
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImport(e)}
            className="maintenance-file-input"
            aria-label="选择站点或设置备份文件"
          />
        </label>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => setRestoreRequested(true)}
        >
          恢复迁移前检查点
        </button>

        <button
          type="button"
          className="btn-danger-outline"
          onClick={async () => {
            await onClearBrowserCache('cookies')
            onFlash('已清除内置浏览器 Cookies（需重新登录 Linux.do / GitHub）')
          }}
        >
          <Trash2 size={14} strokeWidth={1.8} />
          <span>清除登录态 Cookies</span>
        </button>
      </div>
      {preview && (
        <section className="migration-preview" aria-label="导入预览" data-testid="backup-preview">
          <h3>导入预览</h3>
          <p>
            新增 {preview.entries.filter((entry) => entry.action === 'add').length} 个，已有{' '}
            {preview.entries.filter((entry) => entry.action === 'update').length} 个；
            {preview.settingsChanged ? '包含设置更新' : '仅更新站点'}。
          </p>
          <p>密码与登录态不会导入，请在迁移后重新配置或登录。</p>
          <p>请求体、固定填写值与非白名单请求头会清空；请补充必要配置。变量引用保留。</p>
          {preview.errors.map((message, index) => (
            <p role="alert" key={index}>
              {message}
            </p>
          ))}
          <ul>
            {preview.entries.slice(0, 20).map((entry, index) => (
              <li key={index}>
                {entry.action === 'add' ? '新增' : '已有'}：{entry.name} ({entry.siteUrl})
              </li>
            ))}
          </ul>
          {preview.entries.length > 20 && <p>另有 {preview.entries.length - 20} 个站点。</p>}
          <label>
            已有站点处理{' '}
            <select
              value={policy}
              onChange={(event) => setPolicy(event.target.value as BackupConflictPolicy)}
            >
              <option value="update">更新已有配置</option>
              <option value="skip">保留已有配置</option>
            </select>
          </label>
          <div className="settings-actions-row">
            <button
              type="button"
              className="btn-primary"
              disabled={busy || preview.errors.length > 0}
              onClick={() => void commitImport()}
              data-testid="btn-confirm-backup-import"
            >
              确认导入
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={cancelPreview}
              data-testid="btn-cancel-backup-import"
            >
              取消
            </button>
          </div>
        </section>
      )}
      {restoreRequested && (
        <section className="migration-preview" aria-label="恢复检查点">
          <p role="status">
            恢复会替换当前站点与设置，保留迁移前本机凭证。请确认当前执行已经结束。
          </p>
          <div className="settings-actions-row">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setRestoreRequested(false)}
            >
              取消恢复
            </button>
            <button
              type="button"
              className="btn-danger-outline"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await window.siteSignApi.restoreBackupCheckpoint()
                  await onRefreshSnapshot()
                  setRestoreRequested(false)
                  onFlash('已恢复迁移前检查点')
                } catch (error) {
                  onFlash(error instanceof Error ? error.message : '恢复失败')
                } finally {
                  setBusy(false)
                }
              }}
            >
              确认恢复
            </button>
          </div>
        </section>
      )}
    </SettingsSectionCard>
  )
}
