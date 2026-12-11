import type { CheckinRule, VerificationLevel } from './types'

export type BusinessResultStatus = 'success' | 'already_signed' | 'failed' | 'unverified'

export interface BusinessResult {
  status: BusinessResultStatus
  message: string
  verification?: VerificationLevel
  failureKind?: 'business' | 'http' | 'assertion'
}

export type ResultRule = Pick<
  CheckinRule,
  'successKeywords' | 'alreadySignedKeywords' | 'failureKeywords' | 'responseAssertion'
>

/** A deliberately small JSON path grammar: optional $, dot keys and numeric array indices. */
export function readJsonPath(payload: unknown, path: string): unknown {
  const normalized = path
    .trim()
    .replace(/^\$\.?/, '')
    .replace(/\[(\d+)\]/g, '.$1')
  if (!normalized) return path.trim() === '$' ? payload : undefined
  const segments = normalized.split('.')
  let current = payload
  for (const segment of segments) {
    if (
      !segment ||
      /[[\]]/.test(segment) ||
      ['__proto__', 'constructor', 'prototype'].includes(segment)
    )
      return undefined
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, segment))
      return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

export function matchResultKeyword(text: string, keywords?: string[]): string | undefined {
  const lower = text.toLowerCase()
  return keywords?.find((keyword) => keyword.trim() && lower.includes(keyword.trim().toLowerCase()))
}

/** Business rejection always wins over acknowledgements and positive keyword matches. */
export function evaluateCheckinResponse(
  response: { ok: boolean; status: number; bodyText: string; error?: string },
  rule: Partial<ResultRule> = {}
): BusinessResult {
  const result = (
    status: BusinessResultStatus,
    message: string,
    failureKind?: BusinessResult['failureKind']
  ): BusinessResult => ({
    status,
    message,
    failureKind,
    verification:
      status === 'unverified'
        ? 'passive_unverified'
        : status === 'success' || status === 'already_signed'
          ? 'action_verified'
          : undefined
  })
  let json: unknown
  try {
    json = JSON.parse(response.bodyText)
  } catch {
    /* Plain text responses are supported. */
  }
  const success = readJsonPath(json, 'success')
  const nestedSuccess = readJsonPath(json, 'data.success')
  const failedKeyword = matchResultKeyword(response.bodyText, rule.failureKeywords)
  if (success === false || nestedSuccess === false || failedKeyword) {
    return result('failed', `签到业务失败 (${failedKeyword || 'JSON success:false'})`, 'business')
  }
  if (!response.ok) {
    return response.status === 0
      ? result('unverified', `请求已发起，但结果未验证 (${response.error || '响应未知'})`)
      : result('failed', `签到接口返回异常 (HTTP ${response.status})`, 'http')
  }
  const assertion = rule.responseAssertion
  if (assertion) {
    const actual = readJsonPath(json, assertion.jsonPath)
    if (actual === undefined)
      return result('unverified', `结果未验证：未读取到 JSON 断言字段 (${assertion.jsonPath})`)
    if (actual !== assertion.equals)
      return result('failed', `JSON 响应断言未通过 (${assertion.jsonPath})`, 'assertion')
  }
  const already = matchResultKeyword(response.bodyText, rule.alreadySignedKeywords)
  if (already) return result('already_signed', `今日已签到 (命中: ${already})`)
  const matched = matchResultKeyword(response.bodyText, rule.successKeywords)
  if (assertion || success === true || nestedSuccess === true || matched) {
    return result(
      'success',
      `签到成功 (${matched ? `命中: ${matched}` : assertion ? 'JSON 断言通过' : 'JSON success:true'})`
    )
  }
  return result('unverified', `请求已完成，但结果未验证 (HTTP ${response.status}，无业务确认信号)`)
}
