import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject
} from 'react'
import { Check, Copy, Pencil, Play, Plus, Square, X } from 'lucide-react'
import { formatLocalTimeWithSeconds } from '../../../shared/date'
import { SITE_PRESETS } from '../../../shared/presets'
import { createTemplateSource, mergeTemplateUpdate } from '../../../shared/template-utils'
import type {
  PromptItem,
  SiteConfig,
  SitePreset,
  SiteRunResult,
  SiteUpsertInput
} from '../../../shared/types'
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
  linkedPrompts?: PromptItem[]
  isAnyRunActive?: boolean
  isCancelling?: boolean
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
  onDryRun?: (input: SiteUpsertInput) => Promise<SiteRunResult>
  onCancelRun?: () => void
  onCreateLinkedPrompt?: (siteId: string) => void
  onEditPrompt?: (prompt: PromptItem) => void
}

interface SiteDrawerFormProps {
  closeRequestRef: RefObject<(() => void) | null>
  editingSite: SiteConfig | null
  initialPreset?: SitePreset | null
  linkedPrompts?: PromptItem[]
  isAnyRunActive?: boolean
  isCancelling?: boolean
  onClose: () => void
  onSave: (input: SiteUpsertInput) => Promise<void>
  onDryRun?: (input: SiteUpsertInput) => Promise<SiteRunResult>
  onCancelRun?: () => void
  onCreateLinkedPrompt?: (siteId: string) => void
  onEditPrompt?: (prompt: PromptItem) => void
}

