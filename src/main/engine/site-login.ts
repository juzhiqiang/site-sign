import { clipboard, type BrowserWindow } from 'electron'
import { hasInvalidOAuthClientId } from '../../shared/site-utils'
import type { IdentityProvider, SiteConfig, SiteRunStatus, StepLogEntry } from '../../shared/types'
import {
  checkTermsAgreementsIfPresent,
  clickBySelectorOrText,
  clickLoginModalTrigger,
  detectOAuthProviderError,
  extractTextFromSelector,
  fillPasswordLoginForm,
  fillSingleInput,
  hasVisibleLoginTrigger,
  inspectOAuthDiagnostics,
  inspectPage,
  submitLoginForm,
  tryAutoApproveOAuthConsent
} from './dom-helpers'
import { runPreLoginSteps } from './recipe-runner'
import type { RunnerWindowManager } from './runner-window'
import {
  isOAuthCallbackRoute,
  isOAuthProviderAuthorizeUrl,
  isRedirectedToProviderLogin,
  resolveTargetUrl,
  sanitizeUrlForLog,
  sleep,
  urlMatchesLoginPatterns,
  waitForNavigationOrSleep
} from './site-executor-utils'

export function detectNeedsLogin(
  site: SiteConfig,
  page: { url: string; hasLoggedInSelector: boolean; hasPasswordInput: boolean }
): boolean {
  if (site.loginRule.loggedInSelector && page.hasLoggedInSelector) {
    return false
  }
  if (urlMatchesLoginPatterns(page.url, site.loginRule.loginRedirectPatterns, site.loginUrl)) {
    return true
  }
  if (site.authType === 'password' && page.hasPasswordInput) {
    return true
  }
  if (site.loginRule.loggedInSelector && !page.hasLoggedInSelector) {
    return true
  }
  return false
}

