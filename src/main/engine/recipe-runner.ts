import type { WorkflowReport, FlowName } from '../../shared/workflows'
import type {
  JsonResponseAssertion,
  PreLoginStep,
  RecipeStep,
  SiteRunStatus,
  StepLogEntry,
  VerificationLevel
} from '../../shared/types'
import { evaluateCheckinResponse } from '../../shared/result-utils'
import { withRequestDeadline } from './dom-helpers'

export interface RecipeRuntimePort {
  goto(url: string, waitCf: boolean): Promise<void>
  wait(ms: number): Promise<void>
  click(
    selector?: string,
    text?: string,
    alternatives?: string[]
  ): Promise<{ clicked: boolean; ambiguous?: boolean; matchedLabel?: string }>
  fill(selector: string, value: string): Promise<{ filled: boolean; error?: string }>
  extractText?(
    selector: string,
    regex?: string
  ): Promise<{ found: boolean; text?: string; error?: string }>
  writeClipboard?(text: string): void
  fetch(params: {
    url: string
    method: 'GET' | 'POST'
    headers?: Record<string, string>
    body?: string
    extractNewApiUserHeader?: boolean
    signal?: AbortSignal
    timeoutMs?: number
  }): Promise<{ ok: boolean; status: number; bodyText: string; error?: string }>
  logout(): Promise<void>
  login(): Promise<'ok' | 'provider_auth_required' | string>
  runWorkflow?(flow: FlowName): Promise<WorkflowReport>
  readBodyText(): Promise<string>
  log(level: StepLogEntry['level'], phase: SiteRunStatus, message: string): void
}

export interface RecipeRunOutcome {
  status: 'need_manual' | 'success' | 'already_signed' | 'auth_required' | 'failed' | 'unverified'
  message: string
  verification?: VerificationLevel
  failureKind?: 'business' | 'http' | 'assertion'
}

async function waitForClick(
  step: Extract<RecipeStep, { type: 'click' }>,
  runtime: Pick<RecipeRuntimePort, 'click' | 'wait'>,
  signal?: AbortSignal,
  beforeAttempt?: () => Promise<boolean>
) {
  const deadline = Date.now() + 6000
  for (let i = 0; ; i++) {
    if (signal?.aborted) throw new Error('CANCELLED')
    if (await beforeAttempt?.())
      return { clicked: false, alreadySigned: true, ambiguous: false, matchedLabel: undefined }
    if (signal?.aborted) throw new Error('CANCELLED')
    const hit = await runtime.click(step.selector, step.text, step.alternatives)
    const remaining = deadline - Date.now()
    if (hit.clicked || hit.ambiguous || step.optional || remaining <= 0 || i >= 24) return hit
    await runtime.wait(Math.min(250, remaining))
  }
}

