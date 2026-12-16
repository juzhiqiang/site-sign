import { useState } from 'react'
import type { AppSettings, AppUpdateState, SiteConfig } from '../../../shared/types'
import { CloudflareSettingsSection } from './CloudflareSettingsSection'
import { DataMaintenanceSection } from './DataMaintenanceSection'
import { ScheduleSettingsSection } from './ScheduleSettingsSection'
import { TrayNotificationSection } from './TrayNotificationSection'
import { UpdateSettingsSection } from './UpdateSettingsSection'

interface SettingsViewProps {
  settings: AppSettings
  sites: SiteConfig[]
  update: AppUpdateState
  running: boolean
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  onToggleSiteAutoCheckin: (siteId: string, autoCheckin: boolean) => Promise<void>
  onToggleSitesAutoCheckin: (siteIds: string[], autoCheckin: boolean) => Promise<void>
  onCheckForUpdates: () => Promise<AppUpdateState>
  onDownloadUpdate: () => Promise<AppUpdateState>
  onCancelUpdateDownload: () => Promise<AppUpdateState>
  onInstallUpdate: () => Promise<{ launched: boolean; mode: 'installer' | 'folder' }>
  onOpenReleasePage: () => Promise<void>
  onClearBrowserCache: (scope: 'all' | 'cookies') => Promise<void>
  onRefreshSnapshot: () => Promise<void>
}

export function SettingsView({
  settings,
  sites,
  update,
  running,
  onUpdateSettings,
  onToggleSiteAutoCheckin,
  onToggleSitesAutoCheckin,
  onCheckForUpdates,
  onDownloadUpdate,
  onCancelUpdateDownload,
  onInstallUpdate,
  onOpenReleasePage,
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
        <UpdateSettingsSection
          settings={settings}
          update={update}
          onUpdateSettings={onUpdateSettings}
          onCheckForUpdates={onCheckForUpdates}
          onDownloadUpdate={onDownloadUpdate}
          onCancelUpdateDownload={onCancelUpdateDownload}
          onInstallUpdate={onInstallUpdate}
          onOpenReleasePage={onOpenReleasePage}
          onFlash={flash}
        />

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
