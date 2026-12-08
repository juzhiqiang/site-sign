import type { RecipeStep, SiteRunStatus, StepLogEntry } from '../../shared/types'

export interface RecipeRuntimePort {
  goto(url: string, waitCf: boolean): Promise<void>
  wait(ms: number): Promise<void>
  click(selector?: string, text?: string): Promise<{ clicked: boolean; matchedLabel?: string }>
  fill(selector: string, value: string): Promise<{ filled: boolean; error?: string }>
  extractText?(selector: string, regex?: string): Promise<{ found: boolean; text?: string; error?: string }>
  writeClipboard?(text: string): void
  fetch(params: {
    url: string
    method: 'GET' | 'POST'
    headers?: Record<string, string>
    body?: string
    extractNewApiUserHeader?: boolean
  }): Promise<{ ok: boolean; status: number; bodyText: string; error?: string }>
  logout(): Promise<void>
  login(): Promise<'ok' | 'provider_auth_required' | string>
  readBodyText(): Promise<string>
  log(level: StepLogEntry['level'], phase: SiteRunStatus, message: string): void
}

export interface RecipeRunOutcome {
  status: 'success' | 'already_signed' | 'auth_required' | 'failed'
  message: string
}

export async function runRecipeSteps(
  steps: RecipeStep[],
  runtime: RecipeRuntimePort,
  options: {
    signal?: AbortSignal
    successKeywords?: string[]
    alreadySignedKeywords?: string[]
  } = {}
): Promise<RecipeRunOutcome> {
  if (steps.length === 0) {
    return { status: 'failed', message: '未配置任何 Recipe 执行步骤' }
  }

  let lastMessage = '已完成自定义步骤链'
  let lastFetchBody = ''
  const vars: Record<string, string> = {}

  const interpolate = (template: string): string =>
    template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) =>
      Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match
    )

  for (let i = 0; i < steps.length; i += 1) {
    if (options.signal?.aborted) {
      throw new Error('CANCELLED')
    }
    const step = steps[i]
    const label = `[步骤 ${i + 1}/${steps.length}]`

    switch (step.type) {
      case 'goto': {
        runtime.log('info', 'navigating', `${label} 访问 ${step.url}`)
        await runtime.goto(step.url, step.waitCf !== false)
        break
      }
      case 'wait': {
        const ms = Math.min(Math.max(0, step.ms), 15_000)
        runtime.log('info', 'checking_in', `${label} 等待 ${ms}ms`)
        await runtime.wait(ms)
        break
      }
      case 'click': {
        const res = await runtime.click(step.selector, step.text)
        if (!res.clicked) {
          if (step.optional) {
            runtime.log('info', 'checking_in', `${label} 可选按钮未出现，已跳过`)
            break
          }
          return {
            status: 'failed',
            message: `${label} 未找到点击目标 (${step.selector || step.text || 'unknown'})`
          }
        }
        runtime.log('info', 'checking_in', `${label} 已点击「${res.matchedLabel || step.text || step.selector}」`)
        break
      }
      case 'extract_text': {
        if (!runtime.extractText) {
          return { status: 'failed', message: `${label} 当前运行环境不支持 extract_text` }
        }
        const res = await runtime.extractText(step.selector, step.regex)
        if (!res.found || !res.text) {
          return {
            status: 'failed',
            message: `${label} 提取文案失败 (${step.selector}): ${res.error || '未找到文本'}`
          }
        }
        const varName = step.saveAs?.trim() || 'copied'
        vars[varName] = res.text
        if (step.copyToClipboard && runtime.writeClipboard) {
          runtime.writeClipboard(res.text)
        }
        runtime.log(
          'info',
          'checking_in',
          `${label} 已提取文案存入 {{${varName}}}: ${res.text.slice(0, 48)}${res.text.length > 48 ? '…' : ''}`
        )
        break
      }
      case 'fill': {
        const resolvedValue = interpolate(step.value)
        const res = await runtime.fill(step.selector, resolvedValue)
        if (!res.filled) {
          return {
            status: 'failed',
            message: `${label} 填充输入框失败 (${step.selector}): ${res.error || '未找到元素'}`
          }
        }
        runtime.log('info', 'checking_in', `${label} 已填充字段 ${step.selector}`)
        break
      }
      case 'fetch': {
        const resolvedBody = step.body ? interpolate(step.body) : undefined
        const res = await runtime.fetch({
          url: step.url,
          method: step.method ?? 'POST',
          headers: step.headers,
          body: resolvedBody,
          extractNewApiUserHeader: step.extractNewApiUserHeader
        })
        lastFetchBody = res.bodyText
        runtime.log('info', 'checking_in', `${label} 接口 ${step.url} 响应 HTTP ${res.status}`)
        const lower = res.bodyText.toLowerCase()
        const alreadyKw = (options.alreadySignedKeywords ?? []).find((k) =>
          lower.includes(k.toLowerCase())
        )
        if (alreadyKw) {
          return { status: 'already_signed', message: `今日已签到 (${alreadyKw})` }
        }
        if (!res.ok) {
          return {
            status: 'failed',
            message: `${label} 接口返回异常 (HTTP ${res.status}): ${res.error || res.bodyText.slice(0, 120)}`
          }
        }
        lastMessage = `接口签到成功 (HTTP ${res.status})`
        break
      }
      case 'logout': {
        runtime.log('info', 'logging_in', `${label} 执行退登清理`)
        await runtime.logout()
        break
      }
      case 'login': {
        runtime.log('info', 'logging_in', `${label} 执行登录流程`)
        const outcome = await runtime.login()
        if (outcome === 'provider_auth_required') {
          return { status: 'auth_required', message: '基础身份会话已失效，请重新登录' }
        }
        if (outcome !== 'ok') {
          return { status: 'failed', message: outcome }
        }
        lastMessage = '已完成登录步骤'
        break
      }
      case 'assert_text': {
        const text = `${await runtime.readBodyText()}\n${lastFetchBody}`.toLowerCase()
        const matched = step.keywords.find((k) => k && text.includes(k.toLowerCase()))
        if (!matched) {
          return {
            status: 'failed',
            message: `${label} 未命中预期关键词 (${step.keywords.join(', ')})`
          }
        }
        runtime.log('info', 'checking_in', `${label} 校验通过 (命中: ${matched})`)
        lastMessage = `步骤校验通过 (${matched})`
        break
      }
    }
  }

  return { status: 'success', message: lastMessage }
}
