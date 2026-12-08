import { useState } from 'react'
import type { AppSettings } from '../../../shared/types'
import { CloudflareSettingsSection } from './CloudflareSettingsSection'
import { DataMaintenanceSection } from './DataMaintenanceSection'
import { ScheduleSettingsSection } from './ScheduleSettingsSection'
import { TrayNotificationSection } from './TrayNotificationSection'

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
          onUpdateSettings={onUpdateSettings}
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
