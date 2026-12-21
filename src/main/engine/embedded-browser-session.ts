import { shell, type WebContents } from 'electron'
import { formatPartitionBadgeLabel } from '../../shared/embedded-browser-utils'
import { cookieBelongsToSiteHost } from '../../shared/site-utils'
import type {
  EmbeddedBrowserDownloadState,
  EmbeddedBrowserSessionActionType,
  EmbeddedBrowserSessionInfo,
  SiteConfig
} from '../../shared/types'
import {
  clearTargetSiteAuthCookies,
  getConfiguredBrowserSession,
  getPartitionForSite,
  replicateCfClearance
} from '../session/browser-session'

export interface EmbeddedSessionTabView {
  partition: string
  accountLabel?: string
  url: string
  webContents: WebContents
}

export async function getEmbeddedTabSessionInfo(
  tab: EmbeddedSessionTabView | undefined,
  site?: SiteConfig
): Promise<EmbeddedBrowserSessionInfo | null> {
  if (!tab || tab.webContents.isDestroyed()) return null
  const ses = getConfiguredBrowserSession(tab.partition)
  const currentUrl = tab.webContents.getURL() || tab.url
  let hostname = ''
  try {
    hostname = new URL(currentUrl).hostname
  } catch {
    hostname = ''
  }

  const allCookies = await ses.cookies.get({})
  const siteCookies = hostname
    ? allCookies.filter((c) => cookieBelongsToSiteHost(c.domain || '', hostname))
    : []
  const cfCookie = siteCookies.find((c) => c.name === 'cf_clearance' && Boolean(c.value))

  const otherPartitions = new Set<string>()
  if (site?.accounts && site.accounts.length > 0) {
    for (const acc of site.accounts) {
      if (!acc.enabled) continue
      const p = getPartitionForSite(site, acc)
      if (p && p !== tab.partition) otherPartitions.add(p)
    }
  }

  return {
    partition: tab.partition,
    partitionLabel: formatPartitionBadgeLabel(tab.partition, tab.accountLabel),
    siteCookieCount: siteCookies.length,
    hasCfClearance: Boolean(cfCookie),
    cfClearanceExpiresAt: cfCookie?.expirationDate
      ? new Date(cfCookie.expirationDate * 1000).toISOString()
      : undefined,
    otherAccountPartitionsCount: otherPartitions.size
  }
}

export async function performEmbeddedTabSessionAction(params: {
  action: EmbeddedBrowserSessionActionType
  tab?: EmbeddedSessionTabView
  site?: SiteConfig
  lastDownload?: EmbeddedBrowserDownloadState
  onDismissDownload: () => void
}): Promise<{ ok: boolean; message: string; sessionInfo?: EmbeddedBrowserSessionInfo | null }> {
  const { action, tab, site, lastDownload, onDismissDownload } = params

  if (action === 'dismiss_download') {
    onDismissDownload()
    return { ok: true, message: '已关闭下载提示' }
  }

  if (action === 'show_download_in_folder') {
    const savePath = lastDownload?.savePath
    if (!savePath) {
      return { ok: false, message: '未找到已下载文件路径' }
    }
    shell.showItemInFolder(savePath)
    return { ok: true, message: '已在文件管理器中定位下载文件' }
  }

  if (!tab || tab.webContents.isDestroyed()) {
    return { ok: false, message: '当前没有打开的内置浏览标签页' }
  }

  const currentUrl = tab.webContents.getURL() || tab.url

  if (action === 'clear_site_cookies') {
    const removed = await clearTargetSiteAuthCookies(tab.partition, currentUrl, true)
    tab.webContents.reload()
    const info = await getEmbeddedTabSessionInfo(tab, site)
    return {
      ok: true,
      message: `已清理当前站 ${removed} 项登录 Cookie（已保留 cf_clearance）并刷新页面`,
      sessionInfo: info
    }
  }

  if (action === 'sync_cf_clearance') {
    const targets: string[] = []
    if (site?.accounts) {
      for (const acc of site.accounts) {
        if (!acc.enabled) continue
        const p = getPartitionForSite(site, acc)
        if (p && p !== tab.partition) targets.push(p)
      }
    }
    if (targets.length === 0) {
      return { ok: false, message: '当前站点没有其他启用子账号分区可同步' }
    }
    const synced = await replicateCfClearance(tab.partition, targets, currentUrl)
    const info = await getEmbeddedTabSessionInfo(tab, site)
    return {
      ok: synced > 0,
      message:
        synced > 0
          ? `已将 cf_clearance 同步到同站其他 ${synced} 个子账号分区`
          : '当前站暂无可同步的 cf_clearance Cookie',
      sessionInfo: info
    }
  }

  return { ok: false, message: '不支持的会话操作' }
}
