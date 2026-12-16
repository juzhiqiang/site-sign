import type { AppSettings } from '../../../shared/types'
import {
  SettingNumberRow,
  SettingSegmentedRow,
  SettingsSectionCard,
  SettingToggleRow,
  type SegmentedOption
} from './SettingRow'
import { matchesSettingsQuery } from './settings-search'

interface CloudflareSettingsSectionProps {
  settings: AppSettings
  searchQuery?: string
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
}

const CONCURRENCY_OPTIONS: readonly SegmentedOption<number>[] = [
  { value: 1, label: '1 串行' },
  { value: 2, label: '2 推荐' },
  { value: 3, label: '3 极速' }
]

export function CloudflareSettingsSection({
  settings,
  searchQuery = '',
  onUpdateSettings
}: CloudflareSettingsSectionProps) {
  const showConcurrency = matchesSettingsQuery(
    searchQuery,
    '批量执行并发路数 并发 串行 并行 极速 concurrency'
  )
  const showDeferCf = matchesSettingsQuery(
    searchQuery,
    '遇 cf 人工确认先入手动队列 cloudflare 手动队列 延后'
  )
  const showAutoHide = matchesSettingsQuery(
    searchQuery,
    '过盾后自动隐藏执行窗口 自动隐藏 窗口 cloudflare cf'
  )
  const showKeepAlive = matchesSettingsQuery(
    searchQuery,
    '身份后台保活间隔 保活 测活 linux.do github keepalive'
  )

  const showSoftWait = matchesSettingsQuery(
    searchQuery,
    '高级超时与调试 cloudflare 静默等待上限 soft 超时 秒'
  )
  const showHardTimeout = matchesSettingsQuery(
    searchQuery,
    '人工确认硬超时 hard 超时 秒 cloudflare'
  )
  const showIdleTimeout = matchesSettingsQuery(
    searchQuery,
    '页面无变化空闲升级 idle 超时 秒 cloudflare'
  )
  const showDebugWindow = matchesSettingsQuery(
    searchQuery,
    '调试模式 始终显示执行窗口 前台 排查 debug'
  )

  const showPrimaryCard = showConcurrency || showDeferCf || showAutoHide || showKeepAlive
  const showAdvancedCard = showSoftWait || showHardTimeout || showIdleTimeout || showDebugWindow
  const hasQuery = searchQuery.trim().length > 0

  const advancedSummaryMeta = `静默 ${settings.cfAutoWaitSeconds}s · 硬超时 ${settings.cfManualTimeoutSeconds}s · 空闲 ${settings.cfIdleTimeoutSeconds}s${settings.showRunnerWindowAlways ? ' · 调试常显已开' : ''}`

  return (
    <div className="settings-pane-stack">
      {showPrimaryCard && (
        <SettingsSectionCard title="常规执行策略">
          {showConcurrency && (
            <SettingSegmentedRow
              title="批量执行并发路数"
              description="跨域名站点可同时运行；同域名与同站多账号始终严格串行。"
              value={settings.batchConcurrency ?? 2}
              options={CONCURRENCY_OPTIONS}
              ariaLabel="批量执行并发路数"
              testIdPrefix="btn-batch-concurrency"
              onChange={(v) => void onUpdateSettings({ batchConcurrency: v })}
            />
          )}

          {showDeferCf && (
            <SettingToggleRow
              title="遇 CF 人工确认先入手动队列"
              description="批量执行时不阻塞其余站点，全部跑完后再汇总统一处理。"
              checked={settings.deferCfToManualQueue}
              ariaLabel="批量遇 CF 先入手动队列"
              onToggle={(v) => void onUpdateSettings({ deferCfToManualQueue: v })}
            />
          )}

          {showAutoHide && (
            <SettingToggleRow
              title="过盾后自动隐藏执行窗口"
              description="人工点击通过 Cloudflare 验证后，窗口自动退回后台继续签到。"
              checked={settings.autoHideAfterCf}
              ariaLabel="过盾后自动隐藏窗口"
              onToggle={(v) => void onUpdateSettings({ autoHideAfterCf: v })}
            />
          )}

          {showKeepAlive && (
            <SettingNumberRow
              title="身份后台保活间隔"
              description="定时静默探测已登录的 Linux.do / GitHub 会话有效性，0 为关闭。"
              value={settings.identityKeepAliveMinutes}
              min={0}
              max={720}
              unit="分钟"
              onChange={(v) => void onUpdateSettings({ identityKeepAliveMinutes: v })}
            />
          )}
        </SettingsSectionCard>
      )}

      {showAdvancedCard && (
        <section className="settings-section">
          <div className="settings-card settings-card-disclosure">
            <details
              className="settings-disclosure"
              open={hasQuery ? true : undefined}
              data-testid="settings-advanced-cf-disclosure"
            >
              <summary className="settings-disclosure-summary">
                <span className="settings-disclosure-label">高级超时与调试参数</span>
                <span className="settings-disclosure-meta tabular">{advancedSummaryMeta}</span>
              </summary>

              <div className="settings-disclosure-body">
                {showSoftWait && (
                  <SettingNumberRow
                    title="Cloudflare 静默等待上限"
                    description="慢速 JS 检查先在后台等待的最长时间，超时自动弹窗接力。"
                    value={settings.cfAutoWaitSeconds}
                    min={3}
                    max={60}
                    unit="秒"
                    onChange={(v) => void onUpdateSettings({ cfAutoWaitSeconds: v })}
                  />
                )}

                {showHardTimeout && (
                  <SettingNumberRow
                    title="人工确认硬超时（Hard）"
                    description="弹出 Cloudflare 验证窗口后等待人工点击确认的最长时长。"
                    value={settings.cfManualTimeoutSeconds}
                    min={30}
                    max={600}
                    unit="秒"
                    onChange={(v) => void onUpdateSettings({ cfManualTimeoutSeconds: v })}
                  />
                )}

                {showIdleTimeout && (
                  <SettingNumberRow
                    title="挑战页无变化空闲升级（Idle）"
                    description="挑战页 URL 与标题持续无变化达到该时长后，提前切换人工接力。"
                    value={settings.cfIdleTimeoutSeconds}
                    min={5}
                    max={120}
                    unit="秒"
                    onChange={(v) => void onUpdateSettings({ cfIdleTimeoutSeconds: v })}
                  />
                )}

                {showDebugWindow && (
                  <SettingToggleRow
                    title="调试模式：始终显示执行窗口"
                    description="每次自动签到均将浏览器窗口置于前台，便于排查选择器与页面流程。"
                    checked={settings.showRunnerWindowAlways}
                    ariaLabel="始终显示执行窗口"
                    onToggle={(v) => void onUpdateSettings({ showRunnerWindowAlways: v })}
                  />
                )}
              </div>
            </details>
          </div>
        </section>
      )}
    </div>
  )
}
