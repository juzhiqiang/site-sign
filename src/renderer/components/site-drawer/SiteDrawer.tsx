import { useEffect, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import { SITE_PRESETS } from '../../../shared/presets'
import type { SiteConfig, SitePreset, SiteUpsertInput } from '../../../shared/types'
import { AdvancedRulesSection } from './AdvancedRulesSection'
import { AuthSection } from './AuthSection'
import { BasicInfoSection } from './BasicInfoSection'
import { CheckinActionSection } from './CheckinActionSection'
import {
  buildFormFromTemplate,
  buildInitialFormState,
  validateAndBuildSitePayload,
  type DrawerFormState
} from './form-model'
import { KeywordsSection } from './KeywordsSection'

interface SiteDrawerProps {
  open: boolean
  sessionKey?: number
  editingSite: SiteConfig | null
  initialPreset?: SitePreset | null
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
}

interface SiteDrawerFormProps {
  editingSite: SiteConfig | null
  initialPreset?: SitePreset | null
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
}

function SiteDrawerForm({ editingSite, initialPreset, onClose, onSave }: SiteDrawerFormProps) {
  const [form, setForm] = useState<DrawerFormState>(() =>
    buildInitialFormState(editingSite, initialPreset)
  )
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const patchForm = (patch: Partial<DrawerFormState>): void => {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  const handlePresetChange = (nextId: string): void => {
    const found = SITE_PRESETS.find((p) => p.id === nextId)
    if (found) {
      setForm(buildFormFromTemplate(found.template, nextId, false))
    } else {
      patchForm({ presetId: nextId })
    }
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    setFormError(null)

    const result = validateAndBuildSitePayload(form, editingSite)
    if (!result.ok) {
      setFormError(result.error)
      return
    }

    setSaving(true)
    try {
      await onSave(result.payload)
      onClose()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="drawer-panel" onSubmit={handleSubmit} data-testid="site-drawer">
      <div className="drawer-header">
        <h2 id="drawer-heading" className="drawer-title">
          {editingSite ? `编辑站点: ${editingSite.name}` : '添加签到站点'}
        </h2>
        <button type="button" className="btn-ghost" onClick={onClose} aria-label="关闭抽屉">
          <X size={18} strokeWidth={1.8} />
        </button>
      </div>

      <div className="drawer-body">
        <BasicInfoSection
          form={form}
          isEditing={Boolean(editingSite)}
          onPresetChange={handlePresetChange}
          onPatch={patchForm}
        />

        <AuthSection
          form={form}
          hasSavedPassword={Boolean(editingSite?.loginRule.hasPassword)}
          onPatch={patchForm}
        />

        <CheckinActionSection form={form} onPatch={patchForm} />

        <KeywordsSection form={form} onPatch={patchForm} />

        <AdvancedRulesSection form={form} onPatch={patchForm} />

        {formError && (
          <div className="action-banner danger" role="alert">
            <span>{formError}</span>
          </div>
        )}
      </div>

      <div className="drawer-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>
          取消
        </button>
        <button type="submit" className="btn-primary" disabled={saving} data-testid="btn-save-site">
          {saving ? '保存中...' : '保存站点'}
        </button>
      </div>
    </form>
  )
}

export function SiteDrawer({
  open,
  sessionKey = 0,
  editingSite,
  initialPreset,
  onClose,
  onSave
}: SiteDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const formKey = `${sessionKey}-${editingSite?.id ?? 'new'}-${initialPreset?.id ?? 'default'}`

  return (
    <dialog
      ref={dialogRef}
      className="drawer-dialog"
      aria-labelledby="drawer-heading"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
    >
      <SiteDrawerForm
        key={formKey}
        editingSite={editingSite}
        initialPreset={initialPreset}
        onClose={onClose}
        onSave={onSave}
      />
    </dialog>
  )
}
