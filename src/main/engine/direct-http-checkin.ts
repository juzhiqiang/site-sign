import { evaluateCheckinResponse } from '../../shared/result-utils'
import type {
  BalanceSnapshot,
  SiteConfig,
  SiteRunStatus,
  StepLogEntry,
  VerificationLevel
} from '../../shared/types'
import { getConfiguredBrowserSession } from '../session/browser-session'
import { computeBalanceDelta, readBalanceDirectHttp } from './balance-verifier'
import { withRequestDeadline } from './dom-helpers'
import { resolveTargetUrl, sanitizeUrlForLog } from './site-executor-utils'

export interface DirectHttpCheckinResult {
  failureKind?: 'business' | 'http' | 'assertion'
  status: SiteRunStatus
  message: string
  balance?: BalanceSnapshot
  verification?: VerificationLevel
}

export async function tryDirectHttpCheckin(params: {
  site: SiteConfig
  partition: string
  cachedNewApiUserId?: string
  allowFallbackOnAuthOrChallenge?: boolean
  updateStatus: (status: SiteRunStatus, message: string) => void
  pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void
  signal: AbortSignal
  onBalanceBaseline?: (balance: number) => void
}): Promise<DirectHttpCheckinResult | null> {
  const {
    site,
    partition,
    cachedNewApiUserId,
    allowFallbackOnAuthOrChallenge = false,
    updateStatus,
    pushLog,
    signal,
    onBalanceBaseline
  } = params
  const fetchUrl = site.checkinRule.fetchUrl
  if (!fetchUrl) return null
  const baseUrl = site.checkinUrl || site.siteUrl
  const resolvedUrl = resolveTargetUrl(baseUrl, fetchUrl)
  const method = site.checkinRule.fetchMethod ?? 'POST'
  const ses = getConfiguredBrowserSession(partition)
  const verifyRule = site.verify?.enabled ? site.verify : undefined

  let balanceBefore: number | undefined
  let submitted = false

  const cancelled = (): DirectHttpCheckinResult => {
    const status = submitted ? 'interrupted' : 'cancelled'
    const message =
      status === 'interrupted'
        ? 'HTTP 请求已发起后取消，结果未知，请先确认站点状态'
        : '已取消本次签到'
    updateStatus(status, message)
    return {
      status,
      message,
      balance:
        submitted && balanceBefore !== undefined
          ? { before: balanceBefore, unit: verifyRule?.unitLabel }
          : undefined,
      verification: status === 'interrupted' ? 'passive_unverified' : undefined
    }
  }

  const finalizeDirect = async (
    rawStatus: 'success' | 'already_signed' | 'unverified',
    rawMsg: string
  ): Promise<DirectHttpCheckinResult> => {
    if (signal.aborted) return cancelled()
    if (!verifyRule || (rawStatus === 'unverified' && (verifyRule.method ?? 'GET') !== 'GET')) {
      updateStatus(rawStatus, rawMsg)
      return {
        status: rawStatus,
        message: rawMsg,
        verification: rawStatus === 'unverified' ? 'passive_unverified' : 'action_verified'
      }
    }
    let balanceAfter = await readBalanceDirectHttp(
      ses,
      baseUrl,
      verifyRule,
      cachedNewApiUserId,
      signal
    )
    if (
      balanceBefore !== undefined &&
      balanceAfter === balanceBefore &&
      rawStatus !== 'already_signed' &&
      (verifyRule.method ?? 'GET') === 'GET'
    ) {
      for (const delay of [400, 1100]) {
        await new Promise((resolve) => setTimeout(resolve, delay))
        if (signal.aborted) return cancelled()
        balanceAfter = await readBalanceDirectHttp(
          ses,
          baseUrl,
          verifyRule,
          cachedNewApiUserId,
          signal
        )
        if (balanceAfter !== balanceBefore) break
      }
    }
    const evalRes = computeBalanceDelta(balanceBefore, balanceAfter, verifyRule)
    pushLog('info', 'checking_in', `HTTP 余额验账: ${evalRes.summary}`)
    if (rawStatus === 'unverified') {
      if (evalRes.snapshot.delta !== undefined && evalRes.snapshot.delta > 0) {
        rawStatus = 'success'
        rawMsg = '已通过 HTTP 查询余额增加确认签到'
      }
    } else if (rawStatus === 'success' && !evalRes.verified) {
      const status = evalRes.snapshot.delta === undefined ? 'unverified' : 'failed'
      const message = `HTTP 直连签到已执行，但余额未验证 (${evalRes.summary})`
      updateStatus(status, message)
      return {
        status,
        message,
        balance: evalRes.snapshot,
        verification: status === 'unverified' ? 'passive_unverified' : undefined
      }
    }
    const message = `${rawMsg} · ${evalRes.summary}`
    const verification: VerificationLevel =
      rawStatus === 'unverified'
        ? 'passive_unverified'
        : evalRes.verified && (evalRes.snapshot.delta ?? 0) > 0
          ? 'balance_verified'
          : 'action_verified'
    updateStatus(rawStatus, message)
    return { status: rawStatus, message, balance: evalRes.snapshot, verification }
  }

  try {
    if (signal.aborted) return cancelled()
    updateStatus('checking_in', `尝试 HTTP 直连签到 ${sanitizeUrlForLog(resolvedUrl)}`)
    if (verifyRule) {
      balanceBefore = await readBalanceDirectHttp(
        ses,
        baseUrl,
        verifyRule,
        cachedNewApiUserId,
        signal
      )
      if (balanceBefore !== undefined) {
        onBalanceBaseline?.(balanceBefore)
        pushLog(
          'info',
          'checking_in',
          `HTTP 直连签到前余额: ${balanceBefore}${verifyRule.unitLabel ? ` ${verifyRule.unitLabel}` : ''}`
        )
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      ...(site.checkinRule.fetchHeaders ?? {})
    }
    if (site.checkinRule.extractNewApiUserHeader && cachedNewApiUserId) {
      headers['New-Api-User'] = cachedNewApiUserId
    }
    if (method === 'POST' && site.checkinRule.fetchBody && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json'
    }

    if (signal.aborted) return cancelled()
    const response = await withRequestDeadline(async (requestSignal) => {
      if (requestSignal.aborted) throw new Error('CANCELLED')
      submitted = true
      const res = await ses.fetch(resolvedUrl, {
        method,
        headers,
        signal: requestSignal,
        body: method === 'POST' ? site.checkinRule.fetchBody : undefined
      })
      return {
        ok: res.ok,
        status: res.status,
        bodyText: await res.text(),
        cfMitigated: (res.headers.get('cf-mitigated') || '').toLowerCase(),
        contentType: (res.headers.get('content-type') || '').toLowerCase()
      }
    }, signal)

    const { cfMitigated, contentType, bodyText } = response
    const business = evaluateCheckinResponse(response, site.checkinRule)
    if (business.failureKind === 'business') {
      updateStatus('failed', business.message)
      return business
    }

    if (
      cfMitigated.includes('challenge') ||
      response.status === 401 ||
      response.status === 403 ||
      response.status === 503 ||
      (contentType.includes('text/html') && /just a moment|cloudflare|login/i.test(bodyText))
    ) {
      if (
        (method === 'GET' || allowFallbackOnAuthOrChallenge) &&
        [401, 403].includes(response.status)
      ) {
        pushLog(
          'info',
          'navigating',
          `HTTP 快路径返回登录或安全验证页 (HTTP ${response.status})，自动降级至浏览器窗口自愈`
        )
        return null
      }
      return await finalizeDirect(
        'unverified',
        `HTTP 直连请求已发起，登录或验证响应无法确认结果 (HTTP ${response.status})`
      )
    }
    if (business.status === 'failed') {
      updateStatus('failed', business.message)
      return business
    }
    return await finalizeDirect(business.status, `HTTP 直连: ${business.message}`)
  } catch {
    if (signal.aborted) return cancelled()
    if (submitted) {
      return await finalizeDirect('unverified', 'HTTP 直连请求已发起，但响应未知，结果未验证')
    }
    pushLog('info', 'navigating', 'HTTP 直连尚未提交或只读请求异常，降级至隐藏浏览器窗口')
    return null
  }
}
