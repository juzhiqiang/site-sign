import { BrowserWindow, type Cookie } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import type { IdentityProvider, IdentityState } from '../../shared/types'
import {
  attachCfHeaderTracker,
  isFullPageCfTitle,
  waitForPageReadyAndClearCF
} from '../engine/cloudflare'
import { RunnerWindowManager } from '../engine/runner-window'
import { getConfiguredBrowserSession, getPartitionForProvider } from './browser-session'
import { applyWindowIcon, createAppWindowIcon } from '../utils/app-icon'
import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  ExternalProtocolLauncher
} from '../utils/external-protocol'
import { requestWithTimeout } from './network-request'

export interface IdentityEndpoints {
  linuxdoBaseUrl: string
  githubBaseUrl: string
}

export interface IdentityCheckOptions {
  force?: boolean
  cacheMs?: number
  cfAutoWaitSeconds?: number
  cfManualTimeoutSeconds?: number
  autoHideAfterCf?: boolean
  alwaysShowWindow?: boolean
  signal?: AbortSignal
}

export interface KeepAliveOptions {
  canUseBackgroundWindow?: () => boolean
  getCfAutoWaitSeconds?: () => number
  initialDelayMs?: number
}

export const IDENTITY_STAGE1_FETCH_TIMEOUT_MS = 8_000

/**
 * Compute outer timeout budget for `checkProvider` so Stage-1 fast fetch + Stage-2
 * navigation + full Cloudflare auto/manual resolution window is never cut off early.
 */
export function computeIdentityCheckTimeoutMs(options?: {
  cfAutoWaitSeconds?: number
  cfManualTimeoutSeconds?: number
}): number {
  const autoWaitSec = Math.max(10, options?.cfAutoWaitSeconds ?? 12)
  const manualTimeoutSec = Math.max(30, options?.cfManualTimeoutSeconds ?? 180)
  return (autoWaitSec + manualTimeoutSec) * 1000 + 45_000
}

const LINUXDO_PAGE_SESSION_PROBE_SCRIPT = `(async () => {
  let httpStatus = 0;
  try {
    const r = await fetch('/session/current.json', {
      credentials: 'include',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
    });
    httpStatus = r.status;
    if (r.ok) {
      const j = await r.json();
      if (j?.current_user?.username) {
        return { authenticated: true, username: j.current_user.username, httpStatus };
      }
    }
  } catch {}
  const userEl = document.querySelector('#current-user, [data-current-user]');
  if (userEl || document.documentElement.classList.contains('logged-in')) {
    const name = userEl?.getAttribute('data-current-user') || userEl?.getAttribute('aria-label') || '已登录用户';
    return { authenticated: true, username: name, httpStatus };
  }
  return { authenticated: false, httpStatus };
})()`

export function resolveIdentityEndpoints(): IdentityEndpoints {
  return {
    linuxdoBaseUrl: (process.env.SITESIGN_LINUXDO_BASE_URL || 'https://linux.do').replace(
      /\/+$/,
      ''
    ),
    githubBaseUrl: (process.env.SITESIGN_GITHUB_BASE_URL || 'https://github.com').replace(
      /\/+$/,
      ''
    )
  }
}

export class IdentityManager {
  private states: Record<IdentityProvider, IdentityState> = {
    linuxdo: { provider: 'linuxdo', status: 'unknown' },
    github: { provider: 'github', status: 'unknown' }
  }
  private loginWindows = new Map<IdentityProvider, BrowserWindow>()
  private inFlightChecks = new Set<IdentityProvider>()
  private keepAliveTimer: NodeJS.Timeout | null = null
  private startupKeepAliveTimer: NodeJS.Timeout | null = null
  private keepAliveInFlight = false
  private keepAliveOptions: KeepAliveOptions = {}
  private readonly runner: RunnerWindowManager
  private readonly onChange: (states: Record<IdentityProvider, IdentityState>) => void
  private readonly onAttention?: (provider: IdentityProvider, reason: string) => void
  private readonly externalProtocol: ExternalProtocolLauncher

