import { Plus } from 'lucide-react'
import { SITE_PRESETS } from '../../../shared/presets'
import type { SitePreset } from '../../../shared/types'

interface SitesEmptyStateProps {
  hasAnySites: boolean
  onAddSite: (preset?: SitePreset) => void
}

export function SitesEmptyState({ hasAnySites, onAddSite }: SitesEmptyStateProps) {
  return (
    <div className="empty-state">
      <h2 className="empty-title">
        {!hasAnySites ? '尚未配置任何签到站点' : '当前筛选分类下暂无站点'}
      </h2>
      <p className="empty-desc">
        {!hasAnySites
          ? '支持 Linux.do 登录、GitHub 登录、账号密码自动签到以及手动签到入口。可从下方预设快速开始。'
          : '可以切换顶部分段筛选查看全部站点，或点击添加新的签到站点。'}
      </p>
      {!hasAnySites && (
        <div className="preset-quick-list">
          {SITE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="btn-secondary"
              onClick={() => onAddSite(preset)}
            >
              <Plus size={14} strokeWidth={1.8} />
              <span>{preset.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