export async function runRecipeSteps(
  steps: RecipeStep[],
  runtime: RecipeRuntimePort,
  options: {
    signal?: AbortSignal
    successKeywords?: string[]
    alreadySignedKeywords?: string[]
    failureKeywords?: string[]
    responseAssertion?: JsonResponseAssertion
    timeoutMs?: number
  } = {}
): Promise<RecipeRunOutcome> {
  if (options.signal?.aborted) throw new Error('CANCELLED')
  if (steps.length === 0) {
    return {
      status: 'unverified',
      message: '未配置 Recipe 步骤及最终断言，结果未验证',
      verification: 'passive_unverified'
    }
  }

  let lastMessage = '已完成自定义步骤链'
  let lastFetchBody = ''
  let confirmed = false
  let baseline: string | undefined
  const freshText = async (keywords?: string[]) => {
    const text = await runtime.readBodyText()
    if (baseline === undefined) return text
    const before = baseline.toLowerCase(),
      after = text.toLowerCase()
    // A changing counter beside a static instruction is not a new confirmation.
    const evidence = [...(keywords ?? []), ...(options.failureKeywords ?? [])].filter((k) => {
      const key = k.trim().toLowerCase()
      return key && after.split(key).length > before.split(key).length
    })
    if (
      text !== baseline &&
      text.trimStart().startsWith('{') &&
      evaluateCheckinResponse({ ok: true, status: 200, bodyText: text }).failureKind === 'business'
    )
      return text
    return evidence.join('\n')
  }
  async function feedback(keywords?: string[]) {
    const end = Date.now() + 3000
    for (let i = 0; ; i++) {
      if (options.signal?.aborted) throw new Error('CANCELLED')
      const text = await freshText(keywords)
      if (
        baseline === undefined ||
        confirmed ||
        lastFetchBody ||
        !keywords?.length ||
        i >= 12 ||
        Date.now() >= end ||
        [...keywords, ...(options.failureKeywords ?? [])].some(
          (k) => k && text.toLowerCase().includes(k.toLowerCase())
        )
      )
        return text
      await runtime.wait(250)
    }
  }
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
    if (['goto', 'click', 'fill', 'fetch', 'logout', 'login'].includes(step.type)) {
      confirmed = false
      lastFetchBody = ''
    }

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
        let before = ''
        const res = await waitForClick(step, runtime, options.signal, async () => {
          before = await runtime.readBodyText()
          if (!step.signedSelector || !runtime.extractText) return false
          const marker = await runtime.extractText(step.signedSelector)
          return !!(
            marker.found &&
            options.alreadySignedKeywords?.some((k) => k.trim() && k.trim() === marker.text?.trim())
          )
        })
        if ('alreadySigned' in res && res.alreadySigned)
          return {
            status: 'already_signed',
            verification: 'action_verified',
            message: label + ' 今日已签'
          }
        if (res.ambiguous)
          return { status: 'need_manual', message: label + ' 多个候选目标，请手动确认' }
        if (res.clicked) baseline = before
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
        runtime.log(
          'info',
          'checking_in',
          `${label} 已点击「${res.matchedLabel || step.text || step.selector}」`
        )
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
        let res: Awaited<ReturnType<RecipeRuntimePort['fetch']>>
        try {
          res = await withRequestDeadline(
            (signal) =>
              runtime.fetch({
                url: step.url,
                method: step.method ?? 'POST',
                headers: step.headers,
                body: resolvedBody,
                signal,
                timeoutMs: options.timeoutMs,
                extractNewApiUserHeader: step.extractNewApiUserHeader
              }),
            options.signal,
            options.timeoutMs
          )
        } catch (error) {
          if (options.signal?.aborted) throw new Error('CANCELLED', { cause: error })
          return evaluateCheckinResponse(
            {
              ok: false,
              status: 0,
              bodyText: '',
              error: error instanceof Error ? error.message : String(error)
            },
            options
          )
        }
        if (options.signal?.aborted) throw new Error('CANCELLED')
        lastFetchBody = res.bodyText
        runtime.log('info', 'checking_in', `${label} 接口 ${step.url} 响应 HTTP ${res.status}`)
        const result = evaluateCheckinResponse(res, options)
        if (result.status === 'failed' || result.status === 'already_signed' || res.status === 0)
          return result
        confirmed = result.status === 'success'
        lastMessage = result.message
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
      case 'run_workflow': {
        if (!runtime.runWorkflow) {
          return { status: 'failed', message: `${label} 当前运行环境不支持调用账号流程` }
        }
        runtime.log('info', 'checking_in', `${label} 调用账号${step.flow}流程`)
        const result = await runtime.runWorkflow(step.flow)
        if (result.status === 'success') {
          confirmed = true
          lastMessage = result.message
          break
        }
        if (result.status === 'already_signed') {
          return {
            status: 'already_signed',
            message: result.message,
            verification: 'action_verified'
          }
        }
        if (result.status === 'completed' && step.flow !== 'checkin') {
          lastMessage = result.message
          break
        }
        if (result.status === 'cancelled') throw new Error('CANCELLED')
        if (result.status === 'unverified' || result.status === 'interrupted') {
          return {
            status: 'unverified',
            message: result.message,
            verification: 'passive_unverified'
          }
        }
        return { status: 'failed', message: result.message }
      }
      case 'assert_text': {
        const text = `${await feedback(step.keywords)}\n${lastFetchBody}`.toLowerCase()
        const failure = evaluateCheckinResponse(
          { ok: true, status: 200, bodyText: text },
          {
            failureKeywords: options.failureKeywords
          }
        )
        if (failure.status === 'failed') return failure
        const matched = step.keywords.find((k) => k && text.includes(k.toLowerCase()))
        if (!matched) {
          return {
            status: baseline !== undefined ? 'unverified' : 'failed',
            message: `${label} 未命中预期关键词 (${step.keywords.join(', ')})`
          }
        }
        runtime.log('info', 'checking_in', `${label} 校验通过 (命中: ${matched})`)
        lastMessage = `步骤校验通过 (${matched})`
        confirmed = true
        break
      }
    }
    if (options.signal?.aborted) throw new Error('CANCELLED')
  }

  const bodyText =
    baseline === undefined
      ? ''
      : await feedback([
          ...(options.successKeywords ?? []),
          ...(options.alreadySignedKeywords ?? [])
        ])
  if (options.signal?.aborted) throw new Error('CANCELLED')
  const final = evaluateCheckinResponse(
    { ok: true, status: 200, bodyText },
    {
      successKeywords: options.successKeywords,
      alreadySignedKeywords: options.alreadySignedKeywords,
      failureKeywords: options.failureKeywords
    }
  )
  if (final.status === 'failed' || final.status === 'already_signed') return final
  return confirmed
    ? { status: 'success', message: lastMessage, verification: 'action_verified' }
    : final
}

