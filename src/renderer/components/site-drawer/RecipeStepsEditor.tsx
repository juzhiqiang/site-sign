import { useState } from 'react'
import { ArrowDown, ArrowUp, Code2, Copy, ListOrdered, Plus, Sparkles, Trash2 } from 'lucide-react'
import {
  PHRASE_MODAL_RECIPE_TEMPLATE,
  PRE_LOGIN_COLLAPSIBLE_TEMPLATE,
  PRE_LOGIN_STEP_METAS,
  RECIPE_STEP_METAS,
  createDefaultPreLoginStep,
  createDefaultRecipeStep,
  moveRecipeStep,
  parsePreLoginStepsJson,
  parseRecipeStepsJson,
  serializeRecipeSteps,
  type PreLoginStepType,
  type RecipeStepType
} from '../../../shared/recipe-utils'
import type { RecipeStep } from '../../../shared/types'
import { joinKeywords, splitKeywords } from './form-model'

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
    isPreLogin
      ? createDefaultPreLoginStep(type as PreLoginStepType)
      : createDefaultRecipeStep(type)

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
          {!parsed.ok && (
            <span className="field-hint recipe-error-text">{parsed.error}</span>
          )}
        </div>
      ) : !parsed.ok ? (
        <div className="action-banner danger" role="alert">
          <span>{parsed.error}</span>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setEditorMode('json')}
          >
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
                <div
                  key={idx}
                  className="recipe-step-card"
                  data-testid={`${prefix}-step-card`}
                >
                  <div className="recipe-step-head">
                    <div className="recipe-step-head-left">
                      <span className="recipe-step-index tabular">#{idx + 1}</span>
                      <select
                        className="select-input recipe-step-type-select"
                        aria-label={`${isPreLogin ? '登录前' : ''}第 ${idx + 1} 步操作类型`}
                        value={step.type}
                        onChange={(e) =>
                          handleTypeChange(idx, e.target.value as RecipeStepType)
                        }
                      >
                        {availableMetas.map((meta) => (
                          <option key={meta.type} value={meta.type}>
                            {meta.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="recipe-step-actions">
                      <button
                        type="button"
                        className="btn-ghost recipe-icon-btn"
                        disabled={idx === 0}
                        onClick={() => commitSteps(moveRecipeStep(steps, idx, -1))}
                        aria-label={`上移第 ${idx + 1} 步`}
                        title="上移"
                      >
                        <ArrowUp size={14} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        className="btn-ghost recipe-icon-btn"
                        disabled={idx === steps.length - 1}
                        onClick={() => commitSteps(moveRecipeStep(steps, idx, 1))}
                        aria-label={`下移第 ${idx + 1} 步`}
                        title="下移"
                      >
                        <ArrowDown size={14} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        className="btn-ghost recipe-icon-btn"
                        onClick={() => handleDuplicateStep(idx)}
                        aria-label={`复制第 ${idx + 1} 步`}
                        title="复制步骤"
                      >
                        <Copy size={14} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        className="btn-ghost btn-ghost-danger recipe-icon-btn"
                        onClick={() => commitSteps(steps.filter((_, i) => i !== idx))}
                        aria-label={`删除第 ${idx + 1} 步`}
                        title="删除步骤"
                      >
                        <Trash2 size={14} strokeWidth={2} />
                      </button>
                    </div>
                  </div>

                  {step.type === 'click' && (
                    <>
                      <div className="field-row">
                        <input
                          className="text-input"
                          value={step.text ?? ''}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              text: e.target.value || undefined
                            })
                          }
                          placeholder="按钮文本（如 立即签到）"
                        />
                        <input
                          className="text-input mono-input"
                          value={step.selector ?? ''}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              selector: e.target.value || undefined
                            })
                          }
                          placeholder="CSS 选择器（优先，可选）"
                        />
                      </div>
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={Boolean(step.optional)}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              optional: e.target.checked || undefined
                            })
                          }
                        />
                        <span>未找到该元素时跳过继续执行 (optional)</span>
                      </label>
                    </>
                  )}

                  {step.type === 'extract_text' && (
                    <>
                      <div className="field-row">
                        <input
                          className="text-input mono-input"
                          value={step.selector}
                          onChange={(e) =>
                            updateStepAt(idx, { ...step, selector: e.target.value })
                          }
                          placeholder="目标 CSS 选择器（如 .modal code）"
                        />
                        <input
                          className="text-input mono-input"
                          value={step.saveAs ?? ''}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              saveAs: e.target.value || undefined
                            })
                          }
                          placeholder="变量名（默认 copied）"
                        />
                      </div>
                      <div className="field-row">
                        <input
                          className="text-input mono-input"
                          value={step.regex ?? ''}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              regex: e.target.value || undefined
                            })
                          }
                          placeholder="可选正则提取（如 口令[:：]\\s*(\\S+)）"
                        />
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={Boolean(step.copyToClipboard)}
                            onChange={(e) =>
                              updateStepAt(idx, {
                                ...step,
                                copyToClipboard: e.target.checked || undefined
                              })
                            }
                          />
                          <span>同步复制到剪贴板</span>
                        </label>
                      </div>
                    </>
                  )}

                  {step.type === 'fill' && (
                    <div className="field-row">
                      <input
                        className="text-input mono-input"
                        value={step.selector}
                        onChange={(e) =>
                          updateStepAt(idx, { ...step, selector: e.target.value })
                        }
                        placeholder="输入框 CSS 选择器"
                      />
                      <input
                        className="text-input mono-input"
                        value={step.value}
                        onChange={(e) =>
                          updateStepAt(idx, { ...step, value: e.target.value })
                        }
                        placeholder="填入内容，支持 {{copied}} 变量"
                      />
                    </div>
                  )}

                  {step.type === 'wait' && (
                    <div className="field-row">
                      <input
                        type="number"
                        min={0}
                        max={30000}
                        step={100}
                        className="text-input tabular"
                        value={String(step.ms)}
                        onChange={(e) =>
                          updateStepAt(idx, {
                            ...step,
                            ms: Math.max(0, Number(e.target.value) || 0)
                          })
                        }
                        placeholder="毫秒数，例如 600"
                      />
                      <span className="field-hint" style={{ alignSelf: 'center' }}>
                        等待 {step.ms} ms 后执行下一步
                      </span>
                    </div>
                  )}

                  {step.type === 'assert_text' && (
                    <input
                      className="text-input"
                      value={joinKeywords(step.keywords)}
                      onChange={(e) =>
                        updateStepAt(idx, {
                          ...step,
                          keywords: splitKeywords(e.target.value)
                        })
                      }
                      placeholder="期望页面出现的关键词，逗号分隔（如 签到成功, 已签到）"
                    />
                  )}

                  {step.type === 'goto' && (
                    <>
                      <input
                        className="text-input mono-input"
                        value={step.url}
                        onChange={(e) =>
                          updateStepAt(idx, { ...step, url: e.target.value })
                        }
                        placeholder="跳转路径或完整 URL（如 /checkin）"
                      />
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={step.waitCf !== false}
                          onChange={(e) =>
                            updateStepAt(idx, { ...step, waitCf: e.target.checked })
                          }
                        />
                        <span>页面加载后等待 Cloudflare 安全检查通过</span>
                      </label>
                    </>
                  )}

                  {step.type === 'fetch' && (
                    <>
                      <div className="field-row">
                        <input
                          className="text-input mono-input"
                          value={step.url}
                          onChange={(e) =>
                            updateStepAt(idx, { ...step, url: e.target.value })
                          }
                          placeholder="接口路径或 URL（如 /api/user/checkin）"
                        />
                        <select
                          className="select-input"
                          value={step.method ?? 'POST'}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              method: e.target.value as 'GET' | 'POST'
                            })
                          }
                        >
                          <option value="POST">POST</option>
                          <option value="GET">GET</option>
                        </select>
                      </div>
                      <input
                        className="text-input mono-input"
                        value={step.body ?? ''}
                        onChange={(e) =>
                          updateStepAt(idx, {
                            ...step,
                            body: e.target.value || undefined
                          })
                        }
                        placeholder='可选请求体，支持 {{copied}}（如 {"code":"{{copied}}"}）'
                      />
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={Boolean(step.extractNewApiUserHeader)}
                          onChange={(e) =>
                            updateStepAt(idx, {
                              ...step,
                              extractNewApiUserHeader: e.target.checked || undefined
                            })
                          }
                        />
                        <span>自动附带 New-Api-User 请求头</span>
                      </label>
                    </>
                  )}

                  {step.type === 'logout' && (
                    <span className="field-hint">
                      执行站点退登规则并清理当前站会话 Cookie（保留 cf_clearance）。
                    </span>
                  )}

                  {step.type === 'login' && (
                    <span className="field-hint">
                      按站点配置的认证模式自动执行一次 OAuth 或账号密码登录。
                    </span>
                  )}
                </div>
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
                title={
                  isPreLogin ? '替换为展开折叠登录区常用步骤' : '替换为口令确认弹窗常用步骤链'
                }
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
