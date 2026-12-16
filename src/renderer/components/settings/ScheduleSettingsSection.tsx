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
import { SettingNumberRow, SettingsSectionCard, SettingToggleRow } from './SettingRow'

interface ScheduleSettingsSectionProps {
  settings: AppSettings
  sites: SiteConfig[]
  running: boolean
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onToggleSiteAutoCheckin: (siteId: string, autoCheckin: boolean) => Promise<void>
  onToggleSitesAutoCheckin: (siteIds: string[], autoCheckin: boolean) => Promise<void>
  onFlash: (msg: string) => void
}

export function ScheduleSettingsSection({
  settings,
  sites,
  running,
  onUpdateSettings,
  onToggleSiteAutoCheckin,
  onToggleSitesAutoCheckin,
  onFlash
}: ScheduleSettingsSectionProps) {
  const [newTime, setNewTime] = useState('09:30')
  const [siteFilter, setSiteFilter] = useState('')

  const autoCapableSites = useMemo(() => sites.filter((s) => hasAutoCapableAccount(s)), [sites])
  const visibleSites = useMemo(
    () =>
      siteFilter.trim()
        ? autoCapableSites.filter((s) => matchesSiteSearch(s, siteFilter))
        : autoCapableSites,
    [autoCapableSites, siteFilter]
  )
  const participatingCount = useMemo(
    () => autoCapableSites.filter((s) => isSiteAutoCheckinEnabled(s)).length,
    [autoCapableSites]
  )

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

  return (
    <SettingsSectionCard title="每日定时自动签到">
      <SettingToggleRow
        title="开启每日定时任务"
        description="到达指定本地时间后自动执行已参与自动签到的启用站点（含 Linux.do 与 GitHub 预检门禁）。"
        checked={settings.scheduleEnabled}
        ariaLabel="开启每日定时任务"
        onToggle={(v) => void onUpdateSettings({ scheduleEnabled: v })}
      />

      <div className="setting-row">
        <div className="setting-copy">
          <span className="setting-title">每日触发时间点</span>
          <span className="setting-desc">可设置多个每日定时点，按本地系统时钟触发。</span>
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
            onChange={(e) => setNewTime(e.target.value)}
            className="text-input tabular"
            style={{ width: '116px', padding: '5px 8px' }}
          />
          <button type="button" className="btn-secondary" onClick={() => void handleAddTime()}>
            <Plus size={14} strokeWidth={1.8} />
            <span>添加</span>
          </button>
        </div>
      </div>

      <SettingToggleRow
        title="启动或休眠唤醒后漏签补跑"
        description="如果电脑错过当日设定时间，在应用启动或系统唤醒后自动为尚未签到的站点补跑一轮。"
        checked={settings.catchUpMissedSchedule}
        ariaLabel="漏签补跑"
        onToggle={(v) => void onUpdateSettings({ catchUpMissedSchedule: v })}
      />

      <SettingToggleRow
        title="今日已签幂等自动跳过"
        description="批量一键签到或定时触发时，自动跳过当日账本中已成功的站点与账号（单行手动点击签到仍会重跑）。"
        checked={settings.idempotentSkipDoneToday}
        ariaLabel="今日已签幂等跳过"
        onToggle={(v) => void onUpdateSettings({ idempotentSkipDoneToday: v })}
      />

      <SettingNumberRow
        title="阶段 0 身份后台保活间隔（分钟）"
        description="定时静默探测已登录的 Linux.do / GitHub 会话是否有效（0 为关闭，不弹出任何窗口）。"
        value={settings.identityKeepAliveMinutes}
        min={0}
        max={720}
        onChange={(v) => void onUpdateSettings({ identityKeepAliveMinutes: v })}
      />

      <div className="setting-row-block" data-testid="auto-checkin-scope-section">
        <div className="auto-checkin-scope-head">
          <div className="setting-copy">
            <span className="setting-title">
              参与自动签到的站点
              <span className="auto-checkin-count tabular" data-testid="auto-checkin-scope-count">
                {participatingCount} / {autoCapableSites.length}
              </span>
            </span>
            <span className="setting-desc">
              关闭开关后该站点将不参与每日定时、漏签补跑与一键全部签到，但仍保持启用，可随时在工作台单行点击签到或勾选运行。
            </span>
          </div>

          {autoCapableSites.length > 0 && (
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
          )}
        </div>

        {autoCapableSites.length === 0 ? (
          <p className="auto-checkin-empty">暂无支持自动签到的站点。</p>
        ) : visibleSites.length === 0 ? (
          <p className="auto-checkin-empty">未匹配到符合条件的站点。</p>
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
                    <span className="auto-checkin-site-meta" title={site.checkinUrl || site.siteUrl}>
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
  )
}
