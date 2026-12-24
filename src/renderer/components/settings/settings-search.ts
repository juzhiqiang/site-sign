export type SettingsCategoryId = 'schedule' | 'engine' | 'tray' | 'data' | 'update'

export interface SettingsCategoryMeta {
  id: SettingsCategoryId
  label: string
  description: string
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryMeta[] = [
  {
    id: 'schedule',
    label: '定时与自动化',
    description: '配置每日定时执行时间、补跑策略与自动签到站点范围。'
  },
  {
    id: 'engine',
    label: '执行与过盾',
    description: '控制跨域名并发策略、Cloudflare 人机接力与会话保活频率。'
  },
  {
    id: 'tray',
    label: '托盘与通知',
    description: '配置后台常驻、开机启动以及桌面提醒范围。'
  },
  {
    id: 'data',
    label: '数据与维护',
    description: '管理配置备份迁移、日志保留周期与会话清理。'
  },
  {
    id: 'update',
    label: '软件更新',
    description: '检查 GitHub Releases 正式版本并在应用内下载升级。'
  }
] as const

export interface SettingsSearchItem {
  category: SettingsCategoryId
  keywords: string
}

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchItem[] = [
  // schedule
  { category: 'schedule', keywords: '开启每日定时任务 定时 自动签到 计划 schedule' },
  { category: 'schedule', keywords: '每日触发时间点 时间 时钟 定时点 time' },
  { category: 'schedule', keywords: '启动或唤醒后漏签补跑 漏签 补跑 休眠 catchup' },
  { category: 'schedule', keywords: '今日已签自动跳过 幂等 跳过 重复 idempotent' },
  { category: 'schedule', keywords: '参与自动签到的站点 排除 自动开关 站点范围 auto' },
  // engine
  { category: 'engine', keywords: '批量执行并发路数 并发 串行 并行 极速 concurrency' },
  { category: 'engine', keywords: '遇 cf 人工确认先入手动队列 cloudflare 手动队列 延后' },
  { category: 'engine', keywords: '过盾后自动隐藏执行窗口 自动隐藏 窗口 cloudflare cf' },
  { category: 'engine', keywords: '身份后台保活间隔 保活 测活 linux.do github keepalive' },
  { category: 'engine', keywords: '高级超时与调试 cloudflare 静默等待上限 soft 超时 秒' },
  { category: 'engine', keywords: '人工确认硬超时 hard 超时 秒 cloudflare' },
  { category: 'engine', keywords: '页面无变化空闲升级 idle 超时 秒 cloudflare' },
  { category: 'engine', keywords: '调试模式 始终显示执行窗口 前台 排查 debug' },
  // tray
  { category: 'tray', keywords: '身份恢复后自动补跑 掉登 OAuth 登录恢复' },
  { category: 'tray', keywords: '仅异常时通知 静默 异常汇总' },
  { category: 'tray', keywords: '关闭主窗口时最小化到托盘 后台 常驻 托盘 tray' },
  { category: 'tray', keywords: '开机静默自启动 开机 自启 启动 startup login' },
  { category: 'tray', keywords: '掉登与 cloudflare 人工确认提醒 系统通知 通知 提醒' },
  { category: 'tray', keywords: '批次完成汇总通知 汇总 通知 notification' },
  // data
  { category: 'data', keywords: '完整备份 站点与设置 备份 导出 backup export' },
  { category: 'data', keywords: '导入配置或备份 导入 迁移 json import' },
  { category: 'data', keywords: '仅导出站点配置 导出站点 清单 export' },
  { category: 'data', keywords: '恢复迁移前检查点 回滚 检查点 restore checkpoint' },
  { category: 'data', keywords: '日志与每日状态保留天数 日志 保留 天数 清理 retention' },
  { category: 'data', keywords: '清除登录态 cookies 缓存 退出 登录态 危险 clear' },
  // update
  {
    category: 'update',
    keywords: '当前版本 检查更新 软件更新 github releases 下载 安装 升级 update'
  },
  { category: 'update', keywords: '启动时自动检查 github 新版本 自动检查 更新' }
]

export function matchesSettingsQuery(query: string, keywords: string): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  const tokens = normalized.split(/\s+/).filter(Boolean)
  const hay = keywords.toLowerCase()
  return tokens.every((token) => hay.includes(token))
}

export function countCategoryMatches(query: string): Record<SettingsCategoryId, number> {
  const counts: Record<SettingsCategoryId, number> = {
    schedule: 0,
    engine: 0,
    tray: 0,
    data: 0,
    update: 0
  }
  const normalized = query.trim()
  if (!normalized) return counts
  for (const item of SETTINGS_SEARCH_INDEX) {
    if (matchesSettingsQuery(normalized, item.keywords)) {
      counts[item.category] += 1
    }
  }
  return counts
}
