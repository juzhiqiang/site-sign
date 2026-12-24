import { memo } from 'react'
import { Moon, Play, Plus, Square, Sun } from 'lucide-react'
import type { ActiveRunState } from '../../shared/types'

export type AppView = 'resources' | 'sites' | 'prompts' | 'logs' | 'settings' | 'browser'
export type ThemePreference = 'system' | 'light' | 'dark'

interface TopBarProps {
  activeView: AppView
  title: string
  subtitle?: string
  activeRun: ActiveRunState
  hasEnabledAutoSites: boolean
  effectiveTheme: 'light' | 'dark'
  onToggleTheme: () => void
  onAddSite?: () => void
  onAddPrompt?: () => void
  onRunAll: () => void
  onCancelRun: () => void
}

export const TopBar = memo(function TopBar({
  activeView,
  title,
  subtitle,
  activeRun,
  hasEnabledAutoSites,
  effectiveTheme,
  onToggleTheme,
  onAddSite,
  onAddPrompt,
  onRunAll,
  onCancelRun
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="topbar-left">
          <h1 className="page-title">{title}</h1>
          {subtitle && <span className="topbar-subtitle tabular">{subtitle}</span>}
        </div>

        <div className="topbar-right">
          {activeView === 'sites' && onAddSite && (
            <button
              type="button"
              className="btn-secondary"
              onClick={onAddSite}
              data-testid="btn-add-site"
            >
              <Plus size={15} strokeWidth={2} />
              <span>添加站点</span>
            </button>
          )}
          {activeView === 'prompts' && onAddPrompt && (
            <button
              type="button"
              className="btn-secondary"
              onClick={onAddPrompt}
              data-testid="btn-add-prompt"
            >
              <Plus size={15} strokeWidth={2} />
              <span>新建提示词</span>
            </button>
          )}

          <button
            type="button"
            className="btn-icon-surface"
            onClick={onToggleTheme}
            aria-label={effectiveTheme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            title={effectiveTheme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            data-testid="btn-theme-toggle"
          >
            {effectiveTheme === 'dark' ? (
              <Sun size={15} strokeWidth={1.85} />
            ) : (
              <Moon size={15} strokeWidth={1.85} />
            )}
          </button>

          {activeRun.running ? (
            <button
              type="button"
              className="btn-danger-outline"
              disabled={Boolean(activeRun.cancelling)}
              onClick={onCancelRun}
              data-testid="btn-cancel-run"
            >
              <Square size={13} strokeWidth={2.2} />
              <span>{activeRun.cancelling ? '停止中...' : '停止任务'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={!hasEnabledAutoSites}
              onClick={onRunAll}
              data-testid="btn-run-all"
            >
              <Play size={13} strokeWidth={2.3} />
              <span>一键签到</span>
            </button>
          )}
        </div>
      </div>
    </header>
  )
})
