import { evaluateCheckinResponse } from '../../shared/result-utils'
import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import type { LearnedFastPath, SiteConfig } from '../../shared/types'

export interface RecordedCheckinRequest {
  url: string
  method: string
  requestContentType?: string
  requestBody?: string
  hasNewApiUserHeader?: boolean
  hasDynamicAuthHeader?: boolean
  status: number
  contentType?: string
  bodyText: string
}

const DYNAMIC_TOKEN_RE =
  /cf-turnstile-response|turnstile|g-recaptcha-response|h-captcha-response|captcha|challenge_token|nonce|timestamp/i

const CHECKIN_PATH_HINT_RE = /check[-_]?in|sign[-_]?in|sign|attendance|reward|bonus|daily|claim/i

/**
 * Inspect recorded same-origin XHR/fetch requests captured right after a successful browser
 * check-in click and promote a deterministic, non-captcha, non-secret HTTP endpoint into a
 * reusable `LearnedFastPath` so subsequent daily runs execute via `ses.fetch` at ~100x speed.
 */
export function selectLearnedFastPathFromRequests(
  site: SiteConfig,
  requests: RecordedCheckinRequest[]
): LearnedFastPath | undefined {
  if (!requests || requests.length === 0) return undefined
  if (site.rules?.requireFreshLogin || site.rules?.rewardOnLogin) return undefined

  let siteOrigin: string
  try {
    siteOrigin = new URL(site.checkinUrl || site.siteUrl).origin
  } catch {
    return undefined
  }

  // Prefer the newest POST request whose response confirms check-in success / already_signed
  const candidates = [...requests].reverse()
  for (const req of candidates) {
    const method = (req.method || '').toUpperCase()
    if (method !== 'POST' && method !== 'GET') continue
    if (!isHttpOrHttpsUrl(req.url)) continue
    let parsed: URL
    try {
      parsed = new URL(req.url)
    } catch {
      continue
    }
    if (parsed.origin !== siteOrigin) continue
    if (req.hasDynamicAuthHeader) continue
    if (req.status < 200 || req.status >= 300) continue

    const respType = (req.contentType || '').toLowerCase()
    if (respType.includes('text/html')) continue

    const reqBody = typeof req.requestBody === 'string' ? req.requestBody : undefined
    if (reqBody && (reqBody.length > 2048 || DYNAMIC_TOKEN_RE.test(reqBody))) continue
    if (DYNAMIC_TOKEN_RE.test(parsed.search)) continue

    // For GET requests, require an explicit check-in path hint to avoid capturing generic profile/status GETs
    if (method === 'GET' && !CHECKIN_PATH_HINT_RE.test(parsed.pathname)) continue

    const evalRes = evaluateCheckinResponse(
      { ok: true, status: req.status, bodyText: req.bodyText || '' },
      site.checkinRule
    )
    if (evalRes.status !== 'success' && evalRes.status !== 'already_signed') continue

    const safeHeaders: Record<string, string> = {}
    if (req.requestContentType) {
      safeHeaders['Content-Type'] = req.requestContentType
    }

    return {
      url: req.url,
      method,
      headers: Object.keys(safeHeaders).length > 0 ? safeHeaders : undefined,
      body: method === 'POST' && reqBody ? reqBody : undefined,
      extractNewApiUserHeader: req.hasNewApiUserHeader ? true : undefined,
      learnedAt: new Date().toISOString()
    }
  }

  return undefined
}