export type PreLoginRuntimePort = Pick<
  RecipeRuntimePort,
  'goto' | 'wait' | 'click' | 'extractText' | 'writeClipboard' | 'fill' | 'log'
>

export async function runPreLoginSteps(
  steps: PreLoginStep[],
  runtime: PreLoginRuntimePort,
  options: { signal?: AbortSignal } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (options.signal?.aborted) throw new Error('CANCELLED')
  if (steps.length === 0) return { ok: true }

  const vars: Record<string, string> = {}
  const interpolate = (template: string): string =>
    template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) =>
      Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match
    )

  for (let i = 0; i < steps.length; i += 1) {
    if (options.signal?.aborted) throw new Error('CANCELLED')
    const step = steps[i]
    const label = `[登录前步骤 ${i + 1}/${steps.length}]`

    switch (step.type) {
      case 'goto': {
        runtime.log('info', 'logging_in', `${label} 访问 ${step.url}`)
        await runtime.goto(step.url, step.waitCf !== false)
        break
      }
      case 'wait': {
        const ms = Math.min(Math.max(0, step.ms), 15_000)
        runtime.log('info', 'logging_in', `${label} 等待 ${ms}ms`)
        await runtime.wait(ms)
        break
      }
      case 'click': {
        const res = await waitForClick(step, runtime, options.signal)
        if (res.ambiguous) return { ok: false, error: label + ' 多个候选目标，请手动确认' }
        if (!res.clicked) {
          if (step.optional) {
            runtime.log('info', 'logging_in', `${label} 可选元素未出现，已跳过`)
            break
          }
          return {
            ok: false,
            error: `${label} 未找到点击目标 (${step.selector || step.text || 'unknown'})`
          }
        }
        runtime.log(
          'info',
          'logging_in',
          `${label} 已点击「${res.matchedLabel || step.text || step.selector}」`
        )
        break
      }
      case 'extract_text': {
        if (!runtime.extractText) {
          return { ok: false, error: `${label} 当前运行环境不支持 extract_text` }
        }
        const res = await runtime.extractText(step.selector, step.regex)
        if (!res.found || !res.text) {
          return {
            ok: false,
            error: `${label} 提取文案失败 (${step.selector}): ${res.error || '未找到文本'}`
          }
        }
        const varName = step.saveAs?.trim() || 'copied'
        vars[varName] = res.text
        if (step.copyToClipboard && runtime.writeClipboard) {
          runtime.writeClipboard(res.text)
        }
        runtime.log(
          'info',
          'logging_in',
          `${label} 已提取文案存入 {{${varName}}}: ${res.text.slice(0, 48)}${res.text.length > 48 ? '…' : ''}`
        )
        break
      }
      case 'fill': {
        const resolvedValue = interpolate(step.value)
        const res = await runtime.fill(step.selector, resolvedValue)
        if (!res.filled) {
          return {
            ok: false,
            error: `${label} 填充输入框失败 (${step.selector}): ${res.error || '未找到元素'}`
          }
        }
        runtime.log('info', 'logging_in', `${label} 已填充字段 ${step.selector}`)
        break
      }
    }

    if (options.signal?.aborted) throw new Error('CANCELLED')
  }

  return { ok: true }
}
