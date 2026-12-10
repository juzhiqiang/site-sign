import type { AppSettings } from '../../../shared/types'
import { SettingNumberRow, SettingsSectionCard, SettingToggleRow } from './SettingRow'

interface CloudflareSettingsSectionProps {
  settings: AppSettings
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
}

export function CloudflareSettingsSection({
  settings,
  onUpdateSettings
}: CloudflareSettingsSectionProps) {
  return (
    <SettingsSectionCard title="Cloudflare 验证与执行窗口">
      <SettingNumberRow
        title="Cloudflare 静默等待上限（秒）"
        description="遇到慢速 JS 检查时先在后台静默等待，超过该时间或检测到人机勾选框时自动弹出窗口。"
        value={settings.cfAutoWaitSeconds}
        min={3}
        max={60}
        onChange={(v) => void onUpdateSettings({ cfAutoWaitSeconds: v })}
      />

      <SettingNumberRow
        title="人工确认最长等待时间 / Hard 超时（秒）"
        description="弹出 Cloudflare 验证窗口后等待人工点击确认的硬超时上限。"
        value={settings.cfManualTimeoutSeconds}
        min={30}
        max={600}
        onChange={(v) => void onUpdateSettings({ cfManualTimeoutSeconds: v })}
      />

      <SettingNumberRow
        title="挑战页无变化空闲升级阈值 / Idle（秒）"
        description="当 Cloudflare 挑战页 URL 与标题持续无变化达到该时长时，提前升级为人工接力。"
        value={settings.cfIdleTimeoutSeconds}
        min={5}
        max={120}
        onChange={(v) => void onUpdateSettings({ cfIdleTimeoutSeconds: v })}
      />

      <SettingNumberRow
        title="批量执行最大并发路数（跨域名并行）"
        description="不同域名站点可同时并行执行（支持多个 Linux.do / GitHub 站点各自独立窗口并行，推荐 2，范围 1 到 3）；同域名与同站多账号始终严格串行。"
        value={settings.batchConcurrency ?? 2}
        min={1}
        max={3}
        onChange={(v) => void onUpdateSettings({ batchConcurrency: v })}
      />

      <SettingToggleRow
        title="批量遇 CF 人工确认先入手动队列"
        description="开启后，批量签到遇到需人工确认的站点时不阻塞队列，先跑完其余自动站再汇总一次统一处理。"
        checked={settings.deferCfToManualQueue}
        ariaLabel="批量遇 CF 先入手动队列"
        onToggle={(v) => void onUpdateSettings({ deferCfToManualQueue: v })}
      />

      <SettingToggleRow
        title="验证通过后自动隐藏执行窗口"
        description="完成人工点击确认并过盾后自动退回后台继续完成签到。"
        checked={settings.autoHideAfterCf}
        ariaLabel="过盾后自动隐藏窗口"
        onToggle={(v) => void onUpdateSettings({ autoHideAfterCf: v })}
      />

      <SettingToggleRow
        title="调试模式: 始终显示执行浏览器窗口"
        description="开启后每次执行自动签到都将浏览器窗口显示在前台，便于排查选择器配置。"
        checked={settings.showRunnerWindowAlways}
        ariaLabel="始终显示执行窗口"
        onToggle={(v) => void onUpdateSettings({ showRunnerWindowAlways: v })}
      />
    </SettingsSectionCard>
  )
}
