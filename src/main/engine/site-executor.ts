import fsPromises from 'fs/promises'
import path from 'path'
import { type BrowserWindow, clipboard } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import { classifySiteSideFault, hasInvalidOAuthClientId } from '../../shared/site-utils'
import { recipeStepsManageAuth } from '../../shared/recipe-utils'
import { evaluateCheckinResponse } from '../../shared/result-utils'
import type {
  AppSettings,
  BalanceSnapshot,
  FailureEvidence,
  IdentityProvider,
  SiteAccount,
  SiteConfig,
  SiteFaultInfo,
  SiteRunResult,
  SiteRunStatus,
  StepLogEntry,
  VerificationLevel
} from '../../shared/types'
import {
  computeBalanceDelta,
  readBalanceDirectHttp,
  readBalanceFromWindow
} from './balance-verifier'
import { isFullPageCfTitle, waitForPageReadyAndClearCF } from './cloudflare'
import { getInteractableFramesSignature } from './frame-utils'
import {
  checkTermsAgreementsIfPresent,
  clickBySelectorOrText,
  clickLoginModalTrigger,
  detectOAuthProviderError,
  executePageContextFetch,
  withRequestDeadline,
  extractNewApiUserIdFromWindow,
  extractTextFromSelector,
  fillPasswordLoginForm,
  fillSingleInput,
  hasVisibleLoginTrigger,
  inspectOAuthDiagnostics,
  inspectPage,
  inspectPageWithCf,
  isActionTargetMounted,
  startTransientTextObserver,
  submitLoginForm,
  tryAutoApproveOAuthConsent
} from './dom-helpers'
import { runPreLoginSteps, runRecipeSteps } from './recipe-runner'
import { RunnerWindowManager } from './runner-window'
import {
  clearTargetSiteAuthCookies,
  getConfiguredBrowserSession,
  getKnownPartitions,
  getPartitionForSite,
  replicateCfClearance
} from '../session/browser-session'
import { resolveIdentityEndpoints } from '../session/identity-manager'

