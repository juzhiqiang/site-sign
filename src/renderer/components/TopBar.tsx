import { memo } from 'react'
import { FileText, Globe, LayoutList, Moon, Play, Settings, Square, Sun } from 'lucide-react'
import type { ActiveRunState } from '../../shared/types'
import { BrandIcon } from './BrandIcon'

export type AppView = 'sites' | 'logs' | 'settings' | 'browser'
export type ThemePreference = 'system' | 'light' | 'dark'

interface TopBarProps {
  activeView: AppView
  onSelectView: (view: AppView) => void
  today: string
  activeRun: ActiveRunState
  hasEnabledAutoSites: boolean
  hasEmbeddedBrowser: boolean
  embeddedSiteName?: string
  effectiveTheme: 'light' | 'dark'
  onToggleTheme: () => void
  onRunAll: () => void
  onCancelRun: () => void
}

export const TopBar = memo(function TopBar({
  activeView,
  onSelectView,
  today,
  activeRun,
  hasEnabledAutoSites,
  hasEmbeddedBrowser,
  embeddedSiteName,
  effectiveTheme,
  onToggleTheme,
  onRunAll,
  onCancelRun
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="topbar-left">
          <div className="brand-mark">
            <span className="brand-glyph" aria-hidden="true">
              <BrandIcon size={28} />
            </span>
            <span className="brand-title">SiteSign</span>
          </div>

          <nav className="nav-tabs" role="tablist" aria-label="主工作区导航">
            <button
              type="button"
              role="tab"
              className="nav-tab"
              aria-selected={activeView === 'sites'}
              onClick={() => onSelectView('sites')}
            >
              <LayoutList size={15} strokeWidth={1.8} />
              <span>站点工作台</span>
            </button>
            <button
              type="button"
              role="tab"
              className="nav-tab"
              aria-selected={activeView === 'logs'}
              onClick={() => onSelectView('logs')}
            >
              <FileText size={15} strokeWidth={1.8} />
              <span>执行日志</span>
            </button>
            <button
              type="button"
              role="tab"
              className="nav-tab"
              aria-selected={activeView === 'settings'}
              onClick={() => onSelectView('settings')}
            >
              <Settings size={15} strokeWidth={1.8} />
              <span>定时与设置</span>
            </button>
            {hasEmbeddedBrowser && (
              <button
                type="button"
                role="tab"
                className="nav-tab"
                aria-selected={activeView === 'browser'}
                onClick={() => onSelectView('browser')}
                title={embeddedSiteName || '内置浏览'}
                data-testid="tab-embedded-browser"
              >
                <Globe size={15} strokeWidth={1.8} />
                <span>内置浏览</span>
              </button>
            )}
          </nav>
        </div>

        <div className="topbar-right">
          <span className="topbar-date tabular">{today}</span>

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
              onClick={onCancelRun}
              data-testid="btn-cancel-run"
            >
              <Square size={14} strokeWidth={2} />
              <span>停止任务</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={!hasEnabledAutoSites}
              onClick={onRunAll}
              data-testid="btn-run-all"
            >
              <Play size={14} strokeWidth={2.2} />
              <span>一键签到</span>
            </button>
          )}
        </div>
      </div>
    </header>
  )
})
