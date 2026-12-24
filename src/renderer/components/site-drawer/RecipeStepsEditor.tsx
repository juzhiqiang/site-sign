import { useState } from 'react'
import { Code2, ListOrdered, Plus, Sparkles } from 'lucide-react'
import {
  PHRASE_MODAL_RECIPE_TEMPLATE,
  PRE_LOGIN_COLLAPSIBLE_TEMPLATE,
  PRE_LOGIN_STEP_METAS,
  RECIPE_STEP_METAS,
  createDefaultPreLoginStep,
  createDefaultRecipeStep,
  moveRecipeStep,
  recordingWarnings,
  parsePreLoginStepsJson,
  parseRecipeStepsJson,
  serializeRecipeSteps,
  type PreLoginStepType,
  type RecipeStepType
} from '../../../shared/recipe-utils'
import type { RecipeStep } from '../../../shared/types'
import { RecipeStepCard } from './RecipeStepCard'

interface RecipeStepsEditorProps {
  stepsJson: string
  onChange: (nextJson: string) => void
  variant?: 'checkin' | 'pre_login'
}

export function RecipeStepsEditor({
  stepsJson,
  onChange,
  variant = 'checkin'
}: RecipeStepsEditorProps) {
  const isPreLogin = variant === 'pre_login'
  const [editorMode, setEditorMode] = useState<'visual' | 'json'>('visual')
  const [newStepType, setNewStepType] = useState<RecipeStepType>('click')

  const availableMetas = isPreLogin ? PRE_LOGIN_STEP_METAS : RECIPE_STEP_METAS
  const parsed = isPreLogin ? parsePreLoginStepsJson(stepsJson) : parseRecipeStepsJson(stepsJson)
  const steps: RecipeStep[] = parsed.ok ? parsed.steps : []
  const prefix = isPreLogin ? 'pre-login' : 'recipe'

  const commitSteps = (next: RecipeStep[]): void => {
    onChange(serializeRecipeSteps(next))
  }

  const makeDefaultStep = (type: RecipeStepType): RecipeStep =>
    isPreLogin ? createDefaultPreLoginStep(type as PreLoginStepType) : createDefaultRecipeStep(type)

  const updateStepAt = (index: number, nextStep: RecipeStep): void => {
    commitSteps(steps.map((step, i) => (i === index ? nextStep : step)))
  }

  const handleTypeChange = (index: number, nextType: RecipeStepType): void => {
    updateStepAt(index, makeDefaultStep(nextType))
  }

  const handleAddStep = (): void => {
    commitSteps([...steps, makeDefaultStep(newStepType)])
  }

  const handleDuplicateStep = (index: number): void => {
    const clone = JSON.parse(JSON.stringify(steps[index])) as RecipeStep
    const next = [...steps]
    next.splice(index + 1, 0, clone)
    commitSteps(next)
  }

  const handleInsertTemplate = (): void => {
    const source = isPreLogin ? PRE_LOGIN_COLLAPSIBLE_TEMPLATE : PHRASE_MODAL_RECIPE_TEMPLATE
    const clone = source.map((s) => JSON.parse(JSON.stringify(s)) as RecipeStep)
    commitSteps(clone)
  }

  return (
    <div
      className="recipe-editor"
      data-testid={isPreLogin ? 'pre-login-steps-editor' : 'recipe-steps-editor'}
    >
      {recordingWarnings(steps, isPreLogin).map((w) => (
        <span key={w} className="field-hint">
          {w}
        </span>
      ))}
      <div className="recipe-editor-head">
        <div className="recipe-editor-title">
          <span className="field-label">
            {isPreLogin ? '登录前动作链 (preLoginSteps)' : '自定义动作链 (Recipe DSL)'}
          </span>
          {parsed.ok && steps.length > 0 && (
            <span className="field-hint tabular">共 {steps.length} 步</span>
          )}
        </div>

        <div
          className="recipe-mode-switch"
          role="group"
          aria-label={isPreLogin ? '登录前动作链编辑模式' : '动作链编辑模式'}
        >
          <button
            type="button"
            className={`recipe-mode-btn${editorMode === 'visual' ? ' active' : ''}`}
            onClick={() => setEditorMode('visual')}
            data-testid={`btn-${prefix}-mode-visual`}
          >
            <ListOrdered size={14} strokeWidth={2} />
            可视化步骤
          </button>
          <button
            type="button"
            className={`recipe-mode-btn${editorMode === 'json' ? ' active' : ''}`}
            onClick={() => setEditorMode('json')}
            data-testid={`btn-${prefix}-mode-json`}
          >
            <Code2 size={14} strokeWidth={2} />
            JSON 源码
          </button>
        </div>
      </div>

      {editorMode === 'json' ? (
        <div className="field">
          <textarea
            id={isPreLogin ? 'pre-login-steps-json' : 'steps-json'}
            className="textarea-input mono-input"
            rows={isPreLogin ? 5 : 8}
            value={stepsJson}
            onChange={(e) => onChange(e.target.value)}
            placeholder={
              isPreLogin
                ? '[{"type":"click","text":"展开登录方式","optional":true},{"type":"wait","ms":300}]'
                : '[{"type":"click","text":"签到"},{"type":"wait","ms":600},{"type":"extract_text","selector":".modal code","saveAs":"copied"},{"type":"fill","selector":".modal input","value":"{{copied}}"},{"type":"click","text":"确认"},{"type":"assert_text","keywords":["签到成功","已签到"]}]'
            }
            data-testid={isPreLogin ? 'textarea-pre-login-steps-json' : 'textarea-steps-json'}
          />
          {!parsed.ok && <span className="field-hint recipe-error-text">{parsed.error}</span>}
        </div>
      ) : !parsed.ok ? (
        <div className="action-banner danger" role="alert">
          <span>{parsed.error}</span>
          <button type="button" className="btn-secondary" onClick={() => setEditorMode('json')}>
            切回 JSON 修复
          </button>
        </div>
      ) : (
        <>
          {steps.length === 0 ? (
            <div className="recipe-empty-box">
              <span className="field-hint">
                {isPreLogin
                  ? '仅在未登录、掉登或退登重进时在登录页执行，适合先点展开折叠区、切换登录 Tab 或关闭公告弹窗；完成后自动继续 OAuth 或账密登录。'
                  : '尚未添加动作步骤。可逐条添加点击、提取文本、填表与断言，或一键载入口令弹窗模板。'}
              </span>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleInsertTemplate}
                data-testid={
                  isPreLogin ? 'btn-insert-pre-login-template' : 'btn-insert-phrase-template'
                }
              >
                <Sparkles size={14} strokeWidth={2} />
                {isPreLogin ? '插入展开登录模板' : '插入口令弹窗模板'}
              </button>
            </div>
          ) : (
            <div className="recipe-step-list">
              {steps.map((step, idx) => (
                <RecipeStepCard
                  key={idx}
                  step={step}
                  index={idx}
                  total={steps.length}
                  isPreLogin={isPreLogin}
                  prefix={prefix}
                  availableMetas={availableMetas}
                  onChangeType={handleTypeChange}
                  onUpdate={updateStepAt}
                  onMove={(i, dir) => commitSteps(moveRecipeStep(steps, i, dir))}
                  onDuplicate={handleDuplicateStep}
                  onDelete={(i) => commitSteps(steps.filter((_, j) => j !== i))}
                />
              ))}
            </div>
          )}

          <div className="recipe-add-bar">
            <select
              className="select-input recipe-add-select"
              aria-label={isPreLogin ? '选择要添加的登录前步骤类型' : '选择要添加的步骤类型'}
              value={newStepType}
              onChange={(e) => setNewStepType(e.target.value as RecipeStepType)}
              data-testid={`select-new-${prefix}-step`}
            >
              {availableMetas.map((meta) => (
                <option key={meta.type} value={meta.type}>
                  {meta.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-secondary recipe-add-btn"
              onClick={handleAddStep}
              data-testid={`btn-add-${prefix}-step`}
            >
              <Plus size={14} strokeWidth={2} />
              添加步骤
            </button>
            {steps.length > 0 && (
              <button
                type="button"
                className="btn-ghost"
                onClick={handleInsertTemplate}
                title={isPreLogin ? '替换为展开折叠登录区常用步骤' : '替换为口令确认弹窗常用步骤链'}
              >
                {isPreLogin ? '展开模板' : '口令模板'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
