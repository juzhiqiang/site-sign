import { memo } from 'react'
import { X } from 'lucide-react'
import type { EmbeddedBrowserTabInfo, SiteAccount, SiteConfig } from '../../../shared/types'

interface BrowserTabBarProps {
  tabs: EmbeddedBrowserTabInfo[]
  activeTabId?: string
  siteId?: string
  accountId?: string
  sites: SiteConfig[]
  currentSite?: SiteConfig
  enabledAccounts: SiteAccount[]
  onSelectSite: (siteId: string, accountId?: string) => void
  onSwitchTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
}

export const BrowserTabBar = memo(function BrowserTabBar({
  tabs,
  activeTabId,
  siteId,
  accountId,
  sites,
  currentSite,
  enabledAccounts,
  onSelectSite,
  onSwitchTab,
  onCloseTab
}: BrowserTabBarProps) {
  if (tabs.length === 0) return null

  return (
    <div className="browser-tabbar">
      <div className="browser-tabs-list" role="tablist" aria-label="已打开站点标签页">
        {tabs.map((tab) => {
          const isActive = tab.tabId === activeTabId
          const tabTitle = tab.accountLabel ? `${tab.siteName} · ${tab.accountLabel}` : tab.siteName
          return (
            <div
              key={tab.tabId}
              className={`browser-tab${isActive ? ' is-active' : ''}`}
              data-testid={`browser-tab-${tab.tabId}`}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onCloseTab(tab.tabId)
                }
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                className="browser-tab-trigger"
                title={tab.title || tabTitle}
                onClick={() => onSwitchTab(tab.tabId)}
              >
                {tab.loading && <span className="browser-tab-loading-dot" aria-hidden="true" />}
                <span className="browser-tab-label">{tabTitle}</span>
              </button>
              <button
                type="button"
                className="browser-tab-close"
                aria-label={`关闭标签页 ${tabTitle}`}
                data-testid={`btn-close-tab-${tab.tabId}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onCloseTab(tab.tabId)
                }}
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          )
        })}
      </div>

      <div className="browser-tabbar-selectors">
        {sites.length > 0 && (
          <select
            className="browser-site-select"
            value={siteId ?? ''}
            onChange={(e) => {
              if (e.target.value) onSelectSite(e.target.value)
            }}
            aria-label="切换内置浏览站点"
            data-testid="select-browser-site"
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}

        {currentSite && enabledAccounts.length > 0 && (
          <select
            className="browser-site-select browser-account-select"
            value={accountId ?? ''}
            onChange={(e) => {
              onSelectSite(currentSite.id, e.target.value || undefined)
            }}
            aria-label="切换当前站点子账号"
            data-testid="select-browser-account"
          >
            <option value="">默认账号</option>
            {enabledAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  )
})
