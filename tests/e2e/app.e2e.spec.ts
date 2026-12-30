import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import type { SiteSignApi } from '../../src/shared/ipc'
import { getPartitionForSite } from '../../src/shared/session-utils'
import type { SiteConfig, SiteUpsertInput } from '../../src/shared/types'
import { startMockSitesServer, type MockSitesHarness } from './mock-sites-server'

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'test-results/screenshots')

async function waitForWindowByUrl(
  electronApp: ElectronApplication,
  urlSubstring: string,
  timeoutMs: number = 15_000
): Promise<Page> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const page of electronApp.windows()) {
      try {
        if (!page.isClosed() && page.url().includes(urlSubstring)) {
          return page
        }
      } catch {
        // ignore closing windows
      }
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for Electron window matching "${urlSubstring}"`)
}

async function isWindowVisibleByUrl(
  electronApp: ElectronApplication,
  urlSubstring: string
): Promise<boolean> {
  return await electronApp.evaluate(({ BrowserWindow }, needle) => {
    const win = BrowserWindow.getAllWindows().find(
      (w) => !w.isDestroyed() && w.webContents.getURL().includes(needle)
    )
    return win ? win.isVisible() : false
  }, urlSubstring)
}

async function setMainWindowSize(
  electronApp: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  await electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      if (mainWin) {
        mainWin.setContentSize(size.width, size.height)
        mainWin.center()
      }
    },
    { width, height }
  )
  await new Promise((r) => setTimeout(r, 200))
}

async function assertDesignSpecOnPage(page: Page, label: string): Promise<void> {
  const audit = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth
    const tableShell = document.querySelector('.table-shell') as HTMLElement | null
    const tableOverflow = tableShell ? tableShell.scrollWidth - tableShell.clientWidth : 0

    const topbar = document.querySelector('.topbar') as HTMLElement | null
    const topbarHeight = topbar ? topbar.getBoundingClientRect().height : 0
    const reducedTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)').matches
    const topbarBackdrop = topbar ? window.getComputedStyle(topbar).backdropFilter : ''
    const sidebar = document.querySelector('.app-sidebar') as HTMLElement | null
    const sidebarVisible = Boolean(sidebar && sidebar.getBoundingClientRect().width > 0)
    const shellBand = document.querySelector('.shell-band') as HTMLElement | null
    const shellBandPosition = shellBand ? window.getComputedStyle(shellBand).position : 'static'
    const bodyBgImage = window.getComputedStyle(document.body).backgroundImage

    const smallFontViolations: Array<{ text: string; fontSize: number }> = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let node: Node | null = walker.nextNode()
    while (node) {
      const text = (node.textContent || '').trim()
      if (text.length > 0 && node.parentElement) {
        const el = node.parentElement
        const rect = el.getBoundingClientRect()
        const style = window.getComputedStyle(el)
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          !el.classList.contains('sr-only') &&
          style.visibility !== 'hidden' &&
          style.display !== 'none'
        ) {
          const px = parseFloat(style.fontSize)
          if (px < 12.9) {
            smallFontViolations.push({ text: text.slice(0, 30), fontSize: px })
          }
        }
      }
      node = walker.nextNode()
    }

    const bodyText = document.body.innerText || ''
    const hasEmDash = bodyText.includes('—')
    const hasSpacedEnDash = bodyText.includes(' – ')

    return {
      overflow,
      tableOverflow,
      topbarHeight,
      reducedTransparency,
      topbarBackdrop,
      sidebarVisible,
      shellBandPosition,
      bodyBgImage,
      smallFontViolations,
      hasEmDash,
      hasSpacedEnDash
    }
  })

  expect(audit.overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0)
  expect(audit.tableOverflow, `${label}: table horizontal overflow`).toBeLessThanOrEqual(0)
  expect(audit.topbarHeight, `${label}: topbar single-line height`).toBeLessThanOrEqual(62)
  if (!audit.reducedTransparency) {
    expect(audit.topbarBackdrop, `${label}: topbar frosted glass blur active`).toContain('blur(')
  }
  expect(audit.sidebarVisible, `${label}: macOS left sidebar visible`).toBe(true)
  expect(
    audit.shellBandPosition,
    `${label}: shell-band does not stack sticky over content`
  ).not.toBe('sticky')
  expect(audit.shellBandPosition, `${label}: shell-band is not fixed over content`).not.toBe(
    'fixed'
  )
  expect(audit.bodyBgImage, `${label}: zero decorative body background gradients`).toBe('none')
  expect(audit.smallFontViolations, `${label}: font-size >= 13px`).toEqual([])
  expect(audit.hasEmDash, `${label}: zero em-dash`).toBe(false)
  expect(audit.hasSpacedEnDash, `${label}: zero spaced en-dash`).toBe(false)
}

test.describe.serial('SiteSign Electron E2E & Visual Audit', () => {
  let mock: MockSitesHarness
  let electronApp: ElectronApplication
  let mainPage: Page
  let userDataDir: string

  let linuxdoSiteId = ''
  let passwordSiteId = ''
  let cfSlowSiteId = ''
  let cfTurnstileSiteId = ''
  let manualAutoSiteId = ''
  let manualMarkSiteId = ''

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
    mock = await startMockSitesServer()
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitesign-e2e-'))

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) env[k] = v
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.HTTP_PROXY
    delete env.HTTPS_PROXY
    delete env.ALL_PROXY
    delete env.http_proxy
    delete env.https_proxy
    delete env.all_proxy
    env.SITESIGN_E2E = '1'
    env.SITESIGN_DISABLE_TRAY = '1'
    env.SITESIGN_DISABLE_STARTUP_CATCHUP = '1'
    env.SITESIGN_USER_DATA_DIR = userDataDir
    env.SITESIGN_LINUXDO_BASE_URL = mock.linuxdoBaseUrl
    env.SITESIGN_GITHUB_BASE_URL = mock.githubBaseUrl
    env.SITESIGN_UPDATE_API_URL = `${mock.sitesBaseUrl}/mock-github/releases/latest`

    electronApp = await electron.launch({
      args: ['--no-proxy-server', path.resolve(process.cwd(), 'out/main/index.js')],
      env
    })

    mainPage = await electronApp.firstWindow()
    await mainPage.waitForLoadState('domcontentloaded')
    await expect(mainPage.locator('.brand-title')).toHaveText('SiteSign')
    await mainPage.evaluate(async () =>
      (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi.updateSettings({
        scheduleEnabled: false,
        identityKeepAliveMinutes: 0
      })
    )
  })

  test.afterAll(async () => {
    if (electronApp) {
      await electronApp.close()
    }
    if (mock) {
      await mock.close()
    }
    if (userDataDir && fs.existsSync(userDataDir)) {
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('1. Pre-flight gating skips Linux.do sites when logged out while password site succeeds, then login + one-click resume succeeds', async () => {
    // Add Linux.do dependent site through the real SiteDrawer UI
    await mainPage.getByTestId('btn-add-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    await mainPage.getByTestId('input-site-name').fill('Linux.do 中转站')
    await mainPage.getByTestId('select-auth-type').selectOption('linuxdo')
    await mainPage.getByTestId('input-site-url').fill(`${mock.sitesBaseUrl}/ld-site`)
    await mainPage.getByTestId('input-checkin-url').fill(`${mock.sitesBaseUrl}/ld-site/checkin`)
    await mainPage.getByTestId('input-login-url').fill(`${mock.sitesBaseUrl}/ld-site/login`)
    await mainPage.getByTestId('btn-save-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()

    // Add independent password site through the real SiteDrawer UI
    await mainPage.getByTestId('btn-add-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    await mainPage.getByTestId('select-auth-type').selectOption('password')
    await mainPage.getByTestId('input-site-name').fill('账密独立签到站')
    await mainPage.getByTestId('input-site-url').fill(`${mock.sitesBaseUrl}/pwd-site`)
    await mainPage.getByTestId('input-checkin-url').fill(`${mock.sitesBaseUrl}/pwd-site/checkin`)
    await mainPage.getByTestId('input-login-url').fill(`${mock.sitesBaseUrl}/pwd-site/login`)
    await mainPage.getByTestId('input-username').fill('demo@example.com')
    await mainPage.getByTestId('input-password').fill('s3cr3t-pass')
    await mainPage.getByTestId('btn-save-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()

    const sites = await mainPage.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const snap = await api.getSnapshot()
      return snap.sites
    })
    linuxdoSiteId = sites.find((s: SiteConfig) => s.name === 'Linux.do 中转站')!.id
    passwordSiteId = sites.find((s: SiteConfig) => s.name === '账密独立签到站')!.id

    // Trigger one-click Run All while Linux.do is NOT logged in
    await mainPage.getByTestId('btn-run-all').click()

    // Linux.do site MUST be skipped with auth_required; password site MUST succeed independently
    await expect(mainPage.getByTestId(`site-status-${linuxdoSiteId}`)).toHaveText('待登录已跳过', {
      timeout: 15_000
    })
    await expect(mainPage.getByTestId(`site-status-${passwordSiteId}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    await expect(mainPage.getByTestId('banner-blocked-linuxdo')).toBeVisible()
    await expect(mainPage.getByTestId('btn-dismiss-blocked-linuxdo')).toBeVisible()
    await expect(mainPage.getByTestId('identity-status-linuxdo')).toHaveText('未登录')

    // Strictly verify the Linux.do-dependent site was NEVER hit during gating
    expect(mock.stats.linuxdoSiteHits).toBe(0)
    expect(mock.stats.passwordCheckins).toBe(1)

    // Click "去登录 Linux.do" in the banner, sign in inside the opened login window
    await mainPage.getByTestId('banner-btn-login-linuxdo').click()
    const loginWin = await waitForWindowByUrl(electronApp, `${mock.linuxdoBaseUrl}/login`)
    await loginWin.waitForLoadState('domcontentloaded')
    await loginWin.locator('#mock-ld-login-btn').click()

    // Identity strip should update automatically and offer one-click resume
    await expect(mainPage.getByTestId('identity-status-linuxdo')).toContainText(
      '已登录 @linuxtester',
      {
        timeout: 15_000
      }
    )
    await expect(mainPage.getByTestId('banner-resume-ready')).toBeVisible({ timeout: 10_000 })
    await expect(mainPage.getByTestId('btn-dismiss-resume-ready')).toBeVisible()

    // Click "立即补跑跳过站点" -> Linux.do site performs OAuth consent + check-in
    await mainPage.getByTestId('btn-resume-skipped').click()
    await expect(mainPage.getByTestId(`site-status-${linuxdoSiteId}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    await expect(mainPage.getByTestId('banner-resume-ready')).toBeHidden()
    // Re-checking identity after resume must NOT bring back the resume banner
    await mainPage.getByTestId('btn-check-linuxdo').click()
    await expect(mainPage.getByTestId('banner-resume-ready')).toBeHidden()
    expect(mock.stats.linuxdoSiteHits).toBeGreaterThanOrEqual(1)
    expect(mock.stats.linuxdoCheckins).toBe(1)
  })

  test('2. Slow Cloudflare JS challenge resolves silently in hidden window and completes check-in', async () => {
    const saved = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '慢盾测试站',
        siteUrl: `${mock.sitesBaseUrl}/cf-slow`,
        checkinUrl: `${mock.sitesBaseUrl}/cf-slow/checkin`,
        authType: 'password' as const,
        enabled: true,
        cfAutoWaitSeconds: 10,
        loginRule: { username: 'cf-user', password: 'unused-password' },
        checkinRule: {
          mode: 'click' as const,
          buttonSelector: '#checkin-btn',
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到'],
          settleDelayMs: 200
        }
      }
    )
    cfSlowSiteId = saved.id
    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${cfSlowSiteId}`)).toBeVisible()

    // Run single site with slow CF challenge
    await mainPage.getByTestId(`btn-run-single-${cfSlowSiteId}`).click()

    // Ensure it completes silently without ever showing manual CF banner or popping up the window
    let sawVisibleRunner = false
    let sawManualBanner = false
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const text = await mainPage.getByTestId(`site-status-${cfSlowSiteId}`).textContent()
      if (await mainPage.getByTestId('banner-cf-manual').isVisible()) {
        sawManualBanner = true
      }
      if (await isWindowVisibleByUrl(electronApp, '/cf-slow/checkin')) {
        sawVisibleRunner = true
      }
      if (text?.trim() === '已签到') break
      await new Promise((r) => setTimeout(r, 250))
    }

    await expect(mainPage.getByTestId(`site-status-${cfSlowSiteId}`)).toHaveText('已签到')
    expect(sawManualBanner).toBe(false)
    expect(sawVisibleRunner).toBe(false)
    expect(mock.stats.cfSlowChallengeServed).toBeGreaterThanOrEqual(1)
    expect(mock.stats.cfSlowCheckins).toBe(1)
  })

  test('3. Interactive Cloudflare Turnstile pops up visible window, user clicks checkbox, window auto-hides and check-in continues', async () => {
    const saved = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: 'Turnstile 验证站',
        siteUrl: `${mock.sitesBaseUrl}/cf-turnstile`,
        checkinUrl: `${mock.sitesBaseUrl}/cf-turnstile/checkin`,
        authType: 'password' as const,
        enabled: true,
        cfAutoWaitSeconds: 10,
        loginRule: { username: 'ts-user', password: 'unused-password' },
        checkinRule: {
          mode: 'click' as const,
          buttonSelector: '#checkin-btn',
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到'],
          settleDelayMs: 200
        }
      }
    )
    cfTurnstileSiteId = saved.id
    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${cfTurnstileSiteId}`)).toBeVisible()

    // Start single site run -> Turnstile should escalate to manual popup after ~3.5s
    await mainPage.getByTestId(`btn-run-single-${cfTurnstileSiteId}`).click()

    await expect(mainPage.getByTestId('banner-cf-manual')).toBeVisible({ timeout: 15_000 })
    await expect(mainPage.getByTestId(`site-status-${cfTurnstileSiteId}`)).toHaveText(
      '需 CF 人工确认'
    )

    // Verify runner window actually popped up visible
    await expect
      .poll(() => isWindowVisibleByUrl(electronApp, '/cf-turnstile/checkin'), { timeout: 5_000 })
      .toBe(true)

    // Click the Turnstile checkbox in the popped-up Electron BrowserWindow
    const cfWin = await waitForWindowByUrl(electronApp, '/cf-turnstile/checkin')
    await cfWin.locator('#mock-turnstile-checkbox').click()

    // Window should auto-hide after CF clears, banner disappears, and check-in finishes automatically
    await expect(mainPage.getByTestId(`site-status-${cfTurnstileSiteId}`)).toHaveText('已签到', {
      timeout: 15_000
    })
    await expect(mainPage.getByTestId('banner-cf-manual')).toBeHidden()
    await expect
      .poll(() => isWindowVisibleByUrl(electronApp, '/cf-turnstile/checkin'), { timeout: 5_000 })
      .toBe(false)
    expect(mock.stats.cfTurnstileCheckins).toBe(1)
  })

  test('4. Manual check-in site supports both automatic keyword detection and explicit UI mark', async () => {
    const manualAuto = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '手动识别演示站',
        siteUrl: `${mock.sitesBaseUrl}/manual-site`,
        checkinUrl: `${mock.sitesBaseUrl}/manual-site/checkin`,
        authType: 'manual' as const,
        enabled: true,
        loginRule: {},
        checkinRule: {
          mode: 'click' as const,
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到']
        }
      }
    )
    const manualMark = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '手动标记快捷站',
        siteUrl: `${mock.sitesBaseUrl}/manual-mark`,
        checkinUrl: `${mock.sitesBaseUrl}/manual-mark/checkin`,
        authType: 'manual' as const,
        enabled: true,
        loginRule: {},
        checkinRule: {
          mode: 'click' as const,
          successKeywords: [],
          alreadySignedKeywords: []
        }
      }
    )

    manualAutoSiteId = manualAuto.id
    manualMarkSiteId = manualMark.id
    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${manualAutoSiteId}`)).toBeVisible()

    // Open manual site inside the embedded in-app browser (no extra BrowserWindow!)
    await mainPage.getByTestId(`btn-manual-open-${manualAutoSiteId}`).click()
    await expect(mainPage.getByTestId('embedded-browser-view')).toBeVisible()

    // Strictly verify NO extra BrowserWindow was created
    const visibleWindows = await electronApp.evaluate(({ BrowserWindow }) => {
      return BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed() && w.isVisible())
        .map((w) => ({ title: w.getTitle(), url: w.webContents.getURL() }))
    })
    expect(visibleWindows).toHaveLength(1)

    // Wait for embedded WebContentsView to load and click the manual check-in button inside it
    await expect
      .poll(
        () =>
          electronApp.evaluate(async ({ BrowserWindow }) => {
            const mainWin = BrowserWindow.getAllWindows().find(
              (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
            )
            const child = mainWin?.contentView.children[0] as
              { webContents?: Electron.WebContents } | undefined
            if (!child?.webContents || child.webContents.isDestroyed()) return false
            return child.webContents.getURL().includes('/manual-site/checkin')
          }),
        { timeout: 10_000 }
      )
      .toBe(true)

    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      if (child?.webContents && !child.webContents.isDestroyed()) {
        await child.webContents.executeJavaScript(
          `document.getElementById('manual-checkin-btn')?.click()`,
          true
        )
      }
    })

    // Return to site list and verify auto keyword detection marked it signed
    await mainPage.getByTestId('btn-browser-close').click()
    await expect(mainPage.getByTestId(`site-status-${manualAutoSiteId}`)).toHaveText('已签到', {
      timeout: 10_000
    })

    // Explicitly mark second manual site as signed in workspace table
    await mainPage.getByTestId(`btn-manual-mark-${manualMarkSiteId}`).click()
    await expect(mainPage.getByTestId(`site-status-${manualMarkSiteId}`)).toHaveText('已签到')
  })

  test('5. GitHub OAuth site with window.open popup (New-API pattern) completes login and visit check-in', async () => {
    // Log into mock GitHub first via Identity Strip
    await mainPage.getByTestId('btn-login-github').click()
    const ghLoginWin = await waitForWindowByUrl(electronApp, `${mock.githubBaseUrl}/login`)
    await ghLoginWin.waitForLoadState('domcontentloaded')
    await ghLoginWin.locator('#mock-gh-login-btn').click()

    await expect(mainPage.getByTestId('identity-status-github')).toContainText('已登录 @octodev', {
      timeout: 15_000
    })

    const saved = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: 'GitHub 生态站点',
        siteUrl: `${mock.sitesBaseUrl}/gh-site/console/log`,
        loginUrl: `${mock.sitesBaseUrl}/gh-site/login`,
        authType: 'github' as const,
        enabled: true,
        loginRule: {
          oauthButtonText: 'GitHub',
          autoApproveOAuth: true,
          loginRedirectPatterns: ['/login', '/signin']
        },
        checkinRule: {
          mode: 'visit' as const,
          successKeywords: [],
          alreadySignedKeywords: [],
          settleDelayMs: 200
        }
      }
    )

    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${saved.id}`)).toBeVisible()

    await mainPage.getByTestId(`btn-run-single-${saved.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${saved.id}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    expect(mock.stats.githubCheckins).toBeGreaterThanOrEqual(1)
  })

  test('6. Closed-loop rules: requireFreshLogin + balance reading, L3 HTTP direct fast-path, and deferred need_manual queue', async () => {
    // 6a. Site H: requireFreshLogin + rewardOnLogin + balance reading
    const freshSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '退登重进验账站',
        siteUrl: `${mock.sitesBaseUrl}/fresh-reward/console`,
        loginUrl: `${mock.sitesBaseUrl}/fresh-reward/login`,
        checkinUrl: `${mock.sitesBaseUrl}/fresh-reward/console`,
        authType: 'password' as const,
        enabled: true,
        loginRule: { username: 'reward-user', password: 'reward-pass' },
        checkinRule: {
          mode: 'visit' as const,
          successKeywords: [],
          alreadySignedKeywords: [],
          settleDelayMs: 150
        },
        rules: {
          requireFreshLogin: true,
          rewardOnLogin: true,
          clearSiteCookiesOnLogout: true
        },
        verify: {
          enabled: true,
          mode: 'fetch_json' as const,
          url: '/fresh-reward/api/self',
          jsonPath: 'data.quota',
          unitDivisor: 500_000,
          unitLabel: 'USD',
          requirePositiveDelta: true
        }
      }
    )

    // 6b. Site I: L3 HTTP direct fast-path API site (no BrowserWindow needed)
    const directSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: 'HTTP 直连快路径站',
        siteUrl: `${mock.sitesBaseUrl}/direct-api`,
        authType: 'password' as const,
        enabled: true,
        loginRule: { username: 'direct-u', password: 'direct-p' },
        checkinRule: {
          mode: 'fetch' as const,
          fetchUrl: '/direct-api/checkin',
          fetchMethod: 'POST' as const,
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到']
        },
        rules: {
          directHttpEnabled: true
        }
      }
    )

    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${freshSite.id}`)).toBeVisible()
    await expect(mainPage.getByTestId(`site-row-${directSite.id}`)).toBeVisible()

    // Seed an authenticated session so both fresh-login runs have a real pre-logout baseline.
    // Missing-baseline rejection is covered by maintenance.e2e.spec.ts.
    await electronApp.evaluate(async ({ session }, origin) => {
      await session.fromPartition('persist:sitesign-browser').cookies.set({
        url: origin + '/fresh-reward',
        name: 'fresh_authed',
        value: '1',
        path: '/fresh-reward'
      })
    }, mock.sitesBaseUrl)
    await mainPage.getByTestId(`btn-run-single-${freshSite.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${freshSite.id}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    await mainPage.getByTestId(`btn-run-single-${freshSite.id}`).click()
    // The previous run's current balance can remain visible while the next run is starting.
    // Wait for both actual completed records, not reused content from the first run.
    await expect
      .poll(
        () =>
          mainPage.evaluate(async (siteId) => {
            const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
            return (await api.getSnapshot()).runs
              .filter((run) => run.finishedAt)
              .flatMap((run) =>
                run.results
                  .filter((result) => result.siteId === siteId)
                  .map((result) => ({ status: result.status, after: result.balance?.after }))
              )
              .sort((a, b) => (a.after ?? 0) - (b.after ?? 0))
          }, freshSite.id),
        { timeout: 20_000 }
      )
      .toEqual([
        { status: 'success', after: 3 },
        { status: 'success', after: 4 }
      ])
    await expect(mainPage.getByTestId(`site-row-${freshSite.id}`)).toContainText('余额 4 USD', {
      timeout: 20_000
    })
    expect(mock.stats.freshRewardLogins).toBe(2)

    // Run HTTP direct fast-path site
    await mainPage.getByTestId(`btn-run-single-${directSite.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${directSite.id}`)).toHaveText('已签到', {
      timeout: 15_000
    })
    expect(mock.stats.directHttpCheckins).toBe(1)

    // Open an auto site directly inside the embedded in-app browser without spawning an external window
    await mainPage.getByTestId(`btn-open-site-${freshSite.id}`).click()
    await expect(mainPage.getByTestId('embedded-browser-view')).toBeVisible()
    await expect(mainPage.getByTestId('embedded-browser-url')).toHaveValue(
      /\/fresh-reward\/console/,
      {
        timeout: 10_000
      }
    )

    const visibleWindows = await electronApp.evaluate(({ BrowserWindow }) => {
      return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible()).length
    })
    expect(visibleWindows).toBe(1)

    await expect
      .poll(
        () =>
          electronApp.evaluate(async ({ BrowserWindow }) => {
            const mainWin = BrowserWindow.getAllWindows().find(
              (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
            )
            const child = mainWin?.contentView.children[0] as
              { webContents?: Electron.WebContents } | undefined
            if (!child?.webContents || child.webContents.isDestroyed()) return ''
            return await child.webContents.executeJavaScript(
              `document.querySelector('h1')?.textContent || ''`,
              true
            )
          }),
        { timeout: 10_000 }
      )
      .toContain('退登重进奖励站控制台')

    await mainPage.waitForTimeout(250)
    await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'embedded-browser-1200x780.png') })

    await mainPage.getByTestId('btn-browser-close').click()
    await expect(mainPage.getByTestId(`site-status-${freshSite.id}`)).toHaveText('已签到')

    // 6c. Recipe DSL (steps) end-to-end verification: click -> extract_text -> fill {{copied}} -> click -> assert_text
    const recipeSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '步骤链口令站',
        siteUrl: `${mock.sitesBaseUrl}/recipe-site`,
        checkinUrl: `${mock.sitesBaseUrl}/recipe-site/checkin`,
        authType: 'password' as const,
        enabled: true,
        loginRule: { username: 'r-user', password: 'r-pass' },
        checkinRule: {
          mode: 'steps' as const,
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到'],
          settleDelayMs: 100
        },
        steps: [
          { type: 'click' as const, selector: '#open-code-btn' },
          { type: 'wait' as const, ms: 150 },
          { type: 'extract_text' as const, selector: '#daily-token', saveAs: 'copied' },
          { type: 'fill' as const, selector: '#token-input', value: '{{copied}}' },
          { type: 'click' as const, selector: '#confirm-token-btn' },
          { type: 'wait' as const, ms: 200 },
          { type: 'assert_text' as const, keywords: ['口令校验通过'] }
        ]
      }
    )

    // 6d. A saved site-level false must not override global batch handoff.
    const previousDefer = await mainPage.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const { settings } = await api.getSnapshot()
      await api.updateSettings({ deferCfToManualQueue: true })
      return settings.deferCfToManualQueue
    })
    const deferCfSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '延后人工队列站',
        siteUrl: `${mock.sitesBaseUrl}/cf-turnstile`,
        checkinUrl: `${mock.sitesBaseUrl}/cf-turnstile/checkin`,
        authType: 'password' as const,
        enabled: true,
        cfAutoWaitSeconds: 4,
        loginRule: { username: 'defer-u', password: 'defer-p' },
        checkinRule: {
          mode: 'click' as const,
          buttonSelector: '#checkin-btn',
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到'],
          settleDelayMs: 100
        },
        challenge: {
          softTimeoutSeconds: 4,
          deferToManualQueue: false
        }
      }
    )

    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${recipeSite.id}`)).toBeVisible()
    await expect(mainPage.getByTestId(`site-row-${deferCfSite.id}`)).toBeVisible()

    // Trigger Run All: previously completed sites are idempotently skipped, recipeSite succeeds, and deferCfSite queues into need_manual
    await mainPage.getByTestId('btn-run-all').click()
    await expect(mainPage.getByTestId(`site-status-${recipeSite.id}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    expect(mock.stats.recipeCheckins).toBe(1)

    await expect(mainPage.getByTestId(`site-status-${deferCfSite.id}`)).toHaveText('待人工接力', {
      timeout: 20_000
    })
    await expect(mainPage.getByTestId('banner-manual-queue')).toBeVisible({ timeout: 10_000 })

    // Open deferred item from manual queue inside embedded browser, then close and clear queue
    await mainPage.getByTestId(`btn-open-manual-queue-${deferCfSite.id}`).click()
    await expect(mainPage.getByTestId('embedded-browser-view')).toBeVisible()
    await mainPage.getByTestId('btn-browser-close').click()
    await mainPage.getByTestId('btn-clear-manual-queue').click()
    await expect(mainPage.getByTestId('banner-manual-queue')).toBeHidden()
    await mainPage.evaluate((deferCfToManualQueue) => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      return api.updateSettings({ deferCfToManualQueue })
    }, previousDefer)
  })

  test('7. Real-world heuristics: modal login + terms checkbox + static rule diff, collapsible password accordion, site-side OAuth fault & failure screenshot evidence', async () => {
    // 7a. Modal login + Reka terms checkbox + long marketing card decoy + static "重复签到/获得" rule text
    const modalTermsSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '弹窗协议测试站',
        siteUrl: `${mock.sitesBaseUrl}/modal-terms-site`,
        checkinUrl: `${mock.sitesBaseUrl}/modal-terms-site`,
        authType: 'linuxdo' as const,
        enabled: true,
        loginRule: {
          oauthButtonText: 'Linux',
          autoApproveOAuth: true,
          loginRedirectPatterns: ['/login']
        },
        checkinRule: {
          mode: 'click' as const,
          buttonText: '签到',
          successKeywords: ['签到成功', '获得'],
          alreadySignedKeywords: ['已签到', '重复签到'],
          settleDelayMs: 100
        }
      }
    )

    // 7b. Collapsible password form accordion (aria-controls="password-login-fields")
    const accordionSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '折叠账密测试站',
        siteUrl: `${mock.sitesBaseUrl}/accordion-pwd/checkin`,
        loginUrl: `${mock.sitesBaseUrl}/accordion-pwd/sign-in`,
        checkinUrl: `${mock.sitesBaseUrl}/accordion-pwd/checkin`,
        authType: 'password' as const,
        enabled: true,
        loginRule: {
          username: '123456789',
          password: 'secret-password'
        },
        checkinRule: {
          mode: 'click' as const,
          buttonText: '立即签到',
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['已签到'],
          settleDelayMs: 100
        }
      }
    )

    // 7c. Site-side OAuth fault (unauthorized_client) -> fast fail + 站点侧故障 + failure screenshot evidence
    const faultyOAuthSite = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.upsertSite(input)
      },
      {
        name: '故障OAuth测试站',
        siteUrl: `${mock.sitesBaseUrl}/faulty-oauth/checkin`,
        loginUrl: `${mock.sitesBaseUrl}/faulty-oauth/login`,
        authType: 'linuxdo' as const,
        enabled: true,
        loginRule: {
          oauthButtonText: 'Linux',
          autoApproveOAuth: true,
          loginRedirectPatterns: ['/login']
        },
        checkinRule: {
          mode: 'visit' as const,
          successKeywords: [],
          alreadySignedKeywords: [],
          settleDelayMs: 100
        }
      }
    )

    await mainPage.reload()
    await expect(mainPage.getByTestId(`site-row-${modalTermsSite.id}`)).toBeVisible()
    await expect(mainPage.getByTestId(`site-row-${accordionSite.id}`)).toBeVisible()
    await expect(mainPage.getByTestId(`site-row-${faultyOAuthSite.id}`)).toBeVisible()

    // Run 7a: modal login + terms checkbox + static rule diff
    await mainPage.getByTestId(`btn-run-single-${modalTermsSite.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${modalTermsSite.id}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    expect(mock.stats.modalTermsCheckins).toBe(1)

    // Run 7b: collapsible password accordion
    await mainPage.getByTestId(`btn-run-single-${accordionSite.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${accordionSite.id}`)).toHaveText('已签到', {
      timeout: 20_000
    })
    expect(mock.stats.accordionPwdCheckins).toBe(1)

    // 7b-2: Custom non-standard pre-login toggle configured via visual PreLoginSteps editor in SiteDrawer
    await mainPage.getByTestId('btn-add-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    await mainPage.getByTestId('select-auth-type').selectOption('password')
    await mainPage.getByTestId('input-site-name').fill('自定义前置动作链站')
    await mainPage
      .getByTestId('input-site-url')
      .fill(`${mock.sitesBaseUrl}/custom-prelogin/checkin`)
    await mainPage
      .getByTestId('input-login-url')
      .fill(`${mock.sitesBaseUrl}/custom-prelogin/sign-in`)
    await mainPage
      .getByTestId('input-checkin-url')
      .fill(`${mock.sitesBaseUrl}/custom-prelogin/checkin`)
    await mainPage.getByTestId('input-username').fill('prelogin-user')
    await mainPage.getByTestId('input-password').fill('prelogin-pass')

    await mainPage.getByTestId('pre-login-steps-summary').click()
    await expect(mainPage.getByTestId('pre-login-steps-editor')).toBeVisible()
    await mainPage.getByTestId('btn-insert-pre-login-template').click()
    await expect(mainPage.getByTestId('pre-login-step-card')).toHaveCount(2)
    await mainPage.getByTestId('btn-pre-login-mode-json').click()
    await mainPage.getByTestId('textarea-pre-login-steps-json').fill(
      JSON.stringify([
        { type: 'click', selector: '#close-promo-btn', optional: true },
        { type: 'click', selector: '#custom-entry-tab' },
        { type: 'wait', ms: 150 }
      ])
    )
    await mainPage.getByTestId('btn-pre-login-mode-visual').click()
    await expect(mainPage.getByTestId('pre-login-step-card')).toHaveCount(3)

    await mainPage.getByTestId('btn-dry-run-site').click()
    await expect(mainPage.getByTestId('dry-run-result')).toBeVisible({ timeout: 20_000 })
    await expect(mainPage.getByTestId('dry-run-status')).toHaveText('已签到')
    expect(mock.stats.customPreloginCheckins).toBe(1)

    await mainPage.getByRole('button', { name: '关闭抽屉' }).click()
    await expect(mainPage.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await mainPage.getByRole('button', { name: '放弃修改', exact: true }).click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()

    // Run 7c: site-side OAuth fault fails fast, shows 站点侧故障, and records failure screenshot evidence
    await mainPage.getByTestId(`btn-run-single-${faultyOAuthSite.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${faultyOAuthSite.id}`)).toHaveText(
      '站点侧故障',
      { timeout: 15_000 }
    )

    // Open Logs view and verify captured failure evidence & lazy-loaded screenshot PNG
    await mainPage.getByRole('tab', { name: '执行日志' }).click()
    await expect(mainPage.getByTestId('failure-evidence-box')).toBeVisible({ timeout: 5_000 })
    const toggleBtn = mainPage.getByTestId('btn-toggle-evidence')
    await expect(toggleBtn).toBeVisible()
    await toggleBtn.click()
    const img = mainPage.getByTestId('evidence-screenshot-img')
    await expect(img).toBeVisible({ timeout: 5_000 })
    const naturalWidth = await img.evaluate((el) => (el as HTMLImageElement).naturalWidth)
    expect(naturalWidth).toBeGreaterThan(0)
    await toggleBtn.click()

    // 7d. Visual element picker in embedded browser: skips dynamic Base UI ID, picks stable data-testid, and applies to site config
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await mainPage.getByTestId(`btn-open-site-${modalTermsSite.id}`).click()
    await expect(mainPage.getByTestId('embedded-browser-view')).toBeVisible()

    await expect
      .poll(
        () =>
          electronApp.evaluate(async ({ BrowserWindow }) => {
            const mainWin = BrowserWindow.getAllWindows().find(
              (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
            )
            const child = mainWin?.contentView.children[0] as
              { webContents?: Electron.WebContents } | undefined
            if (!child?.webContents || child.webContents.isDestroyed()) return false
            return child.webContents.getURL().includes('/modal-terms-site')
          }),
        { timeout: 10_000 }
      )
      .toBe(true)

    await mainPage.getByTestId('btn-browser-picker').click()
    await expect(mainPage.getByTestId('picker-active-banner')).toBeVisible()

    // Simulate user clicking the button with dynamic Base UI ID + stable data-testid inside WebContentsView
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      if (child?.webContents && !child.webContents.isDestroyed()) {
        await child.webContents.executeJavaScript(
          `document.getElementById('base-ui-_r_picker_')?.click()`,
          true
        )
      }
    })

    await expect(mainPage.getByTestId('picker-result-bar')).toBeVisible({ timeout: 5_000 })
    await expect(mainPage.getByTestId('picked-selector-value')).toHaveText(
      '[data-testid="picker-demo-btn"]'
    )
    await expect(mainPage.getByTestId('picker-match-count')).toHaveText('唯一命中 (1)')
    await assertDesignSpecOnPage(mainPage, 'picker-result-bar')

    // Apply directly to pre-login steps (must NOT alter checkinRule.mode), check-in button, and recipe steps, then verify persisted snapshot
    await mainPage.getByTestId('btn-append-pre-login-step').click()
    await expect(mainPage.getByTestId('picker-feedback')).toContainText('已追加登录前步骤')
    const afterPreLoginPick = await mainPage.evaluate(async (siteId: string) => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const snap = await api.getSnapshot()
      return snap.sites.find((s) => s.id === siteId)
    }, modalTermsSite.id)
    expect(afterPreLoginPick?.checkinRule.mode).toBe('click')
    expect(afterPreLoginPick?.loginRule.preLoginSteps).toEqual([
      {
        type: 'click',
        selector: '[data-testid="picker-demo-btn"]',
        text: '拾取目标按钮'
      }
    ])

    await mainPage.getByTestId('btn-apply-checkin-btn').click()
    await expect(mainPage.getByTestId('picker-feedback')).toContainText('已设为签到按钮')
    await mainPage.getByTestId('btn-append-recipe-step').click()
    await expect(mainPage.getByTestId('picker-feedback')).toContainText('已追加到动作链')

    const updatedSite = await mainPage.evaluate(async (siteId: string) => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const snap = await api.getSnapshot()
      return snap.sites.find((s) => s.id === siteId)
    }, modalTermsSite.id)

    expect(updatedSite?.checkinRule.buttonSelector).toBe('[data-testid="picker-demo-btn"]')
    expect(updatedSite?.checkinRule.buttonText).toBe('拾取目标按钮')
    expect(updatedSite?.checkinRule.mode).toBe('steps')
    expect(updatedSite?.loginRule.preLoginSteps).toEqual([
      {
        type: 'click',
        selector: '[data-testid="picker-demo-btn"]',
        text: '拾取目标按钮'
      }
    ])
    expect(updatedSite?.steps).toEqual([
      {
        type: 'click',
        selector: '[data-testid="picker-demo-btn"]',
        text: '拾取目标按钮'
      }
    ])

    // 7d-2. Open Shadow DOM floating check-in button picker (#ck-widget-host >>> #fab) & execution
    await mainPage.getByTestId('btn-browser-picker').click()
    await expect(mainPage.getByTestId('picker-active-banner')).toBeVisible()
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      if (child?.webContents && !child.webContents.isDestroyed()) {
        await child.webContents.executeJavaScript(
          `document.getElementById('ck-widget-host')?.shadowRoot?.getElementById('fab')?.click()`,
          true
        )
      }
    })
    await expect(mainPage.getByTestId('picker-result-bar')).toBeVisible({ timeout: 5_000 })
    await expect(mainPage.getByTestId('picked-selector-value')).toHaveText(
      '#ck-widget-host >>> #fab'
    )

    // Verify dry-run automation clicks through open Shadow DOM (#fab -> #go) and asserts Shadow DOM text
    const shadowDryRes = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.dryRunSite(input)
      },
      {
        name: 'ShadowDOM 悬浮签到站',
        siteUrl: `${mock.sitesBaseUrl}/modal-terms-site`,
        checkinUrl: `${mock.sitesBaseUrl}/modal-terms-site`,
        authType: 'linuxdo' as const,
        enabled: true,
        loginRule: { oauthButtonText: 'Linux', autoApproveOAuth: true },
        checkinRule: {
          mode: 'steps' as const,
          successKeywords: ['Shadow 已到账'],
          alreadySignedKeywords: ['今日已签到'],
          settleDelayMs: 100
        },
        steps: [
          { type: 'click' as const, selector: '#ck-widget-host >>> #fab' },
          { type: 'wait' as const, ms: 120 },
          { type: 'click' as const, selector: '#ck-widget-host >>> #go' },
          { type: 'wait' as const, ms: 120 },
          { type: 'assert_text' as const, keywords: ['Shadow 已到账'] }
        ]
      }
    )
    expect(shadowDryRes.status).toBe('success')

    // 7d-3. Cross-origin embedded <iframe> element picker & automated click + keyword detection
    await mainPage
      .getByTestId('embedded-browser-url')
      .fill(`${mock.sitesBaseUrl}/custom/daily-checkin`)
    await mainPage.getByTestId('embedded-browser-url').press('Enter')

    // Wait for cross-origin iframe subframe to finish loading inside EmbeddedBrowser WebContentsView
    await expect
      .poll(
        () =>
          electronApp.evaluate(({ BrowserWindow }, expectedOrigin) => {
            const mainWin = BrowserWindow.getAllWindows().find(
              (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
            )
            const child = mainWin?.contentView.children[0] as
              { webContents?: Electron.WebContents } | undefined
            const mainFrame = child?.webContents?.mainFrame
            if (!mainFrame) return false
            return mainFrame.framesInSubtree.some(
              (f) => f !== mainFrame && (f.url || '').startsWith(expectedOrigin)
            )
          }, mock.iframeBaseUrl),
        { timeout: 10_000 }
      )
      .toBe(true)

    await mainPage.getByTestId('btn-browser-picker').click()
    await expect(mainPage.getByTestId('picker-active-banner')).toBeVisible()

    // Click the button inside the cross-origin iframe subframe while picker mode is active
    await electronApp.evaluate(async ({ BrowserWindow }, expectedOrigin) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      const mainFrame = child?.webContents?.mainFrame
      const sub = mainFrame?.framesInSubtree.find(
        (f) => f !== mainFrame && (f.url || '').startsWith(expectedOrigin)
      )
      if (sub && !sub.isDestroyed()) {
        await sub.executeJavaScript(`document.getElementById('iframe-checkin-btn')?.click()`, true)
      }
    }, mock.iframeBaseUrl)

    const expectedIframeSelector = `iframe[src*="${new URL(mock.iframeBaseUrl).host}"] >>> #iframe-checkin-btn`
    await expect(mainPage.getByTestId('picker-result-bar')).toBeVisible({ timeout: 5_000 })
    await expect(mainPage.getByTestId('picked-selector-value')).toHaveText(expectedIframeSelector)

    // Verify automated click check-in using the picked cross-origin iframe selector
    const iframePickedRes = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.dryRunSite(input)
      },
      {
        name: 'Iframe 拾取签到站',
        siteUrl: `${mock.sitesBaseUrl}/custom/daily-checkin`,
        checkinUrl: `${mock.sitesBaseUrl}/custom/daily-checkin`,
        authType: 'password' as const,
        enabled: true,
        loginRule: { username: 'u', password: 'p' },
        checkinRule: {
          mode: 'click' as const,
          buttonSelector: expectedIframeSelector,
          buttonText: '立即签到',
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['今日已签到'],
          settleDelayMs: 150
        }
      }
    )
    expect(iframePickedRes.status).toBe('success')
    expect(mock.stats.iframeCheckins).toBe(1)

    // Verify automated click check-in WITHOUT any CSS selector (buttonText only) still clicks the
    // iframe <button> instead of the outer decoy <a> link and detects iframe success keywords
    const iframeTextRes = await mainPage.evaluate(
      async (input: SiteUpsertInput) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        return await api.dryRunSite(input)
      },
      {
        name: 'Iframe 文案自动签到站',
        siteUrl: `${mock.sitesBaseUrl}/custom/daily-checkin`,
        checkinUrl: `${mock.sitesBaseUrl}/custom/daily-checkin`,
        authType: 'password' as const,
        enabled: true,
        loginRule: { username: 'u', password: 'p' },
        checkinRule: {
          mode: 'click' as const,
          buttonText: '签到',
          successKeywords: ['签到成功'],
          alreadySignedKeywords: ['今日已签到'],
          settleDelayMs: 150
        }
      }
    )
    expect(iframeTextRes.status).toBe('success')
    expect(mock.stats.iframeCheckins).toBe(2)

    // 7d-4. External third-party desktop app protocol links (same-tab <a>, target="_blank", location.href, hidden <iframe>, HTTP 302)
    await electronApp.evaluate(() => {
      ;(globalThis as { sitesignE2eExternalOpens?: unknown[] }).sitesignE2eExternalOpens = []
    })
    await mainPage
      .getByTestId('embedded-browser-url')
      .fill(`${mock.sitesBaseUrl}/external-app-demo`)
    await mainPage.getByTestId('embedded-browser-url').press('Enter')
    await expect
      .poll(
        () =>
          electronApp.evaluate(({ BrowserWindow }) => {
            const mainWin = BrowserWindow.getAllWindows().find(
              (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
            )
            const child = mainWin?.contentView.children[0] as
              { webContents?: Electron.WebContents } | undefined
            return child?.webContents?.getURL().includes('/external-app-demo') ?? false
          }),
        { timeout: 10_000 }
      )
      .toBe(true)

    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      const wc = child?.webContents
      if (!wc || wc.isDestroyed()) return
      for (const id of [
        'ext-link-same',
        'ext-link-blank',
        'ext-btn-loc',
        'ext-btn-iframe',
        'ext-link-redirect',
        'ext-link-danger'
      ]) {
        await wc.executeJavaScript(`document.getElementById('${id}')?.click()`, true)
        await new Promise((r) => setTimeout(r, 180))
      }
    })

    await expect
      .poll(
        () =>
          electronApp.evaluate(() => {
            const list =
              (
                globalThis as {
                  sitesignE2eExternalOpens?: Array<{ url: string; sourceOrigin: string }>
                }
              ).sitesignE2eExternalOpens ?? []
            return list.map((item) => item.url)
          }),
        { timeout: 5_000 }
      )
      .toEqual([
        'cherrystudio://providers/api-keys?from=link',
        'ccswitch://import?from=blank',
        'vscode://open?from=loc',
        'tg://resolve?domain=sitesign_test',
        'cursor://deeplink/install?from=302'
      ])

    // Current embedded webpage MUST stay intact (not replaced by an error page)
    const stayedOnDemo = await electronApp.evaluate(({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      return child?.webContents?.getURL().includes('/external-app-demo') ?? false
    })
    expect(stayedOnDemo).toBe(true)

    // 7d-5. Upgraded embedded browser: multi-tab pool, anti-hijack picker + balance verify, step recorder, find-in-page, zoom & session bar
    await mainPage.getByTestId('select-browser-site').selectOption(passwordSiteId)
    await expect(mainPage.getByTestId(`browser-tab-${modalTermsSite.id}`)).toBeVisible()
    await expect(mainPage.getByTestId(`browser-tab-${passwordSiteId}`)).toBeVisible()

    // Switch back to modalTermsSite tab instantly & close second tab without closing the browser
    await mainPage.getByTestId(`browser-tab-${modalTermsSite.id}`).getByRole('tab').click()
    await mainPage.getByTestId(`btn-close-tab-${passwordSiteId}`).click()
    await expect(mainPage.getByTestId(`browser-tab-${passwordSiteId}`)).toBeHidden()
    await expect(mainPage.getByTestId('embedded-browser-view')).toBeVisible()

    // Navigate back to modal-terms-site and verify anti-hijack picker (even after page wipes console.debug) + balance selector
    await mainPage.getByTestId('embedded-browser-url').fill(`${mock.sitesBaseUrl}/modal-terms-site`)
    await mainPage.getByTestId('embedded-browser-url').press('Enter')
    await expect
      .poll(
        () =>
          electronApp.evaluate(async ({ BrowserWindow }) => {
            const mainWin = BrowserWindow.getAllWindows().find(
              (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
            )
            const child = mainWin?.contentView.children[0] as
              { webContents?: Electron.WebContents } | undefined
            if (!child?.webContents || child.webContents.isDestroyed()) return false
            if (!child.webContents.getURL().endsWith('/modal-terms-site')) return false
            return Boolean(
              await child.webContents.executeJavaScript(
                `Boolean(document.getElementById('base-ui-_r_picker_'))`,
                true
              )
            )
          }),
        { timeout: 10_000 }
      )
      .toBe(true)

    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      if (child?.webContents && !child.webContents.isDestroyed()) {
        await child.webContents.executeJavaScript(`window.console.debug = () => {}; true`, true)
      }
    })
    await mainPage.getByTestId('btn-browser-picker').click()
    await expect(mainPage.getByTestId('picker-active-banner')).toBeVisible()
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      if (child?.webContents && !child.webContents.isDestroyed()) {
        await child.webContents.executeJavaScript(
          `document.getElementById('base-ui-_r_picker_')?.click()`,
          true
        )
      }
    })
    await expect(mainPage.getByTestId('picker-result-bar')).toBeVisible({ timeout: 5_000 })
    await mainPage.getByTestId('btn-apply-balance-sel').click()
    await expect(mainPage.getByTestId('picker-feedback')).toContainText('已设为余额验账元素')
    const afterBalancePick = await mainPage.evaluate(async (siteId: string) => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      return (await api.getSnapshot()).sites.find((s) => s.id === siteId)
    }, modalTermsSite.id)
    expect(afterBalancePick?.verify?.mode).toBe('dom_selector')
    expect(afterBalancePick?.verify?.selector).toBe('[data-testid="picker-demo-btn"]')

    // Continuous step recording captures clicks without blocking interaction
    await mainPage.locator('.rule-tools summary').click()
    await mainPage.getByTestId('btn-rule-record').click()
    await expect(mainPage.getByTestId('browser-recording-bar')).toBeVisible()
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const mainWin = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.getTitle().includes('SiteSign')
      )
      const child = mainWin?.contentView.children[0] as
        { webContents?: Electron.WebContents } | undefined
      if (child?.webContents && !child.webContents.isDestroyed()) {
        await child.webContents.executeJavaScript(
          `document.getElementById('base-ui-_r_picker_')?.click()`,
          true
        )
      }
    })
    await expect(mainPage.getByTestId('recorded-steps-list')).toContainText('拾取目标按钮', {
      timeout: 5_000
    })
    await mainPage.getByTestId('btn-record-save-steps').click()
    await expect(mainPage.getByTestId('recording-saved-feedback')).toContainText('已将 1 步保存')

    // Find-in-page bar
    await mainPage.getByTestId('btn-browser-find').click()
    await expect(mainPage.getByTestId('browser-find-bar')).toBeVisible()
    await mainPage.getByTestId('input-browser-find').fill('拾取目标')
    await expect(mainPage.getByTestId('browser-find-count')).toContainText('/ 1', {
      timeout: 5_000
    })
    await mainPage.getByTestId('btn-close-find').click()
    await expect(mainPage.getByTestId('browser-find-bar')).toBeHidden()

    // Session panel & Zoom controls
    await mainPage.getByTestId('btn-browser-session').click()
    await expect(mainPage.getByTestId('browser-session-bar')).toBeVisible()
    await expect(mainPage.getByTestId('session-partition-badge')).toBeVisible()
    await mainPage.getByTestId('btn-browser-zoom-in').click()
    await expect(mainPage.getByTestId('btn-browser-zoom-pill')).toHaveText('110%')
    await mainPage.getByTestId('btn-browser-zoom-pill').click()
    await expect(mainPage.getByTestId('btn-browser-zoom-pill')).toBeHidden()
    await assertDesignSpecOnPage(mainPage, 'embedded-browser-upgraded')

    // One-click Auto Login inside embedded browser toolbar (clear cookies -> click 自动登录 -> lands logged in)
    await mainPage.getByTestId('select-browser-site').selectOption(passwordSiteId)
    await expect(mainPage.getByTestId('btn-browser-auto-login')).toBeVisible()
    await mainPage.getByTestId('btn-clear-site-cookies').click()
    await expect(mainPage.getByTestId('embedded-browser-url')).toHaveValue(/\/pwd-site\/login/, {
      timeout: 10_000
    })
    await mainPage.getByTestId('btn-browser-auto-login').click()
    await expect(mainPage.getByTestId('browser-auto-login-feedback')).toContainText(
      '已自动填充账号密码完成登录',
      { timeout: 15_000 }
    )
    await expect(mainPage.getByTestId('embedded-browser-url')).toHaveValue(/\/pwd-site\/checkin/, {
      timeout: 10_000
    })

    await mainPage.getByTestId('btn-browser-close').click()

    // 7e. Preset template selection + visible-window dry-run inside SiteDrawer BEFORE saving (zero persistence)
    const beforeDryRun = await mainPage.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const snap = await api.getSnapshot()
      return { sitesCount: snap.sites.length, runsCount: snap.runs.length }
    })

    await mainPage.getByTestId('btn-add-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    await mainPage.locator('#preset-select').selectOption('collapsible-password-checkin')
    await mainPage.getByTestId('input-site-name').fill('试运行折叠账密站')
    await mainPage.getByTestId('input-site-url').fill(`${mock.sitesBaseUrl}/accordion-pwd/checkin`)
    await mainPage.getByTestId('input-login-url').fill(`${mock.sitesBaseUrl}/accordion-pwd/sign-in`)
    await mainPage
      .getByTestId('input-checkin-url')
      .fill(`${mock.sitesBaseUrl}/accordion-pwd/checkin`)
    await mainPage.getByTestId('input-username').fill('123456789')
    await mainPage.getByTestId('input-password').fill('secret-password')

    await mainPage.getByTestId('btn-dry-run-site').click()
    await expect(mainPage.getByTestId('dry-run-result')).toBeVisible({ timeout: 20_000 })
    await expect(mainPage.getByTestId('dry-run-status')).toHaveText(/^(已签到|今日已签)$/)
    await assertDesignSpecOnPage(mainPage, 'drawer-dry-run')

    // Close drawer WITHOUT saving and verify neither sites nor runs were mutated
    await mainPage.getByRole('button', { name: '关闭抽屉' }).click()
    await expect(mainPage.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await mainPage.getByRole('button', { name: '放弃修改', exact: true }).click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()

    const afterDryRun = await mainPage.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const snap = await api.getSnapshot()
      return { sitesCount: snap.sites.length, runsCount: snap.runs.length }
    })
    expect(afterDryRun.sitesCount).toBe(beforeDryRun.sitesCount)
    expect(afterDryRun.runsCount).toBe(beforeDryRun.runsCount)

    // 7f. Visual Recipe DSL editor & multi-account duplicate/reorder inside SiteDrawer
    await mainPage.getByTestId('btn-add-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    await mainPage.getByTestId('select-auth-type').selectOption('password')
    await mainPage.getByTestId('select-checkin-mode').selectOption('steps')
    await expect(mainPage.getByTestId('recipe-steps-editor')).toBeVisible()

    // Insert phrase modal template -> 8 visual cards -> append a wait step -> 9 cards
    await mainPage.getByTestId('btn-insert-phrase-template').click()
    await expect(mainPage.getByTestId('recipe-step-card')).toHaveCount(8)
    await mainPage.getByTestId('select-new-recipe-step').selectOption('wait')
    await mainPage.getByTestId('btn-add-recipe-step').click()
    await expect(mainPage.getByTestId('recipe-step-card')).toHaveCount(9)

    // Toggle to JSON source mode and verify live sync, then switch back to visual mode
    await mainPage.getByTestId('btn-recipe-mode-json').click()
    await expect(mainPage.getByTestId('textarea-steps-json')).toHaveValue(/extract_text/)
    await expect(mainPage.getByTestId('textarea-steps-json')).toHaveValue(/\{\{copied\}\}/)
    await mainPage.getByTestId('btn-recipe-mode-visual').click()
    await expect(mainPage.getByTestId('recipe-step-card')).toHaveCount(9)

    // Expand advanced rules, add & duplicate sub-account to verify auto-partition isolation
    await mainPage.locator('.advanced-summary').click()
    await mainPage.getByTestId('btn-add-subaccount').click()
    await expect(mainPage.getByTestId('subaccount-card')).toHaveCount(1)
    await mainPage.getByTestId('btn-duplicate-subaccount-0').click()
    await expect(mainPage.getByTestId('subaccount-card')).toHaveCount(2)
    await expect(mainPage.getByTestId('accounts-section')).toContainText(
      'persist:sitesign-custom-1'
    )
    await expect(mainPage.getByTestId('accounts-section')).toContainText(
      'persist:sitesign-custom-2'
    )

    await assertDesignSpecOnPage(mainPage, 'drawer-recipe-and-accounts')
    await mainPage.getByRole('button', { name: '关闭抽屉' }).click()
    await expect(mainPage.getByRole('heading', { name: '尚有未保存的修改' })).toBeVisible()
    await mainPage.getByRole('button', { name: '放弃修改', exact: true }).click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()

    // 7g. 7-day Site Health Dashboard & consecutive failure highlight badge
    // Trigger faultyOAuthSite a second time so it reaches 2 consecutive failures
    await mainPage.getByTestId(`btn-run-single-${faultyOAuthSite.id}`).click()
    await expect(mainPage.getByTestId(`site-status-${faultyOAuthSite.id}`)).toHaveText(
      '站点侧故障',
      { timeout: 15_000 }
    )
    await expect(mainPage.getByTestId(`health-streak-badge-${faultyOAuthSite.id}`)).toContainText(
      '连败 2 次'
    )

    // Switch to Logs -> Site Health (7d) tab and verify KPIs, attention filter, and visual spec
    await mainPage.getByRole('tab', { name: '执行日志' }).click()
    await mainPage.getByTestId('tab-site-health').click()
    await expect(mainPage.getByTestId('site-health-panel')).toBeVisible()
    await expect(mainPage.getByTestId('health-overall-rate')).toHaveText(/%$/)
    await expect(mainPage.getByTestId(`health-panel-streak-${faultyOAuthSite.id}`)).toContainText(
      '连败 2 次'
    )
    await assertDesignSpecOnPage(mainPage, 'site-health-1200x780')

    await mainPage.getByTestId('btn-filter-health-attention').click()
    await expect(mainPage.getByTestId(`health-row-${faultyOAuthSite.id}`)).toBeVisible()

    // Manually marking a failing site as signed must clear its consecutive failure streak badge
    // in BOTH the 7-day Site Health Panel and the main Sites Workspace table
    await mainPage.evaluate(async (siteId: string) => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      await api.markManualSigned(siteId)
    }, faultyOAuthSite.id)
    await expect(mainPage.getByTestId(`health-panel-streak-${faultyOAuthSite.id}`)).toHaveCount(0)
    await mainPage.getByTestId('tab-logs-runs').click()

    // 7h. Quick site search in SitesWorkspace (name / URL / empty reset)
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await expect(mainPage.getByTestId(`site-status-${faultyOAuthSite.id}`)).toHaveText('已签到')
    await expect(mainPage.getByTestId(`health-streak-badge-${faultyOAuthSite.id}`)).toHaveCount(0)
    const searchInput = mainPage.getByTestId('input-site-search')
    await searchInput.fill('折叠账密')
    await expect(mainPage.getByTestId(`site-row-${accordionSite.id}`)).toBeVisible()
    await expect(mainPage.getByTestId(`site-row-${modalTermsSite.id}`)).toBeHidden()
    await searchInput.fill('不存在的测试关键字xyz')
    await expect(mainPage.getByTestId('btn-reset-empty-search')).toBeVisible()
    await mainPage.getByTestId('btn-reset-empty-search').click()
    await expect(searchInput).toHaveValue('')
    await expect(mainPage.getByTestId(`site-row-${modalTermsSite.id}`)).toBeVisible()

    // 7i. Per-site autoCheckin switch in Settings + SiteDrawer sync + Workspace "不自动" badge
    await mainPage.getByRole('tab', { name: '定时与设置' }).click()
    await expect(mainPage.getByTestId('auto-checkin-scope-section')).toBeVisible()
    const pwdAutoToggle = mainPage.getByTestId(`toggle-auto-checkin-${passwordSiteId}`)
    await expect(pwdAutoToggle).toHaveAttribute('aria-checked', 'true')
    await pwdAutoToggle.click()
    await expect(pwdAutoToggle).toHaveAttribute('aria-checked', 'false')

    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await expect(mainPage.getByTestId(`site-no-auto-badge-${passwordSiteId}`)).toHaveText('不自动')
    await expect(mainPage.getByTestId(`btn-run-single-${passwordSiteId}`)).toBeEnabled()

    // Quick search finds excluded sites by "不自动"
    await searchInput.fill('不自动')
    await expect(mainPage.getByTestId(`site-row-${passwordSiteId}`)).toBeVisible()
    await expect(mainPage.getByTestId(`site-row-${modalTermsSite.id}`)).toBeHidden()
    await mainPage.getByTestId('btn-clear-site-search').click()

    // Verify SiteDrawer reflects autoCheckin=false and toggling back ON clears the badge
    await mainPage
      .getByTestId(`site-row-${passwordSiteId}`)
      .getByRole('button', { name: /编辑/ })
      .click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    const drawerAutoCheck = mainPage.getByTestId('checkbox-auto-checkin')
    await expect(drawerAutoCheck).not.toBeChecked()
    await drawerAutoCheck.check()
    await mainPage.getByTestId('btn-save-site').click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()
    await expect(mainPage.getByTestId(`site-no-auto-badge-${passwordSiteId}`)).toHaveCount(0)

    // Leave accordionSite excluded so Test 8 also audits both the "不自动" badge & Settings excluded card visually
    await mainPage.getByRole('tab', { name: '定时与设置' }).click()
    await mainPage.getByTestId(`toggle-auto-checkin-${accordionSite.id}`).click()
    await expect(mainPage.getByTestId(`toggle-auto-checkin-${accordionSite.id}`)).toHaveAttribute(
      'aria-checked',
      'false'
    )
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await expect(mainPage.getByTestId(`site-no-auto-badge-${accordionSite.id}`)).toHaveText(
      '不自动'
    )

    // 7j. Settings sidebar navigation, cross-category search, collapsible advanced CF, and GitHub Releases updater
    await mainPage.getByRole('tab', { name: '定时与设置' }).click()
    await mainPage.getByTestId('settings-nav-engine').click()
    await expect(mainPage.getByTestId('btn-batch-concurrency-2')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(mainPage.getByTestId('settings-advanced-cf-disclosure')).not.toHaveAttribute(
      'open',
      ''
    )

    // Cross-category search finds Cookies inside Data & Maintenance directly
    await mainPage.getByTestId('input-settings-search').fill('Cookies')
    await expect(mainPage.getByTestId('settings-search-results')).toBeVisible()
    await expect(mainPage.getByTestId('btn-request-clear-cookies')).toBeVisible()
    await mainPage.getByRole('button', { name: '清除搜索' }).first().click()

    await mainPage.getByTestId('settings-nav-update').click()
    await expect(mainPage.getByTestId('update-settings-section')).toBeVisible()
    await mainPage.getByTestId('btn-check-update').click()

    await expect(mainPage.getByTestId('update-status-badge')).toContainText('发现新版本 v9.9.9', {
      timeout: 10_000
    })
    await expect(mainPage.getByTestId('banner-app-update')).toBeVisible()
    const notesBox = mainPage.getByTestId('update-release-notes')
    await expect(notesBox).toContainText('新增功能')
    await expect(notesBox).toContainText('GitHub Releases')
    await expect(notesBox).not.toContainText('###')
    await expect(notesBox).not.toContainText('**')
    await expect(mainPage.getByTestId('release-intermediate-header')).toContainText('中间 1 个版本')
    await expect(mainPage.getByTestId('release-entry-9.9.8')).toContainText('中间版本修复')
    await expect(notesBox).not.toContainText('极早版本不应在本次跨级历史中出现')

    await mainPage.getByTestId('btn-download-update').click()
    await expect(mainPage.getByTestId('update-status-badge')).toContainText('v9.9.9 已就绪', {
      timeout: 10_000
    })
    await expect(mainPage.getByTestId('btn-install-update')).toBeVisible()

    await mainPage.getByTestId('btn-install-update').click()
    await expect
      .poll(
        () =>
          electronApp.evaluate(
            () =>
              (globalThis as { sitesignE2eInstalledUpdatePath?: string })
                .sitesignE2eInstalledUpdatePath ?? ''
          ),
        { timeout: 5_000 }
      )
      .toContain('SiteSign-9.9.9-')

    await mainPage.getByTestId('btn-dismiss-app-update').click()
    await expect(mainPage.getByTestId('banner-app-update')).toBeHidden()
  })

  test('manages the prompt library, backs up prompts and finds a site by linked content', async () => {
    // 7h. Standalone AI Prompt Vault: create, tag filter, search, one-click copy, and SiteDrawer linked prompt
    await mainPage.getByTestId('tab-prompts').click()
    await expect(mainPage.getByTestId('prompts-view')).toBeVisible()
    await expect(mainPage.locator('h1.page-title')).toHaveText('AI 提示词库')

    await mainPage.getByTestId('btn-add-prompt').click()
    await expect(mainPage.getByTestId('prompt-editor-dialog')).toBeVisible()
    await mainPage.getByTestId('input-prompt-title').fill('资深架构师代码审查')
    await mainPage
      .getByTestId('textarea-prompt-content')
      .fill('请从正确性、并发边界与性能开销三个维度审查以下改动，并给出可执行建议。')
    await mainPage.getByTestId('input-prompt-tags').fill('开发, 架构')
    await mainPage.getByTestId('checkbox-prompt-pinned').check()
    await mainPage.getByTestId('btn-save-prompt').click()
    await expect(mainPage.getByTestId('prompt-editor-dialog')).toBeHidden()

    await expect(mainPage.getByTestId('prompt-cards-grid')).toContainText('资深架构师代码审查')
    await mainPage.getByTestId('prompt-tag-filter-架构').click()
    await expect(mainPage.getByTestId('prompt-cards-grid')).toContainText('资深架构师代码审查')
    await mainPage.getByTestId('prompt-tag-filter-架构').click()

    await mainPage.getByTestId('input-prompt-search').fill('并发边界')
    await expect(mainPage.getByTestId('prompt-cards-grid')).toContainText('资深架构师代码审查')
    await mainPage.getByTestId('btn-clear-prompt-search').click()

    const savedPromptId = await mainPage.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      const snap = await api.getSnapshot()
      return snap.prompts[0]?.id ?? ''
    })
    expect(savedPromptId).toBeTruthy()
    await mainPage.getByTestId(`btn-copy-prompt-${savedPromptId}`).click()
    await expect(mainPage.getByTestId(`btn-copy-prompt-${savedPromptId}`)).toContainText('已复制')

    // Verify backup export includes prompts
    const backupWithPrompts = await mainPage.evaluate(async () => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      return await api.exportBackup()
    })
    expect(backupWithPrompts).toContain('资深架构师代码审查')

    // Create a site-linked prompt from SiteDrawer and confirm SitesWorkspace search finds the site by prompt keyword
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await mainPage.getByTestId(`btn-edit-${passwordSiteId}`).click()
    await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
    await mainPage.getByTestId('drawer-linked-prompts').locator('summary').click()
    await mainPage.getByTestId('btn-drawer-add-linked-prompt').click()
    await expect(mainPage.getByTestId('prompt-editor-dialog')).toBeVisible()
    await mainPage.getByTestId('input-prompt-title').fill('账密站专属周报指令')
    await mainPage
      .getByTestId('textarea-prompt-content')
      .fill('将今日完成事项整理为结构化周报，突出量化结果。')
    await mainPage.getByTestId('btn-save-prompt').click()
    await expect(mainPage.getByTestId('prompt-editor-dialog')).toBeHidden()
    await expect(mainPage.getByTestId('drawer-linked-prompts')).toContainText('账密站专属周报指令')
    await mainPage.getByRole('button', { name: '关闭抽屉' }).click()
    await expect(mainPage.getByTestId('site-drawer')).toBeHidden()

    await mainPage.getByTestId('input-site-search').fill('专属周报指令')
    await expect(mainPage.getByTestId(`site-row-${passwordSiteId}`)).toBeVisible()
    await mainPage.getByTestId('btn-clear-site-search').click()
  })

  test('replays a recorded check-in after site logout with no pre-login steps', async () => {
    const url = `${mock.sitesBaseUrl}/modal-terms-site`
    const site = await mainPage.evaluate(async (siteUrl) => {
      const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
      return await api.upsertSite({
        name: '只录签到动作的测试站',
        siteUrl,
        authType: 'linuxdo',
        enabled: true,
        loginRule: { oauthButtonText: 'Linux', autoApproveOAuth: true },
        checkinRule: { mode: 'click', successKeywords: ['签到成功'], alreadySignedKeywords: [] },
        verify: {
          enabled: true,
          mode: 'dom_selector',
          selector: '#modal-balance',
          requirePositiveDelta: true
        }
      })
    }, url)
    const partition = getPartitionForSite(site)
    await electronApp.evaluate(
      async ({ session }, params) => {
        const { cookies } = session.fromPartition(params.partition)
        await cookies.set({ url: params.providerUrl, name: 'mock_ld_user', value: 'linuxtester' })
        await cookies.set({
          url: params.siteUrl,
          name: 'modal_terms_authed',
          value: '1',
          path: '/modal-terms-site'
        })
      },
      { siteUrl: url, providerUrl: mock.linuxdoBaseUrl, partition }
    )
    await mainPage.reload()
    await mainPage.getByTestId(`btn-open-site-${site.id}`).click()
    const runInEmbeddedPage = (script: string) =>
      electronApp.evaluate(async ({ BrowserWindow }, js) => {
        const main = BrowserWindow.getAllWindows().find((win) =>
          win.getTitle().includes('SiteSign')
        )
        const view = main?.contentView.children[0] as Electron.WebContentsView | undefined
        return (await view?.webContents.executeJavaScript(js, true)) as boolean | undefined
      }, script)
    await expect
      .poll(() => runInEmbeddedPage("Boolean(document.querySelector('#modal-checkin-btn'))"))
      .toBe(true)

    const checkinsBeforeRecording = mock.stats.modalTermsCheckins
    await mainPage.locator('.rule-tools summary').click()
    await mainPage.getByTestId('btn-rule-record').click()
    await expect(mainPage.getByTestId('browser-recording-bar')).toBeVisible()
    await runInEmbeddedPage("document.querySelector('#modal-checkin-btn').click(); true")
    await expect(mainPage.getByTestId('recorded-steps-list')).toContainText('立即签到')
    await mainPage.getByTestId('btn-record-save-steps').click()
    await expect(mainPage.getByTestId('recording-saved-feedback')).toContainText('已将 1 步保存')
    await expect.poll(() => mock.stats.modalTermsCheckins).toBe(checkinsBeforeRecording + 1)
    await mainPage.getByTestId('btn-browser-close').click()

    const readReplaySite = () =>
      mainPage.evaluate(async (id) => {
        const api = (window as unknown as { siteSignApi: SiteSignApi }).siteSignApi
        const snap = await api.getSnapshot()
        return {
          site: snap.sites.find((candidate) => candidate.id === id),
          result: snap.runs.flatMap((run) => run.results).find((result) => result.siteId === id)
        }
      }, site.id)
    const recorded = (await readReplaySite()).site
    expect(recorded?.checkinRule.mode).toBe('steps')
    expect(recorded?.steps).toMatchObject([{ type: 'click', selector: '#modal-checkin-btn' }])
    expect(recorded?.loginRule.preLoginSteps ?? []).toEqual([])

    await electronApp.evaluate(
      async ({ session }, { siteUrl, sitePartition }) => {
        await session.fromPartition(sitePartition).cookies.remove(siteUrl, 'modal_terms_authed')
      },
      { siteUrl: url, sitePartition: partition }
    )
    await mainPage.getByTestId(`btn-run-single-${site.id}`).click()
    const before = 101 + checkinsBeforeRecording
    await expect.poll(async () => Boolean((await readReplaySite()).result)).toBe(true)
    expect((await readReplaySite()).result).toMatchObject({
      status: 'success',
      verification: 'action_verified',
      balance: { before, after: before + 1, delta: 1 }
    })
    expect(mock.stats.modalTermsCheckins).toBe(checkinsBeforeRecording + 2)
  })

  test('8. Visual & design specification verification across 1200x780 and 960x640', async () => {
    // 0. Workbench keeps search, filter and scroll when the user leaves and comes back
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    const searchInput = mainPage.getByTestId('input-site-search')
    await searchInput.fill('Linux')
    await mainPage.getByRole('tab', { name: '执行日志' }).click()
    await expect(searchInput).toBeHidden()
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await expect(searchInput).toBeVisible()
    await expect(searchInput).toHaveValue('Linux')
    await mainPage.getByTestId('btn-clear-site-search').click()
    await expect(searchInput).toHaveValue('')

    const viewports = [
      { width: 1200, height: 780 },
      { width: 960, height: 640 }
    ]

    for (const vp of viewports) {
      const tag = `${vp.width}x${vp.height}`
      await setMainWindowSize(electronApp, vp.width, vp.height)

      // 1. Sites workspace
      await mainPage.getByRole('tab', { name: '站点工作台' }).click()
      await expect(mainPage.locator('h1.page-title')).toHaveText('站点工作台')
      await assertDesignSpecOnPage(mainPage, `workspace-${tag}`)
      await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, `workspace-${tag}.png`) })

      await mainPage.getByRole('tab', { name: '资源管理' }).click()
      await expect(mainPage.getByTestId('resource-center')).toBeVisible()
      await assertDesignSpecOnPage(mainPage, `resources-${tag}`)
      await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, `resources-${tag}.png`) })
      await mainPage.getByRole('tab', { name: '签到管理' }).click()

      // 2. Add site drawer
      await mainPage.getByTestId('btn-add-site').click()
      await expect(mainPage.getByTestId('site-drawer')).toBeVisible()
      await mainPage.waitForTimeout(320)
      await assertDesignSpecOnPage(mainPage, `drawer-${tag}`)
      await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, `drawer-${tag}.png`) })
      await mainPage.getByRole('button', { name: '关闭抽屉' }).click()
      await expect(mainPage.getByTestId('site-drawer')).toBeHidden()
      await mainPage.waitForTimeout(320)

      // 3. Prompts view
      await mainPage.getByTestId('tab-prompts').click()
      await expect(mainPage.locator('h1.page-title')).toHaveText('AI 提示词库')
      await assertDesignSpecOnPage(mainPage, `prompts-${tag}`)
      await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, `prompts-${tag}.png`) })

      // 4. Logs view
      await mainPage.getByRole('tab', { name: '执行日志' }).click()
      await expect(mainPage.locator('h1.page-title')).toHaveText('执行日志与历史批次')
      await assertDesignSpecOnPage(mainPage, `logs-${tag}`)
      await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, `logs-${tag}.png`) })

      // 4. Settings view
      await mainPage.getByRole('tab', { name: '定时与设置' }).click()
      await expect(mainPage.locator('h1.page-title')).toHaveText('定时与系统设置')
      await assertDesignSpecOnPage(mainPage, `settings-${tag}`)
      await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, `settings-${tag}.png`) })
    }

    // 5. Wide window expansion check (no 1440px hard cap inside right workspace)
    await setMainWindowSize(electronApp, 1680, 960)
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await mainPage.waitForTimeout(150)
    await assertDesignSpecOnPage(mainPage, 'workspace-wide')
    const wideMetrics = await mainPage.evaluate(() => {
      const shell = document.querySelector('.table-shell')
      const sidebar = document.querySelector('.app-sidebar')
      return {
        innerWidth: window.innerWidth,
        sidebarWidth: sidebar ? sidebar.getBoundingClientRect().width : 0,
        tableWidth: shell ? shell.getBoundingClientRect().width : 0
      }
    })
    expect(wideMetrics.tableWidth).toBeGreaterThanOrEqual(
      wideMetrics.innerWidth - wideMetrics.sidebarWidth - 96
    )

    // 6. Dark mode visual audit at 1200x780
    await setMainWindowSize(electronApp, 1200, 780)
    await mainPage.getByRole('tab', { name: '站点工作台' }).click()
    await mainPage.getByTestId('btn-theme-toggle').click()
    await mainPage.waitForTimeout(250)
    await assertDesignSpecOnPage(mainPage, 'workspace-dark-1200x780')
    await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'workspace-dark-1200x780.png') })
    await mainPage.getByRole('tab', { name: '资源管理' }).click()
    await assertDesignSpecOnPage(mainPage, 'resources-dark')
    await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'resources-dark-1200x780.png') })
    await mainPage.getByRole('tab', { name: '签到管理' }).click()

    await mainPage.getByRole('tab', { name: '执行日志' }).click()
    await mainPage.waitForTimeout(150)
    await assertDesignSpecOnPage(mainPage, 'logs-dark-1200x780')
    await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'logs-dark-1200x780.png') })

    await mainPage.getByRole('tab', { name: '定时与设置' }).click()
    await mainPage.waitForTimeout(150)
    await assertDesignSpecOnPage(mainPage, 'settings-dark-1200x780')
    await mainPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'settings-dark-1200x780.png') })
  })
})