function SiteDrawerForm({
  closeRequestRef,
  editingSite,
  initialPreset,
  linkedPrompts = [],
  isAnyRunActive = false,
  isCancelling = false,
  onClose,
  onSave,
  onDryRun,
  onCancelRun,
  onCreateLinkedPrompt,
  onEditPrompt
}: SiteDrawerFormProps) {
  const [form, setForm] = useState<DrawerFormState>(() =>
    buildInitialFormState(editingSite, initialPreset)
  )
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [dryRunning, setDryRunning] = useState(false)
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null)
  const [dryRunResult, setDryRunResult] = useState<SiteRunResult | null>(null)
  const dryRunPanelRef = useRef<HTMLElement>(null)
  const [originalForm, setOriginalForm] = useState(form)
  const guardRef = useRef<HTMLDialogElement>(null)
  const guardErrorRef = useRef<HTMLDivElement>(null)
  const formErrorRef = useRef<HTMLDivElement>(null)
  const [pendingAction, setPendingAction] = useState<
    { kind: 'close' } | { kind: 'preset'; id: string } | null
  >(null)
  const [templatePreview, setTemplatePreview] = useState<ReturnType<
    typeof mergeTemplateUpdate
  > | null>(null)
  const [templateNotice, setTemplateNotice] = useState<string | null>(null)
  const originalFormJson = useMemo(() => JSON.stringify(originalForm), [originalForm])
  const dirty = JSON.stringify(form) !== originalFormJson

  useEffect(() => {
    const dialog = guardRef.current
    if (!dialog) return
    if (pendingAction && !dialog.open) dialog.showModal()
    if (!pendingAction && dialog.open) dialog.close()
  }, [pendingAction])

  useEffect(() => {
    if (formError) (pendingAction ? guardErrorRef.current : formErrorRef.current)?.focus()
  }, [formError, pendingAction])

  const requestClose = useCallback(() => {
    if (saving || dryRunning) return
    if (dirty) {
      setFormError(null)
      setPendingAction({ kind: 'close' })
    } else onClose()
  }, [dirty, saving, dryRunning, onClose])

  useEffect(() => {
    closeRequestRef.current = requestClose
    return () => {
      closeRequestRef.current = null
    }
  }, [closeRequestRef, requestClose])

  const patchForm = (patch: Partial<DrawerFormState>): void => {
    setForm((prev) => ({ ...prev, ...patch }))
    setFormError(null)
    setTemplatePreview(null)
    setTemplateNotice(null)
  }

  const applyPreset = (nextId: string): void => {
    setDryRunResult(null)
    setTemplatePreview(null)
    setTemplateNotice(null)
    setFormError(null)
    const found = SITE_PRESETS.find((p) => p.id === nextId)
    const next = found
      ? {
          ...buildFormFromTemplate(found.template, nextId, false),
          templateSource: createTemplateSource(found)
        }
      : { ...buildInitialFormState(null), presetId: '', templateSource: undefined }
    setForm(next)
    setOriginalForm(next)
  }

  const handlePresetChange = (nextId: string): void => {
    if (saving || dryRunning || nextId === form.presetId) return
    if (dirty) {
      setFormError(null)
      setPendingAction({ kind: 'preset', id: nextId })
    } else applyPreset(nextId)
  }

  const finishPendingAction = (): void => {
    const action = pendingAction
    setPendingAction(null)
    guardRef.current?.close()
    if (action?.kind === 'preset') applyPreset(action.id)
    else if (action?.kind === 'close') onClose()
  }

  const checkTemplateUpdate = (): void => {
    setFormError(null)
    setTemplatePreview(null)
    const preset = SITE_PRESETS.find((p) => p.id === form.templateSource?.presetId)
    if (!preset) {
      setTemplateNotice('来源模板当前不可用，已保留现有规则')
      return
    }
    const result = validateAndBuildSitePayload(form, editingSite)
    if (!result.ok) {
      setFormError(result.error)
      return
    }
    const preview = mergeTemplateUpdate(result.payload, preset)
    setTemplatePreview(preview)
    setTemplateNotice(preview.changes.length ? null : `模板版本 ${preset.version ?? 1}：规则无变化`)
  }

  const applyTemplateUpdate = (): void => {
    if (!templatePreview || !editingSite) return
    const current = validateAndBuildSitePayload(form, editingSite)
    if (!current.ok) {
      setFormError(current.error)
      return
    }
    const formForPayload = (payload: SiteUpsertInput): DrawerFormState =>
      buildInitialFormState({
        ...editingSite,
        ...payload,
        id: editingSite.id,
        accounts: editingSite.accounts
      })
    const before = formForPayload(current.payload)
    const after = formForPayload(templatePreview.merged)
    // Patch only fields changed by the safe merge, preserving inactive inputs and
    // all account/password drafts (including hasPassword flags) in memory.
    const patch: Partial<DrawerFormState> = { templateSource: templatePreview.merged.template }
    for (const key of Object.keys(after) as Array<keyof DrawerFormState>) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
        Object.assign(patch, { [key]: after[key] })
      }
    }
    setForm((prev) => ({ ...prev, ...patch }))
    setTemplatePreview(null)
    setTemplateNotice('模板更新已应用到当前表单，请保存站点')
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

  const saveForm = async (): Promise<boolean> => {
    if (saving || dryRunning) return false
    setFormError(null)

    const result = validateAndBuildSitePayload(form, editingSite)
    if (!result.ok) {
      setFormError(result.error)
      return false
    }

    setSaving(true)
    try {
      await onSave(result.payload)
      setOriginalForm(form)
      return true
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (await saveForm()) onClose()
  }

  const dryRunMeta = dryRunResult
    ? getSiteStatusMeta(dryRunResult.status, dryRunResult.siteFault)
    : null
  const dryRunVerify = dryRunResult
    ? getVerificationBadge(dryRunResult.verification, dryRunResult.status)
    : null
  const canDryRun = Boolean(onDryRun) && form.authType !== 'manual'

  return (
    <form
      className="drawer-panel"
      onSubmit={handleSubmit}
      data-testid="site-drawer"
      aria-labelledby="drawer-heading"
    >
      <div className="drawer-header">
        <h2 id="drawer-heading" className="drawer-title">
          {editingSite ? `编辑站点: ${editingSite.name}` : '添加签到站点'}
        </h2>
        <button
          type="button"
          className="btn-ghost"
          onClick={requestClose}
          disabled={saving || dryRunning}
          aria-label="关闭抽屉"
        >
          <X size={18} strokeWidth={1.8} />
        </button>
      </div>

      <div className="drawer-body">
        <BasicInfoSection
          hasCustomWorkflow={
            editingSite?.workflows?.mode === 'custom' ||
            !!editingSite?.accounts?.some((a) => a.workflows?.mode === 'custom')
          }
          form={form}
          isEditing={Boolean(editingSite)}
          onPresetChange={handlePresetChange}
          onPatch={patchForm}
        />

        {editingSite && form.templateSource && (
          <section className="template-update-panel" aria-label="来源模板">
            <div className="template-update-head">
              <span>
                来源模板：
                {SITE_PRESETS.find((p) => p.id === form.templateSource?.presetId)?.name ??
                  form.templateSource.presetId}{' '}
                · 版本 {form.templateSource.version}
              </span>
              <button
                type="button"
                className="btn-secondary"
                disabled={saving || dryRunning}
                onClick={checkTemplateUpdate}
              >
                检查模板更新
              </button>
            </div>
            <p className="field-hint">
              仅更新未被修改的非敏感规则。名称、站点地址、账号身份、密码、请求头、请求体和含敏感内容的动作链保留。
            </p>
            {templateNotice && (
              <p role="status" className="field-hint">
                {templateNotice}
              </p>
            )}
            {templatePreview && templatePreview.changes.length > 0 && (
              <>
                <ul className="template-diff-list">
                  {templatePreview.changes.map((change) => (
                    <li key={change.path}>
                      <strong>{change.path}</strong>
                      <span>
                        当前：{JSON.stringify(change.current) ?? '未设置'}；模板：
                        {JSON.stringify(change.incoming) ?? '移除'}
                      </span>
                      <span>{change.applied ? '将更新（用户未修改）' : '保留用户修改'}</span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={applyTemplateUpdate}
                  disabled={saving || dryRunning}
                >
                  应用安全更新至版本 {templatePreview.merged.template?.version}
                </button>
              </>
            )}
          </section>
        )}

        <AuthSection
          form={form}
          hasSavedPassword={Boolean(editingSite?.loginRule.hasPassword)}
          onPatch={patchForm}
        />

        <CheckinActionSection
          form={form}
          hasCustomWorkflow={
            editingSite?.workflows?.mode === 'custom' ||
            !!editingSite?.accounts?.some((a) => a.workflows?.mode === 'custom')
          }
          onPatch={patchForm}
        />

        <KeywordsSection form={form} onPatch={patchForm} />

        <AdvancedRulesSection form={form} onPatch={patchForm} />

        {editingSite && (onCreateLinkedPrompt || linkedPrompts.length > 0) && (
          <details className="advanced-disclosure" data-testid="drawer-linked-prompts">
            <summary className="advanced-summary">
              <span>关联提示词 ({linkedPrompts.length})</span>
              <span className="field-hint">
                可一键复制给 AI 工具，或前往左侧「提示词库」统一管理
              </span>
            </summary>
            <div className="advanced-body">
              {linkedPrompts.length === 0 ? (
                <p className="field-hint">当前站点暂无关联提示词，可新增一条关联提示词。</p>
              ) : (
                <div className="drawer-prompts-list">
                  {linkedPrompts.map((item) => {
                    const isCopied = copiedPromptId === item.id
                    return (
                      <div key={item.id} className="drawer-prompt-row">
                        <div className="drawer-prompt-copy">
                          <span className="drawer-prompt-title">{item.title}</span>
                          <span className="drawer-prompt-snippet">{item.content}</span>
                        </div>
                        <div className="drawer-prompt-actions">
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(item.content)
                                .then(() => {
                                  setCopiedPromptId(item.id)
                                  window.setTimeout(() => {
                                    setCopiedPromptId((cur) => (cur === item.id ? null : cur))
                                  }, 1600)
                                })
                                .catch(() => {})
                            }}
                            data-testid={`drawer-copy-prompt-${item.id}`}
                          >
                            {isCopied ? (
                              <>
                                <Check size={13} strokeWidth={2.2} />
                                <span>已复制</span>
                              </>
                            ) : (
                              <>
                                <Copy size={13} strokeWidth={1.9} />
                                <span>复制</span>
                              </>
                            )}
                          </button>
                          {onEditPrompt && (
                            <button
                              type="button"
                              className="btn-ghost row-icon-btn"
                              onClick={() => onEditPrompt(item)}
                              aria-label={`编辑关联提示词 ${item.title}`}
                            >
                              <Pencil size={13} strokeWidth={1.85} />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
              {onCreateLinkedPrompt && (
                <div style={{ marginTop: '10px' }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => onCreateLinkedPrompt(editingSite.id)}
                    data-testid="btn-drawer-add-linked-prompt"
                  >
                    <Plus size={14} strokeWidth={2} />
                    <span>新增关联提示词</span>
                  </button>
                </div>
              )}
            </div>
          </details>
        )}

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
              <button type="button" className="btn-ghost" onClick={() => setDryRunResult(null)}>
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

        {editingSite && (
          <details className="rule-tools">
            <summary>保存前检查规则变更</summary>
            {editingSite.trial && <p>编辑并保存会撤销当前候选验证。</p>}
            {(
              [
                'mode',
                'buttonText',
                'buttonSelector',
                'loggedInSelector',
                'successKeywords',
                'alreadySignedKeywords',
                'verifySelector',
                'statusUrl',
                'statusPath',
                'statusEquals',
                'preLoginStepsJson',
                'stepsJson'
              ] as const
            ).map((key) => {
              if (originalForm[key] === form[key]) return null
              const describe = (value: string) => {
                if (!key.endsWith('Json')) return value || '未设置'
                try {
                  return (
                    (JSON.parse(value || '[]') as Array<{ type: string; selector?: string }>)
                      .map((s, i) => String(i + 1) + '. ' + s.type + ' ' + (s.selector || ''))
                      .join(' / ') || '无步骤'
                  )
                } catch {
                  return '格式有误'
                }
              }
              const labels = {
                mode: '签到方式',
                buttonText: '按钮文字',
                buttonSelector: '按钮选择器',
                loggedInSelector: '登录状态',
                successKeywords: '成功提示',
                alreadySignedKeywords: '已签提示',
                verifySelector: '余额选择器',
                statusUrl: '核对地址',
                statusPath: '核对字段',
                statusEquals: '核对值',
                preLoginStepsJson: '登录前步骤',
                stepsJson: '签到动作'
              }
              return (
                <div key={key}>
                  {labels[key]} · {describe(originalForm[key])} → {describe(form[key])}
                </div>
              )
            })}
          </details>
        )}
        {formError && (
          <div ref={formErrorRef} tabIndex={-1} className="action-banner danger" role="alert">
            <span>{formError}</span>
          </div>
        )}
      </div>

      <div className="drawer-footer">
        {canDryRun &&
          (dryRunning && onCancelRun ? (
            <button
              type="button"
              className="btn-danger-outline drawer-dry-run-btn"
              disabled={isCancelling}
              onClick={onCancelRun}
              data-testid="btn-cancel-dry-run"
            >
              <Square size={13} strokeWidth={2.2} />
              {isCancelling ? '停止中...' : '停止试运行'}
            </button>
          ) : (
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
          ))}
        <div className="drawer-footer-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={requestClose}
            disabled={saving || dryRunning}
          >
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

      <dialog
        ref={guardRef}
        className="draft-guard-dialog"
        closedby="none"
        aria-labelledby="draft-guard-heading"
        aria-describedby="draft-guard-description"
        onCancel={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!saving) setPendingAction(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            guardRef.current?.requestClose()
          }
        }}
      >
        <h2 id="draft-guard-heading">尚有未保存的修改</h2>
        <p id="draft-guard-description">
          {pendingAction?.kind === 'preset'
            ? '切换预设将替换当前表单。'
            : '关闭抽屉将丢弃当前修改。'}
          请选择继续编辑、保存后继续或放弃修改。
        </p>
        <div
          ref={guardErrorRef}
          tabIndex={-1}
          role={formError ? 'alert' : undefined}
          className={`draft-guard-error${formError ? '' : ' is-empty'}`}
        >
          {formError ?? '保存失败时将保留当前输入'}
        </div>
        <div className="draft-guard-actions">
          <button
            type="button"
            className="btn-danger-outline"
            disabled={saving}
            onClick={finishPendingAction}
            aria-describedby="draft-guard-description"
          >
            放弃修改
          </button>
          <button
            type="button"
            className="btn-secondary"
            autoFocus
            disabled={saving}
            onClick={() => setPendingAction(null)}
          >
            继续编辑
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={saving}
            onClick={() =>
              void saveForm().then((saved) => {
                if (saved) finishPendingAction()
              })
            }
          >
            {saving ? '保存中...' : '保存后继续'}
          </button>
        </div>
      </dialog>
    </form>
  )
}

function SiteDrawerInner({
  open,
  sessionKey = 0,
  editingSite,
  initialPreset,
  linkedPrompts,
  isAnyRunActive,
  isCancelling,
  onClose,
  onSave,
  onDryRun,
  onCancelRun,
  onCreateLinkedPrompt,
  onEditPrompt
}: SiteDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRequestRef = useRef<(() => void) | null>(null)
  const pressedOutsideRef = useRef(false)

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
      closedby="none"
      aria-labelledby="drawer-heading"
      onCancel={(e) => {
        e.preventDefault()
        closeRequestRef.current?.()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault()
          dialogRef.current?.requestClose()
        }
      }}
      onPointerDown={(e) => {
        if (e.target instanceof Element && e.target.closest('dialog') !== e.currentTarget) return
        const bounds = e.currentTarget.getBoundingClientRect()
        pressedOutsideRef.current =
          e.clientX < bounds.left ||
          e.clientX > bounds.right ||
          e.clientY < bounds.top ||
          e.clientY > bounds.bottom
      }}
      onPointerUp={(e) => {
        if (e.target instanceof Element && e.target.closest('dialog') !== e.currentTarget) return
        const bounds = e.currentTarget.getBoundingClientRect()
        const outside =
          e.clientX < bounds.left ||
          e.clientX > bounds.right ||
          e.clientY < bounds.top ||
          e.clientY > bounds.bottom
        if (pressedOutsideRef.current && outside) dialogRef.current?.requestClose()
        pressedOutsideRef.current = false
      }}
    >
      {open && (
        <SiteDrawerForm
          key={formKey}
          closeRequestRef={closeRequestRef}
          editingSite={editingSite}
          initialPreset={initialPreset}
          linkedPrompts={linkedPrompts}
          isAnyRunActive={isAnyRunActive}
          isCancelling={isCancelling}
          onClose={onClose}
          onSave={onSave}
          onDryRun={onDryRun}
          onCancelRun={onCancelRun}
          onCreateLinkedPrompt={onCreateLinkedPrompt}
          onEditPrompt={onEditPrompt}
        />
      )}
    </dialog>
  )
}

export const SiteDrawer = memo(
  SiteDrawerInner,
  (prev, next) => !prev.open && !next.open && prev.sessionKey === next.sessionKey
)
