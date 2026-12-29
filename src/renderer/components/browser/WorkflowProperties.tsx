import { useState } from 'react'
import { splitIframeSelector } from '../../../shared/selector-utils'
import { ArrowDown, ArrowUp, Crosshair, Trash2 } from 'lucide-react'
import {
  actionNames,
  checksText,
  flows,
  flowNames,
  hasTarget,
  requiresProofText,
  workflowTimeoutMs,
  type FlowName,
  type WorkflowAction,
  type WorkflowStep
} from '../../../shared/workflows'

export function changeAction(
  action: WorkflowAction,
  flow: FlowName,
  url: string,
  old?: WorkflowStep
): WorkflowStep {
  const name = old && old.name !== actionNames[old.action] ? old.name : actionNames[action]
  const step: WorkflowStep = {
    id: old?.id ?? crypto.randomUUID(),
    name,
    action,
    disabled: old?.disabled,
    position: old?.position,
    to: old?.to
  }
  if (hasTarget(action)) {
    step.selector = old?.selector ?? ''
    step.frameScope = old?.frameScope ?? (old?.selector ? undefined : 'exact')
  }
  if (action === 'goto') step.url = url
  if (action === 'wait') step.ms = 500
  if (action === 'call') step.flow = flow === 'login' ? 'balance' : 'login'
  if (action === 'extract') step.variable = 'value'
  return step
}