  constructor(
    runner: RunnerWindowManager,
    onChange: (states: Record<IdentityProvider, IdentityState>) => void,
    onAttention?: (provider: IdentityProvider, reason: string) => void,
    externalProtocol?: ExternalProtocolLauncher
  ) {
    this.runner = runner
    this.onChange = onChange
    this.onAttention = onAttention
    this.externalProtocol = externalProtocol ?? new ExternalProtocolLauncher()
  }

  getStates(): Record<IdentityProvider, IdentityState> {
    return {
      linuxdo: { ...this.states.linuxdo },
      github: { ...this.states.github }
    }
  }

  getState(provider: IdentityProvider): IdentityState {
    return { ...this.states[provider] }
  }

  markUnauthenticated(provider: IdentityProvider, reason: string): IdentityState {
    this.states[provider] = {
      provider,
      status: 'unauthenticated',
      checkedAt: new Date().toISOString(),
      error: reason
    }
    this.onChange(this.getStates())
    return this.getState(provider)
  }

  private setState(provider: IdentityProvider, next: IdentityState): IdentityState {
    this.states[provider] = next
    this.onChange(this.getStates())
    return this.getState(provider)
  }

  async checkProvider(
    provider: IdentityProvider,
    options?: IdentityCheckOptions
  ): Promise<IdentityState> {
    const cacheMs = options?.cacheMs ?? 60_000
    const current = this.states[provider]
    if (
      !options?.force &&
      current.status === 'authenticated' &&
      current.checkedAt &&
      Date.now() - new Date(current.checkedAt).getTime() < cacheMs
    ) {
      return this.getState(provider)
    }

    this.inFlightChecks.add(provider)
    this.setState(provider, { ...current, status: 'checking', error: undefined })

    const timeoutMs = computeIdentityCheckTimeoutMs(options)
    try {
      if (provider === 'linuxdo') {
        return await requestWithTimeout(
          (signal) => this.checkLinuxDo({ ...options, signal }),
          options?.signal,
          timeoutMs
        )
      }
      return await requestWithTimeout(
        (signal) => this.checkGitHub({ ...options, signal }),
        options?.signal,
        timeoutMs
      )
    } catch (err) {
      if (options?.signal?.aborted) return this.setState(provider, current)
      const msg = err instanceof Error ? err.message : String(err)
      return this.setState(provider, {
        provider,
        status: 'unauthenticated',
        checkedAt: new Date().toISOString(),
        error: msg
      })
    } finally {
      this.inFlightChecks.delete(provider)
    }
  }

  async checkAll(
    force: boolean = true,
    options?: Omit<IdentityCheckOptions, 'force'>
  ): Promise<Record<IdentityProvider, IdentityState>> {
    await Promise.all([
      this.checkProvider('linuxdo', { ...options, force }),
      this.checkProvider('github', { ...options, force })
    ])
    return this.getStates()
  }

