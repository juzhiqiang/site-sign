import { memo } from 'react'
import {
  Wallet,
  FileText,
  Globe,
  LayoutList,
  LogIn,
  MessageSquareText,
  RefreshCw,
  Settings
} from 'lucide-react'
import { isSiteCompletedToday, siteUsesProvider } from '../../shared/site-utils'
import type {
  IdentityProvider,
  IdentityState,
  SiteConfig,
  SiteDailyStatus
} from '../../shared/types'
import { BrandIcon } from './BrandIcon'
import type { AppView } from './TopBar'

interface AppSidebarProps {
  activeView: AppView
  onSelectView: (view: AppView) => void
  today: string
  sites: SiteConfig[]
  promptsCount: number
  identities: Record<IdentityProvider, IdentityState>
  dailyStatus: Record<string, SiteDailyStatus>
  nextScheduledTime?: string
  running: boolean
  hasEmbeddedBrowser: boolean
  embeddedSiteName?: string
  attentionCount: number
  hasUpdateAvailable: boolean
  onCheckIdentity: (provider: IdentityProvider) => void
  onOpenLogin: (provider: IdentityProvider) => void
}

function renderIdentityStatus(state: IdentityState): { text: string; tone: string } {
  if (state.status === 'checking') return { text: '检查中', tone: 'info' }
  if (state.status === 'authenticated') {
    return { text: state.username ? `已登录 @${state.username}` : '已登录', tone: 'success' }
  }
  if (state.status === 'unauthenticated') {
    if (state.error && /Cloudflare/i.test(state.error)) {
      return { text: '需过盾重试', tone: 'warn' }
    }
    if (state.error && /超时/.test(state.error)) {
      return { text: '检测超时', tone: 'warn' }
    }
    return { text: '未登录', tone: 'danger' }
  }
  return { text: '未检测', tone: 'neutral' }
}

function buildStatusTitle(state: IdentityState, fallbackText: string): string {
  if (state.error) return state.error
  if (state.status === 'authenticated' && state.checkedAt) {
    const timeText = new Date(state.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })
    return `上次测活: ${timeText}`
  }
  return fallbackText
}

