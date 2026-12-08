import path from 'path'
import fs from 'fs'
import { app, Menu, nativeImage, Notification, Tray } from 'electron'
import { isSiteCompletedToday } from '../../shared/site-utils'
import type {
  AppSettings,
  IdentityProvider,
  IdentityState,
  ManualQueueItem,
  RunRecord,
  SiteConfig,
  SiteDailyStatus
} from '../../shared/types'

export interface TrayCallbacks {
  onShowMainWindow: () => void
  onRunAll: () => void
  onOpenIdentityLogin: (provider: IdentityProvider) => void
  onFocusRunner: () => void
  onQuit: () => void
}

function resolveResourcePath(fileName: string): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'resources', fileName),
    path.join(process.resourcesPath || '', fileName),
    path.join(app.getAppPath(), 'resources', fileName),
    path.join(__dirname, '../../resources', fileName)
  ]
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p
  }
  return candidates[0]
}

export class TrayManager {
  private tray: Tray | null = null
  private hasShownMinimizeHint = false
  private lastMenuSignature = ''
  private readonly callbacks: TrayCallbacks

  constructor(callbacks: TrayCallbacks) {
    this.callbacks = callbacks
  }

  init(): void {
    if (this.tray || process.env.SITESIGN_DISABLE_TRAY === '1') return
    const iconPath = resolveResourcePath('tray-icon.png')
    const icon = fs.existsSync(iconPath)
      ? nativeImage.createFromPath(iconPath)
      : nativeImage.createEmpty()

    this.tray = new Tray(icon)
    this.tray.setToolTip('SiteSign 自动签到控制台')
    this.tray.on('click', () => {
      this.callbacks.onShowMainWindow()
    })
  }

  updateMenu(params: {
    sites: SiteConfig[]
    dailyStatus: Record<string, SiteDailyStatus>
    identities: Record<IdentityProvider, IdentityState>
    running: boolean
    manualQueueCount?: number
  }): void {
    if (!this.tray) return
    const { sites, dailyStatus, identities, running, manualQueueCount = 0 } = params
    const enabledSites = sites.filter((s) => s.enabled)
    const doneCount = enabledSites.filter((s) => isSiteCompletedToday(s, dailyStatus)).length

    const formatIdentityLabel = (provider: IdentityProvider, name: string): string => {
      const st = identities[provider]
      if (st.status === 'authenticated') return `${name}: 已登录 (${st.username || '有效'})`
      if (st.status === 'unauthenticated') return `${name}: 需重新登录`
      return `${name}: 待检测`
    }

    const ldLabel = formatIdentityLabel('linuxdo', 'Linux.do')
    const ghLabel = formatIdentityLabel('github', 'GitHub')
    const signature = `${doneCount}/${enabledSites.length}|${running ? 1 : 0}|${manualQueueCount}|${ldLabel}|${ghLabel}`
    if (signature === this.lastMenuSignature) {
      return
    }
    this.lastMenuSignature = signature

    const menu = Menu.buildFromTemplate([
      {
        label:
          manualQueueCount > 0
            ? `今日签到进度: ${doneCount} / ${enabledSites.length} · 待人工 ${manualQueueCount}`
            : `今日签到进度: ${doneCount} / ${enabledSites.length}`,
        enabled: false
      },
      { type: 'separator' },
      {
        label: '打开主界面',
        click: () => this.callbacks.onShowMainWindow()
      },
      {
        label: running ? '正在执行签到...' : '一键执行今日签到',
        enabled: !running,
        click: () => this.callbacks.onRunAll()
      },
      { type: 'separator' },
      {
        label: formatIdentityLabel('linuxdo', 'Linux.do'),
        click: () => this.callbacks.onOpenIdentityLogin('linuxdo')
      },
      {
        label: formatIdentityLabel('github', 'GitHub'),
        click: () => this.callbacks.onOpenIdentityLogin('github')
      },
      { type: 'separator' },
      {
        label: '退出 SiteSign',
        click: () => this.callbacks.onQuit()
      }
    ])

    this.tray.setContextMenu(menu)
    this.tray.setToolTip(`SiteSign 自动签到 (${doneCount}/${enabledSites.length})`)
  }

  notifyMinimizedToTray(): void {
    if (this.hasShownMinimizeHint || !Notification.isSupported()) return
    this.hasShownMinimizeHint = true
    const n = new Notification({
      title: 'SiteSign 已最小化到系统托盘',
      body: '应用将在后台保持定时签到，点击托盘图标可随时恢复窗口。'
    })
    n.on('click', () => this.callbacks.onShowMainWindow())
    n.show()
  }

  notifyAuthExpired(settings: AppSettings, providers: IdentityProvider[], skippedCount: number): void {
    if (!settings.notifyOnAttention || !Notification.isSupported()) return
    const names = providers.map((p) => (p === 'linuxdo' ? 'Linux.do' : 'GitHub')).join('、')
    const n = new Notification({
      title: `${names} 登录已失效`,
      body: `已跳过 ${skippedCount} 个依赖站点，点击立即打开登录窗口。`
    })
    n.on('click', () => {
      this.callbacks.onShowMainWindow()
      if (providers[0]) {
        this.callbacks.onOpenIdentityLogin(providers[0])
      }
    })
    n.show()
  }

  notifyCfManualRequired(settings: AppSettings, siteName: string, reason: string): void {
    if (!settings.notifyOnAttention || !Notification.isSupported()) return
    const n = new Notification({
      title: `${siteName} 需要 Cloudflare 确认`,
      body: `${reason}，点击切换至验证窗口完成确认。`
    })
    n.on('click', () => this.callbacks.onFocusRunner())
    n.show()
  }

  notifyManualQueueSummary(settings: AppSettings, items: ManualQueueItem[]): void {
    if (!settings.notifyOnAttention || !Notification.isSupported() || items.length === 0) return
    const names = items
      .slice(0, 3)
      .map((i) => (i.accountLabel ? `${i.siteName}(${i.accountLabel})` : i.siteName))
      .join('、')
    const suffix = items.length > 3 ? ` 等 ${items.length} 项` : ''
    const n = new Notification({
      title: `有 ${items.length} 项签到待人工接力`,
      body: `${names}${suffix} 需人工确认，其余自动站点已完成，点击打开工作台统一处理。`
    })
    n.on('click', () => this.callbacks.onShowMainWindow())
    n.show()
  }

  notifyRunComplete(settings: AppSettings, run: RunRecord): void {
    if (!settings.notifyOnComplete || !Notification.isSupported() || run.results.length === 0) return
    const ok = run.results.filter((r) => r.status === 'success' || r.status === 'already_signed').length
    const authBlocked = run.results.filter((r) => r.status === 'auth_required').length
    const failed = run.results.filter((r) => r.status === 'failed').length

    const parts = [`成功 ${ok}`]
    if (authBlocked > 0) parts.push(`待登录跳过 ${authBlocked}`)
    if (failed > 0) parts.push(`失败 ${failed}`)

    const n = new Notification({
      title: 'SiteSign 签到批次完成',
      body: `本次共处理 ${run.results.length} 个站点：${parts.join('，')}。`
    })
    n.on('click', () => this.callbacks.onShowMainWindow())
    n.show()
  }

  destroy(): void {
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }
}
