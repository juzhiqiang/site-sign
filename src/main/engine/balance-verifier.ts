import type { BrowserWindow, Session } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import type { BalanceSnapshot, BalanceVerifyRule } from '../../shared/types'
import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import { executePageContextFetch, withRequestDeadline } from './dom-helpers'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'
import { evaluateCheckinResponse, readJsonPath } from '../../shared/result-utils'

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
    const parsed = parseIframeSelector(rule.selector)
    const frames = orderFramesForSelector(getInteractableFrames(win.webContents), parsed)
    const sel = JSON.stringify(parsed.innerSelector)
    const script = `(() => {
      const sel = ${sel};
      if (!sel) return '';
      if (sel.includes('>>>')) {
        const segs = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
        let roots = [document];
        for (let i = 0; i < segs.length; i += 1) {
          const matched = [];
          for (const r of roots) {
            try { for (const node of r.querySelectorAll(segs[i])) matched.push(node); } catch {}
          }
          if (i === segs.length - 1) {
            const el = matched[0];
            return el ? (el.innerText || el.textContent || '').trim() : '';
          }
          roots = matched.map((h) => h && h.shadowRoot).filter(Boolean);
          if (roots.length === 0) return '';
        }
        return '';
      }
      const el = document.querySelector(sel);
      return el ? (el.innerText || el.textContent || '').trim() : '';
    })()`
    for (const frame of frames) {
      if (signal?.aborted) throw new Error('CANCELLED')
      const text = await raceWithAbort(safeExecuteInFrame<string>(frame, script), signal)
      if (!text) continue
      const raw = parseNumericText(text)
      if (raw !== undefined) {
        return normalizeBalanceValue(raw, rule.unitDivisor)
      }
    }
    return undefined
  }

  return undefined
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

  let resolvedUrl: string
  try {
    const url = new URL(rule.url, baseUrl)
    if (
      url.origin !== new URL(baseUrl).origin ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return undefined
    resolvedUrl = url.href
  } catch {
    return undefined
  }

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