export async function executePreLoginSteps(params: {
  runner: RunnerWindowManager
  win: BrowserWindow
  site: SiteConfig
  waitCf: (targetWin: BrowserWindow, stage: string) => Promise<void>
  pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void
  signal: AbortSignal
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { runner, win, site, waitCf, pushLog, signal } = params
  const steps = site.loginRule.preLoginSteps
  if (!steps || steps.length === 0) return { ok: true }
  return await runPreLoginSteps(
    steps,
    {
      goto: async (u, doWaitCf) => {
        const full = resolveTargetUrl(site.siteUrl, u)
        await runner.navigate(win, full, undefined, signal)
        if (doWaitCf) await waitCf(win, `登录前访问 ${sanitizeUrlForLog(full)}`)
      },
      wait: (ms) => sleep(ms, signal),
      click: async (sel, text, alternatives) => {
        if (signal.aborted) throw new Error('CANCELLED')
        return await clickBySelectorOrText(win, sel, text, { strict: true, alternatives, signal })
      },
      extractText: (sel, regex) => extractTextFromSelector(win, sel, regex),
      writeClipboard: (text) => clipboard.writeText(text),
      fill: (sel, val) => fillSingleInput(win, sel, val),
      log: pushLog
    },
    { signal }
  )
}

export async function performOAuthLogin(params: {
  runner: RunnerWindowManager
  win: BrowserWindow
  site: SiteConfig
  provider: IdentityProvider
  waitCf: (targetWin: BrowserWindow, stage: string) => Promise<void>
  updateStatus: (status: SiteRunStatus, message: string) => void
  pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void
  signal: AbortSignal
}): Promise<'ok' | 'provider_auth_required' | string> {
  const { runner, win, site, provider, waitCf, updateStatus, pushLog, signal } = params
  const label = provider === 'linuxdo' ? 'Linux.do' : 'GitHub'
  updateStatus('logging_in', `目标站登录态过期，正在通过 ${label} OAuth 登录`)

  const siteHost = new URL(site.siteUrl).host
  const currentBeforeLogin = win.webContents.getURL()
  if (isRedirectedToProviderLogin(currentBeforeLogin, provider)) {
    return 'provider_auth_required'
  }

  let alreadyOnOAuthFlow = isOAuthProviderAuthorizeUrl(currentBeforeLogin)
  let loginUrlBeforeClick = currentBeforeLogin
  let startedOnNonLoginUrl = !urlMatchesLoginPatterns(
    loginUrlBeforeClick,
    site.loginRule.loginRedirectPatterns,
    site.loginUrl
  )
  let effectiveBtnText =
    site.loginRule.oauthButtonText?.trim() || (provider === 'linuxdo' ? 'Linux' : 'GitHub')
  let clicked: { clicked: boolean; matchedLabel?: string; delivery?: 'native' | 'dom-fallback' } = {
    clicked: false
  }

  if (alreadyOnOAuthFlow) {
    pushLog(
      'info',
      'logging_in',
      `当前已跳转至 ${label} OAuth 授权页 (${sanitizeUrlForLog(currentBeforeLogin)})，直接进入授权确认`
    )
  } else if (site.loginUrl && !win.webContents.getURL().startsWith(site.loginUrl)) {
    await runner.navigate(win, site.loginUrl, undefined, signal)
    await waitCf(win, '加载登录页')
    const afterNavUrl = win.webContents.getURL()
    if (isRedirectedToProviderLogin(afterNavUrl, provider)) {
      return 'provider_auth_required'
    }
    if (isOAuthProviderAuthorizeUrl(afterNavUrl)) {
      alreadyOnOAuthFlow = true
      pushLog('info', 'logging_in', `访问登录页后已自动跳转至 ${label} OAuth 授权页`)
    } else {
      try {
        const parsedAfter = new URL(afterNavUrl)
        const bouncedToLoggedInRoute =
          parsedAfter.host === siteHost &&
          parsedAfter.pathname !== '/' &&
          !urlMatchesLoginPatterns(
            afterNavUrl,
            site.loginRule.loginRedirectPatterns,
            site.loginUrl
          ) &&
          !isOAuthCallbackRoute(afterNavUrl)
        if (bouncedToLoggedInRoute) {
          const afterState = await inspectPage(win, {
            loggedInSelector: site.loginRule.loggedInSelector,
            successKeywords: [],
            alreadySignedKeywords: []
          })
          const hasLoginBtn = await hasVisibleLoginTrigger(win)
          if (
            (site.loginRule.loggedInSelector && afterState.hasLoggedInSelector) ||
            (!afterState.hasPasswordInput && !hasLoginBtn)
          ) {
            pushLog(
              'info',
              'logging_in',
              `访问登录页后已自动跳转至已登录页 (${sanitizeUrlForLog(afterNavUrl)})，无需重复授权`
            )
            return 'ok'
          }
        }
      } catch {
        // ignore URL parse error
      }
    }
  }

  if (!alreadyOnOAuthFlow && site.loginRule.preLoginSteps?.length) {
    const preRes = await executePreLoginSteps({ runner, win, site, waitCf, pushLog, signal })
    if (!preRes.ok) return preRes.error
    const postPreUrl = win.webContents.getURL()
    if (isRedirectedToProviderLogin(postPreUrl, provider)) {
      return 'provider_auth_required'
    }
    if (isOAuthProviderAuthorizeUrl(postPreUrl) || Boolean(runner.getActivePopupFor(win))) {
      alreadyOnOAuthFlow = true
      pushLog('info', 'logging_in', `登录前动作链已触发 ${label} OAuth 授权跳转`)
    }
  }

  if (!alreadyOnOAuthFlow) {
    const defaultBtnText = provider === 'linuxdo' ? 'Linux' : 'GitHub'
    if (!site.loginRule.oauthButtonSelector) {
      const lowerBtn = effectiveBtnText.toLowerCase()
      if (provider === 'linuxdo' && lowerBtn.includes('github')) {
        pushLog(
          'warn',
          'logging_in',
          `检测到 Linux.do 模式下按钮文本仍为「${effectiveBtnText}」，已自动纠正为匹配「${defaultBtnText}」`
        )
        effectiveBtnText = defaultBtnText
      } else if (provider === 'github' && lowerBtn.includes('linux')) {
        pushLog(
          'warn',
          'logging_in',
          `检测到 GitHub 模式下按钮文本仍为「${effectiveBtnText}」，已自动纠正为匹配「${defaultBtnText}」`
        )
        effectiveBtnText = defaultBtnText
      }
    }

    const preTerms = await checkTermsAgreementsIfPresent(win)
    if (preTerms.checked) {
      pushLog('info', 'logging_in', `已自动勾选登录页协议确认框 (${preTerms.count} 项)`)
      await sleep(150, signal)
    }

    loginUrlBeforeClick = win.webContents.getURL()
    startedOnNonLoginUrl = !urlMatchesLoginPatterns(
      loginUrlBeforeClick,
      site.loginRule.loginRedirectPatterns,
      site.loginUrl
    )

    clicked = await clickBySelectorOrText(win, site.loginRule.oauthButtonSelector, effectiveBtnText)

    if (!clicked.clicked) {
      const modalTrigger = await clickLoginModalTrigger(win)
      if (modalTrigger.clicked) {
        pushLog(
          'info',
          'logging_in',
          `已点击「${modalTrigger.matchedLabel ?? '登录'}」，等待登录弹窗或 OAuth 跳转`
        )
        await sleep(450, signal)
        const postTriggerUrl = win.webContents.getURL()
        if (isOAuthProviderAuthorizeUrl(postTriggerUrl) || Boolean(runner.getActivePopupFor(win))) {
          alreadyOnOAuthFlow = true
        } else {
          const modalTerms = await checkTermsAgreementsIfPresent(win)
          if (modalTerms.checked) {
            pushLog('info', 'logging_in', `已自动勾选登录弹窗协议确认框 (${modalTerms.count} 项)`)
            await sleep(150, signal)
          }
        }
      }

      const btnDeadline = Date.now() + 4000
      while (!clicked.clicked && !alreadyOnOAuthFlow && Date.now() < btnDeadline) {
        const curUrl = win.webContents.getURL()
        if (
          isOAuthProviderAuthorizeUrl(curUrl) ||
          isRedirectedToProviderLogin(curUrl, provider) ||
          Boolean(runner.getActivePopupFor(win))
        ) {
          alreadyOnOAuthFlow = true
          break
        }
        clicked = await clickBySelectorOrText(
          win,
          site.loginRule.oauthButtonSelector,
          effectiveBtnText
        )
        if (clicked.clicked) break
        await sleep(400, signal)
      }
    }
    if (!clicked.clicked && !alreadyOnOAuthFlow) {
      return `在登录页未找到 ${label} 登录按钮 (${site.loginRule.oauthButtonSelector || effectiveBtnText})`
    }

    if (clicked.clicked) {
      pushLog('info', 'logging_in', `已点击「${clicked.matchedLabel ?? label}」，等待 OAuth 回调`)
    }
  }

  const deadline = Date.now() + 45_000
  let lastLoggedUrl = ''
  let lastObservedUrl = ''
  let consentPageTicks = 0
  let sameLoginTicks = 0
  let retriedOAuthClick = false
  let retriedMissingClientId = false
  let sawOAuthNavigation = alreadyOnOAuthFlow

  const hasReturnedLoggedIn = (candidateUrl: string): boolean => {
    if (!candidateUrl || candidateUrl === 'about:blank') return false
    try {
      const parsed = new URL(candidateUrl)
      return (
        parsed.host === siteHost &&
        !urlMatchesLoginPatterns(
          candidateUrl,
          site.loginRule.loginRedirectPatterns,
          site.loginUrl
        ) &&
        !isOAuthCallbackRoute(candidateUrl)
      )
    } catch {
      return false
    }
  }

  while (Date.now() < deadline) {
    const waitTarget = runner.getActivePopupFor(win) ?? win
    await waitForNavigationOrSleep(waitTarget, 450, signal)
    const popup = runner.getActivePopupFor(win)
    const activeWin = popup ?? win
    if (activeWin.isDestroyed()) continue

    await waitCf(activeWin, `${label} 授权检查`)
    const currentUrl = activeWin.webContents.getURL()
    lastObservedUrl = currentUrl
    const safeUrl = sanitizeUrlForLog(currentUrl)
    if (safeUrl && safeUrl !== lastLoggedUrl) {
      lastLoggedUrl = safeUrl
      pushLog('info', 'logging_in', `OAuth 跳转: ${safeUrl}`)
    }

    try {
      const parsedCur = new URL(currentUrl)
      if (
        Boolean(popup) ||
        parsedCur.host !== siteHost ||
        isOAuthCallbackRoute(currentUrl) ||
        currentUrl !== loginUrlBeforeClick
      ) {
        sawOAuthNavigation = true
      }
    } catch {
      // ignore transient invalid URL
    }

    if (isRedirectedToProviderLogin(currentUrl, provider)) {
      return 'provider_auth_required'
    }

    if (!popup && currentUrl === loginUrlBeforeClick) {
      sameLoginTicks += 1
      if (sameLoginTicks === 2 && !retriedOAuthClick) {
        retriedOAuthClick = true
        const lateTerms = await checkTermsAgreementsIfPresent(win)
        if (lateTerms.checked) {
          pushLog(
            'info',
            'logging_in',
            `检测到未勾选协议确认框，已自动勾选并重试点击「${clicked.matchedLabel ?? label}」`
          )
          await sleep(150, signal)
          await clickBySelectorOrText(win, site.loginRule.oauthButtonSelector, effectiveBtnText)
          continue
        }
      }
    } else {
      sameLoginTicks = 0
    }

    const isConsentPage =
      currentUrl.includes('/oauth/authorize') || currentUrl.includes('/oauth2/authorize')

    if (isConsentPage) {
      if (hasInvalidOAuthClientId(currentUrl) && !retriedMissingClientId) {
        retriedMissingClientId = true
        pushLog(
          'warn',
          'logging_in',
          `检测到 OAuth 跳转缺少有效 client_id（站点配置尚未加载完成），等待页面就绪后重试`
        )
        if (popup) {
          runner.closePopupsFor(win)
        } else {
          const retryLoginUrl = site.loginUrl || site.siteUrl
          await runner.navigate(win, retryLoginUrl, undefined, signal)
          await waitCf(win, '重新加载登录页')
        }
        await sleep(1500, signal)
        const retryClick = await clickBySelectorOrText(
          win,
          site.loginRule.oauthButtonSelector,
          effectiveBtnText
        )
        if (retryClick.clicked) {
          pushLog(
            'info',
            'logging_in',
            `已重试点击「${retryClick.matchedLabel ?? label}」，等待 OAuth 回调`
          )
        }
        continue
      }

      const oauthError = await detectOAuthProviderError(activeWin)
      if (oauthError) {
        return `目标站的 ${label} OAuth 应用被服务端拒绝或配置异常 (${oauthError})`
      }

      consentPageTicks += 1
      if (consentPageTicks >= 3 && !activeWin.isVisible()) {
        activeWin.show()
        activeWin.focus()
        pushLog('info', 'logging_in', `OAuth 授权页需前台激活，已短暂显示窗口以完成授权`)
      }
    } else {
      consentPageTicks = 0
    }

    if (site.loginRule.autoApproveOAuth !== false) {
      const approval = await tryAutoApproveOAuthConsent(activeWin)
      if (approval.approved) {
        pushLog(
          'info',
          'logging_in',
          `已自动确认 ${label} OAuth 授权页${approval.label ? `（「${approval.label}」）` : ''}`
        )
        await sleep(1000, signal)
        continue
      }
    }

    if (popup && !popup.isDestroyed() && hasReturnedLoggedIn(currentUrl)) {
      await sleep(500, signal)
      runner.closePopupsFor(win)
      pushLog('info', 'logging_in', `已通过 ${label} OAuth 弹窗完成目标站登录`)
      return 'ok'
    }

    if (!win.isDestroyed()) {
      const mainUrl = win.webContents.getURL()
      if (
        hasReturnedLoggedIn(mainUrl) &&
        !runner.getActivePopupFor(win) &&
        (!startedOnNonLoginUrl || sawOAuthNavigation)
      ) {
        if (startedOnNonLoginUrl) {
          await sleep(800, signal)
        }
        pushLog('info', 'logging_in', `已通过 ${label} OAuth 登录目标站`)
        return 'ok'
      }
    }
  }

  const activeOnTimeout = runner.getActivePopupFor(win) ?? win
  const diag = await inspectOAuthDiagnostics(activeOnTimeout)
  const diagParts: string[] = []
  if (lastObservedUrl) diagParts.push(`停留页面: ${sanitizeUrlForLog(lastObservedUrl)}`)
  if (diag.alerts.length > 0) diagParts.push(`页面提示: ${diag.alerts.join(' / ')}`)
  else if (diag.buttons.length > 0)
    diagParts.push(`可见按钮: ${diag.buttons.slice(0, 5).join(' / ')}`)
  else if (diag.title) diagParts.push(`页面标题: ${diag.title}`)
  const tail = diagParts.length > 0 ? ` (${diagParts.join(' | ')})` : ''
  return `${label} OAuth 登录等待超时${tail}`
}

export async function performPasswordLogin(params: {
  runner: RunnerWindowManager
  win: BrowserWindow
  site: SiteConfig
  password: string
  waitCf: (targetWin: BrowserWindow, stage: string) => Promise<void>
  updateStatus: (status: SiteRunStatus, message: string) => void
  pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void
  signal: AbortSignal
}): Promise<'ok' | string> {
  const { runner, win, site, password, waitCf, updateStatus, pushLog, signal } = params
  if (!site.loginRule.username || !password) {
    return '该站点未配置完整的登录账号或密码'
  }

  updateStatus('logging_in', '目标站未登录，正在填充账号密码登录')

  if (site.loginUrl && !win.webContents.getURL().startsWith(site.loginUrl)) {
    await runner.navigate(win, site.loginUrl, undefined, signal)
    await waitCf(win, '加载登录页')
  }

  if (site.loginRule.preLoginSteps?.length) {
    const preRes = await executePreLoginSteps({ runner, win, site, waitCf, pushLog, signal })
    if (!preRes.ok) return preRes.error
  }

  let filled = await fillPasswordLoginForm(win, {
    username: site.loginRule.username,
    password,
    usernameSelector: site.loginRule.usernameSelector,
    passwordSelector: site.loginRule.passwordSelector
  })
  if (!filled.filled) {
    const modalTrigger = await clickLoginModalTrigger(win)
    if (modalTrigger.clicked) {
      pushLog('info', 'logging_in', `已点击「${modalTrigger.matchedLabel ?? '登录'}」打开登录弹窗`)
      await sleep(450, signal)
      filled = await fillPasswordLoginForm(win, {
        username: site.loginRule.username,
        password,
        usernameSelector: site.loginRule.usernameSelector,
        passwordSelector: site.loginRule.passwordSelector
      })
    }
  }
  if (!filled.filled) {
    return filled.error || '未能填充登录表单'
  }

  const pwdTerms = await checkTermsAgreementsIfPresent(win)
  if (pwdTerms.checked) {
    pushLog('info', 'logging_in', `已自动勾选登录页协议确认框 (${pwdTerms.count} 项)`)
    await sleep(150, signal)
  }

  await waitCf(win, '登录表单安全检查')

  let submitted = { submitted: false }
  const submitDeadline = Date.now() + 3000
  while (Date.now() < submitDeadline) {
    submitted = await submitLoginForm(win, site.loginRule.submitSelector)
    if (submitted.submitted) break
    await sleep(350, signal)
  }
  if (!submitted.submitted) {
    return '未找到登录提交按钮'
  }

  pushLog('info', 'logging_in', '已提交账密登录，等待跳转')

  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    await waitForNavigationOrSleep(win, 450, signal)
    await waitCf(win, '登录后检查')
    const state = await inspectPage(win, {
      loggedInSelector: site.loginRule.loggedInSelector,
      successKeywords: site.checkinRule.successKeywords,
      alreadySignedKeywords: site.checkinRule.alreadySignedKeywords,
      failureKeywords: ['密码错误', '账号错误', 'Invalid password', 'Incorrect username']
    })

    if (state.matchedFailure) {
      return `账号密码登录被拒绝 (${state.matchedFailure})`
    }

    const leftLogin =
      (site.loginRule.loggedInSelector && state.hasLoggedInSelector) ||
      (!urlMatchesLoginPatterns(state.url, site.loginRule.loginRedirectPatterns, site.loginUrl) &&
        !state.hasPasswordInput)

    if (leftLogin) {
      pushLog('info', 'logging_in', '账号密码登录成功')
      return 'ok'
    }
  }

  return '账号密码登录超时，请检查账号密码或登录选择器配置'
}
