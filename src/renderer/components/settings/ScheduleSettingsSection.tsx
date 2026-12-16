import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { isValidScheduleTime } from '../../../shared/date'
import {
  hasAutoCapableAccount,
  isSiteAutoCheckinEnabled,
  matchesSiteSearch
} from '../../../shared/site-utils'
import type { AppSettings, SiteConfig } from '../../../shared/types'
import { getAuthTypeLabel } from '../status-meta'
import { SettingsSectionCard, SettingToggleRow } from './SettingRow'
import { matchesSettingsQuery } from './settings-search'

interface ScheduleSettingsSectionProps {
  settings: AppSettings
  sites: SiteConfig[]
  running: boolean
  searchQuery?: string
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onToggleSiteAutoCheckin: (siteId: string, autoCheckin: boolean) => Promise<void>
  onToggleSitesAutoCheckin: (siteIds: string[], autoCheckin: boolean) => Promise<void>
  onFlash: (msg: string) => void
}

export function ScheduleSettingsSection({
  settings,
  sites,
  running,
  searchQuery = '',
  onUpdateSettings,
  onToggleSiteAutoCheckin,
  onToggleSitesAutoCheckin,
  onFlash
}: ScheduleSettingsSectionProps) {
  const [newTime, setNewTime] = useState('09:30')
  const [siteFilter, setSiteFilter] = useState('')
  const [scopeTab, setScopeTab] = useState<'all' | 'excluded'>('all')

  const autoCapableSites = useMemo(() => sites.filter((s) => hasAutoCapableAccount(s)), [sites])
  const participatingCount = useMemo(
    () => autoCapableSites.filter((s) => isSiteAutoCheckinEnabled(s)).length,
    [autoCapableSites]
  )
  const excludedCount = autoCapableSites.length - participatingCount

  const visibleSites = useMemo(() => {
    const byTab =
      scopeTab === 'excluded'
        ? autoCapableSites.filter((s) => !isSiteAutoCheckinEnabled(s))
        : autoCapableSites
    return siteFilter.trim() ? byTab.filter((s) => matchesSiteSearch(s, siteFilter)) : byTab
  }, [autoCapableSites, scopeTab, siteFilter])

  const handleAddTime = async (): Promise<void> => {
    const trimmed = newTime.trim()
    if (!isValidScheduleTime(trimmed)) {
      onFlash('请输入有效时间格式，例如 09:00')
      return
    }
    const next = [...new Set([...settings.scheduleTimes, trimmed])].sort()
    await onUpdateSettings({ scheduleTimes: next })
    onFlash(`已添加定时时间 ${trimmed}`)
  }

  const handleRemoveTime = async (target: string): Promise<void> => {
    const next = settings.scheduleTimes.filter((t) => t !== target)
    await onUpdateSettings({ scheduleTimes: next })
  }

  const handleBatchAutoCheckin = async (enabled: boolean): Promise<void> => {
    const targetIds = visibleSites.map((s) => s.id)
    if (targetIds.length === 0) return
    await onToggleSitesAutoCheckin(targetIds, enabled)
    onFlash(
      enabled
        ? `已开启 ${targetIds.length} 个站点的自动签到`
        : `已关闭 ${targetIds.length} 个站点的自动签到`
    )
  }

  const showEnabled = matchesSettingsQuery(
    searchQuery,
    '开启每日定时任务 定时 自动签到 计划 schedule'
  )
  const showTimes = matchesSettingsQuery(searchQuery, '每日触发时间点 时间 时钟 定时点 time')
  const showCatchUp = matchesSettingsQuery(
    searchQuery,
    '启动或唤醒后漏签补跑 漏签 补跑 休眠 catchup'
  )
  const showIdempotent = matchesSettingsQuery(
    searchQuery,
    '今日已签自动跳过 幂等 跳过 重复 idempotent'
  )
  const showScope = matchesSettingsQuery(
    searchQuery,
    '参与自动签到的站点 排除 自动开关 站点范围 auto'
  )

  const showTriggerCard = showEnabled || showTimes || showCatchUp || showIdempotent

  return (
    <div className="settings-pane-stack">
      {showTriggerCard && (
        <SettingsSectionCard title="定时触发与策略">
          {showEnabled && (
            <SettingToggleRow
              title="开启每日定时任务"
              description="到点后自动运行已参与自动签到的启用站点（含 OAuth 登录态预检）。"
              checked={settings.scheduleEnabled}
              ariaLabel="开启每日定时任务"
              onToggle={(v) => void onUpdateSettings({ scheduleEnabled: v })}
            />
          )}

          {showTimes && (
            <div className="setting-row">
              <div className="setting-copy">
                <span className="setting-title">每日触发时间点</span>
                <span className="setting-desc">支持多个本地时间点，按系统时钟准时触发。</span>
              </div>
              <div className="schedule-times-wrap">
                {settings.scheduleTimes.map((t) => (
                  <span key={t} className="schedule-time-item tabular">
                    <span>{t}</span>
                    <button
                      type="button"
                      className="schedule-time-remove"
                      aria-label={`移除 ${t}`}
                      onClick={() => void handleRemoveTime(t)}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  type="time"
                  value={newTime}
                  aria-label="新增每日触发时间"
                  onChange={(e) => setNewTime(e.target.value)}
                  className="text-input tabular schedule-time-input"
                />
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleAddTime()}
                >
                  <Plus size={14} strokeWidth={1.8} />
                  <span>添加</span>
                </button>
              </div>
            </div>
          )}

          {showCatchUp && (
            <SettingToggleRow
              title="启动或唤醒后漏签补跑"
              description="错过当日定时点时，开机或系统唤醒后自动为未签站点补跑一轮。"
              checked={settings.catchUpMissedSchedule}
              ariaLabel="漏签补跑"
              onToggle={(v) => void onUpdateSettings({ catchUpMissedSchedule: v })}
            />
          )}

          {showIdempotent && (
            <SettingToggleRow
              title="今日已签自动跳过"
              description="批量一键或定时触发时跳过今日已成功项，单行手动签到仍可重跑。"
              checked={settings.idempotentSkipDoneToday}
              ariaLabel="今日已签幂等跳过"
              onToggle={(v) => void onUpdateSettings({ idempotentSkipDoneToday: v })}
            />
          )}
        </SettingsSectionCard>
      )}

      {showScope && (
        <SettingsSectionCard
          title="参与自动签到的站点"
          subtitle="关闭后仅排除每日定时、漏签补跑与一键全部签到，仍可在工作台单行运行。"
          headerRight={
            <span className="status-cell neutral tabular" data-testid="auto-checkin-scope-count">
              {participatingCount} / {autoCapableSites.length}
            </span>
          }
        >
          <div className="setting-row-block" data-testid="auto-checkin-scope-section">
            {autoCapableSites.length > 0 && (
              <div className="auto-checkin-scope-toolbar">
                <div className="segmented" role="tablist" aria-label="站点范围筛选">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scopeTab === 'all'}
                    className="segmented-item"
                    onClick={() => setScopeTab('all')}
                  >
                    全部 ({autoCapableSites.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scopeTab === 'excluded'}
                    className="segmented-item"
                    onClick={() => setScopeTab('excluded')}
                  >
                    已排除 ({excludedCount})
                  </button>
                </div>

                <div className="auto-checkin-scope-actions">
                  {autoCapableSites.length > 6 && (
                    <input
                      type="text"
                      className="text-input auto-checkin-scope-search"
                      value={siteFilter}
                      onChange={(e) => setSiteFilter(e.target.value)}
                      placeholder="筛选站点..."
                      aria-label="筛选参与自动签到的站点"
                      data-testid="input-auto-checkin-filter"
                    />
                  )}
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={running || visibleSites.length === 0}
                    onClick={() => void handleBatchAutoCheckin(true)}
                    data-testid="btn-auto-checkin-all-on"
                  >
                    全部开启
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={running || visibleSites.length === 0}
                    onClick={() => void handleBatchAutoCheckin(false)}
                    data-testid="btn-auto-checkin-all-off"
                  >
                    全部关闭
                  </button>
                </div>
              </div>
            )}

            {autoCapableSites.length === 0 ? (
              <p className="auto-checkin-empty">暂无支持自动签到的站点。</p>
            ) : visibleSites.length === 0 ? (
              <p className="auto-checkin-empty">
                {scopeTab === 'excluded' && !siteFilter.trim()
                  ? '所有自动站点均已开启自动签到。'
                  : '未匹配到符合条件的站点。'}
              </p>
            ) : (
              <div className="auto-checkin-site-list" role="list">
                {visibleSites.map((site) => {
                  const autoEnabled = isSiteAutoCheckinEnabled(site)
                  return (
                    <div
                      key={site.id}
                      className={`auto-checkin-site-item${!autoEnabled ? ' is-excluded' : ''}`}
                      role="listitem"
                      data-testid={`auto-checkin-item-${site.id}`}
                    >
                      <div className="auto-checkin-site-info">
                        <span className="auto-checkin-site-name" title={site.name}>
                          {site.name}
                        </span>
                        <span
                          className="auto-checkin-site-meta"
                          title={site.checkinUrl || site.siteUrl}
                        >
                          {getAuthTypeLabel(site.authType)}
                          {!site.enabled ? ' · 已停用' : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoEnabled}
                        aria-label={`${site.name} 是否参与自动签到`}
                        className="switch"
                        disabled={running}
                        data-testid={`toggle-auto-checkin-${site.id}`}
                        onClick={() => void onToggleSiteAutoCheckin(site.id, !autoEnabled)}
                      >
                        <span className="switch-thumb" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </SettingsSectionCard>
      )}
    </div>
  )
}
