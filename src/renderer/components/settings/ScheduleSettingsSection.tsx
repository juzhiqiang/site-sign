import { useState } from 'react'
import { Plus } from 'lucide-react'
import { isValidScheduleTime } from '../../../shared/date'
import type { AppSettings } from '../../../shared/types'
import { SettingNumberRow, SettingsSectionCard, SettingToggleRow } from './SettingRow'

interface ScheduleSettingsSectionProps {
  settings: AppSettings
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onFlash: (msg: string) => void
}

export function ScheduleSettingsSection({
  settings,
  onUpdateSettings,
  onFlash
}: ScheduleSettingsSectionProps) {
  const [newTime, setNewTime] = useState('09:30')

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

  return (
    <SettingsSectionCard title="每日定时自动签到">
      <SettingToggleRow
        title="开启每日定时任务"
        description="到达指定本地时间后自动执行全部已启用的自动签到站点（含 Linux.do 与 GitHub 预检门禁）。"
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
    </SettingsSectionCard>
  )
}
