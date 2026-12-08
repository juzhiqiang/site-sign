import type { ReactNode } from 'react'

interface SettingsSectionCardProps {
  title: string
  cardClassName?: string
  children: ReactNode
}

export function SettingsSectionCard({ title, cardClassName, children }: SettingsSectionCardProps) {
  return (
    <section className="settings-section">
      <h2 className="settings-section-title">{title}</h2>
      <div className={cardClassName ? `settings-card ${cardClassName}` : 'settings-card'}>
        {children}
      </div>
    </section>
  )
}

interface SettingToggleRowProps {
  title: string
  description: string
  checked: boolean
  ariaLabel: string
  onToggle: (next: boolean) => void
}

export function SettingToggleRow({
  title,
  description,
  checked,
  ariaLabel,
  onToggle
}: SettingToggleRowProps) {
  return (
    <div className="setting-row">
      <div className="setting-copy">
        <span className="setting-title">{title}</span>
        <span className="setting-desc">{description}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        className="switch"
        onClick={() => onToggle(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  )
}

interface SettingNumberRowProps {
  title: string
  description: string
  value: number
  min: number
  max: number
  testId?: string
  onChange: (value: number) => void
}

export function SettingNumberRow({
  title,
  description,
  value,
  min,
  max,
  testId,
  onChange
}: SettingNumberRowProps) {
  return (
    <div className="setting-row">
      <div className="setting-copy">
        <span className="setting-title">{title}</span>
        <span className="setting-desc">{description}</span>
      </div>
      <input
        type="number"
        min={min}
        max={max}
        className="number-input tabular"
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (v >= min && v <= max) onChange(v)
        }}
        data-testid={testId}
      />
    </div>
  )
}
