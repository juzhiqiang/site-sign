import {
  GITHUB_BROWSER_PARTITION,
  LINUXDO_BROWSER_PARTITION,
  SHARED_BROWSER_PARTITION
} from './session-utils'
import { formatLedgerKey } from './site-utils'
import type { EmbeddedBrowserTabInfo, RecipeStep } from './types'

export const MAX_EMBEDDED_TABS = 5

export const ZOOM_LEVEL_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const

export function clampZoomFactor(factor: number): number {
  if (!Number.isFinite(factor)) return 1
  return Math.max(0.5, Math.min(2, Math.round(factor * 100) / 100))
}

export function stepZoomFactor(current: number, action: 'in' | 'out' | 'reset'): number {
  if (action === 'reset') return 1
  const clean = clampZoomFactor(current)
  if (action === 'in') {
    const next = ZOOM_LEVEL_STEPS.find((step) => step > clean + 0.005)
    return next ?? ZOOM_LEVEL_STEPS[ZOOM_LEVEL_STEPS.length - 1]
  }
  for (let i = ZOOM_LEVEL_STEPS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_LEVEL_STEPS[i] < clean - 0.005) {
      return ZOOM_LEVEL_STEPS[i]
    }
  }
  return ZOOM_LEVEL_STEPS[0]
}

export function buildEmbeddedTabId(siteId: string, accountId?: string): string {
  return formatLedgerKey(siteId, accountId)
}

export function formatPartitionBadgeLabel(partition: string, accountLabel?: string): string {
  if (accountLabel?.trim()) {
    return `账号: ${accountLabel.trim()}`
  }
  if (partition === LINUXDO_BROWSER_PARTITION) return 'Linux.do 会话'
  if (partition === GITHUB_BROWSER_PARTITION) return 'GitHub 会话'
  if (partition === SHARED_BROWSER_PARTITION) return '共享会话'
  if (partition.startsWith('persist:sitesign-site-')) return '独立会话'
  if (partition.startsWith('persist:sitesign-acct-')) return '子账号会话'
  return partition.replace(/^persist:/, '')
}

const OAUTH_POPUP_HOST_PATTERNS = [
  /(^|\.)connect\.linux\.do$/i,
  /(^|\.)github\.com$/i,
  /(^|\.)accounts\.google\.com$/i,
  /(^|\.)discord\.com$/i,
  /(^|\.)login\.microsoftonline\.com$/i,
  /(^|\.)appleid\.apple\.com$/i,
  /(^|\.)oauth\.telegram\.org$/i,
  /(^|\.)open\.weixin\.qq\.com$/i,
  /(^|\.)graph\.qq\.com$/i
]

const OAUTH_POPUP_PATH_RE =
  /\/(oauth2?|authorize|auth\/(?:callback|popup|login|oauth|github|linuxdo|google)|login\/oauth|sso|oidc)\b/i

/**
 * Detect whether a `window.open()` request is an OAuth/SSO authorization popup that relies
 * on `window.opener.postMessage` and therefore must open in a controlled same-partition child
 * window rather than replacing the current embedded tab.
 */
export function isLikelyOAuthPopupUrl(
  rawUrl: string,
  sourceUrl?: string,
  features?: string,
  disposition?: string
): boolean {
  let parsed: URL
  try {
    parsed = new URL((rawUrl || '').trim())
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }

  const host = parsed.hostname.toLowerCase()
  const pathAndQuery = `${parsed.pathname}${parsed.search}`

  if (OAUTH_POPUP_HOST_PATTERNS.some((re) => re.test(host))) {
    if (host.endsWith('github.com')) {
      return /\/login(?:\/oauth)?/i.test(parsed.pathname) || /oauth/i.test(parsed.search)
    }
    return true
  }

  if (OAUTH_POPUP_PATH_RE.test(pathAndQuery)) {
    return true
  }

  // Explicit sized popup windows (e.g. `width=500,height=600`) opened via JS `window.open`
  // frequently expect `window.opener` to communicate back to the SPA.
  const hasPopupFeatures = Boolean(features && /\b(width|height|popup)\s*=/i.test(features))
  if (hasPopupFeatures && disposition === 'new-window') {
    return true
  }

  // Same-origin auth popup triggered with new-window disposition
  if (sourceUrl && disposition === 'new-window') {
    try {
      const source = new URL(sourceUrl)
      if (source.origin === parsed.origin && /login|auth|oauth|callback/i.test(pathAndQuery)) {
        return true
      }
    } catch {
      // ignore invalid source URL
    }
  }

  return false
}

/**
 * Select the least-recently-used tab to evict when open tabs reach `maxTabs`.
 * Never evicts `activeTabId`, and prefers evicting non-manual tabs before manual check-in tabs.
 */
export function selectLruEvictTabId(
  tabs: readonly Pick<EmbeddedBrowserTabInfo, 'tabId' | 'isManualCheckin'>[],
  lastUsedAt: ReadonlyMap<string, number>,
  activeTabId: string | undefined,
  maxTabs: number = MAX_EMBEDDED_TABS
): string | null {
  if (tabs.length < maxTabs) return null
  const candidates = tabs.filter((t) => t.tabId !== activeTabId)
  if (candidates.length === 0) return null

  const sorted = [...candidates].sort((a, b) => {
    const aManual = a.isManualCheckin ? 1 : 0
    const bManual = b.isManualCheckin ? 1 : 0
    if (aManual !== bManual) return aManual - bManual
    return (lastUsedAt.get(a.tabId) ?? 0) - (lastUsedAt.get(b.tabId) ?? 0)
  })
  return sorted[0]?.tabId ?? null
}

/**
 * Append a recorded user interaction to a recipe draft, coalescing consecutive `fill` steps
 * targeting the same input selector so typing produces one clean step.
 */
export function appendRecordedStep(steps: readonly RecipeStep[], next: RecipeStep): RecipeStep[] {
  if (steps.length > 0 && next.type === 'fill') {
    const prev = steps[steps.length - 1]
    if (prev.type === 'fill' && prev.selector === next.selector) {
      return [...steps.slice(0, -1), { ...next }]
    }
  }
  return [...steps, { ...next }]
}
