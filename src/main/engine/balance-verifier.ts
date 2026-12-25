import type { BrowserWindow, Session, WebContents } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import { evaluateCheckinResponse, readJsonPath } from '../../shared/result-utils'
import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import { resolveSameOriginHttpUrl } from '../../shared/site-utils'
import type { BalanceSnapshot, BalanceVerifyRule } from '../../shared/types'
import { executePageContextFetch, withRequestDeadline } from './dom-helpers'
import { SHADOW_DOM_QUERY_HELPER_JS } from './dom-scripts'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'

export function parseNumericText(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(/,/g, '')
  const match = cleaned.match(/-?\d+(?:\.\d+)?/)
  if (!match) return undefined
  const num = Number(match[0])
  return Number.isFinite(num) ? num : undefined
}

export function extractJsonPathNumber(payload: unknown, jsonPath?: string): number | undefined {
  if (!jsonPath || !jsonPath.trim()) {
    return parseNumericText(payload)
  }
  return parseNumericText(readJsonPath(payload, jsonPath))
}

export function normalizeBalanceValue(raw: number, divisor?: number): number {
  const effective = divisor && divisor > 0 ? raw / divisor : raw
  return Number(effective.toFixed(4))
}

export interface BalanceDeltaEvaluation {
  snapshot: BalanceSnapshot
  verified: boolean
  summary: string
}

export function computeBalanceDelta(
  before: number | undefined,
  after: number | undefined,
  rule: BalanceVerifyRule
): BalanceDeltaEvaluation {
  const unit = rule.unitLabel?.trim() || ''
  before = Number.isFinite(before) ? before : undefined
  after = Number.isFinite(after) ? after : undefined
  const unitSuffix = unit ? ` ${unit}` : ''

  if (before === undefined && after === undefined) {
    return {
      snapshot: { unit: unit || undefined },
      verified: !rule.requirePositiveDelta,
      summary: '未能读取签到前后余额'
    }
  }

  if (before !== undefined && after !== undefined) {
    const delta = Number((after - before).toFixed(4))
    const sign = delta > 0 ? '+' : ''
    const summary = `余额 ${before} -> ${after}${unitSuffix} (${sign}${delta}${unitSuffix})`
    const verified = rule.requirePositiveDelta ? delta > 0 : true
    return {
      snapshot: { before, after, delta, unit: unit || undefined },
      verified,
      summary
    }
  }

  const single = after ?? before
  return {
    snapshot: { before, after, unit: unit || undefined },
    verified: !rule.requirePositiveDelta,
    summary: `当前余额 ${single}${unitSuffix}`
  }
}

export async function readBalanceFromWindow(
  win: BrowserWindow,
  rule: BalanceVerifyRule,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<number | undefined> {
  if (signal?.aborted) throw new Error('CANCELLED')
  if (!rule.enabled || win.isDestroyed()) return undefined

  if (rule.mode === 'fetch_json' && rule.url) {
    const res = await executePageContextFetch(win, {
      url: rule.url,
      readOnly: true,
      method: rule.method ?? 'GET',
      signal,
      timeoutMs,
      extractNewApiUserHeader: rule.extractNewApiUserHeader
    })
    if (!res.ok || evaluateCheckinResponse(res).status === 'failed') return undefined
    try {
      const json = JSON.parse(res.bodyText) as unknown
      const raw = extractJsonPathNumber(json, rule.jsonPath)
      if (raw === undefined) return undefined
      return normalizeBalanceValue(raw, rule.unitDivisor)
    } catch {
      return undefined
    }
  }

  if (rule.mode === 'dom_selector' && rule.selector) {
    return (await readDomBalance(win.webContents, rule.selector, rule.unitDivisor, signal)).amount
  }
  return undefined
}

export function parseSingleAmount(text: string, divisor?: number) {
  const numbers = text.match(/-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g)
  const raw = numbers?.length === 1 ? parseNumericText(numbers[0]) : undefined
  return raw === undefined ? undefined : normalizeBalanceValue(raw, divisor)
}

// Count across all eligible frames, including open shadow roots, just like the picker.
export async function readDomBalance(
  wc: WebContents,
  selector: string,
  divisor?: number,
  signal?: AbortSignal
): Promise<{ matches: number; amount?: number }> {
  const parsed = parseIframeSelector(selector)
  const frames = orderFramesForSelector(getInteractableFrames(wc), parsed)
  const script = `(() => {
    ${SHADOW_DOM_QUERY_HELPER_JS}
    const nodes=querySelectorAllDeep(${JSON.stringify(parsed.innerSelector)},document);
    if(nodes.length!==1)return {count:nodes.length};
    const node=nodes[0];
    const text=node.matches('input,textarea,select') || node.isContentEditable?'':(node.innerText||node.textContent||'').trim();
    return {count:1,text:text.length<=256?text:''};
  })()`
  let matches = 0
  let amount: number | undefined
  for (const frame of frames) {
    if (signal?.aborted) throw new Error('CANCELLED')
    const result = await raceWithAbort(
      safeExecuteInFrame<{ count: number; text?: string }>(frame, script),
      signal
    )
    if (!result || !Number.isSafeInteger(result.count) || result.count < 0) return { matches: 0 }
    matches += result.count
    if (matches > 1) return { matches }
    if (result.count === 1 && result.text) {
      amount = parseSingleAmount(result.text, divisor)
    }
  }
  return { matches, amount }
}

/**
 * Direct HTTP balance lookup via Electron session.fetch (used by L3 direct HTTP fast-path).
 * Returns undefined on any auth/CF/network error so callers can seamlessly fall back to BrowserWindow.
 */
export async function readBalanceDirectHttp(
  ses: Session,
  baseUrl: string,
  rule: BalanceVerifyRule,
  cachedNewApiUserId?: string,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<number | undefined> {
  if (signal?.aborted) throw new Error('CANCELLED')
  if (!rule.enabled || rule.mode !== 'fetch_json' || !rule.url) return undefined
  if (rule.extractNewApiUserHeader && !cachedNewApiUserId) return undefined

  const parsedUrl = resolveSameOriginHttpUrl(rule.url, baseUrl)
  if (!parsedUrl) return undefined
  const resolvedUrl = parsedUrl.href

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*'
    }
    if (rule.extractNewApiUserHeader && cachedNewApiUserId) {
      headers['New-Api-User'] = cachedNewApiUserId
    }
    const text = await withRequestDeadline(
      async (requestSignal) => {
        const res = await ses.fetch(resolvedUrl, {
          method: rule.method ?? 'GET',
          headers,
          redirect: 'error',
          cache: 'no-store',
          signal: requestSignal
        })
        if (!res.ok) return undefined
        const bodyText = await res.text()
        return evaluateCheckinResponse({ ok: true, status: res.status, bodyText }).status ===
          'failed'
          ? undefined
          : bodyText
      },
      signal,
      timeoutMs
    )
    if (text === undefined) return undefined
    const json = JSON.parse(text) as unknown
    const raw = extractJsonPathNumber(json, rule.jsonPath)
    if (raw === undefined) return undefined
    return normalizeBalanceValue(raw, rule.unitDivisor)
  } catch {
    if (signal?.aborted) throw new Error('CANCELLED')
    return undefined
  }
}
