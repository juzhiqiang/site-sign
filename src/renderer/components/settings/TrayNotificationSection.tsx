import type { AppSettings } from '../../../shared/types'
import { SettingNumberRow, SettingsSectionCard, SettingToggleRow } from './SettingRow'

interface TrayNotificationSectionProps {
  settings: AppSettings
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
}

export function TrayNotificationSection({
  settings,
  onUpdateSettings
}: TrayNotificationSectionProps) {
  return (
    <SettingsSectionCard title="系统托盘与桌面通知">
      <SettingToggleRow
        title="关闭主窗口时最小化到系统托盘"
        description="保持后台常驻以准时触发每日自动签到，可随时从托盘菜单退出。"
        checked={settings.minimizeToTrayOnClose}
        ariaLabel="关闭最小化到托盘"
        onToggle={(v) => void onUpdateSettings({ minimizeToTrayOnClose: v })}
      />

      <SettingToggleRow
        title="开机静默自启动（打包版生效）"
        description="登录 Windows 后自动启动至系统托盘。"
        checked={settings.openAtLogin}
        ariaLabel="开机自启"
        onToggle={(v) => void onUpdateSettings({ openAtLogin: v })}
      />

      <SettingToggleRow
        title="掉登与 Cloudflare 人工确认提醒"
        description="当 Linux.do / GitHub 掉登或需要人工确认时发送系统通知。"
        checked={settings.notifyOnAttention}
        ariaLabel="关键事件通知"
        onToggle={(v) => void onUpdateSettings({ notifyOnAttention: v })}
      />

      <SettingToggleRow
        title="签到批次完成汇总通知"
        description="每轮批量签到结束后推送结果概览。"
        checked={settings.notifyOnComplete}
        ariaLabel="完成汇总通知"
        onToggle={(v) => void onUpdateSettings({ notifyOnComplete: v })}
      />

      <SettingNumberRow
        title="日志与每日状态保留天数"
        description="超过该天数的历史执行记录和每日状态账本将自动清理（1 到 365 天）。"
        value={settings.logRetentionDays}
        min={1}
        max={365}
        testId="input-log-retention-days"
        onChange={(v) => void onUpdateSettings({ logRetentionDays: v })}
      />
    </SettingsSectionCard>
  )
}
