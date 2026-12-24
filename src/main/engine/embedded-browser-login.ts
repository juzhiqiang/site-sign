import type { BrowserWindow, WebContents } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import type {
  AppSettings,
  EmbeddedBrowserAutoLoginResult,
  IdentityProvider,
  SiteAccount,
  SiteConfig
} from '../../shared/types'
import { clearHeaderSignal, waitForPageReadyAndClearCF } from './cloudflare'
import { inspectPage } from './dom-helpers'
import type { RunnerWindowManager } from './runner-window'
import { performOAuthLogin, performPasswordLogin } from './site-login'

/**
 * Adapts a visible embedded WebContentsView's WebContents into the minimal BrowserWindow
 * surface consumed by `performOAuthLogin`, `performPasswordLogin`, `dom-helpers`, and `cloudflare`.
 */
function createEmbeddedWindowAdapter(wc: WebContents): BrowserWindow {
  const closedListeners = new Map<(...args: unknown[]) => void, () => void>()
  const adapter = {
    webContents: wc,
    isDestroyed: () => wc.isDestroyed(),
    isVisible: () => !wc.isDestroyed(),
    isMinimized: () => false,
    restore: () => {},
    show: () => {},
    focus: () => {},
    hide: () => {},
    setAlwaysOnTop: () => {},
    setTitle: () => {},
    loadURL: (url: string) => wc.loadURL(url),
    once: (event: string, listener: (...args: unknown[]) => void) => {
      if (event === 'closed') {
        const wrapped = (): void => {
          closedListeners.delete(listener)
          listener()
        }
        closedListeners.set(listener, wrapped)
        wc.once('destroyed', wrapped)
      }
      return adapter
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      if (event === 'closed') {
        const wrapped = closedListeners.get(listener)
        if (wrapped) {
          closedListeners.delete(listener)
          if (!wc.isDestroyed()) wc.removeListener('destroyed', wrapped)
        }
      }
      return adapter
    }
  }
  return adapter as unknown as BrowserWindow
}

function createEmbeddedRunnerAdapter(popupWindows: Set<BrowserWindow>): RunnerWindowManager {
  const runnerAdapter = {
    async navigate(
      win: BrowserWindow,
      url: string,
      timeoutMs: number = 30_000,
      signal?: AbortSignal
    ): Promise<void> {
      if (signal?.aborted) throw new Error('CANCELLED')
      if (win.isDestroyed()) throw new Error('浏览标签页已关闭')
      clearHeaderSignal(win.webContents.id)
      let timer: NodeJS.Timeout | undefined
      const stopNav = (): void => {
        if (!win.isDestroyed() && typeof win.webContents?.stop === 'function') {
          try {
            win.webContents.stop()
          } catch {
            // ignore
          }
        }
      }
      try {
        await raceWithAbort(
          Promise.race([
            win.loadURL(url),
            new Promise<void>((_, reject) => {
              timer = setTimeout(() => {
                stopNav()
                reject(new Error(`页面加载超时: ${url}`))
              }, timeoutMs)
            })
          ]),
          signal,
          stopNav
        )
      } catch (err) {
        if (signal?.aborted) throw new Error('CANCELLED', { cause: err })
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes('ERR_ABORTED') || msg.includes('ERR_HTTP_RESPONSE_CODE_FAILURE')) {
          return
        }
        throw err
      } finally {
        if (timer) clearTimeout(timer)
      }
    },
    getActivePopupFor(): BrowserWindow | undefined {
      for (const popup of popupWindows) {
        if (!popup.isDestroyed()) return popup
      }
      return undefined
    },
    closePopupsFor(): void {
      for (const popup of popupWindows) {
        try {
          if (!popup.isDestroyed()) popup.destroy()
        } catch {
          // ignore
        }
      }
      popupWindows.clear()
    }
  }
  return runnerAdapter as unknown as RunnerWindowManager
}

