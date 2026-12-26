import type { PreLoginStep, RecipeStep } from './types'

export type RecipeStepType = RecipeStep['type']
export type PreLoginStepType = PreLoginStep['type']

export interface RecipeStepMeta {
  type: RecipeStepType
  label: string
  summary: string
}

export const RECIPE_STEP_METAS: RecipeStepMeta[] = [
  { type: 'click', label: '点击元素 (click)', summary: '按文本或 CSS 选择器点击按钮/链接' },
  {
    type: 'extract_text',
    label: '提取文本 (extract_text)',
    summary: '读取弹窗/页面文本并存入变量'
  },
  { type: 'fill', label: '填充输入 (fill)', summary: '向输入框填入文案或 {{copied}} 变量' },
  { type: 'wait', label: '等待延时 (wait)', summary: '等待指定毫秒后再执行下一步' },
  {
    type: 'assert_text',
    label: '断言关键词 (assert_text)',
    summary: '校验页面是否出现签到成功/已签文案'
  },
  { type: 'goto', label: '跳转页面 (goto)', summary: '导航到指定地址并可选等待 CF 通过' },
  { type: 'fetch', label: '页内请求 (fetch)', summary: '在当前页面上下文发送 GET/POST 请求' },
  { type: 'logout', label: '退出会话 (logout)', summary: '退出当前目标站会话以便重登' },
  { type: 'login', label: '执行登录 (login)', summary: '按站点认证模式触发自动登录' },
  {
    type: 'run_workflow',
    label: '调用账号流程 (run_workflow)',
    summary: '执行当前账号配置的登录、签到或查余额流程'
  }
]

const PRE_LOGIN_TYPE_ORDER: PreLoginStepType[] = ['click', 'wait', 'fill', 'extract_text', 'goto']

export const PRE_LOGIN_STEP_METAS: Array<{
  type: PreLoginStepType
  label: string
  summary: string
}> = PRE_LOGIN_TYPE_ORDER.map((type) => {
  const found = RECIPE_STEP_METAS.find((m) => m.type === type)!
  return { type, label: found.label, summary: found.summary }
})

const VALID_STEP_TYPES = new Set<string>(RECIPE_STEP_METAS.map((m) => m.type))
const VALID_PRE_LOGIN_STEP_TYPES = new Set<string>(PRE_LOGIN_TYPE_ORDER)

export const PRE_LOGIN_COLLAPSIBLE_TEMPLATE: PreLoginStep[] = [
  { type: 'click', text: '展开登录方式', optional: true },
  { type: 'wait', ms: 300 }
]

export function createDefaultPreLoginStep(type: PreLoginStepType): PreLoginStep {
  switch (type) {
    case 'click':
      return { type: 'click', text: '展开登录方式', optional: true }
    case 'wait':
      return { type: 'wait', ms: 300 }
    case 'fill':
      return { type: 'fill', selector: 'input[name="domain"]', value: '' }
    case 'extract_text':
      return { type: 'extract_text', selector: '.notice', saveAs: 'copied' }
    case 'goto':
      return { type: 'goto', url: '/login', waitCf: true }
  }
}

export function recipeStepsManageAuth(steps?: RecipeStep[]): boolean {
  if (!steps || steps.length === 0) return false
  return steps.some((step) => step.type === 'login' || step.type === 'logout')
}

export const PHRASE_MODAL_RECIPE_TEMPLATE: RecipeStep[] = [
  { type: 'click', text: '立即签到' },
  { type: 'wait', ms: 600 },
  {
    type: 'extract_text',
    selector: '.modal code',
    saveAs: 'copied',
    copyToClipboard: true
  },
  { type: 'fill', selector: '.modal input', value: '{{copied}}' },
  { type: 'wait', ms: 200 },
  { type: 'click', text: '确认签到' },
  { type: 'wait', ms: 1200 },
  { type: 'assert_text', keywords: ['签到成功', '已签到', '今日已签'] }
]

export function createDefaultRecipeStep(type: RecipeStepType): RecipeStep {
  switch (type) {
    case 'click':
      return { type: 'click', text: '签到' }
    case 'extract_text':
      return {
        type: 'extract_text',
        selector: '.modal code',
        saveAs: 'copied',
        copyToClipboard: true
      }
    case 'fill':
      return { type: 'fill', selector: '.modal input', value: '{{copied}}' }
    case 'wait':
      return { type: 'wait', ms: 600 }
    case 'assert_text':
      return { type: 'assert_text', keywords: ['签到成功', '已签到'] }
    case 'goto':
      return { type: 'goto', url: '/checkin', waitCf: true }
    case 'fetch':
      return {
        type: 'fetch',
        url: '/api/user/checkin',
        method: 'POST',
        extractNewApiUserHeader: true
      }
    case 'logout':
      return { type: 'logout' }
    case 'login':
      return { type: 'login' }
    case 'run_workflow':
      return { type: 'run_workflow', flow: 'checkin' }
  }
}

export function serializeRecipeSteps(steps: RecipeStep[]): string {
  if (steps.length === 0) return ''
  return JSON.stringify(steps, null, 2)
}