  private async checkLinuxDo(options?: {
    cfAutoWaitSeconds?: number
    cfManualTimeoutSeconds?: number
    autoHideAfterCf?: boolean
    alwaysShowWindow?: boolean
    signal?: AbortSignal
  }): Promise<IdentityState> {
    const { linuxdoBaseUrl } = resolveIdentityEndpoints()
    const linuxdoPartition = getPartitionForProvider('linuxdo')
    const ses = getConfiguredBrowserSession(linuxdoPartition)

    // Fast cookie gate for real Discourse (linux.do): if auth token cookie `_t` is absent,
    // the user is definitely not signed in, so avoid triggering an unnecessary CF challenge window.
    try {
      const parsedHost = new URL(linuxdoBaseUrl).hostname.toLowerCase()
      if (parsedHost === 'linux.do' || parsedHost.endsWith('.linux.do')) {
        const authCookies = await ses.cookies.get({ url: linuxdoBaseUrl, name: '_t' })
        if (authCookies.length === 0) {
          return this.setState('linuxdo', {
            provider: 'linuxdo',
            status: 'unauthenticated',
            checkedAt: new Date().toISOString(),
            error: 'Linux.do 未登录，请先点击登录管理完成登录'
          })
        }
      }
    } catch {
      // fall through to network probe
    }

    // Stage 1: fast session.fetch probe
    try {
      const res = await ses.fetch(`${linuxdoBaseUrl}/session/current.json`, {
        signal: options?.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(IDENTITY_STAGE1_FETCH_TIMEOUT_MS)])
          : AbortSignal.timeout(IDENTITY_STAGE1_FETCH_TIMEOUT_MS),
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        }
      })
      const contentType = res.headers.get('content-type') || ''
      const cfMitigated = (res.headers.get('cf-mitigated') || '').toLowerCase()

      if (res.status === 200 && contentType.includes('application/json')) {
        const data = (await res.json()) as { current_user?: { username?: string } }
        const username = data.current_user?.username
        if (username) {
          return this.setState('linuxdo', {
            provider: 'linuxdo',
            status: 'authenticated',
            username,
            checkedAt: new Date().toISOString()
          })
        }
        return this.setState('linuxdo', {
          provider: 'linuxdo',
          status: 'unauthenticated',
          checkedAt: new Date().toISOString(),
          error: 'Linux.do 未登录或会话已过期'
        })
      }

      if (res.status === 404 && contentType.includes('application/json') && !cfMitigated) {
        return this.setState('linuxdo', {
          provider: 'linuxdo',
          status: 'unauthenticated',
          checkedAt: new Date().toISOString(),
          error: 'Linux.do 未登录或会话已过期'
        })
      }
      // 403 / 503 / HTML CF challenge -> fall through to Stage 2
    } catch {
      // network or fetch edge case -> fall through to Stage 2
    }

    // Stage 2: BrowserWindow + CF state machine fallback
    options?.signal?.throwIfAborted()
    const lease = this.runner.acquireWindow(linuxdoPartition, Boolean(options?.alwaysShowWindow))
    const { win } = lease
    try {
      await this.runner.navigate(win, `${linuxdoBaseUrl}/`, undefined, options?.signal)
      options?.signal?.throwIfAborted()
      const cfResult = await waitForPageReadyAndClearCF(win, {
        siteName: 'Linux.do 身份检查',
        autoWaitSeconds: options?.cfAutoWaitSeconds ?? 12,
        manualTimeoutSeconds: options?.cfManualTimeoutSeconds ?? 180,
        autoHideAfterCf: options?.autoHideAfterCf ?? true,
        alwaysShowWindow: Boolean(options?.alwaysShowWindow),
        signal: options?.signal,
        onManualRequired: (reason) => this.onAttention?.('linuxdo', reason)
      })

      if (cfResult.deferredToManualQueue) {
        return this.setState('linuxdo', {
          provider: 'linuxdo',
          status: 'unauthenticated',
          checkedAt: new Date().toISOString(),
          error:
            cfResult.deferredReason ||
            'Linux.do 触发 Cloudflare 验证未完成，请稍后重试或在登录管理中过盾'
        })
      }

      const result = (await raceWithAbort(
        win.webContents.executeJavaScript(LINUXDO_PAGE_SESSION_PROBE_SCRIPT, true),
        options?.signal
      )) as { authenticated: boolean; username?: string; httpStatus?: number }

      if (result.authenticated) {
        return this.setState('linuxdo', {
          provider: 'linuxdo',
          status: 'authenticated',
          username: result.username,
          checkedAt: new Date().toISOString()
        })
      }

      if (result.httpStatus === 403 || result.httpStatus === 503) {
        return this.setState('linuxdo', {
          provider: 'linuxdo',
          status: 'unauthenticated',
          checkedAt: new Date().toISOString(),
          error: `Linux.do 仍受 Cloudflare 验证拦截 (HTTP ${result.httpStatus})，请稍后重试`
        })
      }

      return this.setState('linuxdo', {
        provider: 'linuxdo',
        status: 'unauthenticated',
        checkedAt: new Date().toISOString(),
        error: 'Linux.do 未登录或会话已过期'
      })
    } finally {
      this.runner.releaseWindow(lease, Boolean(options?.alwaysShowWindow))
    }
  }

  private async checkGitHub(options?: {
    cfAutoWaitSeconds?: number
    cfManualTimeoutSeconds?: number
    autoHideAfterCf?: boolean
    alwaysShowWindow?: boolean
    signal?: AbortSignal
  }): Promise<IdentityState> {
    const { githubBaseUrl } = resolveIdentityEndpoints()
    const githubPartition = getPartitionForProvider('github')
    const ses = getConfiguredBrowserSession(githubPartition)

    try {
      const res = await ses.fetch(`${githubBaseUrl}/settings/profile`, {
        signal: options?.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
        method: 'GET',
        redirect: 'manual'
      })

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location') || ''
        if (loc.includes('/login') || loc.includes('/session')) {
          return this.setState('github', {
            provider: 'github',
            status: 'unauthenticated',
            checkedAt: new Date().toISOString(),
            error: 'GitHub 未登录或会话已过期'
          })
        }
      }

      if (res.status === 200) {
        const html = await res.text()
        const match = html.match(/<meta\s+name=["']user-login["']\s+content=["']([^"']+)["']/i)
        if (match && match[1]) {
          return this.setState('github', {
            provider: 'github',
            status: 'authenticated',
            username: match[1],
            checkedAt: new Date().toISOString()
          })
        }
        if (html.includes('href="/login"') || html.includes('Sign in to GitHub')) {
          return this.setState('github', {
            provider: 'github',
            status: 'unauthenticated',
            checkedAt: new Date().toISOString(),
            error: 'GitHub 未登录或会话已过期'
          })
        }
      }
    } catch {
      // fall through to window check
    }

    options?.signal?.throwIfAborted()
    const lease = this.runner.acquireWindow(githubPartition, Boolean(options?.alwaysShowWindow))
    const { win } = lease
    try {
      await this.runner.navigate(win, `${githubBaseUrl}/settings/profile`, undefined, options?.signal)
      await waitForPageReadyAndClearCF(win, {
        siteName: 'GitHub 身份检查',
        autoWaitSeconds: options?.cfAutoWaitSeconds ?? 10,
        manualTimeoutSeconds: options?.cfManualTimeoutSeconds ?? 180,
        autoHideAfterCf: options?.autoHideAfterCf ?? true,
        alwaysShowWindow: Boolean(options?.alwaysShowWindow),
        signal: options?.signal,
        onManualRequired: (reason) => this.onAttention?.('github', reason)
      })

      const result = (await raceWithAbort(
        win.webContents.executeJavaScript(
          `(() => {
          const url = window.location.href;
          if (url.includes('/login') || url.includes('/sessions')) {
            return { authenticated: false };
          }
          const meta = document.querySelector('meta[name="user-login"]');
          const username = meta?.getAttribute('content')?.trim() || '';
          return { authenticated: Boolean(username), username };
        })()`,
          true
        ),
        options?.signal
      )) as { authenticated: boolean; username?: string }

      if (result.authenticated) {
        return this.setState('github', {
          provider: 'github',
          status: 'authenticated',
          username: result.username,
          checkedAt: new Date().toISOString()
        })
      }

      return this.setState('github', {
        provider: 'github',
        status: 'unauthenticated',
        checkedAt: new Date().toISOString(),
        error: 'GitHub 未登录或会话已过期'
      })
    } finally {
      this.runner.releaseWindow(lease, Boolean(options?.alwaysShowWindow))
    }
  }

  async openLoginWindow(provider: IdentityProvider): Promise<IdentityState> {
    const existing = this.loginWindows.get(provider)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return this.getState(provider)
    }

    const endpoints = resolveIdentityEndpoints()
    const loginUrl =
      provider === 'linuxdo'
        ? `${endpoints.linuxdoBaseUrl}/login`
        : `${endpoints.githubBaseUrl}/login`
    const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
    const providerPartition = getPartitionForProvider(provider)

    const ses = getConfiguredBrowserSession(providerPartition)
    attachCfHeaderTracker(ses)

    const win = new BrowserWindow({
      width: 1080,
      height: 760,
      show: true,
      title: `登录 ${label} 完成后窗口将自动关闭`,
      icon: createAppWindowIcon(),
      autoHideMenuBar: true,
      webPreferences: {
        partition: providerPartition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    applyWindowIcon(win)

    win.webContents.setWindowOpenHandler(({ url }) => {
      const kind = classifyNavigationUrl(url)
      if (kind === 'external_app') {
        if (!win.isDestroyed() && win.isVisible()) {
          void this.externalProtocol.requestOpen(url, win.webContents.getURL())
        }
        return { action: 'deny' }
      }
      if (kind === 'blocked') {
        return { action: 'deny' }
      }
      return { action: 'allow' }
    })

    attachExternalProtocolGuards(win.webContents, {
      launcher: this.externalProtocol,
      canOpenExternal: () => !win.isDestroyed() && win.isVisible()
    })

    this.loginWindows.set(provider, win)
    win.loadURL(loginUrl).catch(() => {})

    return await new Promise<IdentityState>((resolve) => {
      let finished = false
      let verifying = false
      let verifyTimer: NodeJS.Timeout | null = null
      const providerHost = (() => {
        try {
          return new URL(loginUrl).hostname.toLowerCase()
        } catch {
          return provider === 'linuxdo' ? 'linux.do' : 'github.com'
        }
      })()

      const cleanup = (): void => {
        if (verifyTimer) {
          clearTimeout(verifyTimer)
          verifyTimer = null
        }
        ses.cookies.removeListener('changed', onCookieChanged)
      }

      const finish = (state: IdentityState): void => {
        if (finished) return
        finished = true
        cleanup()
        this.loginWindows.delete(provider)
        if (!win.isDestroyed()) {
          win.destroy()
        }
        resolve(state)
      }

      const verifyLoginNow = async (): Promise<void> => {
        if (finished || verifying || win.isDestroyed()) return
        verifying = true
        try {
          const url = win.webContents.getURL()
          const title = win.webContents.getTitle() || ''
          if (!url || url === 'about:blank' || isFullPageCfTitle(title)) return

          if (provider === 'linuxdo') {
            // Check auth cookie first on real linux.do so we never fire XHR while unauthenticated or during CF
            const isRealLinuxDo = providerHost === 'linux.do' || providerHost.endsWith('.linux.do')
            if (isRealLinuxDo) {
              const authCookies = await ses.cookies.get({
                url: endpoints.linuxdoBaseUrl,
                name: '_t'
              })
              if (authCookies.length === 0) return
            }

            // Prefer main-process session.fetch first (zero JS execution inside page)
            try {
              const res = await ses.fetch(`${endpoints.linuxdoBaseUrl}/session/current.json`, {
                signal: AbortSignal.timeout(15_000),
                method: 'GET',
                headers: {
                  Accept: 'application/json',
                  'X-Requested-With': 'XMLHttpRequest'
                }
              })
              if (
                res.status === 200 &&
                (res.headers.get('content-type') || '').includes('application/json')
              ) {
                const j = (await res.json()) as { current_user?: { username?: string } }
                if (j?.current_user?.username) {
                  const state = this.setState('linuxdo', {
                    provider: 'linuxdo',
                    status: 'authenticated',
                    username: j.current_user.username,
                    checkedAt: new Date().toISOString()
                  })
                  finish(state)
                  return
                }
              }
            } catch {
              // fallback to single page check only after auth cookie is present
            }

            if (isRealLinuxDo && !url.includes('/login')) {
              const check = (await win.webContents.executeJavaScript(
                `(async () => {
                  try {
                    const r = await fetch('/session/current.json', {
                      credentials: 'include',
                      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
                    });
                    if (r.ok) {
                      const j = await r.json();
                      if (j?.current_user?.username) {
                        return { ok: true, username: j.current_user.username };
                      }
                    }
                  } catch {}
                  const userEl = document.querySelector('#current-user, [data-current-user]');
                  if (userEl || document.documentElement.classList.contains('logged-in')) {
                    const name = userEl?.getAttribute('data-current-user') || userEl?.getAttribute('aria-label') || '已登录用户';
                    return { ok: true, username: name };
                  }
                  return { ok: false };
                })()`,
                true
              )) as { ok: boolean; username?: string }

              if (check.ok) {
                const state = this.setState('linuxdo', {
                  provider: 'linuxdo',
                  status: 'authenticated',
                  username: check.username,
                  checkedAt: new Date().toISOString()
                })
                finish(state)
              }
            }
          } else {
            if (
              url.includes('/login') ||
              url.includes('/sessions') ||
              url.includes('/two-factor')
            ) {
              return
            }
            const check = (await win.webContents.executeJavaScript(
              `(() => {
                const meta = document.querySelector('meta[name="user-login"]');
                const username = meta?.getAttribute('content')?.trim() || '';
                return { ok: Boolean(username), username };
              })()`,
              true
            )) as { ok: boolean; username?: string }

            if (check.ok) {
              const state = this.setState('github', {
                provider: 'github',
                status: 'authenticated',
                username: check.username,
                checkedAt: new Date().toISOString()
              })
              finish(state)
            }
          }
        } catch {
          // ignore transient navigation execution errors
        } finally {
          verifying = false
        }
      }

      const scheduleVerify = (delayMs: number = 450): void => {
        if (finished) return
        if (verifyTimer) clearTimeout(verifyTimer)
        verifyTimer = setTimeout(() => {
          verifyTimer = null
          void verifyLoginNow()
        }, delayMs)
      }

      const onCookieChanged = (
        _event: Electron.Event,
        cookie: Cookie,
        _cause: string,
        removed: boolean
      ): void => {
        if (finished || removed) return
        const domain = (cookie.domain || '').replace(/^\./, '').toLowerCase()
        const domainMatches =
          domain === providerHost ||
          providerHost.endsWith(`.${domain}`) ||
          domain.endsWith(`.${providerHost}`)
        if (!domainMatches) return

        if (provider === 'linuxdo' && (cookie.name === '_t' || cookie.name === 'mock_ld_user')) {
          scheduleVerify(500)
        } else if (
          provider === 'github' &&
          (cookie.name === 'user_session' ||
            (cookie.name === 'logged_in' && cookie.value === 'yes') ||
            cookie.name === 'mock_gh_user')
        ) {
          scheduleVerify(500)
        }
      }

      ses.cookies.on('changed', onCookieChanged)

      win.webContents.on('did-finish-load', () => {
        const url = win.webContents.getURL()
        const title = win.webContents.getTitle() || ''
        if (!url || url.includes('/login') || isFullPageCfTitle(title)) return
        scheduleVerify(300)
      })

      win.once('closed', () => {
        if (!finished) {
          finished = true
          cleanup()
          this.loginWindows.delete(provider)
          // Run one final probe in case user closed right after signing in
          void this.checkProvider(provider, { force: true }).then(resolve)
        }
      })
    })
  }

  closeAllLoginWindows(): void {
    this.stopKeepAlive()
    for (const win of this.loginWindows.values()) {
      if (!win.isDestroyed()) win.destroy()
    }
    this.loginWindows.clear()
  }

  /**
   * Stage-0 background keep-alive: periodically probes providers that already have
   * session cookies via lightweight ses.fetch. For Linux.do behind Cloudflare, when
   * `ses.fetch` hits HTTP 403/503 challenge while idle, silently refreshes `cf_clearance`
   * and session state in a strictly hidden non-popup window (`deferToManualQueue: true`).
   */
  startKeepAlive(getIntervalMinutes: () => number, options?: KeepAliveOptions): void {
    this.stopKeepAlive()
    this.keepAliveOptions = options ?? {}
    let lastRunAt = 0

    const triggerProbe = (): void => {
      const minutes = getIntervalMinutes()
      if (!minutes || minutes <= 0) return
      lastRunAt = Date.now()
      void this.probeSilentKeepAlive()
    }

    const initialDelayMs = options?.initialDelayMs ?? 8_000
    if (initialDelayMs > 0 && process.env.SITESIGN_E2E !== '1') {
      this.startupKeepAliveTimer = setTimeout(() => {
        this.startupKeepAliveTimer = null
        triggerProbe()
      }, initialDelayMs)
    }

    this.keepAliveTimer = setInterval(() => {
      const minutes = getIntervalMinutes()
      if (!minutes || minutes <= 0) return
      if (Date.now() - lastRunAt < minutes * 60_000) return
      triggerProbe()
    }, 60_000)
  }

  stopKeepAlive(): void {
    if (this.startupKeepAliveTimer) {
      clearTimeout(this.startupKeepAliveTimer)
      this.startupKeepAliveTimer = null
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer)
      this.keepAliveTimer = null
    }
  }

  private async probeLinuxDoSilentWindow(
    linuxdoBaseUrl: string,
    configuredAutoWaitSeconds?: number
  ): Promise<void> {
    const autoWaitSeconds = Math.min(20, Math.max(10, configuredAutoWaitSeconds ?? 12))
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), (autoWaitSeconds + 25) * 1000)
    const lease = this.runner.acquireWindow(getPartitionForProvider('linuxdo'), false)
    try {
      await this.runner.navigate(lease.win, `${linuxdoBaseUrl}/`, 20_000, controller.signal)
      if (
        controller.signal.aborted ||
        this.inFlightChecks.has('linuxdo') ||
        this.loginWindows.has('linuxdo')
      ) {
        return
      }

      const cfResult = await waitForPageReadyAndClearCF(lease.win, {
        siteName: 'Linux.do 后台保活',
        autoWaitSeconds,
        manualTimeoutSeconds: 30,
        idleTimeoutSeconds: 15,
        autoHideAfterCf: true,
        alwaysShowWindow: false,
        deferToManualQueue: true,
        signal: controller.signal
      })

      if (
        cfResult.deferredToManualQueue ||
        controller.signal.aborted ||
        this.inFlightChecks.has('linuxdo') ||
        this.loginWindows.has('linuxdo')
      ) {
        return
      }

      const result = (await raceWithAbort(
        lease.win.webContents.executeJavaScript(LINUXDO_PAGE_SESSION_PROBE_SCRIPT, true),
        controller.signal
      )) as { authenticated: boolean; username?: string; httpStatus?: number }

      if (this.inFlightChecks.has('linuxdo') || this.loginWindows.has('linuxdo')) {
        return
      }

      if (result.authenticated) {
        this.setState('linuxdo', {
          provider: 'linuxdo',
          status: 'authenticated',
          username: result.username,
          checkedAt: new Date().toISOString()
        })
      } else if (result.httpStatus === 404 || result.httpStatus === 200) {
        this.markUnauthenticated('linuxdo', '后台保活检测到 Linux.do 会话已失效')
      }
    } catch {
      // keep silent on background CF/network errors
    } finally {
      clearTimeout(timeout)
      this.runner.releaseWindow(lease, false)
    }
  }

  async probeSilentKeepAlive(overrideOptions?: KeepAliveOptions): Promise<void> {
    if (this.keepAliveInFlight) return
    this.keepAliveInFlight = true
    const opts: KeepAliveOptions = { ...this.keepAliveOptions, ...overrideOptions }

    try {
      const { linuxdoBaseUrl, githubBaseUrl } = resolveIdentityEndpoints()
      const ldSes = getConfiguredBrowserSession(getPartitionForProvider('linuxdo'))
      const ghSes = getConfiguredBrowserSession(getPartitionForProvider('github'))

      const probeLinuxDo = async (): Promise<void> => {
        // Linux.do silent keep-alive only if `_t` or `mock_ld_user` cookie exists
        if (this.inFlightChecks.has('linuxdo') || this.loginWindows.has('linuxdo')) return
        try {
          const ldCookies = await ldSes.cookies.get({ url: linuxdoBaseUrl })
          const hasLdAuth = ldCookies.some((c) => c.name === '_t' || c.name === 'mock_ld_user')
          if (!hasLdAuth) return
          const res = await ldSes.fetch(`${linuxdoBaseUrl}/session/current.json`, {
            signal: AbortSignal.timeout(IDENTITY_STAGE1_FETCH_TIMEOUT_MS),
            method: 'GET',
            headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
          })
          const contentType = res.headers.get('content-type') || ''
          const cfMitigated = (res.headers.get('cf-mitigated') || '').toLowerCase()

          if (res.status === 200 && contentType.includes('application/json')) {
            const data = (await res.json()) as { current_user?: { username?: string } }
            if (!this.inFlightChecks.has('linuxdo') && !this.loginWindows.has('linuxdo')) {
              if (data.current_user?.username) {
                this.setState('linuxdo', {
                  provider: 'linuxdo',
                  status: 'authenticated',
                  username: data.current_user.username,
                  checkedAt: new Date().toISOString()
                })
              } else {
                this.markUnauthenticated('linuxdo', '后台保活检测到 Linux.do 会话已失效')
              }
            }
          } else if (
            res.status === 404 &&
            contentType.includes('application/json') &&
            !cfMitigated
          ) {
            if (!this.inFlightChecks.has('linuxdo') && !this.loginWindows.has('linuxdo')) {
              this.markUnauthenticated('linuxdo', '后台保活检测到 Linux.do 会话已失效')
            }
          } else if (
            res.status === 403 ||
            res.status === 503 ||
            Boolean(cfMitigated) ||
            !contentType.includes('application/json')
          ) {
            const canUseWindow = opts.canUseBackgroundWindow
              ? opts.canUseBackgroundWindow()
              : true
            if (
              canUseWindow &&
              !this.inFlightChecks.has('linuxdo') &&
              !this.loginWindows.has('linuxdo')
            ) {
              await this.probeLinuxDoSilentWindow(linuxdoBaseUrl, opts.getCfAutoWaitSeconds?.())
            }
          }
        } catch {
          // keep silent on transient network error
        }
      }

      const probeGitHub = async (): Promise<void> => {
        // GitHub silent keep-alive only if session cookie exists
        if (this.inFlightChecks.has('github') || this.loginWindows.has('github')) return
        try {
          const ghCookies = await ghSes.cookies.get({ url: githubBaseUrl })
          const hasGhAuth = ghCookies.some(
            (c) => c.name === 'user_session' || c.name === 'logged_in' || c.name === 'mock_gh_user'
          )
          if (!hasGhAuth) return
          const res = await ghSes.fetch(`${githubBaseUrl}/settings/profile`, {
            signal: AbortSignal.timeout(IDENTITY_STAGE1_FETCH_TIMEOUT_MS),
            method: 'GET',
            redirect: 'manual'
          })
          if (!this.inFlightChecks.has('github') && !this.loginWindows.has('github')) {
            if (res.status >= 300 && res.status < 400) {
              const loc = res.headers.get('location') || ''
              if (loc.includes('/login') || loc.includes('/session')) {
                this.markUnauthenticated('github', '后台保活检测到 GitHub 会话已失效')
              }
            } else if (res.status === 200) {
              const html = await res.text()
              const match = html.match(
                /<meta\s+name=["']user-login["']\s+content=["']([^"']+)["']/i
              )
              if (match?.[1]) {
                this.setState('github', {
                  provider: 'github',
                  status: 'authenticated',
                  username: match[1],
                  checkedAt: new Date().toISOString()
                })
              }
            }
          }
        } catch {
          // keep silent on transient network error
        }
      }

      await Promise.allSettled([probeLinuxDo(), probeGitHub()])
    } finally {
      this.keepAliveInFlight = false
    }
  }
}
