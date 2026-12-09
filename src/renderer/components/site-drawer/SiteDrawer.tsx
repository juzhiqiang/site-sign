import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Play, X } from 'lucide-react'
import { formatLocalTimeWithSeconds } from '../../../shared/date'
import { SITE_PRESETS } from '../../../shared/presets'
import type { SiteConfig, SitePreset, SiteRunResult, SiteUpsertInput } from '../../../shared/types'
import { FailureEvidenceBox } from '../logs/RunRecordDetail'
import { getSiteStatusMeta, getVerificationBadge } from '../status-meta'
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
  isAnyRunActive?: boolean
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
  onDryRun?: (input: SiteUpsertInput) => Promise<SiteRunResult>
}

interface SiteDrawerFormProps {
  editingSite: SiteConfig | null
  initialPreset?: SitePreset | null
  isAnyRunActive?: boolean
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
  onDryRun?: (input: SiteUpsertInput) => Promise<SiteRunResult>
}

function SiteDrawerForm({
  editingSite,
  initialPreset,
  isAnyRunActive = false,
  onClose,
  onSave,
  onDryRun
}: SiteDrawerFormProps) {
  const [form, setForm] = useState<DrawerFormState>(() =>
    buildInitialFormState(editingSite, initialPreset)
  )
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [dryRunning, setDryRunning] = useState(false)
  const [dryRunResult, setDryRunResult] = useState<SiteRunResult | null>(null)
  const dryRunPanelRef = useRef<HTMLElement>(null)

  const patchForm = (patch: Partial<DrawerFormState>): void => {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  const handlePresetChange = (nextId: string): void => {
    setDryRunResult(null)
    const found = SITE_PRESETS.find((p) => p.id === nextId)
    if (found) {
      setForm(buildFormFromTemplate(found.template, nextId, false))
    } else {
      patchForm({ presetId: nextId })
    }
  }

  const handleDryRun = async (): Promise<void> => {
    if (!onDryRun || dryRunning || saving || isAnyRunActive) return
    setFormError(null)
    const result = validateAndBuildSitePayload(form, editingSite)
    if (!result.ok) {
      setFormError(result.error)
      return
    }
    setDryRunning(true)
    setDryRunResult(null)
    try {
      const runResult = await onDryRun(result.payload)
      setDryRunResult(runResult)
      requestAnimationFrame(() => {
        dryRunPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setDryRunning(false)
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

  const dryRunMeta = dryRunResult ? getSiteStatusMeta(dryRunResult.status, dryRunResult.siteFault) : null
  const dryRunVerify = dryRunResult ? getVerificationBadge(dryRunResult.verification) : null
  const canDryRun = Boolean(onDryRun) && form.authType !== 'manual'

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

        {dryRunResult && dryRunMeta && (
          <section
            ref={dryRunPanelRef}
            className="dry-run-panel"
            data-testid="dry-run-result"
            aria-label="试运行结果"
          >
            <div className="dry-run-head">
              <div className="dry-run-title-group">
                <span className="dry-run-title">试运行结果</span>
                <span className={`status-cell ${dryRunMeta.tone}`} data-testid="dry-run-status">
                  {dryRunMeta.label}
                </span>
                <span className="field-hint tabular">
                  耗时 {(dryRunResult.durationMs / 1000).toFixed(1)}s
                  {dryRunVerify ? ` · ${dryRunVerify.label}` : ''}
                </span>
              </div>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setDryRunResult(null)}
              >
                收起
              </button>
            </div>
            <div className="dry-run-summary">{dryRunResult.message}</div>
            <div className="field-hint">
              试运行仅验证当前表单规则，不会保存站点或写入今日状态账本与历史日志。
            </div>
            {dryRunResult.logs.length > 0 && (
              <div className="log-steps dry-run-logs">
                {dryRunResult.logs.map((step, idx) => (
                  <div key={idx} className={`log-step-line ${step.level}`}>
                    <span className="log-step-time tabular">
                      {formatLocalTimeWithSeconds(step.timestamp)}
                    </span>
                    <span>{step.message}</span>
                  </div>
                ))}
              </div>
            )}
            {dryRunResult.evidence && <FailureEvidenceBox evidence={dryRunResult.evidence} />}
          </section>
        )}

        {formError && (
          <div className="action-banner danger" role="alert">
            <span>{formError}</span>
          </div>
        )}
      </div>

      <div className="drawer-footer">
        {canDryRun && (
          <button
            type="button"
            className="btn-secondary drawer-dry-run-btn"
            disabled={saving || dryRunning || isAnyRunActive}
            onClick={() => void handleDryRun()}
            title="在可见窗口中试跑当前配置一次，不保存站点、不写入今日账本与历史日志"
            data-testid="btn-dry-run-site"
          >
            <Play size={14} strokeWidth={2} />
            {dryRunning ? '试运行中...' : '试运行 (可见窗口)'}
          </button>
        )}
        <div className="drawer-footer-actions">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={dryRunning}>
            取消
          </button>
          <button
            type="submit"
            className="btn-primary"
            disabled={saving || dryRunning}
            data-testid="btn-save-site"
          >
            {saving ? '保存中...' : '保存站点'}
          </button>
        </div>
      </div>
    </form>
  )
}

export function SiteDrawer({
  open,
  sessionKey = 0,
  editingSite,
  initialPreset,
  isAnyRunActive,
  onClose,
  onSave,
  onDryRun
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
        isAnyRunActive={isAnyRunActive}
        onClose={onClose}
        onSave={onSave}
        onDryRun={onDryRun}
      />
    </dialog>
  )
}
