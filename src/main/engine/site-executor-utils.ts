import type { BrowserWindow } from 'electron'
import type { IdentityProvider } from '../../shared/types'
import { resolveIdentityEndpoints } from '../session/identity-manager'

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('CANCELLED'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('CANCELLED'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Wait up to `ms` milliseconds, waking up early if `win` finishes a navigation
 * so OAuth/password login loops react immediately instead of waiting a full poll tick.
 */
export function waitForNavigationOrSleep(
  win: BrowserWindow | undefined,
  ms: number,
  signal?: AbortSignal
): Promise<void> {
  if (
    !win ||
    win.isDestroyed() ||
    typeof win.webContents?.on !== 'function' ||
    typeof win.webContents?.removeListener !== 'function'
  ) {
    return sleep(ms, signal)
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('CANCELLED'))
      return
    }
    let settled = false
    let settleDelay: NodeJS.Timeout | null = null
    const wc = win.webContents
    const cleanup = (): void => {
      clearTimeout(timer)
      if (settleDelay) clearTimeout(settleDelay)
      signal?.removeEventListener('abort', onAbort)
      if (!win.isDestroyed()) {
        wc.removeListener('did-navigate', onNav)
        wc.removeListener('did-finish-load', onNav)
      }
    }
    const done = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const onNav = (): void => {
      if (settled || settleDelay) return
      settleDelay = setTimeout(done, 60)
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('CANCELLED'))
    }
    const timer = setTimeout(done, ms)
    wc.on('did-navigate', onNav)
    wc.on('did-finish-load', onNav)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function urlMatchesLoginPatterns(
  url: string,
  patterns?: string[],
  loginUrl?: string
): boolean {
  const effective = [
    ...(patterns && patterns.length > 0
      ? patterns
      : ['/login', '/signin', '/sign-in', '/auth/login']),
    '/sign-in'
  ]
  if (loginUrl) {
    try {
      const loginPath = new URL(loginUrl).pathname
      if (loginPath && loginPath !== '/') {
        effective.push(loginPath)
      }
    } catch {
      // ignore invalid loginUrl
    }
  }
  const lower = url.toLowerCase()
  return effective.some((p) => p && lower.includes(p.toLowerCase()))
}

export function isOAuthProviderAuthorizeUrl(url: string): boolean {
  const lower = (url || '').toLowerCase()
  return (
    lower.includes('/oauth/authorize') ||
    lower.includes('/oauth2/authorize') ||
    lower.includes('connect.linux.do/')
  )
}

export function isOAuthCallbackRoute(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase()
    return (
      pathname.includes('/oauth/') || pathname.endsWith('/oauth') || pathname.includes('/callback')
    )
  } catch {
    return false
  }
}

export function matchPostClickKeyword(
  keywords: string[] | undefined,
  params: {
    preClickBody: string
    preClickUrl: string
    afterBody: string
    afterUrl: string
    observedTexts: string[]
  }
): string | undefined {
  if (!keywords || keywords.length === 0) return undefined
  const observedLower = params.observedTexts.join('\n').toLowerCase()
  const preLower = params.preClickBody.toLowerCase()
  const afterLower = params.afterBody.toLowerCase()
  const navigated = Boolean(
    params.afterUrl && params.preClickUrl && params.afterUrl !== params.preClickUrl
  )

  for (const kw of keywords) {
    const needle = kw.trim().toLowerCase()
    if (!needle) continue
    if (observedLower.includes(needle)) return kw
    if (navigated && afterLower.includes(needle)) return kw
    if (afterLower.includes(needle) && !preLower.includes(needle)) return kw
  }
  return undefined
}

export function sanitizeUrlForLog(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url
  }
}

export function resolveTargetUrl(baseUrl: string, maybeRelative: string): string {
  try {
    return new URL(maybeRelative, baseUrl).toString()
  } catch {
    return maybeRelative
  }
}

export function isRedirectedToProviderLogin(url: string, provider: IdentityProvider): boolean {
  const { linuxdoBaseUrl, githubBaseUrl } = resolveIdentityEndpoints()
  const lower = url.toLowerCase()
  if (provider === 'linuxdo') {
    return lower.startsWith(`${linuxdoBaseUrl.toLowerCase()}/login`)
  }
  const gh = githubBaseUrl.toLowerCase()
  return (
    (lower.startsWith(`${gh}/login`) && !lower.startsWith(`${gh}/login/oauth/`)) ||
    lower.startsWith(`${gh}/session`) ||
    lower.startsWith(`${gh}/two-factor`)
  )
}
