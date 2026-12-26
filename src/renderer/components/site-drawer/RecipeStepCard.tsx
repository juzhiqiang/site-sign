import { memo } from 'react'
import { ArrowDown, ArrowUp, Copy, Trash2 } from 'lucide-react'
import type { RecipeStepMeta, RecipeStepType } from '../../../shared/recipe-utils'
import type { RecipeStep } from '../../../shared/types'
import { joinKeywords, splitKeywords } from './form-model'

interface RecipeStepCardProps {
  step: RecipeStep
  index: number
  total: number
  isPreLogin: boolean
  prefix: string
  availableMetas: ReadonlyArray<RecipeStepMeta>
  onChangeType: (index: number, nextType: RecipeStepType) => void
  onUpdate: (index: number, nextStep: RecipeStep) => void
  onMove: (index: number, direction: -1 | 1) => void
  onDuplicate: (index: number) => void
  onDelete: (index: number) => void
}

export const RecipeStepCard = memo(function RecipeStepCard({
  step,
  index,
  total,
  isPreLogin,
  prefix,
  availableMetas,
  onChangeType,
  onUpdate,
  onMove,
  onDuplicate,
  onDelete
}: RecipeStepCardProps) {
  return (
    <div className="recipe-step-card" data-testid={`${prefix}-step-card`}>
      <div className="recipe-step-head">
        <div className="recipe-step-head-left">
          <span className="recipe-step-index tabular">#{index + 1}</span>
          <select
            className="select-input recipe-step-type-select"
            aria-label={`${isPreLogin ? '登录前' : ''}第 ${index + 1} 步操作类型`}
            value={step.type}
            onChange={(e) => onChangeType(index, e.target.value as RecipeStepType)}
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
            disabled={index === 0}
            onClick={() => onMove(index, -1)}
            aria-label={`上移第 ${index + 1} 步`}
            title="上移"
          >
            <ArrowUp size={14} strokeWidth={2} />
          </button>
          <button
            type="button"
            className="btn-ghost recipe-icon-btn"
            disabled={index === total - 1}
            onClick={() => onMove(index, 1)}
            aria-label={`下移第 ${index + 1} 步`}
            title="下移"
          >
            <ArrowDown size={14} strokeWidth={2} />
          </button>
          <button
            type="button"
            className="btn-ghost recipe-icon-btn"
            onClick={() => onDuplicate(index)}
            aria-label={`复制第 ${index + 1} 步`}
            title="复制步骤"
          >
            <Copy size={14} strokeWidth={2} />
          </button>
          <button
            type="button"
            className="btn-ghost btn-ghost-danger recipe-icon-btn"
            onClick={() => onDelete(index)}
            aria-label={`删除第 ${index + 1} 步`}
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
                onUpdate(index, {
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
                onUpdate(index, {
                  ...step,
                  selector: e.target.value || undefined
                })
              }
              placeholder="CSS 选择器（优先，可选）"
            />
          </div>
          <details>
            <summary>备用定位与条件</summary>
            <textarea
              className="text-input"
              aria-label="备用选择器"
              placeholder="每行一个备用选择器，最多 8 个"
              value={step.alternatives?.join('\n') ?? ''}
              onChange={(e) =>
                onUpdate(index, {
                  ...step,
                  alternatives: e.target.value ? e.target.value.split('\n') : undefined
                })
              }
            />
            {!isPreLogin && (
              <input
                className="text-input"
                aria-label="已签状态选择器"
                placeholder="此元素文字等于已签提示时，结束签到"
                value={step.signedSelector ?? ''}
                onChange={(e) =>
                  onUpdate(index, { ...step, signedSelector: e.target.value || undefined })
                }
              />
            )}
          </details>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(step.optional)}
              onChange={(e) =>
                onUpdate(index, {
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
              onChange={(e) => onUpdate(index, { ...step, selector: e.target.value })}
              placeholder="目标 CSS 选择器（如 .modal code）"
            />
            <input
              className="text-input mono-input"
              value={step.saveAs ?? ''}
              onChange={(e) =>
                onUpdate(index, {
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
                onUpdate(index, {
                  ...step,
                  regex: e.target.value || undefined
                })
              }
              placeholder="可选正则提取（如 口令[:：]\s*(\S+)）"
            />
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(step.copyToClipboard)}
                onChange={(e) =>
                  onUpdate(index, {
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
            onChange={(e) => onUpdate(index, { ...step, selector: e.target.value })}
            placeholder="输入框 CSS 选择器"
          />
          <input
            className="text-input mono-input"
            value={step.value}
            onChange={(e) => onUpdate(index, { ...step, value: e.target.value })}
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
              onUpdate(index, {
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
            onUpdate(index, {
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
            onChange={(e) => onUpdate(index, { ...step, url: e.target.value })}
            placeholder="跳转路径或完整 URL（如 /checkin）"
          />
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={step.waitCf !== false}
              onChange={(e) => onUpdate(index, { ...step, waitCf: e.target.checked })}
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
              onChange={(e) => onUpdate(index, { ...step, url: e.target.value })}
              placeholder="接口路径或 URL（如 /api/user/checkin）"
            />
            <select
              className="select-input"
              value={step.method ?? 'POST'}
              onChange={(e) =>
                onUpdate(index, {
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
              onUpdate(index, {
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
                onUpdate(index, {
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
        <span className="field-hint">按站点配置的认证模式自动执行一次 OAuth 或账号密码登录。</span>
      )}

      {step.type === 'run_workflow' && (
        <div className="field-row">
          <select
            className="select-input"
            aria-label="调用的账号流程"
            value={step.flow}
            onChange={(e) => onUpdate(index, { ...step, flow: e.target.value as typeof step.flow })}
          >
            <option value="login">登录流程</option>
            <option value="checkin">签到流程</option>
            <option value="balance">查余额流程</option>
          </select>
          <span className="field-hint">使用当前账号配置的流程，结果未验证时会停止后续动作。</span>
        </div>
      )}
    </div>
  )
})
