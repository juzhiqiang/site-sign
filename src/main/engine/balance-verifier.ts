import type { BrowserWindow, Session } from 'electron'
import type { BalanceSnapshot, BalanceVerifyRule } from '../../shared/types'
import { executePageContextFetch } from './dom-helpers'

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
  const segments = jsonPath
    .trim()
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean)

  let current: unknown = payload
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined
      current = current[idx]
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return parseNumericText(current)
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
    verified: after !== undefined || !rule.requirePositiveDelta,
    summary: `当前余额 ${single}${unitSuffix}`
  }
}

export async function readBalanceFromWindow(
  win: BrowserWindow,
  rule: BalanceVerifyRule
): Promise<number | undefined> {
  if (!rule.enabled || win.isDestroyed()) return undefined

  if (rule.mode === 'fetch_json' && rule.url) {
    const res = await executePageContextFetch(win, {
      url: rule.url,
      method: rule.method ?? 'GET',
      extractNewApiUserHeader: rule.extractNewApiUserHeader
    })
    if (!res.ok) return undefined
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
    const sel = JSON.stringify(rule.selector.trim())
    try {
      const text = (await win.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector(${sel});
          return el ? (el.innerText || el.textContent || '').trim() : '';
        })()`,
        true
      )) as string
      const raw = parseNumericText(text)
      if (raw === undefined) return undefined
      return normalizeBalanceValue(raw, rule.unitDivisor)
    } catch {
      return undefined
    }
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
  cachedNewApiUserId?: string
): Promise<number | undefined> {
  if (!rule.enabled || rule.mode !== 'fetch_json' || !rule.url) return undefined
  if (rule.extractNewApiUserHeader && !cachedNewApiUserId) return undefined

  let resolvedUrl: string
  try {
    resolvedUrl = new URL(rule.url, baseUrl).toString()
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
    const res = await ses.fetch(resolvedUrl, {
      method: rule.method ?? 'GET',
      headers
    })
    if (!res.ok) return undefined
    const text = await res.text()
    const json = JSON.parse(text) as unknown
    const raw = extractJsonPathNumber(json, rule.jsonPath)
    if (raw === undefined) return undefined
    return normalizeBalanceValue(raw, rule.unitDivisor)
  } catch {
    return undefined
  }
}
