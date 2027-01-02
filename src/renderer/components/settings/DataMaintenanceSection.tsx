import { useState, type ChangeEvent } from 'react'
import { Download, RotateCcw, Trash2, Upload } from 'lucide-react'
import type { AppSettings, BackupConflictPolicy, BackupPreview } from '../../../shared/types'
import { SettingActionRow, SettingNumberRow, SettingsSectionCard } from './SettingRow'
import { matchesSettingsQuery } from './settings-search'

interface DataMaintenanceSectionProps {
  settings: AppSettings
  searchQuery?: string
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onClearBrowserCache: (scope: 'all' | 'cookies') => Promise<void>
  onRefreshSnapshot: () => Promise<void>
  onFlash: (msg: string) => void
}

export function DataMaintenanceSection({
  settings,
  searchQuery = '',
  onUpdateSettings,
  onClearBrowserCache,
  onRefreshSnapshot,
  onFlash
}: DataMaintenanceSectionProps) {
  const [preview, setPreview] = useState<BackupPreview | null>(null)
  const [source, setSource] = useState('')
  const [policy, setPolicy] = useState<BackupConflictPolicy>('update')
  const [busy, setBusy] = useState(false)
  const [restoreRequested, setRestoreRequested] = useState(false)
  const [clearCookiesRequested, setClearCookiesRequested] = useState(false)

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

  const handleExportSitesOnly = async (): Promise<void> => {
    const json = await window.siteSignApi.exportSites()
    download(json, `sitesign-sites-${new Date().toISOString().slice(0, 10)}.json`)
    onFlash('已导出站点配置 JSON（不含已加密密码）')
  }

  const handleExportFullBackup = async (): Promise<void> => {
    try {
      download(
        await window.siteSignApi.exportBackup(),
        `sitesign-backup-${new Date().toISOString().slice(0, 10)}.json`
      )
      onFlash('已导出站点与设置，不包含密码和登录态')
    } catch (error) {
      onFlash(error instanceof Error ? error.message : '备份失败')
    }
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

  const showBackupAll = matchesSettingsQuery(
    searchQuery,
    '完整备份 站点与设置 备份 导出 backup export'
  )
  const showImport = matchesSettingsQuery(searchQuery, '导入配置或备份 导入 迁移 json import')
  const showExportSites = matchesSettingsQuery(searchQuery, '仅导出站点配置 导出站点 清单 export')
  const showCheckpoint = matchesSettingsQuery(
    searchQuery,
    '恢复迁移前检查点 回滚 检查点 restore checkpoint'
  )
  const showRetention = matchesSettingsQuery(
    searchQuery,
    '日志与每日状态保留天数 日志 保留 天数 清理 retention'
  )
  const showClearCookies = matchesSettingsQuery(
    searchQuery,
    '清除登录态 cookies 缓存 退出 登录态 危险 clear'
  )

  const showBackupCard =
    showBackupAll || showImport || showExportSites || showCheckpoint || Boolean(preview) || restoreRequested

  return (
    <div className="settings-pane-stack">
      {showBackupCard && (
        <SettingsSectionCard title="备份与迁移">
          {showBackupAll && (
            <SettingActionRow
              title="完整备份（站点、提示词与设置）"
              description="导出全部站点规则、提示词库与系统设置，不含密码与浏览器登录态。"
              control={
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => void handleExportFullBackup()}
                >
                  <Download size={14} strokeWidth={1.8} />
                  <span>备份站点与设置</span>
                </button>
              }
            />
          )}

          {showImport && (
            <SettingActionRow
              title="导入配置或备份文件"
              description="支持站点清单与完整备份；导入前展示预览并自动创建迁移前检查点。"
              control={
                <label className="btn-secondary settings-file-btn">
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
              }
            />
          )}

          {showExportSites && (
            <SettingActionRow
              title="仅导出站点清单"
              description="仅导出站点 JSON 配置，不包含系统定时与通知设置。"
              control={
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => void handleExportSitesOnly()}
                >
                  <Download size={14} strokeWidth={1.8} />
                  <span>导出站点配置</span>
                </button>
              }
            />
          )}

          {showCheckpoint && (
            <SettingActionRow
              title="迁移前检查点"
              description="导入异常时可回滚至上次迁移前的站点、设置与本机凭证。"
              control={
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => setRestoreRequested(true)}
                >
                  <RotateCcw size={14} strokeWidth={1.8} />
                  <span>恢复迁移前检查点</span>
                </button>
              }
            />
          )}

          {preview && (
            <div className="setting-row-block">
              <section
                className="migration-preview"
                aria-label="导入预览"
                data-testid="backup-preview"
              >
                <h3>导入预览</h3>
                <p>
                  新增 {preview.entries.filter((entry) => entry.action === 'add').length} 个，已有{' '}
                  {preview.entries.filter((entry) => entry.action === 'update').length} 个；
                  {preview.promptEntries && preview.promptEntries.length > 0
                    ? `提示词新增 ${preview.promptEntries.filter((p) => p.action === 'add').length} 条，已有 ${preview.promptEntries.filter((p) => p.action === 'update').length} 条；`
                    : ''}
                  {preview.settingsChanged ? '包含设置更新' : '仅更新配置'}。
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
                <label className="migration-policy-label">
                  <span>已有站点处理</span>
                  <select
                    className="select-input migration-policy-select"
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
            </div>
          )}

          {restoreRequested && (
            <div className="setting-row-block">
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
            </div>
          )}
        </SettingsSectionCard>
      )}

      {showRetention && (
        <SettingsSectionCard title="存储与清理">
          <SettingNumberRow
            title="日志与每日状态保留天数"
            description="自动清理超过该天数的历史执行记录与每日状态账本（1 至 365 天）。"
            value={settings.logRetentionDays}
            min={1}
            max={365}
            unit="天"
            testId="input-log-retention-days"
            onChange={(v) => {
              if (v < settings.logRetentionDays) {
                const confirmed = window.confirm(
                  `将保留天数从 ${settings.logRetentionDays} 天降低到 ${v} 天，会立即永久清理更早的历史执行记录、每日状态账本与失败截图，是否继续？`
                )
                if (!confirmed) return false
              }
              void onUpdateSettings({ logRetentionDays: v })
            }}
          />
        </SettingsSectionCard>
      )}

      {showClearCookies && (
        <SettingsSectionCard
          title="危险操作"
          subtitle="以下操作会立即影响所有内置浏览器分区的会话状态，请谨慎执行。"
          tone="danger"
        >
          <SettingActionRow
            title="清除登录态 Cookies"
            description="清空全部内置浏览器分区 Cookie，将退出 Linux.do、GitHub 及各目标站点登录态。"
            control={
              clearCookiesRequested ? (
                <div className="settings-actions-row">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => setClearCookiesRequested(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn-danger-outline"
                    disabled={busy}
                    data-testid="btn-confirm-clear-cookies"
                    onClick={async () => {
                      setBusy(true)
                      try {
                        await onClearBrowserCache('cookies')
                        setClearCookiesRequested(false)
                        onFlash('已清除内置浏览器 Cookies（需重新登录 Linux.do / GitHub）')
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    <Trash2 size={14} strokeWidth={1.8} />
                    <span>确认清除</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-danger-outline"
                  disabled={busy}
                  data-testid="btn-request-clear-cookies"
                  onClick={() => setClearCookiesRequested(true)}
                >
                  <Trash2 size={14} strokeWidth={1.8} />
                  <span>清除登录态 Cookies</span>
                </button>
              )
            }
          />
        </SettingsSectionCard>
      )}
    </div>
  )
}