export async function runEmbeddedBrowserAutoLogin(params: {
  wc: WebContents
  site: SiteConfig
  account?: SiteAccount
  password?: string
  settings: AppSettings
  popupWindows: Set<BrowserWindow>
  signal: AbortSignal
  onProviderSessionInvalidated: (provider: IdentityProvider, reason: string) => void
}): Promise<EmbeddedBrowserAutoLoginResult> {
  const {
    wc,
    site,
    account,
    password,
    settings,
    popupWindows,
    signal,
    onProviderSessionInvalidated
  } = params

  if (wc.isDestroyed()) {
    return { ok: false, status: 'failed', message: '当前内置浏览标签页已关闭' }
  }

  const effectiveSite: SiteConfig = account
    ? {
        ...site,
        authType: account.authType,
        loginRule: {
          ...site.loginRule,
          username: account.username ?? site.loginRule.username,
          oauthButtonSelector: account.oauthButtonSelector ?? site.loginRule.oauthButtonSelector,
          oauthButtonText: account.oauthButtonText ?? site.loginRule.oauthButtonText
        }
      }
    : site

  if (effectiveSite.authType === 'manual' || effectiveSite.authType === 'session') {
    return {
      ok: false,
      status: 'failed',
      message: '当前站点需要本人登录'
    }
  }

  const winAdapter = createEmbeddedWindowAdapter(wc)
  const runnerAdapter = createEmbeddedRunnerAdapter(popupWindows)

  const stopActive = (): void => {
    if (!wc.isDestroyed() && typeof wc.stop === 'function') {
      try {
        wc.stop()
      } catch {
        // ignore
      }
    }
    for (const popup of popupWindows) {
      if (!popup.isDestroyed() && typeof popup.webContents?.stop === 'function') {
        try {
          popup.webContents.stop()
        } catch {
          // ignore
        }
      }
    }
  }

  const waitCf = async (targetWin: BrowserWindow, _stage: string): Promise<void> => {
    if (signal.aborted) throw new Error('CANCELLED')
    await waitForPageReadyAndClearCF(targetWin, {
      siteName: effectiveSite.name,
      autoWaitSeconds: effectiveSite.cfAutoWaitSeconds ?? settings.cfAutoWaitSeconds ?? 12,
      manualTimeoutSeconds: settings.cfManualTimeoutSeconds ?? 180,
      idleTimeoutSeconds: settings.cfIdleTimeoutSeconds ?? 20,
      deferToManualQueue: false,
      autoHideAfterCf: false,
      alwaysShowWindow: true,
      signal
    })
  }

  const noopStatus = (): void => {}
  const noopLog = (): void => {}

  const executeLogin = async (): Promise<EmbeddedBrowserAutoLoginResult> => {
    await waitCf(winAdapter, '页面检查')
    if (effectiveSite.loginRule.loggedInSelector) {
      const page = await inspectPage(winAdapter, {
        loggedInSelector: effectiveSite.loginRule.loggedInSelector,
        successKeywords: [],
        alreadySignedKeywords: []
      })
      if (page.hasLoggedInSelector) {
        return {
          ok: true,
          status: 'already_logged_in',
          message: '检测到当前页面已处于登录状态'
        }
      }
    }

    if (effectiveSite.authType === 'linuxdo' || effectiveSite.authType === 'github') {
      const provider = effectiveSite.authType
      const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
      const outcome = await performOAuthLogin({
        runner: runnerAdapter,
        win: winAdapter,
        site: effectiveSite,
        provider,
        waitCf,
        updateStatus: noopStatus,
        pushLog: noopLog,
        signal
      })
      if (outcome === 'provider_auth_required') {
        const reason = `${label} 基础账号未登录或会话已失效，请先在左侧栏登录 ${label}`
        onProviderSessionInvalidated(provider, reason)
        return { ok: false, status: 'auth_required', message: reason }
      }
      if (outcome !== 'ok') {
        return { ok: false, status: 'failed', message: outcome }
      }
      return { ok: true, status: 'success', message: `已通过 ${label} 自动完成登录` }
    }

    const pwdOutcome = await performPasswordLogin({
      runner: runnerAdapter,
      win: winAdapter,
      site: effectiveSite,
      password: password ?? '',
      waitCf,
      updateStatus: noopStatus,
      pushLog: noopLog,
      signal
    })
    if (pwdOutcome !== 'ok') {
      return { ok: false, status: 'failed', message: pwdOutcome }
    }
    return { ok: true, status: 'success', message: '已自动填充账号密码完成登录' }
  }

  try {
    return await raceWithAbort(executeLogin(), signal, stopActive)
  } catch (err) {
    if (signal.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
      return { ok: false, status: 'cancelled', message: '已取消自动登录' }
    }
    return {
      ok: false,
      status: 'failed',
      message: err instanceof Error ? err.message : '自动登录失败'
    }
  }
}