export function moveRecipeStep(
  steps: RecipeStep[],
  index: number,
  direction: -1 | 1
): RecipeStep[] {
  const target = index + direction
  if (index < 0 || index >= steps.length || target < 0 || target >= steps.length) {
    return steps
  }
  const next = [...steps]
  const [moved] = next.splice(index, 1)
  next.splice(target, 0, moved)
  return next
}

export function parseRecipeStepsJson(
  jsonText: string
): { ok: true; steps: RecipeStep[] } | { ok: false; error: string } {
  const trimmed = jsonText.trim()
  if (!trimmed) {
    return { ok: true, steps: [] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch {
    return { ok: false, error: '自定义步骤链 (steps) JSON 格式有误，请检查语法' }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: '自定义步骤链 (steps) 必须是合法 JSON 数组' }
  }
  const steps: RecipeStep[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `第 ${i + 1} 步必须是对象` }
    }
    const type = (item as { type?: unknown }).type
    if (typeof type !== 'string' || !VALID_STEP_TYPES.has(type)) {
      return { ok: false, error: `第 ${i + 1} 步包含未知类型 "${String(type ?? '')}"` }
    }
    steps.push(item as RecipeStep)
  }
  return { ok: true, steps }
}

export function parsePreLoginStepsJson(
  jsonText: string
): { ok: true; steps: PreLoginStep[] } | { ok: false; error: string } {
  const trimmed = jsonText.trim()
  if (!trimmed) {
    return { ok: true, steps: [] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch {
    return { ok: false, error: '登录前动作链 (preLoginSteps) JSON 格式有误，请检查语法' }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: '登录前动作链 (preLoginSteps) 必须是合法 JSON 数组' }
  }
  const steps: PreLoginStep[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `登录前第 ${i + 1} 步必须是对象` }
    }
    const type = (item as { type?: unknown }).type
    if (typeof type !== 'string' || !VALID_PRE_LOGIN_STEP_TYPES.has(type)) {
      return {
        ok: false,
        error: `登录前第 ${i + 1} 步不支持类型 "${String(type ?? '')}"（仅允许 click / wait / fill / extract_text / goto）`
      }
    }
    steps.push(item as PreLoginStep)
  }
  return { ok: true, steps }
}

export function validatePreLoginSteps(steps: PreLoginStep[]): string | null {
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (!VALID_PRE_LOGIN_STEP_TYPES.has(step.type)) {
      return `登录前第 ${i + 1} 步不支持类型 "${step.type}"`
    }
  }
  const err = validateRecipeSteps(steps)
  return err ? `登录前动作链：${err}` : null
}

export function validateRecipeSteps(steps: RecipeStep[]): string | null {
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    const n = i + 1
    switch (step.type) {
      case 'goto':
        if (!step.url?.trim()) return `第 ${n} 步 (goto) 必须填写跳转地址`
        break
      case 'wait':
        if (typeof step.ms !== 'number' || Number.isNaN(step.ms) || step.ms < 0) {
          return `第 ${n} 步 (wait) 的等待毫秒数必须为大于等于 0 的数字`
        }
        break
      case 'click':
        if (!step.selector?.trim() && !step.text?.trim()) {
          return `第 ${n} 步 (click) 至少填写按钮文本或 CSS 选择器之一`
        }
        break
      case 'extract_text':
        if (!step.selector?.trim()) return `第 ${n} 步 (extract_text) 必须填写目标 CSS 选择器`
        break
      case 'fill':
        if (!step.selector?.trim()) return `第 ${n} 步 (fill) 必须填写输入框 CSS 选择器`
        break
      case 'run_workflow':
        if (!['login', 'checkin', 'balance'].includes(step.flow))
          return `第 ${n} 步 (run_workflow) 流程类型无效`
        break
      case 'fetch':
        if (!step.url?.trim()) return `第 ${n} 步 (fetch) 必须填写请求接口路径或 URL`
        break
      case 'assert_text':
        if (!Array.isArray(step.keywords) || step.keywords.filter((k) => k.trim()).length === 0) {
          return `第 ${n} 步 (assert_text) 至少需要一个期望关键词`
        }
        break
      case 'logout':
      case 'login':
        break
    }
  }
  return null
}

export function recordingWarnings(steps: RecipeStep[], hasConfirmation = false) {
  const seen = new Set<string>()
  const warnings: string[] = []
  for (const [i, step] of steps.entries()) {
    const label = '第 ' + (i + 1) + ' 步'
    if (step.type === 'wait') warnings.push(label + ' 固定等待，可尝试改用目标自动等待')
    if (step.type !== 'click') continue
    const key = step.selector || step.text
    if (!key) continue
    if (/:nth-|[a-f0-9]{8}|_r_|:r\w+:|\d{5,}/i.test(key))
      warnings.push(label + ' 定位可能随页面变化')
    if (seen.has(key)) warnings.push(label + ' 重复目标，请检查是否重复提交')
    seen.add(key)
  }
  if (
    steps.length &&
    !hasConfirmation &&
    !steps.some((s) => s.type === 'assert_text' || s.type === 'fetch')
  )
    warnings.push('请检查成功提示、今日已签提示或验账规则')
  return warnings
}
