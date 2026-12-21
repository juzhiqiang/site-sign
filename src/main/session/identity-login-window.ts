import { BrowserWindow, type Cookie } from 'electron'
import type { IdentityProvider, IdentityState } from '../../shared/types'
import { attachCfHeaderTracker, isFullPageCfTitle } from '../engine/cloudflare'
import { applyWindowIcon, createAppWindowIcon } from '../utils/app-icon'
import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  type ExternalProtocolLauncher
} from '../utils/external-protocol'
import { getConfiguredBrowserSession, getPartitionForProvider } from './browser-session'

export interface OpenProviderLoginWindowParams {
  provider: IdentityProvider
  endpoints: { linuxdoBaseUrl: string; githubBaseUrl: string }
  externalProtocol: ExternalProtocolLauncher
  loginWindows: Map<IdentityProvider, BrowserWindow>
  getState: (provider: IdentityProvider) => IdentityState
  setState: (provider: IdentityProvider, next: IdentityState) => IdentityState
  checkProvider: (provider: IdentityProvider, options: { force: boolean }) => Promise<IdentityState>
}

export async function openProviderLoginWindow(
  params: OpenProviderLoginWindowParams
): Promise<IdentityState> {
  const {
    provider,
    endpoints,
    externalProtocol,
    loginWindows,
    getState,
    setState,
    checkProvider
  } = params

  const existing = loginWindows.get(provider)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return getState(provider)
  }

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
        void externalProtocol.requestOpen(url, win.webContents.getURL())
      }
      return { action: 'deny' }
    }
    if (kind === 'blocked') {
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  attachExternalProtocolGuards(win.webContents, {
    launcher: externalProtocol,
    canOpenExternal: () => !win.isDestroyed() && win.isVisible()
  })

  loginWindows.set(provider, win)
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
      loginWindows.delete(provider)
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
          const isRealLinuxDo = providerHost === 'linux.do' || providerHost.endsWith('.linux.do')
          if (isRealLinuxDo) {
            const authCookies = await ses.cookies.get({
              url: endpoints.linuxdoBaseUrl,
              name: '_t'
            })
            if (authCookies.length === 0) return
          }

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
                const state = setState('linuxdo', {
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
              const state = setState('linuxdo', {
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
            const state = setState('github', {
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
        loginWindows.delete(provider)
        // Run one final probe in case user closed right after signing in
        void checkProvider(provider, { force: true }).then(resolve)
      }
    })
  })
}
