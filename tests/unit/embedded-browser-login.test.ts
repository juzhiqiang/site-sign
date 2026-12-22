import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import type { AppSettings, SiteConfig } from '../../src/shared/types'

const mocks = vi.hoisted(() => ({
  inspectPage: vi.fn(),
  performOAuthLogin: vi.fn(),
  performPasswordLogin: vi.fn(),
  waitForCf: vi.fn(async (..._args: unknown[]) => ({ encounteredCf: false, requiredManual: false }))
}))

vi.mock('../../src/main/engine/cloudflare', () => ({
  clearHeaderSignal: vi.fn(),
  waitForPageReadyAndClearCF: (...args: unknown[]) => mocks.waitForCf(...args)
}))

vi.mock('../../src/main/engine/dom-helpers', () => ({
  inspectPage: (...args: unknown[]) => mocks.inspectPage(...args)
}))

vi.mock('../../src/main/engine/site-login', () => ({
  performOAuthLogin: (...args: unknown[]) => mocks.performOAuthLogin(...args),
  performPasswordLogin: (...args: unknown[]) => mocks.performPasswordLogin(...args)
}))

import { runEmbeddedBrowserAutoLogin } from '../../src/main/engine/embedded-browser-login'

function makeFakeWebContents(url = 'https://demo.example.com/login') {
  const stop = vi.fn()
  const loadURL = vi.fn(async () => {})
  const wc = {
    id: 7,
    isDestroyed: () => false,
    getURL: () => url,
    getTitle: () => 'Login',
    stop,
    loadURL,
    once: vi.fn(),
    removeListener: vi.fn(),
    session: {}
  } as unknown as WebContents
  return { wc, stop, loadURL }
}

function makeSite(authType: SiteConfig['authType']): SiteConfig {
  return {
    id: 's1',
    name: '演示站',
    siteUrl: 'https://demo.example.com',
    loginUrl: 'https://demo.example.com/login',
    checkinUrl: 'https://demo.example.com/checkin',
    authType,
    enabled: true,
    loginRule: authType === 'password' ? { username: 'alice' } : { oauthButtonText: 'Linux' },
    checkinRule: { mode: 'click', successKeywords: ['成功'], alreadySignedKeywords: ['已签'] },
    createdAt: '',
    updatedAt: ''
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.inspectPage.mockResolvedValue({
    url: 'https://demo.example.com/login',
    title: 'Login',
    bodyText: '',
    observedTexts: [],
    hasLoggedInSelector: false,
    hasPasswordInput: true
  })
  mocks.performPasswordLogin.mockResolvedValue('ok')
  mocks.performOAuthLogin.mockResolvedValue('ok')
})

describe('runEmbeddedBrowserAutoLogin', () => {
  it('rejects manual-only sites cleanly without attempting login', async () => {
    const { wc } = makeFakeWebContents()
    const res = await runEmbeddedBrowserAutoLogin({
      wc,
      site: makeSite('manual'),
      settings: {} as AppSettings,
      popupWindows: new Set<BrowserWindow>(),
      signal: new AbortController().signal,
      onProviderSessionInvalidated: vi.fn()
    })
    expect(res.ok).toBe(false)
    expect(res.status).toBe('failed')
    expect(mocks.performPasswordLogin).not.toHaveBeenCalled()
    expect(mocks.performOAuthLogin).not.toHaveBeenCalled()
  })

  it('short-circuits with already_logged_in when loggedInSelector is already present', async () => {
    mocks.inspectPage.mockResolvedValueOnce({
      url: 'https://demo.example.com/console',
      title: 'Console',
      bodyText: '',
      observedTexts: [],
      hasLoggedInSelector: true,
      hasPasswordInput: false
    })
    const site = makeSite('password')
    site.loginRule.loggedInSelector = '#user-badge'
    const { wc } = makeFakeWebContents('https://demo.example.com/console')

    const res = await runEmbeddedBrowserAutoLogin({
      wc,
      site,
      password: 'secret',
      settings: {} as AppSettings,
      popupWindows: new Set<BrowserWindow>(),
      signal: new AbortController().signal,
      onProviderSessionInvalidated: vi.fn()
    })
    expect(res.ok).toBe(true)
    expect(res.status).toBe('already_logged_in')
    expect(mocks.performPasswordLogin).not.toHaveBeenCalled()
  })

  it('runs performPasswordLogin inside the embedded WebContentsView tab', async () => {
    const { wc } = makeFakeWebContents()
    const res = await runEmbeddedBrowserAutoLogin({
      wc,
      site: makeSite('password'),
      password: 'secret-password',
      settings: {} as AppSettings,
      popupWindows: new Set<BrowserWindow>(),
      signal: new AbortController().signal,
      onProviderSessionInvalidated: vi.fn()
    })
    expect(res).toMatchObject({ ok: true, status: 'success' })
    expect(mocks.performPasswordLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        password: 'secret-password'
      })
    )
    expect(JSON.stringify(res)).not.toContain('secret-password')
  })

  it('reports auth_required and invalidates provider state when OAuth provider session has expired', async () => {
    mocks.performOAuthLogin.mockResolvedValueOnce('provider_auth_required')
    const onInvalidated = vi.fn()
    const { wc } = makeFakeWebContents()
    const res = await runEmbeddedBrowserAutoLogin({
      wc,
      site: makeSite('linuxdo'),
      settings: {} as AppSettings,
      popupWindows: new Set<BrowserWindow>(),
      signal: new AbortController().signal,
      onProviderSessionInvalidated: onInvalidated
    })
    expect(res).toMatchObject({ ok: false, status: 'auth_required' })
    expect(onInvalidated).toHaveBeenCalledWith('linuxdo', expect.stringContaining('Linux.do'))
  })

  it('cancels promptly and stops WebContents loading when signal aborts', async () => {
    mocks.performOAuthLogin.mockImplementationOnce(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('CANCELLED')), { once: true })
        })
    )
    const { wc, stop } = makeFakeWebContents()
    const controller = new AbortController()
    const pending = runEmbeddedBrowserAutoLogin({
      wc,
      site: makeSite('linuxdo'),
      settings: {} as AppSettings,
      popupWindows: new Set<BrowserWindow>(),
      signal: controller.signal,
      onProviderSessionInvalidated: vi.fn()
    })
    await vi.waitFor(() => expect(mocks.performOAuthLogin).toHaveBeenCalledTimes(1))
    controller.abort()
    const res = await pending
    expect(res).toMatchObject({ ok: false, status: 'cancelled' })
    expect(stop).toHaveBeenCalled()
  })
})
