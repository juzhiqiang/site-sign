import { memo } from 'react'
import { LogIn, RefreshCw } from 'lucide-react'
import { isSiteCompletedToday, siteUsesProvider } from '../../shared/site-utils'
import type { IdentityProvider, IdentityState, SiteConfig, SiteDailyStatus } from '../../shared/types'

interface IdentityHealthStripProps {
  identities: Record<IdentityProvider, IdentityState>
  sites: SiteConfig[]
  dailyStatus: Record<string, SiteDailyStatus>
  nextScheduledTime?: string
  running: boolean
  onCheckIdentity: (provider: IdentityProvider) => void
  onOpenLogin: (provider: IdentityProvider) => void
}

function renderStatusCell(state: IdentityState): { text: string; tone: string } {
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

export const IdentityHealthStrip = memo(function IdentityHealthStrip({
  identities,
  sites,
  dailyStatus,
  nextScheduledTime,
  running,
  onCheckIdentity,
  onOpenLogin
}: IdentityHealthStripProps) {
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
    <section className="identity-strip" aria-label="基础账号登录态">
      <div className="identity-providers">
        {providers.map((item, idx) => {
          const state = identities[item.key]
          const meta = renderStatusCell(state)
          const statusTitle = buildStatusTitle(state, meta.text)
          const needsLogin = state.status === 'unauthenticated'

          return (
            <div key={item.key} className="identity-group">
              {idx > 0 && <span className="identity-divider" aria-hidden="true" />}
              <div className="identity-item" data-testid={`identity-${item.key}`}>
                <span className="identity-name">{item.label}</span>
                <span
                  className={`status-cell ${meta.tone}`}
                  data-testid={`identity-status-${item.key}`}
                  title={statusTitle}
                >
                  {meta.text}
                </span>
                <span className="identity-meta tabular">关联 {item.count} 站</span>

                <div className="identity-actions">
                  <button
                    type="button"
                    className={`identity-link-action${needsLogin ? ' urgent' : ''}`}
                    disabled={state.status === 'checking'}
                    onClick={() => onOpenLogin(item.key)}
                    data-testid={`btn-login-${item.key}`}
                  >
                    <LogIn size={13} strokeWidth={1.85} />
                    <span>{needsLogin ? '立即登录' : '登录管理'}</span>
                  </button>

                  <button
                    type="button"
                    className="btn-icon-ghost"
                    disabled={running || state.status === 'checking'}
                    onClick={() => onCheckIdentity(item.key)}
                    aria-label={`重新检测 ${item.label} 登录态`}
                    title={`重新检测 ${item.label} 登录态`}
                    data-testid={`btn-check-${item.key}`}
                  >
                    <RefreshCw
                      size={14}
                      strokeWidth={1.85}
                      className={state.status === 'checking' ? 'spin' : undefined}
                    />
                  </button>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      <div className="identity-summary tabular">
        <div className="progress-inline">
          <span>
            今日完成 <span className="summary-strong">{completedToday}/{enabledTotal}</span>
          </span>
          <span className="progress-track" aria-hidden="true">
            <span className="progress-fill" style={{ width: `${progressPct}%` }} />
          </span>
        </div>
        {nextScheduledTime && (
          <>
            <span className="summary-dot" aria-hidden="true">·</span>
            <span>下次定时 {nextScheduledTime}</span>
          </>
        )}
      </div>
    </section>
  )
})
