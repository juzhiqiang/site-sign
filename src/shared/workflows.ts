import { resolveSameOriginHttpUrl } from './site-utils'
import { isRecord } from './validation-utils'
import type { BalanceSnapshot } from './types'
import type { RecipeStep } from './types'

export const flowNames = { login: '登录', checkin: '签到', balance: '查余额' }
export type FlowName = keyof typeof flowNames
export const flows: FlowName[] = ['login', 'checkin', 'balance']
export const actionNames = {
  goto: '打开网址',
  refresh: '刷新页面',
  click: '点击元素',
  submit: '提交签到',
  username: '填写当前账号',
  password: '填写已存密码',
  fill: '填写普通文本',
  select: '选择下拉项',
  check: '勾选',
  uncheck: '取消勾选',
  hover: '悬停',
  scroll: '滚动到元素',
  wait: '等待时间',
  visible: '等待出现',
  gone: '等待消失',
  manual: '人工操作后等待标识',
  branch: '条件判断',
  call: '调用流程',
  balance: '读取余额',
  extract: '提取文字',
  success: '确认成功',
  signed: '今日已签',
  fail: '标记失败',
  end: '结束流程'
}
export type WorkflowAction = keyof typeof actionNames
export interface WorkflowStep {
  id: string
  name: string
  action: WorkflowAction
  disabled?: boolean
  selector?: string
  text?: string
  url?: string
  ms?: number
  timeout?: number
  retries?: number
  flow?: FlowName
  to?: string
  otherwise?: string
  variable?: string
}

export function workflowStepsFromRecording(recorded: RecipeStep[]): WorkflowStep[] {
  const result: WorkflowStep[] = []
  for (const step of recorded) {
    if (step.type === 'click') {
      result.push({
        id: crypto.randomUUID(),
        name: step.text || '点击元素',
        action: 'click',
        selector: step.selector
      })
    } else if (step.type === 'wait')
      result.push({
        id: crypto.randomUUID(),
        name: '等待 ' + step.ms + ' 毫秒',
        action: 'wait',
        ms: step.ms
      })
  }
  return result
}
export type WorkflowSet = Record<FlowName, WorkflowStep[]> & { mode: 'builtin' | 'custom' }
export interface WorkflowRun {
  flow: FlowName
  startId?: string
  single?: boolean
}
export interface WorkflowReport {
  status:
    | 'success'
    | 'already_signed'
    | 'unverified'
    | 'interrupted'
    | 'failed'
    | 'cancelled'
    | 'completed'
  message: string
  submitted: boolean
  balance?: BalanceSnapshot
  trace: string[]
}
export function emptyWorkflows(): WorkflowSet {
  return { mode: 'builtin', login: [], checkin: [], balance: [] }
}
export function hasTarget(action: WorkflowAction) {
  return !['goto', 'refresh', 'wait', 'call', 'fail', 'end'].includes(action)
}
export function checksText(action: WorkflowAction) {
  return ['visible', 'gone', 'manual', 'branch', 'success', 'signed'].includes(action)
}
function token(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v)
}
function string(v: unknown, max: number): v is string {
  return typeof v === 'string' && !!v.trim() && v.length <= max
}
function integer(v: unknown, min: number, max: number) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
}

function validateStep(raw: unknown, base: string, where: string): asserts raw is WorkflowStep {
  if (
    !isRecord(raw) ||
    !token(raw.id) ||
    !string(raw.name, 100) ||
    !string(raw.action, 32) ||
    !Object.hasOwn(actionNames, raw.action)
  )
    throw Error(where + ' 请填写步骤名称并选择操作')
  const action = raw.action as WorkflowAction
  if (raw.timeout !== undefined && !integer(raw.timeout, 100, 300000))
    throw Error(where + ' 超时应为 0.1 至 300 秒')
  if (raw.retries !== undefined && !integer(raw.retries, 0, 3))
    throw Error(where + ' 重试次数应为 0 至 3 的整数')
  const allowed = ['id', 'name', 'action', 'disabled', 'timeout', 'retries', 'to']
  if (hasTarget(action)) allowed.push('selector')
  if (checksText(action) || action === 'fill' || action === 'select') allowed.push('text')
  if (action === 'branch') allowed.push('otherwise')
  if (action === 'goto') allowed.push('url')
  if (action === 'call') allowed.push('flow')
  if (action === 'wait') allowed.push('ms')
  if (action === 'extract') allowed.push('variable')
  if (
    Object.keys(raw).some((k) => !allowed.includes(k)) ||
    (raw.disabled !== undefined && typeof raw.disabled !== 'boolean') ||
    (raw.text !== undefined && (typeof raw.text !== 'string' || raw.text.length > 512))
  )
    throw Error(where + ' 属性无效，请检查步骤字段和内容')
  if (hasTarget(action) && !string(raw.selector, 8192)) throw Error(where + ' 请标记网页元素')
  if ((action === 'fill' || action === 'select') && !string(raw.text, 512))
    throw Error(where + ' 请填写内容')
  if (action === 'goto' && (!string(raw.url, 2048) || !resolveSameOriginHttpUrl(raw.url, base)))
    throw Error(where + ' 仅允许本站 HTTP(S) 地址')
  if (action === 'call' && !flows.includes(raw.flow as FlowName))
    throw Error(where + ' 请选择要调用的流程')
  if (action === 'wait' && !integer(raw.ms, 1, 300000))
    throw Error(where + ' 等待时间应为 1 至 300000 毫秒')
  if (action === 'extract' && !token(raw.variable))
    throw Error(where + ' 变量名支持英文、数字、下划线和短横线')
}

export function validateWorkflows(
  value: unknown,
  base: string,
  activating = true
): asserts value is WorkflowSet {
  if (
    !isRecord(value) ||
    !['builtin', 'custom'].includes(String(value.mode)) ||
    typeof value.mode !== 'string' ||
    Object.keys(value).some((k) => !['mode', ...flows].includes(k))
  )
    throw Error('自动化模式无效')
  for (const flow of flows) {
    const list = value[flow]
    if (!Array.isArray(list) || list.length > 100) throw Error(flowNames[flow] + '流程最多 100 步')
    const ids = new Set<string>()
    for (let i = list.length - 1; i >= 0; i--) {
      const s: unknown = list[i]
      const pos = flowNames[flow] + '第 ' + (i + 1) + ' 步'
      validateStep(s, base, pos)
      if (ids.has(s.id)) throw Error(pos + ' 编号重复')
      for (const id of [s.to, s.otherwise])
        if (id !== undefined && (!token(id) || !ids.has(id)))
          throw Error(pos + ' 只能连接后续步骤，请检查分支')
      ids.add(s.id)
    }
  }
  const set = value as WorkflowSet
  const visit = (flow: FlowName, stack: FlowName[]) => {
    if (stack.includes(flow)) throw Error('禁止流程循环调用')
    for (const s of set[flow]) {
      if (s.disabled || s.action !== 'call' || !s.flow) continue
      if (!set[s.flow].some((t) => !t.disabled))
        throw Error(flowNames[s.flow] + '流程没有可执行步骤')
      visit(s.flow, [...stack, flow])
    }
  }
  for (const flow of flows) visit(flow, [])
  if (
    activating &&
    set.mode === 'custom' &&
    !set.checkin.some((s) => !s.disabled && ['success', 'signed'].includes(s.action))
  )
    throw Error('启用自定义模式前，请在签到流程标记成功或今日已签元素')
}

export function validStoredWorkflows(value: unknown, base: string) {
  try {
    validateWorkflows(value, base)
    return true
  } catch {
    return false
  }
}
