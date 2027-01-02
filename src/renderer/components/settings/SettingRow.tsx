import type { ReactNode } from 'react'
import { useState } from 'react'
import { parseSettingNumberDraft } from './setting-number'

interface SettingsSectionCardProps {
  title: string
  subtitle?: string
  tone?: 'default' | 'danger'
  headerRight?: ReactNode
  cardClassName?: string
  children: ReactNode
}

export function SettingsSectionCard({
  title,
  subtitle,
  tone = 'default',
  headerRight,
  cardClassName,
  children
}: SettingsSectionCardProps) {
  const cardClasses = [
    'settings-card',
    tone === 'danger' ? 'settings-card-danger' : '',
    cardClassName ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <section className={`settings-section${tone === 'danger' ? ' is-danger' : ''}`}>
      <div className="settings-section-head">
        <div className="settings-section-heading-group">
          <h2 className="settings-section-title">{title}</h2>
          {subtitle && <span className="settings-section-sub">{subtitle}</span>}
        </div>
        {headerRight && <div className="settings-section-head-right">{headerRight}</div>}
      </div>
      <div className={cardClasses}>{children}</div>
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
  unit?: string
  testId?: string
  /** Return false to reject the value and restore the previous draft. */
  onChange: (value: number) => boolean | void
}

export function SettingNumberRow({
  title,
  description,
  value,
  min,
  max,
  unit,
  testId,
  onChange
}: SettingNumberRowProps) {
  const [draft, setDraft] = useState<{ base: number; text: string }>({
    base: value,
    text: String(value)
  })
  // An external value change (import, restore, another window) replaces the local draft.
  const text = draft.base === value ? draft.text : String(value)
  const reset = (): void => setDraft({ base: value, text: String(value) })

  const commit = (): void => {
    const parsed = parseSettingNumberDraft(text, min, max)
    if (parsed === undefined) {
      reset()
      return
    }
    if (parsed === value) {
      setDraft({ base: value, text: String(parsed) })
      return
    }
    if (onChange(parsed) === false) {
      reset()
      return
    }
    setDraft({ base: value, text: String(parsed) })
  }

  return (
    <div className="setting-row">
      <div className="setting-copy">
        <span className="setting-title">{title}</span>
        <span className="setting-desc">{description}</span>
      </div>
      <div className="number-input-group">
        <input
          type="number"
          min={min}
          max={max}
          aria-label={title}
          className="number-input tabular"
          value={text}
          onChange={(e) => setDraft({ base: value, text: e.target.value })}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              reset()
            }
          }}
          data-testid={testId}
        />
        {unit && <span className="number-input-unit">{unit}</span>}
      </div>
    </div>
  )
}

export interface SegmentedOption<T extends string | number> {
  value: T
  label: string
}

interface SettingSegmentedRowProps<T extends string | number> {
  title: string
  description: string
  value: T
  options: readonly SegmentedOption<T>[]
  ariaLabel: string
  testIdPrefix?: string
  onChange: (value: T) => void
}

export function SettingSegmentedRow<T extends string | number>({
  title,
  description,
  value,
  options,
  ariaLabel,
  testIdPrefix,
  onChange
}: SettingSegmentedRowProps<T>) {
  return (
    <div className="setting-row">
      <div className="setting-copy">
        <span className="setting-title">{title}</span>
        <span className="setting-desc">{description}</span>
      </div>
      <div className="segmented" role="radiogroup" aria-label={ariaLabel}>
        {options.map((opt) => {
          const selected = opt.value === value
          return (
            <button
              key={String(opt.value)}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`segmented-item${selected ? ' is-selected' : ''}`}
              data-testid={testIdPrefix ? `${testIdPrefix}-${opt.value}` : undefined}
              onClick={() => onChange(opt.value)}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface SettingActionRowProps {
  title: string
  description: string
  control: ReactNode
  testId?: string
}

export function SettingActionRow({ title, description, control, testId }: SettingActionRowProps) {
  return (
    <div className="setting-row" data-testid={testId}>
      <div className="setting-copy">
        <span className="setting-title">{title}</span>
        <span className="setting-desc">{description}</span>
      </div>
      <div className="setting-action-control">{control}</div>
    </div>
  )
}
