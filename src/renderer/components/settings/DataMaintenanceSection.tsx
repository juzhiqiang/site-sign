import type { ChangeEvent } from 'react'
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
      const { imported, updated } = await window.siteSignApi.importSites(text)
      await onRefreshSnapshot()
      if (updated && updated > 0) {
        onFlash(`导入完成：新增 ${imported} 个站点，更新 ${updated} 个已有站点`)
      } else {
        onFlash(`已成功导入 ${imported} 个站点`)
      }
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

        <label className="btn-secondary" style={{ cursor: 'pointer' }}>
          <Upload size={14} strokeWidth={1.8} />
          <span>导入站点配置</span>
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImport(e)}
            style={{ display: 'none' }}
          />
        </label>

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
    </SettingsSectionCard>
  )
}
