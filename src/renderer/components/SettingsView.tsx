import { useState, type ChangeEvent } from 'react'
import { Download, Plus, Trash2, Upload } from 'lucide-react'
import { isValidScheduleTime } from '../../shared/date'
import type { AppSettings } from '../../shared/types'

interface SettingsViewProps {
  settings: AppSettings
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onClearBrowserCache: (scope: 'all' | 'cookies') => Promise<void>
  onRefreshSnapshot: () => Promise<void>
}

export function SettingsView({
  settings,
  onUpdateSettings,
  onClearBrowserCache,
  onRefreshSnapshot
}: SettingsViewProps) {
  const [newTime, setNewTime] = useState('09:30')
  const [feedback, setFeedback] = useState<string | null>(null)

  const flash = (msg: string): void => {
    setFeedback(msg)
    setTimeout(() => setFeedback(null), 3500)
  }

  const handleAddTime = async (): Promise<void> => {
    const trimmed = newTime.trim()
    if (!isValidScheduleTime(trimmed)) {
      flash('请输入有效时间格式，例如 09:00')
      return
    }
    const next = [...new Set([...settings.scheduleTimes, trimmed])].sort()
    await onUpdateSettings({ scheduleTimes: next })
    flash(`已添加定时时间 ${trimmed}`)
  }

  const handleRemoveTime = async (target: string): Promise<void> => {
    const next = settings.scheduleTimes.filter((t) => t !== target)
    await onUpdateSettings({ scheduleTimes: next })
  }

  const handleExport = async (): Promise<void> => {
    const json = await window.siteSignApi.exportSites()
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `sitesign-sites-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    flash('已导出站点配置 JSON（不含已加密密码）')
  }

  const handleImport = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const { imported, updated } = await window.siteSignApi.importSites(text)
      await onRefreshSnapshot()
      if (updated && updated > 0) {
        flash(`导入完成：新增 ${imported} 个站点，更新 ${updated} 个已有站点`)
      } else {
        flash(`已成功导入 ${imported} 个站点`)
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : '导入失败，请检查文件格式')
    } finally {
      e.target.value = ''
    }
  }

  return (
    <main className="workspace workspace-settings">
      <div className="workspace-header">
        <h1 className="page-title">定时与系统设置</h1>
        {feedback && <span className="inline-feedback">{feedback}</span>}
      </div>

      <div className="settings-stack">
        <section className="settings-section">
          <h2 className="settings-section-title">每日定时自动签到</h2>
          <div className="settings-card">

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">开启每日定时任务</span>
              <span className="setting-desc">
                到达指定本地时间后自动执行全部已启用的自动签到站点（含 Linux.do 与 GitHub 预检门禁）。
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.scheduleEnabled}
              aria-label="开启每日定时任务"
              className="switch"
              onClick={() => void onUpdateSettings({ scheduleEnabled: !settings.scheduleEnabled })}
            >
              <span className="switch-thumb" />
            </button>
          </div>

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

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">启动或休眠唤醒后漏签补跑</span>
              <span className="setting-desc">
                如果电脑错过当日设定时间，在应用启动或系统唤醒后自动为尚未签到的站点补跑一轮。
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.catchUpMissedSchedule}
              aria-label="漏签补跑"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ catchUpMissedSchedule: !settings.catchUpMissedSchedule })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">今日已签幂等自动跳过</span>
              <span className="setting-desc">
                批量一键签到或定时触发时，自动跳过当日账本中已成功的站点与账号（单行手动点击签到仍会重跑）。
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.idempotentSkipDoneToday}
              aria-label="今日已签幂等跳过"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ idempotentSkipDoneToday: !settings.idempotentSkipDoneToday })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">阶段 0 身份后台保活间隔（分钟）</span>
              <span className="setting-desc">
                定时静默探测已登录的 Linux.do / GitHub 会话是否有效（0 为关闭，不弹出任何窗口）。
              </span>
            </div>
            <input
              type="number"
              min={0}
              max={720}
              className="number-input tabular"
              value={settings.identityKeepAliveMinutes}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (v >= 0 && v <= 720) void onUpdateSettings({ identityKeepAliveMinutes: v })
              }}
            />
          </div>
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">Cloudflare 验证与执行窗口</h2>
          <div className="settings-card">

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">Cloudflare 静默等待上限（秒）</span>
              <span className="setting-desc">
                遇到慢速 JS 检查时先在后台静默等待，超过该时间或检测到人机勾选框时自动弹出窗口。
              </span>
            </div>
            <input
              type="number"
              min={3}
              max={60}
              className="number-input tabular"
              value={settings.cfAutoWaitSeconds}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (v >= 3 && v <= 60) void onUpdateSettings({ cfAutoWaitSeconds: v })
              }}
            />
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">人工确认最长等待时间 / Hard 超时（秒）</span>
              <span className="setting-desc">弹出 Cloudflare 验证窗口后等待人工点击确认的硬超时上限。</span>
            </div>
            <input
              type="number"
              min={30}
              max={600}
              className="number-input tabular"
              value={settings.cfManualTimeoutSeconds}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (v >= 30 && v <= 600) void onUpdateSettings({ cfManualTimeoutSeconds: v })
              }}
            />
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">挑战页无变化空闲升级阈值 / Idle（秒）</span>
              <span className="setting-desc">
                当 Cloudflare 挑战页 URL 与标题持续无变化达到该时长时，提前升级为人工接力。
              </span>
            </div>
            <input
              type="number"
              min={5}
              max={120}
              className="number-input tabular"
              value={settings.cfIdleTimeoutSeconds}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (v >= 5 && v <= 120) void onUpdateSettings({ cfIdleTimeoutSeconds: v })
              }}
            />
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">批量遇 CF 人工确认先入手动队列</span>
              <span className="setting-desc">
                开启后，批量签到遇到需人工确认的站点时不阻塞队列，先跑完其余自动站再汇总一次统一处理。
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.deferCfToManualQueue}
              aria-label="批量遇 CF 先入手动队列"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ deferCfToManualQueue: !settings.deferCfToManualQueue })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">验证通过后自动隐藏执行窗口</span>
              <span className="setting-desc">完成人工点击确认并过盾后自动退回后台继续完成签到。</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoHideAfterCf}
              aria-label="过盾后自动隐藏窗口"
              className="switch"
              onClick={() => void onUpdateSettings({ autoHideAfterCf: !settings.autoHideAfterCf })}
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">调试模式: 始终显示执行浏览器窗口</span>
              <span className="setting-desc">开启后每次执行自动签到都将浏览器窗口显示在前台，便于排查选择器配置。</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showRunnerWindowAlways}
              aria-label="始终显示执行窗口"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ showRunnerWindowAlways: !settings.showRunnerWindowAlways })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">系统托盘与桌面通知</h2>
          <div className="settings-card">

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">关闭主窗口时最小化到系统托盘</span>
              <span className="setting-desc">保持后台常驻以准时触发每日自动签到，可随时从托盘菜单退出。</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.minimizeToTrayOnClose}
              aria-label="关闭最小化到托盘"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ minimizeToTrayOnClose: !settings.minimizeToTrayOnClose })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">开机静默自启动（打包版生效）</span>
              <span className="setting-desc">登录 Windows 后自动启动至系统托盘。</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.openAtLogin}
              aria-label="开机自启"
              className="switch"
              onClick={() => void onUpdateSettings({ openAtLogin: !settings.openAtLogin })}
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">掉登与 Cloudflare 人工确认提醒</span>
              <span className="setting-desc">当 Linux.do / GitHub 掉登或需要人工确认时发送系统通知。</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.notifyOnAttention}
              aria-label="关键事件通知"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ notifyOnAttention: !settings.notifyOnAttention })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">签到批次完成汇总通知</span>
              <span className="setting-desc">每轮批量签到结束后推送结果概览。</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.notifyOnComplete}
              aria-label="完成汇总通知"
              className="switch"
              onClick={() =>
                void onUpdateSettings({ notifyOnComplete: !settings.notifyOnComplete })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-title">日志与每日状态保留天数</span>
              <span className="setting-desc">超过该天数的历史执行记录和每日状态账本将自动清理（1 到 365 天）。</span>
            </div>
            <input
              type="number"
              min={1}
              max={365}
              className="number-input tabular"
              value={settings.logRetentionDays}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (v >= 1 && v <= 365) void onUpdateSettings({ logRetentionDays: v })
              }}
              data-testid="input-log-retention-days"
            />
          </div>
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">会话维护与配置导入导出</h2>
          <div className="settings-card settings-card-actions">

          <div className="settings-actions-row">
            <button type="button" className="btn-secondary" onClick={() => void handleExport()}>
              <Download size={14} strokeWidth={1.8} />
              <span>导出站点配置</span>
            </button>

            <label className="btn-secondary" style={{ cursor: 'pointer' }}>
              <Upload size={14} strokeWidth={1.8} />
              <span>导入站点配置</span>
              <input
                type="file"
                accept="application/json,.json"
                onChange={(e) => void handleImport(e)}
                style={{ display: 'none' }}
              />
            </label>

            <button
              type="button"
              className="btn-danger-outline"
              onClick={async () => {
                await onClearBrowserCache('cookies')
                flash('已清除内置浏览器 Cookies（需重新登录 Linux.do / GitHub）')
              }}
            >
              <Trash2 size={14} strokeWidth={1.8} />
              <span>清除登录态 Cookies</span>
            </button>
          </div>
          </div>
        </section>
      </div>
    </main>
  )
}
