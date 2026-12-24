import type { AppSettings } from '../../../shared/types'
import { SettingsSectionCard, SettingToggleRow } from './SettingRow'
import { matchesSettingsQuery } from './settings-search'

interface TrayNotificationSectionProps {
  settings: AppSettings
  searchQuery?: string
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
}

export function TrayNotificationSection({
  settings,
  searchQuery = '',
  onUpdateSettings
}: TrayNotificationSectionProps) {
  const showMinimize = matchesSettingsQuery(
    searchQuery,
    '关闭主窗口时最小化到托盘 后台 常驻 托盘 tray'
  )
  const showOpenAtLogin = matchesSettingsQuery(
    searchQuery,
    '开机静默自启动 开机 自启 启动 startup login'
  )
  const showAttention = matchesSettingsQuery(
    searchQuery,
    '掉登与 cloudflare 人工确认提醒 系统通知 通知 提醒'
  )
  const showComplete = matchesSettingsQuery(searchQuery, '批次完成汇总通知 汇总 通知 notification')

  const showTrayCard = showMinimize || showOpenAtLogin
  const showResume = matchesSettingsQuery(searchQuery, '身份恢复后自动补跑 掉登 OAuth 登录恢复')
  const showExceptions = matchesSettingsQuery(searchQuery, '仅异常时通知 静默 异常汇总')
  const showNotifyCard = showAttention || showComplete || showResume || showExceptions

  return (
    <div className="settings-pane-stack">
      {showTrayCard && (
        <SettingsSectionCard title="后台常驻">
          {showMinimize && (
            <SettingToggleRow
              title="关闭主窗口时最小化到托盘"
              description="保持后台运行以准时触发每日定时任务，可随时从托盘菜单退出。"
              checked={settings.minimizeToTrayOnClose}
              ariaLabel="关闭最小化到托盘"
              onToggle={(v) => void onUpdateSettings({ minimizeToTrayOnClose: v })}
            />
          )}

          {showOpenAtLogin && (
            <SettingToggleRow
              title="开机静默自启动（打包版生效）"
              description="登录系统后自动启动并隐藏至系统托盘。"
              checked={settings.openAtLogin}
              ariaLabel="开机自启"
              onToggle={(v) => void onUpdateSettings({ openAtLogin: v })}
            />
          )}
        </SettingsSectionCard>
      )}

      {showNotifyCard && (
        <SettingsSectionCard title="桌面提醒">
          {showAttention && (
            <SettingToggleRow
              title="掉登与 Cloudflare 人工确认提醒"
              description="当 Linux.do / GitHub 掉登或需要人工点盾时发送系统通知。"
              checked={settings.notifyOnAttention}
              ariaLabel="关键事件通知"
              onToggle={(v) => void onUpdateSettings({ notifyOnAttention: v })}
            />
          )}

          {showResume && (
            <SettingToggleRow
              title="身份恢复后自动补跑"
              description="仅补跑当天因基础身份掉登跳过的账号，每个账号最多一次。"
              checked={!!settings.autoResumeIdentity}
              ariaLabel="身份恢复后自动补跑"
              onToggle={(v) => void onUpdateSettings({ autoResumeIdentity: v })}
            />
          )}
          {showExceptions && (
            <SettingToggleRow
              title="仅异常时通知"
              description="全部完成时静默，异常按批次合并。需要现场验证时仍按上方设置提醒。"
              checked={!!settings.notifyExceptionsOnly}
              ariaLabel="仅异常时通知"
              onToggle={(v) => void onUpdateSettings({ notifyExceptionsOnly: v })}
            />
          )}
          {showComplete && (
            <SettingToggleRow
              title="签到批次完成汇总通知"
              description="每轮批量签到结束后推送成功与失败统计概览。"
              checked={settings.notifyOnComplete}
              ariaLabel="完成汇总通知"
              onToggle={(v) => void onUpdateSettings({ notifyOnComplete: v })}
            />
          )}
        </SettingsSectionCard>
      )}
    </div>
  )
}