export const AppSidebar = memo(function AppSidebar({
  activeView,
  onSelectView,
  today,
  sites,
  promptsCount,
  identities,
  dailyStatus,
  nextScheduledTime,
  running,
  hasEmbeddedBrowser,
  embeddedSiteName,
  attentionCount,
  hasUpdateAvailable,
  onCheckIdentity,
  onOpenLogin
}: AppSidebarProps) {
  const isRail = activeView === 'browser'
  const linuxdoCount = sites.filter((s) => siteUsesProvider(s, 'linuxdo')).length
  const githubCount = sites.filter((s) => siteUsesProvider(s, 'github')).length
  const enabledTotal = sites.filter((s) => s.enabled).length
  const completedToday = sites.filter(
    (s) => s.enabled && isSiteCompletedToday(s, dailyStatus)
  ).length
  const progressPct = enabledTotal > 0 ? Math.round((completedToday / enabledTotal) * 100) : 0

  const providers: Array<{ key: IdentityProvider; label: string; count: number }> = [
    { key: 'linuxdo', label: 'Linux.do', count: linuxdoCount },
    { key: 'github', label: 'GitHub', count: githubCount }
  ]

  return (
    <aside
      className={`app-sidebar${isRail ? ' is-rail' : ''}`}
      aria-label="应用主侧边栏"
      data-testid="app-sidebar"
    >
      <div className="sidebar-brand">
        <span className="brand-glyph" aria-hidden="true">
          <BrandIcon size={26} />
        </span>
        <div className={`sidebar-brand-copy${isRail ? ' sr-only' : ''}`}>
          <span className="brand-title">SiteSign</span>
          <span className="sidebar-date tabular">{today}</span>
        </div>
      </div>

      <nav className="sidebar-nav" role="tablist" aria-label="主工作区导航">
        <button
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeView === 'sites'}
          aria-label="站点工作台"
          title="站点工作台"
          onClick={() => onSelectView('sites')}
        >
          <LayoutList size={16} strokeWidth={1.85} />
          <span className={`nav-tab-label${isRail ? ' sr-only' : ''}`}>站点工作台</span>
          {!isRail && <span className="sidebar-nav-count tabular">{sites.length}</span>}
        </button>

        <button
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeView === 'resources'}
          aria-label="资源中心"
          title="资源中心"
          data-testid="tab-resources"
          onClick={() => onSelectView('resources')}
        >
          <Wallet size={16} strokeWidth={1.85} />
          <span className={isRail ? 'sr-only' : 'nav-tab-label'}>资源中心</span>
        </button>
        <button
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeView === 'prompts'}
          aria-label="提示词库"
          title="提示词库"
          data-testid="tab-prompts"
          onClick={() => onSelectView('prompts')}
        >
          <MessageSquareText size={16} strokeWidth={1.85} />
          <span className={`nav-tab-label${isRail ? ' sr-only' : ''}`}>提示词库</span>
          {!isRail && promptsCount > 0 && (
            <span className="sidebar-nav-count tabular">{promptsCount}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeView === 'logs'}
          aria-label="执行日志"
          title="执行日志"
          onClick={() => onSelectView('logs')}
        >
          <FileText size={16} strokeWidth={1.85} />
          <span className={`nav-tab-label${isRail ? ' sr-only' : ''}`}>执行日志</span>
          {!isRail && attentionCount > 0 && (
            <span
              className="sidebar-nav-dot danger"
              aria-label={`${attentionCount} 个站点需关注`}
              title={`${attentionCount} 个站点需关注`}
            />
          )}
        </button>

        <button
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={activeView === 'settings'}
          aria-label="定时与设置"
          title="定时与设置"
          onClick={() => onSelectView('settings')}
        >
          <Settings size={16} strokeWidth={1.85} />
          <span className={`nav-tab-label${isRail ? ' sr-only' : ''}`}>定时与设置</span>
          {!isRail && hasUpdateAvailable && (
            <span className="sidebar-nav-dot info" aria-label="发现新版本" title="发现新版本" />
          )}
        </button>

        {hasEmbeddedBrowser && (
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={activeView === 'browser'}
            aria-label="内置浏览"
            title={embeddedSiteName || '内置浏览'}
            data-testid="tab-embedded-browser"
            onClick={() => onSelectView('browser')}
          >
            <Globe size={16} strokeWidth={1.85} />
            <span className={`nav-tab-label${isRail ? ' sr-only' : ''}`}>内置浏览</span>
          </button>
        )}
      </nav>

      {!isRail && (
        <div className="sidebar-bottom">
          <section className="sidebar-section" aria-label="基础账号登录态">
            <div className="sidebar-section-label">基础账号</div>
            <div className="sidebar-identity-list">
              {providers.map((item) => {
                const state = identities[item.key]
                const meta = renderIdentityStatus(state)
                const statusTitle = buildStatusTitle(state, meta.text)
                const needsLogin = state.status === 'unauthenticated'

                return (
                  <div
                    key={item.key}
                    className={`sidebar-id-card${needsLogin ? ' is-urgent' : ''}`}
                    data-testid={`identity-${item.key}`}
                  >
                    <div className="sidebar-id-top">
                      <span className="sidebar-id-name">{item.label}</span>
                      <span className="sidebar-id-count tabular">关联 {item.count} 站</span>
                    </div>

                    <div
                      className={`sidebar-id-status ${meta.tone}`}
                      data-testid={`identity-status-${item.key}`}
                      title={statusTitle}
                    >
                      <span className={`status-dot ${meta.tone}`} aria-hidden="true" />
                      <span className="sidebar-id-status-text">{meta.text}</span>
                    </div>

                    <div className="sidebar-id-actions">
                      <button
                        type="button"
                        className={`sidebar-id-action${needsLogin ? ' urgent' : ''}`}
                        disabled={state.status === 'checking'}
                        onClick={() => onOpenLogin(item.key)}
                        data-testid={`btn-login-${item.key}`}
                      >
                        <LogIn size={13} strokeWidth={1.85} />
                        <span>{needsLogin ? '立即登录' : '登录管理'}</span>
                      </button>

                      <button
                        type="button"
                        className="sidebar-id-refresh"
                        disabled={running || state.status === 'checking'}
                        onClick={() => onCheckIdentity(item.key)}
                        aria-label={`重新检测 ${item.label} 登录态`}
                        title={`重新检测 ${item.label} 登录态`}
                        data-testid={`btn-check-${item.key}`}
                      >
                        <RefreshCw
                          size={13}
                          strokeWidth={1.85}
                          className={state.status === 'checking' ? 'spin' : undefined}
                        />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          <section className="sidebar-progress-card tabular" aria-label="今日签到进度">
            <div className="sidebar-progress-top">
              <span className="sidebar-progress-label">今日完成</span>
              <span className="sidebar-progress-value">
                {completedToday} / {enabledTotal}
              </span>
            </div>
            <span className="progress-track" aria-hidden="true">
              <span className="progress-fill" style={{ width: `${progressPct}%` }} />
            </span>
            {nextScheduledTime && (
              <div className="sidebar-progress-meta">下次定时 {nextScheduledTime}</div>
            )}
          </section>
        </div>
      )}
    </aside>
  )
})
