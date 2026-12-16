import { useState } from 'react'
import type { AppSettings, SiteConfig } from '../../../shared/types'
import { CloudflareSettingsSection } from './CloudflareSettingsSection'
import { DataMaintenanceSection } from './DataMaintenanceSection'
import { ScheduleSettingsSection } from './ScheduleSettingsSection'
import { TrayNotificationSection } from './TrayNotificationSection'

interface SettingsViewProps {
  settings: AppSettings
  sites: SiteConfig[]
  running: boolean
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onToggleSiteAutoCheckin: (siteId: string, autoCheckin: boolean) => Promise<void>
  onToggleSitesAutoCheckin: (siteIds: string[], autoCheckin: boolean) => Promise<void>
  onClearBrowserCache: (scope: 'all' | 'cookies') => Promise<void>
  onRefreshSnapshot: () => Promise<void>
}

export function SettingsView({
  settings,
  sites,
  running,
  onUpdateSettings,
  onToggleSiteAutoCheckin,
  onToggleSitesAutoCheckin,
  onClearBrowserCache,
  onRefreshSnapshot
}: SettingsViewProps) {
  const [feedback, setFeedback] = useState<string | null>(null)

  const flash = (msg: string): void => {
    setFeedback(msg)
    setTimeout(() => setFeedback(null), 3500)
  }

  return (
    <main className="workspace workspace-settings">
      <div className="workspace-header">
        <h1 className="page-title">定时与系统设置</h1>
        {feedback && <span className="inline-feedback">{feedback}</span>}
      </div>

      <div className="settings-stack">
        <ScheduleSettingsSection
          settings={settings}
          sites={sites}
          running={running}
          onUpdateSettings={onUpdateSettings}
          onToggleSiteAutoCheckin={onToggleSiteAutoCheckin}
          onToggleSitesAutoCheckin={onToggleSitesAutoCheckin}
          onFlash={flash}
        />

        <CloudflareSettingsSection settings={settings} onUpdateSettings={onUpdateSettings} />

        <TrayNotificationSection settings={settings} onUpdateSettings={onUpdateSettings} />

        <DataMaintenanceSection
          onClearBrowserCache={onClearBrowserCache}
          onRefreshSnapshot={onRefreshSnapshot}
          onFlash={flash}
        />
      </div>
    </main>
  )
}
