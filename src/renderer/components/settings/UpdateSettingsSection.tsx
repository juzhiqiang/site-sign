import { Download, ExternalLink, FolderOpen, RefreshCw, Sparkles, X } from 'lucide-react'
import { formatBytes } from '../../../shared/update-utils'
import type { AppSettings, AppUpdateState } from '../../../shared/types'
import { ReleaseNotesView } from './ReleaseNotesView'
import { SettingsSectionCard, SettingToggleRow } from './SettingRow'
import { matchesSettingsQuery } from './settings-search'

interface UpdateSettingsSectionProps {
  settings: AppSettings
  update: AppUpdateState
  searchQuery?: string
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onCheckForUpdates: () => Promise<AppUpdateState>
  onDownloadUpdate: () => Promise<AppUpdateState>
  onCancelUpdateDownload: () => Promise<AppUpdateState>
  onInstallUpdate: () => Promise<{ launched: boolean; mode: 'installer' | 'folder' }>
  onOpenReleasePage: () => Promise<void>
  onFlash: (msg: string) => void
}

function getInstallButtonLabel(kind?: string): string {
  if (kind === 'nsis') return '退出并启动安装'
  if (kind === 'dmg') return '打开安装包 (DMG)'
  return '打开下载目录'
}

export function UpdateSettingsSection({
  settings,
  update,
  searchQuery = '',
  onUpdateSettings,
  onCheckForUpdates,
  onDownloadUpdate,
  onCancelUpdateDownload,
  onInstallUpdate,
  onOpenReleasePage,
  onFlash
}: UpdateSettingsSectionProps) {
  const isChecking = update.status === 'checking'
  const isDownloading = update.status === 'downloading'
  const hasNewVersion =
    update.status === 'available' ||
    update.status === 'downloading' ||
    update.status === 'downloaded'

  const handleCheck = async (): Promise<void> => {
    const res = await onCheckForUpdates()
    if (res.status === 'up_to_date') {
      onFlash(`当前已是最新版本 v${res.currentVersion}`)
    } else if (res.status === 'available') {
      onFlash(`发现新版本 v${res.latestVersion}`)
    } else if (res.status === 'downloaded') {
      onFlash(`新版本 v${res.latestVersion} 已下载完成，可直接安装`)
    }
  }

  const handleInstall = async (): Promise<void> => {
    try {
      const res = await onInstallUpdate()
      if (res.mode === 'installer') {
        onFlash('正在启动安装程序，请按向导完成覆盖升级（原有配置会自动保留）')
      } else {
        onFlash('已打开安装包所在文件夹，关闭当前程序后替换运行即可')
      }
    } catch (err) {
      onFlash(err instanceof Error ? err.message : '启动安装程序失败')
    }
  }

  const statusBadge = (() => {
    switch (update.status) {
      case 'checking':
        return { text: '正在检查...', tone: 'info' }
      case 'up_to_date':
        return { text: '已是最新版本', tone: 'success' }
      case 'available':
        return { text: `发现新版本 v${update.latestVersion}`, tone: 'info' }
      case 'downloading':
        return { text: `下载中 ${update.progressPercent ?? 0}%`, tone: 'info' }
      case 'downloaded':
        return { text: `v${update.latestVersion} 已就绪`, tone: 'success' }
      case 'error':
        return { text: '检查失败', tone: 'danger' }
      default:
        return null
    }
  })()

  const showVersionRow = matchesSettingsQuery(
    searchQuery,
    '当前版本 检查更新 软件更新 github releases 下载 安装 升级 update'
  )
  const showAutoCheckRow = matchesSettingsQuery(
    searchQuery,
    '启动时自动检查 github 新版本 自动检查 更新'
  )

  if (!showVersionRow && !showAutoCheckRow) return null

  return (
    <div className="settings-pane-stack">
      <SettingsSectionCard title="版本与更新">
        {showVersionRow && (
          <div className="setting-row" data-testid="update-settings-section">
            <div className="setting-copy">
              <span className="setting-title">
                SiteSign <span className="tabular">v{update.currentVersion}</span>
                {statusBadge && (
                  <span
                    className={`status-cell ${statusBadge.tone} update-status-pill`}
                    data-testid="update-status-badge"
                  >
                    {statusBadge.text}
                  </span>
                )}
              </span>
              <span className="setting-desc">
                支持从 GitHub Releases 下载新版本并一键覆盖安装，原有配置与登录态自动保留。
              </span>
            </div>

            <div className="settings-actions-row">
              <button
                type="button"
                className="btn-secondary"
                disabled={isChecking || isDownloading}
                onClick={() => void handleCheck()}
                data-testid="btn-check-update"
              >
                <RefreshCw
                  size={14}
                  strokeWidth={1.85}
                  className={isChecking ? 'spin' : undefined}
                />
                <span>{isChecking ? '检查中...' : '检查更新'}</span>
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => void onOpenReleasePage()}
                data-testid="btn-open-releases"
              >
                <ExternalLink size={14} strokeWidth={1.85} />
                <span>发布页</span>
              </button>
            </div>
          </div>
        )}

        {showAutoCheckRow && (
          <SettingToggleRow
            title="启动时自动检查 GitHub 新版本"
            description="应用启动后在后台静默检查一次更新，离线或网络异常时不打扰。"
            checked={settings.autoCheckUpdateOnStartup}
            ariaLabel="启动时自动检查更新"
            onToggle={(v) => void onUpdateSettings({ autoCheckUpdateOnStartup: v })}
          />
        )}

        {showVersionRow && (hasNewVersion || update.status === 'error') && (
          <div className="setting-row-block">
            <div className="update-detail-card" data-testid="update-detail-card">
              {update.status === 'error' && (
                <div className="update-error-row">
                  <span className="update-error-text">{update.error || '检查或下载更新失败'}</span>
                  <div className="settings-actions-row">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void handleCheck()}
                    >
                      重试检查
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => void onOpenReleasePage()}
                    >
                      前往 GitHub Releases
                    </button>
                  </div>
                </div>
              )}

              {hasNewVersion && (
                <>
                  <div className="update-detail-head">
                    <div className="update-detail-title">
                      <Sparkles size={15} strokeWidth={2} />
                      <span>{update.releaseName || `SiteSign v${update.latestVersion}`}</span>
                      {update.publishedAt && (
                        <span className="update-detail-meta tabular">
                          发布于 {update.publishedAt.slice(0, 10)}
                        </span>
                      )}
                    </div>
                    {update.asset && (
                      <span className="update-detail-meta tabular">
                        {update.asset.name}
                        {update.asset.size > 0 ? ` · ${formatBytes(update.asset.size)}` : ''}
                      </span>
                    )}
                  </div>

                  {(update.releaseNotes || (update.releaseHistory && update.releaseHistory.length > 0)) && (
                    <ReleaseNotesView
                      releaseNotes={update.releaseNotes}
                      releaseHistory={update.releaseHistory}
                      currentVersion={update.currentVersion}
                    />
                  )}

                  {isDownloading && (
                    <div className="update-progress-wrap" data-testid="update-progress-bar">
                      <div className="update-progress-track">
                        <div
                          className="update-progress-fill"
                          style={{ width: `${update.progressPercent ?? 0}%` }}
                        />
                      </div>
                      <span className="update-progress-label tabular">
                        {update.progressPercent ?? 0}%
                        {update.downloadedBytes !== undefined
                          ? ` (${formatBytes(update.downloadedBytes)}${update.totalBytes ? ` / ${formatBytes(update.totalBytes)}` : ''})`
                          : ''}
                      </span>
                    </div>
                  )}

                  <div className="settings-actions-row">
                    {update.status === 'available' && update.asset && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void onDownloadUpdate()}
                        data-testid="btn-download-update"
                      >
                        <Download size={14} strokeWidth={2} />
                        <span>立即下载更新</span>
                      </button>
                    )}

                    {isDownloading && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void onCancelUpdateDownload()}
                        data-testid="btn-cancel-update-download"
                      >
                        <X size={14} strokeWidth={2} />
                        <span>取消下载</span>
                      </button>
                    )}

                    {update.status === 'downloaded' && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void handleInstall()}
                        data-testid="btn-install-update"
                      >
                        <FolderOpen size={14} strokeWidth={2} />
                        <span>{getInstallButtonLabel(update.asset?.kind)}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void onOpenReleasePage()}
                    >
                      <ExternalLink size={14} strokeWidth={1.85} />
                      <span>浏览器打开下载页</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </SettingsSectionCard>
    </div>
  )
}