class DeferredManualChallengeError extends Error {
  readonly reason: string
  readonly url: string
  constructor(reason: string, url: string) {
    super(reason)
    this.name = 'DeferredManualChallengeError'
    this.reason = reason
    this.url = url
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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
function waitForNavigationOrSleep(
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

function urlMatchesLoginPatterns(url: string, patterns?: string[], loginUrl?: string): boolean {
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

function isOAuthProviderAuthorizeUrl(url: string): boolean {
  const lower = (url || '').toLowerCase()
  return (
    lower.includes('/oauth/authorize') ||
    lower.includes('/oauth2/authorize') ||
    lower.includes('connect.linux.do/')
  )
}

function isOAuthCallbackRoute(url: string): boolean {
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

function sanitizeUrlForLog(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url
  }
}

function resolveTargetUrl(baseUrl: string, maybeRelative: string): string {
  try {
    return new URL(maybeRelative, baseUrl).toString()
  } catch {
    return maybeRelative
  }
}

function isRedirectedToProviderLogin(url: string, provider: IdentityProvider): boolean {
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

async function captureFailureEvidence(
  win: BrowserWindow | undefined,
  evidenceDir: string | undefined,
  siteId: string
): Promise<FailureEvidence | undefined> {
  if (!win || win.isDestroyed()) return undefined
  const capturedAt = new Date().toISOString()
  let url = ''
  try {
    url = win.webContents.getURL() || ''
  } catch {
    return undefined
  }

  const diag = await inspectOAuthDiagnostics(win)
  let screenshotFile: string | undefined

  if (evidenceDir) {
    try {
      const image = await Promise.race([
        win.webContents.capturePage(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500))
      ])
      if (image && !image.isEmpty()) {
        const size = image.getSize()
        const resized = size.width > 960 ? image.resize({ width: 960 }) : image
        const png = resized.toPNG()
        if (png.length > 0) {
          await fsPromises.mkdir(evidenceDir, { recursive: true })
          const safeSite = siteId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'site'
          const fileName = `fail-${Date.now()}-${safeSite}.png`
          await fsPromises.writeFile(path.join(evidenceDir, fileName), png)
          screenshotFile = fileName
        }
      }
    } catch {
      // ignore screenshot errors on destroyed/unpainted views
    }
  }

  return {
    capturedAt,
    url: sanitizeUrlForLog(url),
    title: diag.title || undefined,
    screenshotFile,
    alerts: diag.alerts.length > 0 ? diag.alerts : undefined,
    visibleButtons: diag.buttons.length > 0 ? diag.buttons.slice(0, 6) : undefined,
    bodySnippet: diag.bodyTail || undefined
  }
}

export interface SiteExecutionContext {
  site: SiteConfig
  account?: SiteAccount
  password?: string
  settings: AppSettings
  signal: AbortSignal
  /** Restart reconciliation must never send the check-in action again. */
  recoveryOnly?: boolean
  recoveryBalanceBefore?: number
  onBalanceBaseline?: (balance: number) => void
  /** Directory for storing failure screenshots */
  evidenceDir?: string
  /** Force runner window visible during execution (used by SiteDrawer dry-run) */
  forceVisible?: boolean
  /** Defer manual CF challenges to need_manual queue instead of blocking with popup */
  deferToManualQueue?: boolean
  /** Sibling partitions to replicate cf_clearance into after clearing CF */
  otherAccountPartitions?: string[]
  /** Cached New-Api-User ID from previous browser run for L3 direct HTTP fast-path */
  cachedNewApiUserId?: string
  /** Callback invoked when a New-Api-User ID is discovered from localStorage */
  onNewApiUserIdDiscovered?: (userId: string) => void
  onStatus: (status: SiteRunStatus, message: string) => void
  onLog: (entry: StepLogEntry) => void
  onCfManualRequired: (site: SiteConfig, reason: string) => void
  onProviderSessionInvalidated: (provider: IdentityProvider, reason: string) => void
}

export class SiteExecutor {
  private readonly runner: RunnerWindowManager

  constructor(runner: RunnerWindowManager) {
    this.runner = runner
  }

  async executeAutoSite(ctx: SiteExecutionContext): Promise<SiteRunResult> {
    const startedAt = new Date().toISOString()
    const startedMs = Date.now()
    const logs: StepLogEntry[] = []

    const effectiveSite: SiteConfig = ctx.account
      ? {
          ...ctx.site,
          authType: ctx.account.authType,
          loginRule: {
            ...ctx.site.loginRule,
            username: ctx.account.username ?? ctx.site.loginRule.username,
            oauthButtonSelector:
              ctx.account.oauthButtonSelector ?? ctx.site.loginRule.oauthButtonSelector,
            oauthButtonText: ctx.account.oauthButtonText ?? ctx.site.loginRule.oauthButtonText
          }
        }
      : ctx.site

    const displayName = ctx.account ? `${ctx.site.name} (${ctx.account.label})` : ctx.site.name
    let executionSettled = false

    const pushLog = (level: StepLogEntry['level'], phase: SiteRunStatus, message: string): void => {
      if (executionSettled) return
      const entry: StepLogEntry = {
        timestamp: new Date().toISOString(),
        level,
        phase,
        message
      }
      logs.push(entry)
      ctx.onLog(entry)
    }

    const updateStatus = (status: SiteRunStatus, message: string): void => {
      if (executionSettled) return
      ctx.onStatus(status, message)
      pushLog(
        status === 'failed'
          ? 'error'
          : status === 'auth_required' ||
              status === 'cf_manual_required' ||
              status === 'need_manual'
            ? 'warn'
            : 'info',
        status,
        message
      )
    }

    const finish = (
      status: SiteRunStatus,
      message: string,
      extra?: {
        balance?: BalanceSnapshot
        deferredUrl?: string
        deferredPartition?: string
        evidence?: FailureEvidence
        siteFault?: SiteFaultInfo
        verification?: VerificationLevel
      }
    ): SiteRunResult => {
      const finishedAt = new Date().toISOString()
      const siteFault =
        status === 'failed' ? (extra?.siteFault ?? classifySiteSideFault(message)) : undefined
      return {
        siteId: ctx.site.id,
        siteName: ctx.site.name,
        accountId: ctx.account?.id,
        accountLabel: ctx.account?.label,
        authType: effectiveSite.authType,
        status,
        message,
        startedAt,
        finishedAt,
        durationMs: Date.now() - startedMs,
        logs,
        balance: extra?.balance,
        evidence: extra?.evidence,
        siteFault,
        verification: extra?.verification,
        deferredUrl: extra?.deferredUrl,
        deferredPartition: extra?.deferredPartition
      }
    }

    const { settings, signal } = ctx
    if (signal.aborted) {
      updateStatus('cancelled', '已取消本次签到')
      return finish('cancelled', '已取消本次签到')
    }
    const partition = getPartitionForSite(effectiveSite, ctx.account)
    const targetUrl = effectiveSite.checkinUrl || effectiveSite.siteUrl
    if (ctx.recoveryOnly) {
      const verify = effectiveSite.verify
      if (
        verify?.enabled &&
        verify.mode === 'fetch_json' &&
        verify.url &&
        (verify.method ?? 'GET') === 'GET' &&
        ctx.recoveryBalanceBefore !== undefined
      ) {
        let after: number | undefined
        try {
          after = await readBalanceDirectHttp(
            getConfiguredBrowserSession(partition),
            targetUrl,
            verify,
            ctx.cachedNewApiUserId,
            signal
          )
        } catch (err) {
          if (signal.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
            updateStatus('cancelled', '已取消本次签到')
            return finish('cancelled', '已取消本次签到')
          }
          throw err
        }
        const evaluation = computeBalanceDelta(ctx.recoveryBalanceBefore, after, verify)
        if (evaluation.snapshot.delta !== undefined && evaluation.snapshot.delta > 0) {
          const message = `重启恢复：只读余额查询已确认到账 (${evaluation.summary})`
          updateStatus('success', message)
          return finish('success', message, {
            balance: evaluation.snapshot,
            verification: 'balance_verified'
          })
        }
      }
      const message = '上次操作已开始但结果未知，未重复提交，请人工确认站点状态'
      updateStatus('interrupted', message)
      return finish('interrupted', message, {
        verification: 'passive_unverified',
        deferredUrl: targetUrl,
        deferredPartition: partition
      })
    }
    const softTimeoutSeconds =
      effectiveSite.challenge?.softTimeoutSeconds ??
      effectiveSite.cfAutoWaitSeconds ??
      settings.cfAutoWaitSeconds
    const hardTimeoutSeconds =
      effectiveSite.challenge?.hardTimeoutSeconds ?? settings.cfManualTimeoutSeconds
    const idleTimeoutSeconds =
      effectiveSite.challenge?.idleTimeoutSeconds ?? settings.cfIdleTimeoutSeconds
    const deferManual =
      ctx.deferToManualQueue ?? effectiveSite.challenge?.deferToManualQueue ?? false

    // L3 Fast-Path: HTTP direct fetch without opening BrowserWindow
    // Supports cached New-Api-User headers and fetch_json balance-delta verification;
    // A sent POST with an unknown result must not be repeated by the browser.
    const needsNewApiHeaderForDirect = Boolean(
      effectiveSite.checkinRule.extractNewApiUserHeader ||
      (effectiveSite.verify?.enabled && effectiveSite.verify.extractNewApiUserHeader)
    )
    const directVerifyCompatible =
      !effectiveSite.verify?.enabled ||
      (effectiveSite.verify.mode === 'fetch_json' && Boolean(effectiveSite.verify.url))
    if (
      effectiveSite.rules?.directHttpEnabled &&
      effectiveSite.checkinRule.mode === 'fetch' &&
      effectiveSite.checkinRule.fetchUrl &&
      !effectiveSite.rules.requireFreshLogin &&
      directVerifyCompatible &&
      (!needsNewApiHeaderForDirect || Boolean(ctx.cachedNewApiUserId))
    ) {
      const directResult = await this.tryDirectHttpCheckin(
        effectiveSite,
        partition,
        ctx.cachedNewApiUserId,
        updateStatus,
        pushLog,
        signal,
        ctx.onBalanceBaseline
      )
      if (directResult) {
        return finish(directResult.status, directResult.message, {
          balance: directResult.balance,
          verification: directResult.verification
        })
      }
    }

    if (signal.aborted) return finish('cancelled', '已取消本次签到')

    const showVisible = Boolean(settings.showRunnerWindowAlways || ctx.forceVisible)
    const lease = this.runner.acquireWindow(partition, showVisible)
    const { win } = lease

    const waitCf = async (targetWin: BrowserWindow, stageLabel: string): Promise<void> => {
      if (signal.aborted) throw new Error('CANCELLED')
      const res = await waitForPageReadyAndClearCF(targetWin, {
        siteName: displayName,
        autoWaitSeconds: softTimeoutSeconds,
        manualTimeoutSeconds: hardTimeoutSeconds,
        idleTimeoutSeconds,
        deferToManualQueue: deferManual,
        autoHideAfterCf: settings.autoHideAfterCf,
        alwaysShowWindow: showVisible,
        signal,
        onWaiting: (reason) => {
          updateStatus('cf_waiting', `${stageLabel}: ${reason}，静默等待通过`)
        },
        onManualRequired: (reason) => {
          if (executionSettled || signal.aborted) return
          updateStatus('cf_manual_required', `${stageLabel}: ${reason}，已弹出窗口等待确认`)
          ctx.onCfManualRequired(effectiveSite, reason)
        },
        onCleared: (wasManual) => {
          pushLog(
            'info',
            'navigating',
            wasManual ? 'Cloudflare 人工验证已通过，继续执行' : 'Cloudflare 检查已自动通过'
          )
        }
      })

      if (signal.aborted) throw new Error('CANCELLED')
      if (res.deferredToManualQueue) {
        throw new DeferredManualChallengeError(
          res.deferredReason || 'Cloudflare 需要人工确认',
          res.deferredUrl || targetWin.webContents.getURL() || targetUrl
        )
      }

      if (res.encounteredCf) {
        const targetPartitions = [...getKnownPartitions(), ...(ctx.otherAccountPartitions ?? [])]
        const replicated = await replicateCfClearance(
          partition,
          targetPartitions,
          targetWin.webContents.getURL() || targetUrl
        )
        if (replicated > 0) {
          pushLog('info', 'navigating', `已将 cf_clearance 复用到其他 ${replicated} 个隔离分区`)
        }
      }
    }

    const performLogout = async (): Promise<void> => {
      if (signal.aborted) throw new Error('CANCELLED')
      updateStatus('logging_in', '规则要求退登重进，正在退出当前站点会话')
      if (effectiveSite.rules?.logoutUrl) {
        const logoutFullUrl = resolveTargetUrl(effectiveSite.siteUrl, effectiveSite.rules.logoutUrl)
        try {
          await executePageContextFetch(win, { url: logoutFullUrl, method: 'POST', signal })
        } catch {
          if (signal.aborted) throw new Error('CANCELLED')
          // fallback to navigation below
        }
        await this.runner.navigate(win, logoutFullUrl, undefined, signal)
        await waitCf(win, '退出会话')
      } else if (
        effectiveSite.rules?.logoutButtonSelector ||
        effectiveSite.rules?.logoutButtonText
      ) {
        const clicked = await clickBySelectorOrText(
          win,
          effectiveSite.rules.logoutButtonSelector,
          effectiveSite.rules.logoutButtonText || '退出'
        )
        if (clicked.clicked) {
          pushLog('info', 'logging_in', `已点击退出按钮「${clicked.matchedLabel || '退出'}」`)
          await sleep(800, signal)
        }
      }

      if (signal.aborted) throw new Error('CANCELLED')
      if (effectiveSite.rules?.clearSiteCookiesOnLogout !== false) {
        const cleared = await clearTargetSiteAuthCookies(
          partition,
          effectiveSite.siteUrl,
          true,
          win
        )
        pushLog(
          'info',
          'logging_in',
          `已清理目标站本地会话 (${cleared} 项 Cookie，保留 cf_clearance)`
        )
      }

      const nextLoginUrl = effectiveSite.loginUrl || targetUrl
      await this.runner.navigate(win, nextLoginUrl, undefined, signal)
      await waitCf(win, '退登后加载登录页')
      // Allow SPA login page (e.g. New-API /api/status) to hydrate OAuth client_id before clicking
      await sleep(500, signal)
    }

    const performActiveLogin = async (): Promise<'ok' | 'provider_auth_required' | string> => {
      if (signal.aborted) throw new Error('CANCELLED')
      if (effectiveSite.authType === 'linuxdo' || effectiveSite.authType === 'github') {
        return await this.performOAuthLogin(
          win,
          effectiveSite,
          effectiveSite.authType,
          waitCf,
          updateStatus,
          pushLog,
          signal
        )
      }
      if (effectiveSite.authType === 'password') {
        return await this.performPasswordLogin(
          win,
          effectiveSite,
          ctx.password ?? '',
          waitCf,
          updateStatus,
          pushLog,
          signal
        )
      }
      return 'ok'
    }

    let balanceBefore: number | undefined
    let submissionStarted = false

    const finalizeWithBalance = async (
      rawStatus: SiteRunStatus,
      rawMessage: string,
      defaultVerification: VerificationLevel = 'action_verified'
    ): Promise<SiteRunResult> => {
      if (signal.aborted) throw new Error('CANCELLED')
      if (
        !effectiveSite.verify?.enabled ||
        !['success', 'already_signed', 'unverified'].includes(rawStatus) ||
        (rawStatus === 'unverified' && (effectiveSite.verify.method ?? 'GET') !== 'GET')
      ) {
        updateStatus(rawStatus, rawMessage)
        return finish(rawStatus, rawMessage, {
          verification:
            rawStatus === 'success' || rawStatus === 'already_signed'
              ? defaultVerification
              : rawStatus === 'unverified'
                ? 'passive_unverified'
                : undefined
        })
      }

      const balanceAfter = await readBalanceFromWindow(win, effectiveSite.verify, signal)
      const evalRes = computeBalanceDelta(balanceBefore, balanceAfter, effectiveSite.verify)
      pushLog('info', 'checking_in', `余额验账: ${evalRes.summary}`)

      if (rawStatus === 'unverified') {
        if (evalRes.snapshot.delta !== undefined && evalRes.snapshot.delta > 0) {
          rawStatus = 'success'
          rawMessage = '已通过签到前后余额增加确认签到'
        } else {
          const message = `${rawMessage} · ${evalRes.summary}`
          updateStatus('unverified', message)
          return finish('unverified', message, {
            balance: evalRes.snapshot,
            verification: 'passive_unverified'
          })
        }
      }

      if (rawStatus === 'success' && !evalRes.verified) {
        if (evalRes.snapshot.delta === undefined) {
          const msg = `结果未验证：缺少签到前后余额 (${evalRes.summary})`
          updateStatus('unverified', msg)
          return finish('unverified', msg, {
            balance: evalRes.snapshot,
            verification: 'passive_unverified'
          })
        }
        const failMsg = `签到流程已执行，但余额未增加 (${evalRes.summary})`
        updateStatus('failed', failMsg)
        return finish('failed', failMsg, { balance: evalRes.snapshot })
      }

      const verification: VerificationLevel =
        evalRes.verified && evalRes.snapshot.delta !== undefined
          ? 'balance_verified'
          : defaultVerification
      const mergedMsg = `${rawMessage} · ${evalRes.summary}`
      updateStatus(rawStatus, mergedMsg)
      return finish(rawStatus, mergedMsg, { balance: evalRes.snapshot, verification })
    }

    const smartSettleWait = async (rawDelayMs?: number): Promise<void> => {
      if (signal.aborted) throw new Error('CANCELLED')
      if (!rawDelayMs || rawDelayMs <= 0) return
      const maxMs = Math.min(rawDelayMs, 5000)
      const isClick = effectiveSite.checkinRule.mode === 'click'
      const needsUserStorage =
        effectiveSite.checkinRule.mode === 'fetch' &&
        Boolean(
          effectiveSite.checkinRule.extractNewApiUserHeader ||
            effectiveSite.verify?.extractNewApiUserHeader
        )
      const canEarlyExit =
        (isClick &&
          Boolean(
            effectiveSite.checkinRule.buttonSelector ||
              effectiveSite.checkinRule.buttonText ||
              effectiveSite.loginRule.loggedInSelector
          )) ||
        needsUserStorage ||
        Boolean(effectiveSite.loginRule.loggedInSelector)
      if (!canEarlyExit || maxMs <= 220) {
        await sleep(maxMs, signal)
        return
      }
      // Give SPA hydration a tiny minimum floor, then exit early as soon as target marker is ready
      await sleep(140, signal)
      const deadline = Date.now() + (maxMs - 140)
      while (Date.now() < deadline) {
        const ready = await isActionTargetMounted(win, {
          buttonSelector: isClick ? effectiveSite.checkinRule.buttonSelector : undefined,
          buttonText: isClick ? effectiveSite.checkinRule.buttonText || '签到' : undefined,
          loggedInSelector: effectiveSite.loginRule.loggedInSelector,
          requireLocalStorageUser: needsUserStorage
        })
        if (ready) return
        await sleep(Math.min(160, Math.max(40, deadline - Date.now())), signal)
      }
    }

    const executeInWindow = async (): Promise<SiteRunResult> => {
      updateStatus('navigating', `正在访问 ${targetUrl}`)
      await this.runner.navigate(win, targetUrl, undefined, signal)
      await waitCf(win, '加载目标页')

      await smartSettleWait(effectiveSite.checkinRule.settleDelayMs)

      let page = await inspectPage(win, {
        loggedInSelector: effectiveSite.loginRule.loggedInSelector,
        successKeywords: effectiveSite.checkinRule.successKeywords,
        alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
        failureKeywords: effectiveSite.checkinRule.failureKeywords
      })

      // Read pre-checkin balance when already logged in before fresh-logout or check-in
      if (effectiveSite.verify?.enabled && !this.detectNeedsLogin(effectiveSite, page)) {
        balanceBefore = await readBalanceFromWindow(win, effectiveSite.verify, signal)
        if (balanceBefore !== undefined) {
          ctx.onBalanceBaseline?.(balanceBefore)
          pushLog(
            'info',
            'checking_in',
            `签到前余额快照: ${balanceBefore}${effectiveSite.verify.unitLabel ? ` ${effectiveSite.verify.unitLabel}` : ''}`
          )
        }
      }

      // Recipe DSL mode: run user-defined step chain
      if (
        effectiveSite.checkinRule.mode === 'steps' ||
        (effectiveSite.steps && effectiveSite.steps.length > 0)
      ) {
        if (!effectiveSite.steps?.length) {
          const message = '未配置 Recipe 步骤及最终断言，结果未验证'
          updateStatus('unverified', message)
          return finish('unverified', message, { verification: 'passive_unverified' })
        }
        const recipeManagesAuth = recipeStepsManageAuth(effectiveSite.steps)
        if (
          !recipeManagesAuth &&
          (this.detectNeedsLogin(effectiveSite, page) || effectiveSite.rules?.requireFreshLogin)
        ) {
          if (effectiveSite.rules?.requireFreshLogin) {
            await performLogout()
          }
          const authOutcome = await performActiveLogin()
          if (
            authOutcome === 'provider_auth_required' &&
            (effectiveSite.authType === 'linuxdo' || effectiveSite.authType === 'github')
          ) {
            const label = effectiveSite.authType === 'linuxdo' ? 'Linux.do' : 'GitHub'
            const reason = `${label} 会话已失效，请先登录 ${label} 后再签到`
            ctx.onProviderSessionInvalidated(effectiveSite.authType, reason)
            updateStatus('auth_required', reason)
            return finish('auth_required', reason)
          }
          if (authOutcome !== 'ok') {
            updateStatus('failed', authOutcome)
            return finish('failed', authOutcome)
          }
          const postLoginTarget = urlMatchesLoginPatterns(
            targetUrl,
            effectiveSite.loginRule.loginRedirectPatterns,
            effectiveSite.loginUrl
          )
            ? new URL('/', effectiveSite.siteUrl).toString()
            : targetUrl
          const curUrl = win.webContents.getURL()
          if (
            !curUrl.startsWith(postLoginTarget) ||
            urlMatchesLoginPatterns(
              curUrl,
              effectiveSite.loginRule.loginRedirectPatterns,
              effectiveSite.loginUrl
            )
          ) {
            await this.runner.navigate(win, postLoginTarget, undefined, signal)
            await waitCf(win, '加载签到页')
          }
          await smartSettleWait(effectiveSite.checkinRule.settleDelayMs)
        }

        await startTransientTextObserver(win)

        const recipeRes = await runRecipeSteps(
          effectiveSite.steps,
          {
            goto: async (u, doWaitCf) => {
              const full = resolveTargetUrl(effectiveSite.siteUrl, u)
              await this.runner.navigate(win, full, undefined, signal)
              if (doWaitCf) await waitCf(win, `步骤访问 ${sanitizeUrlForLog(full)}`)
              await startTransientTextObserver(win)
            },
            wait: (ms) => sleep(ms, signal),
            click: async (sel, text) => {
              if (signal.aborted) throw new Error('CANCELLED')
              await startTransientTextObserver(win, { preserveExisting: true })
              const result = await clickBySelectorOrText(win, sel, text)
              submissionStarted ||= result.clicked
              return result
            },
            extractText: (sel, regex) => extractTextFromSelector(win, sel, regex),
            writeClipboard: (text) => clipboard.writeText(text),
            fill: (sel, val) => fillSingleInput(win, sel, val),
            fetch: (params) => {
              if (signal.aborted || params.signal?.aborted) throw new Error('CANCELLED')
              submissionStarted ||= params.method === 'POST'
              return executePageContextFetch(win, { ...params, signal: params.signal ?? signal })
            },
            logout: () => performLogout(),
            login: () => performActiveLogin(),
            readBodyText: async () => {
              const inspected = await inspectPage(win, {
                successKeywords: [],
                alreadySignedKeywords: []
              })
              return inspected.bodyText
            },
            log: pushLog
          },
          {
            signal,
            successKeywords: effectiveSite.checkinRule.successKeywords,
            alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
            failureKeywords: effectiveSite.checkinRule.failureKeywords,
            responseAssertion: effectiveSite.checkinRule.responseAssertion
          }
        )

        if (
          recipeRes.status === 'auth_required' &&
          (effectiveSite.authType === 'linuxdo' || effectiveSite.authType === 'github')
        ) {
          ctx.onProviderSessionInvalidated(effectiveSite.authType, recipeRes.message)
          updateStatus('auth_required', recipeRes.message)
          return finish('auth_required', recipeRes.message)
        }
        return await finalizeWithBalance(recipeRes.status, recipeRes.message)
      }

      // SessionGuard: enforce fresh logout + re-login when rule requires it
      let hasLoggedInThisRun = false
      let needsLogin = this.detectNeedsLogin(effectiveSite, page)
      if (effectiveSite.rules?.requireFreshLogin) {
        await performLogout()
        needsLogin = true
      }

      const runLoginAndReturn = async (): Promise<SiteRunResult | null> => {
        const authOutcome = await performActiveLogin()
        if (
          authOutcome === 'provider_auth_required' &&
          (effectiveSite.authType === 'linuxdo' || effectiveSite.authType === 'github')
        ) {
          const label = effectiveSite.authType === 'linuxdo' ? 'Linux.do' : 'GitHub'
          const reason = `${label} 会话已失效，请先登录 ${label} 后再签到`
          ctx.onProviderSessionInvalidated(effectiveSite.authType, reason)
          updateStatus('auth_required', reason)
          return finish('auth_required', reason)
        }
        if (authOutcome !== 'ok') {
          updateStatus('failed', authOutcome)
          return finish('failed', authOutcome)
        }

        hasLoggedInThisRun = true
        const postLoginTarget = urlMatchesLoginPatterns(
          targetUrl,
          effectiveSite.loginRule.loginRedirectPatterns,
          effectiveSite.loginUrl
        )
          ? new URL('/', effectiveSite.siteUrl).toString()
          : targetUrl
        const postLoginUrl = win.webContents.getURL()
        if (
          !postLoginUrl.startsWith(postLoginTarget) ||
          urlMatchesLoginPatterns(
            postLoginUrl,
            effectiveSite.loginRule.loginRedirectPatterns,
            effectiveSite.loginUrl
          )
        ) {
          updateStatus('navigating', `登录完成，前往签到页 ${postLoginTarget}`)
          await this.runner.navigate(win, postLoginTarget, undefined, signal)
          await waitCf(win, '加载签到页')
          await smartSettleWait(effectiveSite.checkinRule.settleDelayMs)
        }

        page = await inspectPage(win, {
          loggedInSelector: effectiveSite.loginRule.loggedInSelector,
          successKeywords: effectiveSite.checkinRule.successKeywords,
          alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
          failureKeywords: effectiveSite.checkinRule.failureKeywords
        })
        return null
      }

      if (needsLogin) {
        const loginErrResult = await runLoginAndReturn()
        if (loginErrResult) return loginErrResult

        // If reward is granted immediately upon login (rewardOnLogin), verify & finish right here
        if (effectiveSite.rules?.rewardOnLogin) {
          if (
            urlMatchesLoginPatterns(
              page.url,
              effectiveSite.loginRule.loginRedirectPatterns,
              effectiveSite.loginUrl
            )
          ) {
            const msg = `登录后仍停留在登录页 (${sanitizeUrlForLog(page.url)})`
            updateStatus('failed', msg)
            return finish('failed', msg)
          }
          return await finalizeWithBalance('success', '已完成重登并触发登录奖励发放')
        }

        // Capture pre-checkin balance now if we weren't logged in earlier
        if (effectiveSite.verify?.enabled && balanceBefore === undefined) {
          balanceBefore = await readBalanceFromWindow(win, effectiveSite.verify, signal)
          if (balanceBefore !== undefined) {
            ctx.onBalanceBaseline?.(balanceBefore)
            pushLog(
              'info',
              'checking_in',
              `签到前余额快照: ${balanceBefore}${effectiveSite.verify.unitLabel ? ` ${effectiveSite.verify.unitLabel}` : ''}`
            )
          }
        }
      }

      // Execute configured check-in action
      updateStatus('checking_in', `正在执行签到 (${effectiveSite.checkinRule.mode})`)

      if (effectiveSite.checkinRule.mode === 'manual') {
        // For modal-login landing pages (URL stayed on '/'), ensure login ran before handing off to manual check-in
        if (
          !hasLoggedInThisRun &&
          (effectiveSite.authType === 'linuxdo' ||
            effectiveSite.authType === 'github' ||
            effectiveSite.authType === 'password')
        ) {
          const loginTrigger = await hasVisibleLoginTrigger(win, effectiveSite.authType)
          if (loginTrigger.found) {
            pushLog(
              'info',
              'logging_in',
              `检测到页面尚未登录（登录入口: 「${loginTrigger.label ?? '登录'}」），先自动登录再交由手动签到`
            )
            const loginErrResult = await runLoginAndReturn()
            if (loginErrResult) return loginErrResult
          }
        }
        const handoffUrl = win.webContents.getURL() || targetUrl
        const msg = '已完成自动登录，请在内置浏览器中完成手动签到'
        updateStatus('need_manual', msg)
        return finish('need_manual', msg, {
          deferredUrl: handoffUrl,
          deferredPartition: partition
        })
      }

      if (effectiveSite.checkinRule.mode === 'visit') {
        if (urlMatchesLoginPatterns(page.url, effectiveSite.loginRule.loginRedirectPatterns)) {
          const msg = `访问签到失败，页面仍停留在登录页 (${sanitizeUrlForLog(page.url)})`
          updateStatus('failed', msg)
          return finish('failed', msg)
        }
        if (effectiveSite.loginRule.loggedInSelector && !page.hasLoggedInSelector) {
          const msg = `页面未检测到已登录元素 (${effectiveSite.loginRule.loggedInSelector})`
          updateStatus('failed', msg)
          return finish('failed', msg)
        }
        return await finalizeWithBalance('success', '已完成每日访问签到', 'passive_unverified')
      }

      if (effectiveSite.checkinRule.mode === 'fetch') {
        const fetchUrl = effectiveSite.checkinRule.fetchUrl
        if (!fetchUrl) {
          const msg = '未配置签到接口地址 (fetchUrl)'
          updateStatus('failed', msg)
          return finish('failed', msg)
        }
        if (signal.aborted) throw new Error('CANCELLED')
        submissionStarted = (effectiveSite.checkinRule.fetchMethod ?? 'POST') === 'POST'
        const res = await executePageContextFetch(win, {
          url: fetchUrl,
          method: effectiveSite.checkinRule.fetchMethod ?? 'POST',
          headers: effectiveSite.checkinRule.fetchHeaders,
          body: effectiveSite.checkinRule.fetchBody,
          signal,
          extractNewApiUserHeader: effectiveSite.checkinRule.extractNewApiUserHeader
        })
        pushLog('info', 'checking_in', `接口响应 HTTP ${res.status}: ${res.bodyText.slice(0, 200)}`)
        const business = evaluateCheckinResponse(res, effectiveSite.checkinRule)
        return await finalizeWithBalance(business.status, business.message)
      }

      // Default mode: 'click'
      for (let clickAttempt = 0; clickAttempt < 2; clickAttempt += 1) {
        // Wait up to 6s for SPA check-in content & button to finish loading and become enabled.
        // Never short-circuit on pre-click page text (e.g. static rule text "不可重复签到") while an enabled check-in button exists.
        let clickResult: {
          clicked: boolean
          matchedLabel?: string
          delivery?: 'native' | 'dom-fallback'
        } = {
          clicked: false
        }
        let redirectedBeforeClick = false
        let preClickBody = page.bodyText
        let preClickUrl = page.url
        const findDeadline = Date.now() + 6000
        let findTicks = 0
        // Install lightweight MutationObserver across main frame + loaded iframes
        // (re-attach with preserveExisting whenever navigation or a lazy subframe mounts)
        await startTransientTextObserver(win)
        let observerFrameSig = getInteractableFramesSignature(win.webContents)
        while (Date.now() < findDeadline) {
          findTicks += 1
          const currentFrameSig = getInteractableFramesSignature(win.webContents)
          if (currentFrameSig !== observerFrameSig) {
            await startTransientTextObserver(win, { preserveExisting: true })
            observerFrameSig = currentFrameSig
            page = await inspectPage(win, {
              loggedInSelector: effectiveSite.loginRule.loggedInSelector,
              successKeywords: effectiveSite.checkinRule.successKeywords,
              alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
              failureKeywords: effectiveSite.checkinRule.failureKeywords
            })
            preClickBody = page.bodyText
            preClickUrl = page.url
          }

          if (signal.aborted) throw new Error('CANCELLED')

          clickResult = await clickBySelectorOrText(
            win,
            effectiveSite.checkinRule.buttonSelector,
            effectiveSite.checkinRule.buttonText || '签到',
            { excludeTexts: effectiveSite.checkinRule.alreadySignedKeywords }
          )
          if (clickResult.clicked) break

          // If the check-in button isn't on the page after initial load and a Login button is visible
          // (modal-login landing pages like img.pipiwangcom.com), trigger login immediately instead of waiting 6s.
          if (
            findTicks >= 2 &&
            clickAttempt === 0 &&
            !hasLoggedInThisRun &&
            (effectiveSite.authType === 'linuxdo' ||
              effectiveSite.authType === 'github' ||
              effectiveSite.authType === 'password')
          ) {
            const earlyLoginTrigger = await hasVisibleLoginTrigger(win, effectiveSite.authType)
            if (earlyLoginTrigger.found) {
              pushLog(
                'info',
                'logging_in',
                `当前页面未登录（检测到登录入口「${earlyLoginTrigger.label ?? '登录'}」），自动执行登录后再签到`
              )
              redirectedBeforeClick = true
              break
            }
          }

          await sleep(250, signal)
          page = await inspectPage(win, {
            loggedInSelector: effectiveSite.loginRule.loggedInSelector,
            successKeywords: effectiveSite.checkinRule.successKeywords,
            alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
            failureKeywords: effectiveSite.checkinRule.failureKeywords
          })
          preClickBody = page.bodyText
          preClickUrl = page.url
          if (
            clickAttempt === 0 &&
            !hasLoggedInThisRun &&
            (urlMatchesLoginPatterns(
              page.url,
              effectiveSite.loginRule.loginRedirectPatterns,
              effectiveSite.loginUrl
            ) ||
              isOAuthProviderAuthorizeUrl(page.url) ||
              (effectiveSite.authType === 'password' && page.hasPasswordInput))
          ) {
            pushLog(
              'info',
              'logging_in',
              `页面加载后跳转至登录页 (${sanitizeUrlForLog(page.url)})，自动执行登录后重试签到`
            )
            redirectedBeforeClick = true
            break
          }
        }

        if (redirectedBeforeClick) {
          const loginErrResult = await runLoginAndReturn()
          if (loginErrResult) return loginErrResult
          continue
        }

        if (!clickResult.clicked) {
          // Modal-login / landing-page sites (where URL stays on '/' until login):
          // check for visible Login trigger BEFORE concluding already_signed from static page text.
          if (
            clickAttempt === 0 &&
            !hasLoggedInThisRun &&
            (effectiveSite.authType === 'linuxdo' ||
              effectiveSite.authType === 'github' ||
              effectiveSite.authType === 'password')
          ) {
            const loginTrigger = await hasVisibleLoginTrigger(win, effectiveSite.authType)
            if (loginTrigger.found) {
              pushLog(
                'info',
                'logging_in',
                `未找到签到按钮但检测到登录入口（「${loginTrigger.label ?? '登录'}」），自动执行登录后重试签到`
              )
              const loginErrResult = await runLoginAndReturn()
              if (loginErrResult) return loginErrResult
              continue
            }
          }
          if (page.matchedAlready) {
            return await finalizeWithBalance(
              'already_signed',
              `今日已签到 (页面提示: ${page.matchedAlready})`,
              'passive_unverified'
            )
          }
          if (
            clickAttempt === 0 &&
            !hasLoggedInThisRun &&
            effectiveSite.loginRule.preLoginSteps?.length &&
            (effectiveSite.authType === 'linuxdo' ||
              effectiveSite.authType === 'github' ||
              effectiveSite.authType === 'password')
          ) {
            pushLog(
              'info',
              'logging_in',
              '未找到签到按钮，尝试按登录前动作链执行登录后重试签到'
            )
            const loginErrResult = await runLoginAndReturn()
            if (loginErrResult) return loginErrResult
            continue
          }
          const msg = `未找到签到按钮 (${effectiveSite.checkinRule.buttonSelector || effectiveSite.checkinRule.buttonText || '签到'})`
          updateStatus('failed', msg)
          return finish('failed', msg)
        }

        const deliveryNote = clickResult.delivery === 'dom-fallback' ? '（DOM 触发）' : ''
        submissionStarted = true
        pushLog(
          'info',
          'checking_in',
          `已点击按钮「${clickResult.matchedLabel ?? '签到'}」${deliveryNote}，等待结果与可能的 Cloudflare 检查`
        )

        await sleep(220, signal)
        // Fast-path: only invoke full waitCf up front when native title indicates a full-page CF interstitial;
        // otherwise let the unified inspectPageWithCf loop below detect both keywords and async Turnstile in 1 IPC.
        const postClickTitle =
          !win.isDestroyed() && typeof win.webContents.getTitle === 'function'
            ? win.webContents.getTitle() || ''
            : ''
        if (postClickTitle && typeof isFullPageCfTitle === 'function' && isFullPageCfTitle(postClickTitle)) {
          await waitCf(win, '签到点击后检查')
        }

        let redirectedToLogin = false
        let lastObservedSnippet = ''
        let lastObservedTexts: string[] = []
        let lastObservedUrl = ''
        let pollEnd = Date.now() + 10_000
        while (Date.now() < pollEnd) {
          const { page: after, cf: postClickCf } = await inspectPageWithCf(win, {
            loggedInSelector: effectiveSite.loginRule.loggedInSelector,
            successKeywords: effectiveSite.checkinRule.successKeywords,
            alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
            failureKeywords: effectiveSite.checkinRule.failureKeywords
          })
          lastObservedUrl = after.url
          lastObservedTexts = after.observedTexts
          const cleanBody = after.bodyText.replace(/\s+/g, ' ').trim()
          lastObservedSnippet = cleanBody.length > 220 ? cleanBody.slice(-220) : cleanBody

          const matchCtx = {
            preClickBody,
            preClickUrl,
            afterBody: after.bodyText,
            afterUrl: after.url,
            observedTexts: after.observedTexts
          }
          const matchedFailure = matchPostClickKeyword(
            effectiveSite.checkinRule.failureKeywords,
            matchCtx
          )
          const matchedAlready = matchPostClickKeyword(
            effectiveSite.checkinRule.alreadySignedKeywords,
            matchCtx
          )
          const matchedSuccess = matchPostClickKeyword(
            effectiveSite.checkinRule.successKeywords,
            matchCtx
          )
          const responses = [
            ...after.observedTexts,
            after.bodyText !== preClickBody ? after.bodyText : ''
          ].map((bodyText) =>
            evaluateCheckinResponse(
              { ok: true, status: 200, bodyText },
              {
                ...effectiveSite.checkinRule,
                failureKeywords: matchedFailure ? [matchedFailure] : [],
                alreadySignedKeywords: matchedAlready ? [matchedAlready] : [],
                successKeywords: matchedSuccess ? [matchedSuccess] : []
              }
            )
          )
          const business =
            responses.find((res) => res.status === 'failed') ??
            responses.find((res) => res.status === 'already_signed') ??
            responses.find((res) => res.status === 'success')
          if (business) {
            return await finalizeWithBalance(business.status, business.message)
          }

          // Detect Turnstile / Cloudflare dialogs that mount asynchronously after clicking check-in
          if (postClickCf.kind !== 'none') {
            pushLog(
              'info',
              'cf_waiting',
              `点击签到后出现安全验证 (${postClickCf.reason})，等待验证完成`
            )
            await waitCf(win, '签到人机验证')
            pollEnd = Math.max(pollEnd, Date.now() + 10_000)
            continue
          }

          // If clicking check-in redirected an unauthenticated session to login, log in and retry click once
          if (
            clickAttempt === 0 &&
            !hasLoggedInThisRun &&
            (urlMatchesLoginPatterns(
              after.url,
              effectiveSite.loginRule.loginRedirectPatterns,
              effectiveSite.loginUrl
            ) ||
              isOAuthProviderAuthorizeUrl(after.url) ||
              (effectiveSite.authType === 'password' && after.hasPasswordInput))
          ) {
            pushLog(
              'info',
              'logging_in',
              `点击签到后跳转至登录页 (${sanitizeUrlForLog(after.url)})，自动执行登录后重试签到`
            )
            redirectedToLogin = true
            break
          }

          await sleep(300, signal)
        }

        if (redirectedToLogin) {
          const loginErrResult = await runLoginAndReturn()
          if (loginErrResult) return loginErrResult
          continue
        }

        if (
          effectiveSite.checkinRule.successKeywords.length === 0 &&
          effectiveSite.checkinRule.alreadySignedKeywords.length === 0
        ) {
          return await finalizeWithBalance('unverified', '已触发签到点击，但结果未验证')
        }

        const diagUrl = lastObservedUrl ? ` | 当前页: ${sanitizeUrlForLog(lastObservedUrl)}` : ''
        const diagObserved =
          lastObservedTexts.length > 0
            ? ` | 新增提示: ${lastObservedTexts.slice(-4).join(' / ').slice(0, 220)}`
            : ''
        const diagText =
          !diagObserved && lastObservedSnippet ? ` | 页面末尾: ${lastObservedSnippet}` : ''
        const msg = `已点击签到按钮，但未在页面检测到预设成功关键词${diagUrl}${diagObserved}${diagText}`
        return await finalizeWithBalance('unverified', msg)
      }

      const fallbackMsg = '签到执行未完成'
      updateStatus('failed', fallbackMsg)
      return finish('failed', fallbackMsg)
    }

    const stopWindow = (): void => {
      if (!win.isDestroyed() && typeof win.webContents?.stop === 'function') {
        try {
          win.webContents.stop()
        } catch {
          // ignore stop errors on closing/destroyed webContents
        }
      }
      const popup = this.runner.getActivePopupFor(win)
      if (popup && !popup.isDestroyed() && typeof popup.webContents?.stop === 'function') {
        try {
          popup.webContents.stop()
        } catch {
          // ignore stop errors on closing/destroyed popup
        }
      }
    }

    let outcome: SiteRunResult
    try {
      outcome = await raceWithAbort(executeInWindow(), signal, stopWindow)
    } catch (err) {
      if (err instanceof DeferredManualChallengeError) {
        const msg = `已转入手工待办队列: ${err.reason}`
        updateStatus('need_manual', msg)
        outcome = finish('need_manual', msg, {
          deferredUrl: err.url,
          deferredPartition: partition
        })
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg === 'CANCELLED' || signal.aborted) {
          const status = submissionStarted ? 'interrupted' : 'cancelled'
          const message = submissionStarted
            ? '操作已发起后取消，结果未知，请先确认站点状态'
            : '已取消本次签到'
          updateStatus(status, message)
          outcome = finish(status, message, {
            verification: submissionStarted ? 'passive_unverified' : undefined
          })
        } else {
          updateStatus('failed', msg)
          outcome = finish('failed', msg)
        }
      }
    } finally {
      executionSettled = true
    }

    try {
      if (
        (outcome.status === 'success' || outcome.status === 'already_signed') &&
        ctx.onNewApiUserIdDiscovered &&
        (effectiveSite.checkinRule.extractNewApiUserHeader ||
          effectiveSite.verify?.extractNewApiUserHeader)
      ) {
        const discoveredUid = await extractNewApiUserIdFromWindow(win)
        if (discoveredUid) {
          ctx.onNewApiUserIdDiscovered(discoveredUid)
        }
      }
      if (outcome.status === 'failed' && !outcome.evidence) {
        const targetWin = this.runner.getActivePopupFor(win) ?? win
        const evidence = await captureFailureEvidence(targetWin, ctx.evidenceDir, ctx.site.id)
        if (evidence) {
          outcome = { ...outcome, evidence }
        }
      }
    } finally {
      this.runner.releaseWindow(lease, settings.showRunnerWindowAlways)
    }

    return outcome
  }

  private async tryDirectHttpCheckin(
    site: SiteConfig,
    partition: string,
    cachedNewApiUserId: string | undefined,
    updateStatus: (status: SiteRunStatus, message: string) => void,
    pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void,
    signal: AbortSignal,
    onBalanceBaseline?: (balance: number) => void
  ): Promise<{
    status: SiteRunStatus
    message: string
    balance?: BalanceSnapshot
    verification?: VerificationLevel
  } | null> {
    const fetchUrl = site.checkinRule.fetchUrl
    if (!fetchUrl) return null
    const baseUrl = site.checkinUrl || site.siteUrl
    const resolvedUrl = resolveTargetUrl(baseUrl, fetchUrl)
    const method = site.checkinRule.fetchMethod ?? 'POST'
    const ses = getConfiguredBrowserSession(partition)
    const verifyRule = site.verify?.enabled ? site.verify : undefined

    let balanceBefore: number | undefined
    let submitted = false
    const cancelled = (): {
      status: SiteRunStatus
      message: string
      verification?: VerificationLevel
    } => {
      const status = submitted && method === 'POST' ? 'interrupted' : 'cancelled'
      const message =
        status === 'interrupted'
          ? 'HTTP 请求已发起后取消，结果未知，请先确认站点状态'
          : '已取消本次签到'
      updateStatus(status, message)
      return {
        status,
        message,
        verification: status === 'interrupted' ? 'passive_unverified' : undefined
      }
    }
    const finalizeDirect = async (
      rawStatus: 'success' | 'already_signed' | 'unverified',
      rawMsg: string
    ): Promise<{
      status: SiteRunStatus
      message: string
      balance?: BalanceSnapshot
      verification?: VerificationLevel
    }> => {
      if (signal.aborted) return cancelled()
      // Only a configured read-only endpoint can reconcile an uncertain submission.
      if (!verifyRule || (rawStatus === 'unverified' && (verifyRule.method ?? 'GET') !== 'GET')) {
        updateStatus(rawStatus, rawMsg)
        return {
          status: rawStatus,
          message: rawMsg,
          verification: rawStatus === 'unverified' ? 'passive_unverified' : 'action_verified'
        }
      }
      const balanceAfter = await readBalanceDirectHttp(
        ses,
        baseUrl,
        verifyRule,
        cachedNewApiUserId,
        signal
      )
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
          : evalRes.verified && evalRes.snapshot.delta !== undefined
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
        if (method === 'GET') {
          pushLog('info', 'navigating', `HTTP 直连 GET 返回登录或验证页，降级至隐藏浏览器窗口`)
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
      if (submitted && method === 'POST') {
        return await finalizeDirect('unverified', 'HTTP 直连请求已发起，但响应未知，结果未验证')
      }

      pushLog('info', 'navigating', 'HTTP 直连尚未提交或只读请求异常，降级至隐藏浏览器窗口')
      return null
    }
  }

  private async executePreLoginSteps(
    win: BrowserWindow,
    site: SiteConfig,
    waitCf: (targetWin: BrowserWindow, stage: string) => Promise<void>,
    pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void,
    signal: AbortSignal
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const steps = site.loginRule.preLoginSteps
    if (!steps || steps.length === 0) return { ok: true }
    return await runPreLoginSteps(
      steps,
      {
        goto: async (u, doWaitCf) => {
          const full = resolveTargetUrl(site.siteUrl, u)
          await this.runner.navigate(win, full, undefined, signal)
          if (doWaitCf) await waitCf(win, `登录前访问 ${sanitizeUrlForLog(full)}`)
        },
        wait: (ms) => sleep(ms, signal),
        click: async (sel, text) => {
          if (signal.aborted) throw new Error('CANCELLED')
          return await clickBySelectorOrText(win, sel, text)
        },
        extractText: (sel, regex) => extractTextFromSelector(win, sel, regex),
        writeClipboard: (text) => clipboard.writeText(text),
        fill: (sel, val) => fillSingleInput(win, sel, val),
        log: pushLog
      },
      { signal }
    )
  }

  private detectNeedsLogin(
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

  private async performOAuthLogin(
    win: BrowserWindow,
    site: SiteConfig,
    provider: IdentityProvider,
    waitCf: (targetWin: BrowserWindow, stage: string) => Promise<void>,
    updateStatus: (status: SiteRunStatus, message: string) => void,
    pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void,
    signal: AbortSignal
  ): Promise<'ok' | 'provider_auth_required' | string> {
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
    let clicked: { clicked: boolean; matchedLabel?: string; delivery?: 'native' | 'dom-fallback' } =
      {
        clicked: false
      }

    if (alreadyOnOAuthFlow) {
      pushLog(
        'info',
        'logging_in',
        `当前已跳转至 ${label} OAuth 授权页 (${sanitizeUrlForLog(currentBeforeLogin)})，直接进入授权确认`
      )
    } else {
      if (site.loginUrl && !win.webContents.getURL().startsWith(site.loginUrl)) {
        await this.runner.navigate(win, site.loginUrl, undefined, signal)
        await waitCf(win, '加载登录页')
        const afterNavUrl = win.webContents.getURL()
        if (isRedirectedToProviderLogin(afterNavUrl, provider)) {
          return 'provider_auth_required'
        }
        if (isOAuthProviderAuthorizeUrl(afterNavUrl)) {
          alreadyOnOAuthFlow = true
          pushLog('info', 'logging_in', `访问登录页后已自动跳转至 ${label} OAuth 授权页`)
        } else {
          // If visiting the explicit loginUrl automatically bounced straight into a non-login
          // dashboard/console route on the same host without any login button/form, session is already active.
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
    }

    if (!alreadyOnOAuthFlow && site.loginRule.preLoginSteps?.length) {
      const preRes = await this.executePreLoginSteps(win, site, waitCf, pushLog, signal)
      if (!preRes.ok) return preRes.error
      const postPreUrl = win.webContents.getURL()
      if (isRedirectedToProviderLogin(postPreUrl, provider)) {
        return 'provider_auth_required'
      }
      if (isOAuthProviderAuthorizeUrl(postPreUrl) || Boolean(this.runner.getActivePopupFor(win))) {
        alreadyOnOAuthFlow = true
        pushLog('info', 'logging_in', `登录前动作链已触发 ${label} OAuth 授权跳转`)
      }
    }

    if (!alreadyOnOAuthFlow) {
      const defaultBtnText = provider === 'linuxdo' ? 'Linux' : 'GitHub'
      // Guard against mismatched preset leftovers (e.g. switched authType to linuxdo while button text still says GitHub)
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

      // Auto-check required terms/privacy agreement checkboxes (e.g. Reka UI [role="checkbox"] or <input type="checkbox">)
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

      clicked = await clickBySelectorOrText(
        win,
        site.loginRule.oauthButtonSelector,
        effectiveBtnText
      )

      // Support 2-step modal login sites AND direct one-click OAuth login buttons (e.g. "登录" -> connect.linux.do/oauth2/authorize)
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
          if (
            isOAuthProviderAuthorizeUrl(postTriggerUrl) ||
            Boolean(this.runner.getActivePopupFor(win))
          ) {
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
            Boolean(this.runner.getActivePopupFor(win))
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
      const waitTarget = this.runner.getActivePopupFor(win) ?? win
      await waitForNavigationOrSleep(waitTarget, 450, signal)
      const popup = this.runner.getActivePopupFor(win)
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

      // If still stuck on the exact same login URL with no popup, check for late-mounted terms checkboxes and retry once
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
        // Self-heal premature SPA OAuth click where client_id is empty/"undefined" before /api/status hydrated
        if (hasInvalidOAuthClientId(currentUrl) && !retriedMissingClientId) {
          retriedMissingClientId = true
          pushLog(
            'warn',
            'logging_in',
            `检测到 OAuth 跳转缺少有效 client_id（站点配置尚未加载完成），等待页面就绪后重试`
          )
          if (popup) {
            this.runner.closePopupsFor(win)
          } else {
            const retryLoginUrl = site.loginUrl || site.siteUrl
            await this.runner.navigate(win, retryLoginUrl, undefined, signal)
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
        // Some providers (e.g. GitHub) keep the Authorize button disabled while the window is hidden
        // (anti-clickjacking visibility check). Reveal the window briefly after 2 ticks so it unlocks or user can confirm.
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
        this.runner.closePopupsFor(win)
        pushLog('info', 'logging_in', `已通过 ${label} OAuth 弹窗完成目标站登录`)
        return 'ok'
      }

      if (!win.isDestroyed()) {
        const mainUrl = win.webContents.getURL()
        if (
          hasReturnedLoggedIn(mainUrl) &&
          !this.runner.getActivePopupFor(win) &&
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

    const activeOnTimeout = this.runner.getActivePopupFor(win) ?? win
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

  private async performPasswordLogin(
    win: BrowserWindow,
    site: SiteConfig,
    password: string,
    waitCf: (targetWin: BrowserWindow, stage: string) => Promise<void>,
    updateStatus: (status: SiteRunStatus, message: string) => void,
    pushLog: (level: StepLogEntry['level'], phase: SiteRunStatus, message: string) => void,
    signal: AbortSignal
  ): Promise<'ok' | string> {
    if (!site.loginRule.username || !password) {
      return '该站点未配置完整的登录账号或密码'
    }

    updateStatus('logging_in', '目标站未登录，正在填充账号密码登录')

    if (site.loginUrl && !win.webContents.getURL().startsWith(site.loginUrl)) {
      await this.runner.navigate(win, site.loginUrl, undefined, signal)
      await waitCf(win, '加载登录页')
    }

    if (site.loginRule.preLoginSteps?.length) {
      const preRes = await this.executePreLoginSteps(win, site, waitCf, pushLog, signal)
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
        pushLog(
          'info',
          'logging_in',
          `已点击「${modalTrigger.matchedLabel ?? '登录'}」打开登录弹窗`
        )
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
}