interface Props {
  list: WorkflowStep[]
  index: number
  flow: FlowName
  url: string
  repick?: () => void
  preview?: () => void
  patch: (step: WorkflowStep) => void
  remove: () => void
  move: (from: number, to: number) => void
}
export function WorkflowProperties({
  list,
  index,
  flow,
  url,
  repick,
  preview,
  patch,
  remove,
  move
}: Props) {
  const [adjusted, setAdjusted] = useState<{ id: string; seconds: number }>()
  const step = list[index]
  if (!step)
    return (
      <div className="wf-empty">
        <strong>步骤属性</strong>
        <p>选择步骤后，可以设置操作、判断条件和执行顺序。</p>
      </div>
    )
  const update = (delta: Partial<WorkflowStep>) => patch({ ...step, ...delta })
  const jump = (label: string, key: 'to' | 'otherwise') => (
    <label>
      {label}
      <select
        aria-label={label}
        value={step[key] === null ? ':end' : (step[key] ?? '')}
        onChange={(e) =>
          update({ [key]: e.target.value === ':end' ? null : e.target.value || undefined })
        }
      >
        <option value="">下一步</option>
        {list.map((s, i) =>
          i > index || s.id === step[key] ? (
            <option key={s.id} value={s.id}>
              {i + 1} · {s.name}
            </option>
          ) : null
        )}
        <option value=":end">结束当前路径</option>
      </select>
    </label>
  )
  const a = step.action
  return (
    <>
      <div className="wf-row">
        <strong>步骤 {index + 1}</strong>
        <button
          className="btn-icon-ghost"
          title="上移"
          aria-label="上移步骤"
          disabled={!index}
          onClick={() => move(index, index - 1)}
        >
          <ArrowUp size={15} />
        </button>
        <button
          className="btn-icon-ghost"
          title="下移"
          aria-label="下移步骤"
          disabled={index === list.length - 1}
          onClick={() => move(index, index + 1)}
        >
          <ArrowDown size={15} />
        </button>
        <button className="btn-icon-ghost" title="删除" aria-label="删除步骤" onClick={remove}>
          <Trash2 size={15} />
        </button>
      </div>
      <label>
        步骤名称
        <input
          maxLength={100}
          value={step.name}
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>
      <label>
        步骤操作
        <select
          value={a}
          onChange={(e) => patch(changeAction(e.target.value as WorkflowAction, flow, url, step))}
        >
          {Object.entries(actionNames).map(([value, title]) => (
            <option key={value} value={value}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {a === 'branch' && (
        <label>
          判断方式
          <select
            value={step.condition ?? 'element'}
            onChange={(e) =>
              update({ condition: e.target.value === 'popup' ? 'popup' : undefined })
            }
          >
            <option value="element">元素或文字匹配</option>
            <option value="popup">弹窗是否出现</option>
          </select>
        </label>
      )}
      {hasTarget(a) && (
        <>
          <label>
            目标元素
            <input
              aria-label="目标元素"
              placeholder="请标记网页元素"
              value={step.selector ?? ''}
              onChange={(e) => update({ selector: e.target.value })}
            />
          </label>
          <div className="wf-row">
            <button className="btn-secondary" disabled={!repick} onClick={repick}>
              <Crosshair size={14} />
              重新标记
            </button>
            <button
              className="btn-secondary"
              data-testid="workflow-preview"
              disabled={!preview || !step.selector?.trim()}
              onClick={preview}
            >
              高亮目标
            </button>
          </div>
          <p>
            {splitIframeSelector(step.selector).frames.length
              ? '仅在指定的嵌入页内查找'
              : step.frameScope === 'exact' || step.condition === 'popup'
                ? '仅在主页面查找'
                : '沿用旧版同源搜索，重新标记可限定页面'}
          </p>
        </>
      )}
      {a === 'goto' && (
        <label>
          本站网址
          <input value={step.url ?? ''} onChange={(e) => update({ url: e.target.value })} />
        </label>
      )}
      {a === 'call' && (
        <label>
          调用哪个流程
          <select value={step.flow} onChange={(e) => update({ flow: e.target.value as FlowName })}>
            {flows
              .filter((f) => f !== flow)
              .map((f) => (
                <option key={f} value={f}>
                  {flowNames[f]}
                </option>
              ))}
          </select>
        </label>
      )}
      {checksText(a) && (
        <label>
          包含文字
          <input
            value={step.text ?? ''}
            aria-required={requiresProofText(a)}
            placeholder={requiresProofText(a) ? '必填，例如已签到' : '留空只判断元素'}
            onChange={(e) => update({ text: e.target.value })}
          />
        </label>
      )}
      {requiresProofText(a) && <p>必须填写状态文字，只有一个可见目标符合时才确认。</p>}
      {(a === 'fill' || a === 'select') && (
        <label>
          {a === 'select' ? '选项文字或值' : '普通文本，请勿填写密码'}
          <input
            value={step.text ?? ''}
            placeholder="可引用 {{value}}"
            onChange={(e) => update({ text: e.target.value })}
          />
        </label>
      )}
      {a === 'extract' && (
        <label>
          保存为变量
          <input
            value={step.variable ?? ''}
            onChange={(e) => update({ variable: e.target.value })}
          />
        </label>
      )}
      {a === 'wait' && (
        <label>
          等待毫秒数
          <input
            type="number"
            min={1}
            max={300000}
            value={step.ms ?? ''}
            onChange={(e) => update({ ms: Number(e.target.value) })}
          />
        </label>
      )}
      {a === 'password' && <p>使用当前账号已保存的密码。此处只记录密码框的位置。</p>}
      {a === 'submit' && <p>这是实际提交。请在后续步骤标记签到成功的依据。</p>}
      {a === 'click' && flow === 'checkin' && <p>领取按钮请选「提交签到」，以防重复领取。</p>}
      {a === 'manual' && <p>请标记人工操作完成后出现的元素。运行时将打开页面等待你处理。</p>}
      {a === 'branch' && (
        <p>
          {step.condition === 'popup'
            ? '请标记弹窗内固定可见的标题或关闭按钮。出现时走「满足」，超时未出现走「不满足」，可连接到打开弹窗的步骤。'
            : '找到符合条件的元素立即走「满足」。等到超时仍未命中才走「不满足」。'}
        </p>
      )}
      {a === 'branch' ? (
        <div className="wf-paths">
          {jump('满足时前往', 'to')}
          {jump('不满足时前往', 'otherwise')}
        </div>
      ) : (
        !['signed', 'end', 'fail'].includes(a) && jump('完成后前往', 'to')
      )}
      {(hasTarget(a) || a === 'goto' || a === 'refresh') && (
        <div className="wf-pair">
          <label>
            超时 (秒)
            <input
              type="number"
              min={0.1}
              max={300}
              step={0.001}
              title="0.1 至 300 秒，1 秒等于 1000 毫秒"
              placeholder={String(workflowTimeoutMs(a) / 1000)}
              value={step.timeout === undefined ? '' : step.timeout / 1000}
              onChange={(e) => {
                setAdjusted(undefined)
                update({
                  timeout: e.target.value ? Math.round(Number(e.target.value) * 1000) : undefined
                })
              }}
              onBlur={() => {
                if (step.timeout === undefined) return
                const timeout = Math.min(300000, Math.max(100, step.timeout))
                if (timeout !== step.timeout) {
                  update({ timeout })
                  setAdjusted({ id: step.id, seconds: timeout / 1000 })
                }
              }}
            />
          </label>
          <label>
            重试次数
            <input
              type="number"
              min={0}
              max={3}
              value={step.retries ?? 0}
              onChange={(e) => update({ retries: Number(e.target.value) })}
            />
          </label>
        </div>
      )}
      {(hasTarget(a) || a === 'goto' || a === 'refresh') && (
        <p role="status">
          {adjusted?.id === step.id && step.timeout === adjusted.seconds * 1000
            ? `超时已调整为 ${adjusted.seconds} 秒`
            : '超时范围 0.1 至 300 秒，1 秒等于 1000 毫秒。'}
        </p>
      )}
      <label className="wf-enable">
        <input
          type="checkbox"
          checked={!step.disabled}
          onChange={(e) => update({ disabled: !e.target.checked })}
        />
        启用步骤
      </label>
    </>
  )
}
