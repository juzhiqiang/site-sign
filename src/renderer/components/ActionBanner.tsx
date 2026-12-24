import { memo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderOpen,
  LogIn,
  Play,
  ShieldAlert,
  Sparkles,
  X
} from 'lucide-react'
import type { ActiveRunState, AppUpdateState, IdentityProvider } from '../../shared/types'

interface ActionBannerProps {
  activeRun: ActiveRunState
  update?: AppUpdateState
  onFocusRunner: () => void
  onCancelRun: () => void
  onOpenLogin: (provider: IdentityProvider) => void
  onResumeSkipped: (provider?: IdentityProvider) => void
  onDismissSkipped: (provider?: IdentityProvider) => void
  onOpenManualQueueItem: (siteId: string, accountId?: string) => void
  onStartQueue: () => void
  onClearManualQueue: () => void
  onDownloadUpdate?: () => void
  onCancelUpdateDownload?: () => void
  onInstallUpdate?: () => void
  onViewUpdateDetails?: () => void
  onDismissUpdate?: () => void
}

export const ActionBanner = memo(function ActionBanner({
  activeRun,
  update,
  onFocusRunner,
  onCancelRun,
  onOpenLogin,
  onResumeSkipped,
  onDismissSkipped,
  onOpenManualQueueItem,
  onStartQueue,
  onClearManualQueue,
  onDownloadUpdate,
  onCancelUpdateDownload,
  onInstallUpdate,
  onViewUpdateDetails,
  onDismissUpdate
}: ActionBannerProps) {
  const [queueExpanded, setQueueExpanded] = useState(false)

  const skippedLinuxdo = activeRun.skippedByProvider.linuxdo.length
  const skippedGithub = activeRun.skippedByProvider.github.length
  const readyLinuxdo = activeRun.readyToResumeProviders.includes('linuxdo') && skippedLinuxdo > 0
  const readyGithub = activeRun.readyToResumeProviders.includes('github') && skippedGithub > 0

  const blockedLinuxdo = skippedLinuxdo > 0 && !readyLinuxdo
  const blockedGithub = skippedGithub > 0 && !readyGithub

  const hasCfManual = Boolean(activeRun.cfManualSiteId)
  const manualQueue = activeRun.manualQueue ?? []
  const hasManualQueue = manualQueue.length > 0
  const showUpdateBanner = Boolean(
    update &&
    !update.dismissed &&
    (update.status === 'available' ||
      update.status === 'downloading' ||
      update.status === 'downloaded')
  )
  const hasAnyBanner =
    showUpdateBanner ||
    hasCfManual ||
    hasManualQueue ||
    blockedLinuxdo ||
    blockedGithub ||
    readyLinuxdo ||
    readyGithub

  if (!hasAnyBanner) return null

  const inlineQueueItems = queueExpanded ? manualQueue : manualQueue.slice(0, 2)

  return (
    <div className="banner-stack" role="region" aria-live="polite" aria-label="运行状态提醒">
      {showUpdateBanner && update && (
        <div
          className={`action-banner ${update.status === 'downloaded' ? 'success' : 'info'}`}
          data-testid="banner-app-update"
        >
          <div className="banner-text">
            <Sparkles size={18} strokeWidth={2} />
            <span>
              {update.status === 'downloading'
                ? `正在下载新版本 v${update.latestVersion} (${update.progressPercent ?? 0}%)...`
                : update.status === 'downloaded'
                  ? `新版本 v${update.latestVersion} 已下载完成，可直接启动安装（原有配置与登录态自动保留）。`
                  : `发现新版本 v${update.latestVersion}（当前 v${update.currentVersion}${
                      update.releaseHistory && update.releaseHistory.length > 1
                        ? `，含 ${update.releaseHistory.length} 个版本更新`
                        : ''
                    }），可应用内直接下载更新。`}
            </span>
          </div>
          <div className="banner-actions">
            {update.status === 'available' && update.asset && onDownloadUpdate && (
              <button
                type="button"
                className="btn-primary"
                onClick={onDownloadUpdate}
                data-testid="banner-btn-download-update"
              >
                <Download size={14} strokeWidth={2} />
                <span>立即下载</span>
              </button>
            )}
            {update.status === 'downloading' && onCancelUpdateDownload && (
              <button
                type="button"
                className="btn-secondary"
                onClick={onCancelUpdateDownload}
                data-testid="banner-btn-cancel-update"
              >
                <span>取消下载</span>
              </button>
            )}
            {update.status === 'downloaded' && onInstallUpdate && (
              <button
                type="button"
                className="btn-primary"
                onClick={onInstallUpdate}
                data-testid="banner-btn-install-update"
              >
                <FolderOpen size={14} strokeWidth={2} />
                <span>
                  {update.asset?.kind === 'nsis'
                    ? '退出并安装'
                    : update.asset?.kind === 'dmg'
                      ? '打开安装包'
                      : '打开下载目录'}
                </span>
              </button>
            )}
            {onViewUpdateDetails && (
              <button
                type="button"
                className="btn-secondary"
                onClick={onViewUpdateDetails}
                data-testid="banner-btn-update-details"
              >
                <span>查看详情</span>
              </button>
            )}
            {update.status !== 'downloading' && onDismissUpdate && (
              <button
                type="button"
                className="btn-ghost"
                onClick={onDismissUpdate}
                aria-label="关闭版本更新提醒"
                data-testid="btn-dismiss-app-update"
              >
                <X size={14} strokeWidth={2} />
                <span>关闭</span>
              </button>
            )}
          </div>
        </div>
      )}

      {hasCfManual && (
        <div className="action-banner warn" data-testid="banner-cf-manual">
          <div className="banner-text">
            <ShieldAlert size={18} strokeWidth={2} />
            <span>
              「{activeRun.cfManualSiteName}」触发 Cloudflare
              人机确认，请在弹出的浏览器窗口中点击确认，通过后将自动继续签到。
            </span>
          </div>
          <div className="banner-actions">
            <button type="button" className="btn-secondary" onClick={onFocusRunner}>
              <ExternalLink size={14} strokeWidth={1.8} />
              <span>聚焦验证窗口</span>
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={Boolean(activeRun.cancelling)}
              onClick={onCancelRun}
            >
              {activeRun.cancelling ? '停止中...' : '跳过等待'}
            </button>
          </div>
        </div>
      )}

      {hasManualQueue && (
        <div className="action-banner warn action-banner-column" data-testid="banner-manual-queue">
          <div className="banner-row">
            <div className="banner-text">
              <ShieldAlert size={18} strokeWidth={2} />
              <span>
                有 {manualQueue.length} 项签到已汇总至手动队列（
                {manualQueue
                  .slice(0, 3)
                  .map((item) =>
                    item.accountLabel ? `${item.siteName}(${item.accountLabel})` : item.siteName
                  )
                  .join('、')}
                {manualQueue.length > 3 ? ' 等' : ''}），其余自动站不受阻塞。
              </span>
            </div>
            <div className="banner-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={onStartQueue}
                data-testid="start-queue"
              >
                处理今日待办
              </button>
              {manualQueue.length <= 2 &&
                inlineQueueItems.map((item) => (
                  <button
                    key={`${item.siteId}-${item.accountId ?? 'default'}`}
                    type="button"
                    className="btn-secondary"
                    onClick={() => onOpenManualQueueItem(item.siteId, item.accountId)}
                    data-testid={`btn-open-manual-queue-${item.siteId}`}
                  >
                    <ExternalLink size={14} strokeWidth={1.8} />
                    <span>
                      处理{' '}
                      {item.accountLabel ? `${item.siteName}(${item.accountLabel})` : item.siteName}
                    </span>
                  </button>
                ))}
              {manualQueue.length > 2 && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setQueueExpanded((v) => !v)}
                  data-testid="btn-toggle-manual-queue"
                >
                  {queueExpanded ? (
                    <ChevronUp size={14} strokeWidth={2} />
                  ) : (
                    <ChevronDown size={14} strokeWidth={2} />
                  )}
                  <span>{queueExpanded ? '收起列表' : `展开全部 (${manualQueue.length})`}</span>
                </button>
              )}
              <button
                type="button"
                className="btn-ghost"
                onClick={onClearManualQueue}
                data-testid="btn-clear-manual-queue"
              >
                清空队列
              </button>
            </div>
          </div>

          {manualQueue.length > 2 && queueExpanded && (
            <div className="manual-queue-list" data-testid="manual-queue-expanded-list">
              {manualQueue.map((item) => (
                <div
                  key={`${item.siteId}-${item.accountId ?? 'default'}`}
                  className="manual-queue-entry"
                >
                  <span className="manual-queue-label">
                    {item.accountLabel ? `${item.siteName} (${item.accountLabel})` : item.siteName}
                    <span className="manual-queue-reason"> · {item.reason}</span>
                  </span>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => onOpenManualQueueItem(item.siteId, item.accountId)}
                    data-testid={`btn-open-manual-queue-${item.siteId}`}
                  >
                    <ExternalLink size={14} strokeWidth={1.8} />
                    <span>立即处理</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {blockedLinuxdo && (
        <div className="action-banner danger" data-testid="banner-blocked-linuxdo">
          <div className="banner-text">
            <AlertTriangle size={18} strokeWidth={2} />
            <span>
              检测到 Linux.do 未登录或已掉登，已跳过 {skippedLinuxdo} 个依赖 Linux.do
              的站点。请先登录 Linux.do 后再执行签到。
            </span>
          </div>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-danger-outline"
              onClick={() => onOpenLogin('linuxdo')}
              data-testid="banner-btn-login-linuxdo"
            >
              <LogIn size={14} strokeWidth={1.8} />
              <span>去登录 Linux.do</span>
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => onDismissSkipped('linuxdo')}
              aria-label="关闭 Linux.do 跳过提醒"
              data-testid="btn-dismiss-blocked-linuxdo"
            >
              <X size={14} strokeWidth={2} />
              <span>关闭</span>
            </button>
          </div>
        </div>
      )}

      {blockedGithub && (
        <div className="action-banner danger" data-testid="banner-blocked-github">
          <div className="banner-text">
            <AlertTriangle size={18} strokeWidth={2} />
            <span>
              检测到 GitHub 未登录或已掉登，已跳过 {skippedGithub} 个依赖 GitHub 的站点。请先登录
              GitHub 后再执行签到。
            </span>
          </div>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-danger-outline"
              onClick={() => onOpenLogin('github')}
              data-testid="banner-btn-login-github"
            >
              <LogIn size={14} strokeWidth={1.8} />
              <span>去登录 GitHub</span>
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => onDismissSkipped('github')}
              aria-label="关闭 GitHub 跳过提醒"
              data-testid="btn-dismiss-blocked-github"
            >
              <X size={14} strokeWidth={2} />
              <span>关闭</span>
            </button>
          </div>
        </div>
      )}

      {(readyLinuxdo || readyGithub) && (
        <div className="action-banner success" data-testid="banner-resume-ready">
          <div className="banner-text">
            <CheckCircle2 size={18} strokeWidth={2} />
            <span>
              {[readyLinuxdo ? 'Linux.do' : '', readyGithub ? 'GitHub' : '']
                .filter(Boolean)
                .join(' 与 ')}
              已恢复登录，可立即补跑先前跳过的{' '}
              {(readyLinuxdo ? skippedLinuxdo : 0) + (readyGithub ? skippedGithub : 0)} 个站点。
            </span>
          </div>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={activeRun.running}
              onClick={() =>
                onResumeSkipped(
                  readyLinuxdo && !readyGithub
                    ? 'linuxdo'
                    : readyGithub && !readyLinuxdo
                      ? 'github'
                      : undefined
                )
              }
              data-testid="btn-resume-skipped"
            >
              <Play size={14} strokeWidth={2} />
              <span>立即补跑跳过站点</span>
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() =>
                onDismissSkipped(
                  readyLinuxdo && !readyGithub
                    ? 'linuxdo'
                    : readyGithub && !readyLinuxdo
                      ? 'github'
                      : undefined
                )
              }
              aria-label="关闭补跑提醒"
              data-testid="btn-dismiss-resume-ready"
            >
              <X size={14} strokeWidth={2} />
              <span>关闭</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
})
