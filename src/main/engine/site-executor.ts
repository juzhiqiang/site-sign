import { runWorkflow } from './workflow-runner'
import { workflowPage } from './workflow-page'
import { lessonUrl } from '../../shared/guided'
import { readOnlyUrl } from '../../shared/readonly-query'
import { clipboard } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import { recipeStepsManageAuth } from '../../shared/recipe-utils'
import { withRequestDeadline } from './page-fetch'
import { evaluateCheckinResponse } from '../../shared/result-utils'
import { classifySiteSideFault } from '../../shared/site-utils'
import type {
  AppSettings,
  BalanceSnapshot,
  FailureEvidence,
  IdentityProvider,
  LearnedFastPath,
  SiteAccount,
  SiteConfig,
  SiteFaultInfo,
  SiteRunResult,
  SiteRunStatus,
  StepLogEntry,
  VerificationLevel
} from '../../shared/types'
import {
  clearTargetSiteAuthCookies,
  getConfiguredBrowserSession,
  getKnownPartitions,
  getPartitionForSite,
  replicateCfClearance
} from '../session/browser-session'
import {
  computeBalanceDelta,
  readBalanceDirectHttp,
  readBalanceFromWindow
} from './balance-verifier'
import { isFullPageCfTitle, waitForPageReadyAndClearCF } from './cloudflare'
import { tryDirectHttpCheckin } from './direct-http-checkin'
import {
  clickBySelectorOrText,
  executePageContextFetch,
  extractNewApiUserIdFromWindow,
  extractTextFromSelector,
  fillSingleInput,
  hasVisibleLoginTrigger,
  inspectPage,
  inspectPageWithCf,
  isActionTargetMounted,
  readRecordedCheckinRequests,
  startTransientTextObserver,
  waitForDomMutationOrTimeout
} from './dom-helpers'
import { captureFailureEvidence } from './failure-evidence'
import { selectLearnedFastPathFromRequests } from './fast-path-learner'
import { getInteractableFramesSignature } from './frame-utils'
import { runRecipeSteps } from './recipe-runner'
import { RunnerWindowManager } from './runner-window'
import {
  isOAuthProviderAuthorizeUrl,
  matchPostClickKeyword,
  resolveTargetUrl,
  sanitizeUrlForLog,
  sleep,
  urlMatchesLoginPatterns,
  type AutomationWindow
} from './site-executor-utils'
import { detectNeedsLogin, performOAuthLogin, performPasswordLogin } from './site-login'

export { matchPostClickKeyword }

const BROWSER_STALL_TIMEOUT_MS = 90_000
const BROWSER_CLEANUP_TIMEOUT_MS = 8_000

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
  /** Previously learned HTTP check-in endpoint for click-mode HTTP-first fast path */
  learnedFastPath?: LearnedFastPath
  /** Callback invoked when a deterministic HTTP check-in endpoint is learned from a browser click */
  onLearnedFastPathDiscovered?: (fastPath: LearnedFastPath) => void
  /** Callback invoked when a learned HTTP fast path fails auth/challenge and needs re-learning */
  onLearnedFastPathInvalidated?: () => void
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

    let effectiveSite: SiteConfig = ctx.account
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
    let businessRejected = false
    let submissionStarted = !!ctx.recoveryOnly
    let executionSettled = false
    let onBrowserProgress: (() => void) | undefined

    const pushLog = (level: StepLogEntry['level'], phase: SiteRunStatus, message: string): void => {
      if (executionSettled) return
      onBrowserProgress?.()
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
        submitted: submissionStarted,
        businessRejected,
        balance: extra?.balance,
        evidence: extra?.evidence,
        siteFault,
        verification: extra?.verification,
        deferredUrl: extra?.deferredUrl,
        deferredPartition: extra?.deferredPartition
      }
    }

    const { settings, signal: runSignal } = ctx
    if (runSignal.aborted) {
      updateStatus('cancelled', '已取消本次签到')
      return finish('cancelled', '已取消本次签到')
    }
    const partition = getPartitionForSite(effectiveSite, ctx.account)
    const targetUrl = effectiveSite.checkinUrl || effectiveSite.siteUrl

    const workflows = (ctx.account ?? ctx.site).workflows
    const custom = workflows?.mode === 'custom'
    const balanceRule = effectiveSite.verify
    if (balanceRule?.enabled && balanceRule.mode === 'fetch_json' && balanceRule.url) {
      const safe = readOnlyUrl(effectiveSite, balanceRule.url, ctx.learnedFastPath, targetUrl)
      // Keep required verification enabled: an unsafe endpoint must never turn into a pass.
      effectiveSite = { ...effectiveSite, verify: { ...balanceRule, url: safe } }
    }

    let trialWasUnsigned = false
    const checkStatus = async (beforeTrial = false): Promise<SiteRunResult | undefined> => {
      const query = effectiveSite.checkinRule.statusQuery
      if (!query || runSignal.aborted) return
      try {
        const url = readOnlyUrl(effectiveSite, query.url, ctx.learnedFastPath)
        if (!url) return
        const response = await withRequestDeadline(
          async (signal) => {
            const res = await getConfiguredBrowserSession(partition).fetch(url, {
              method: 'GET',
              redirect: 'error',
              cache: 'no-store',
              signal
            })
            return { ok: res.ok, status: res.status, bodyText: await res.text() }
          },
          runSignal,
          6000
        )
        const result = evaluateCheckinResponse(response, { responseAssertion: query })
        if (beforeTrial && result.failureKind === 'assertion') trialWasUnsigned = true
        if (result.status === 'success') {
          const newlySigned = trialWasUnsigned && submissionStarted && !beforeTrial
          const status = newlySigned ? 'success' : 'already_signed'
          const message = newlySigned ? '只读查询已确认今日签到状态变更' : '只读查询已确认今日签到'
          updateStatus(status, message)
          return finish(status, message, { verification: 'action_verified' })
        }
      } catch {
        pushLog('warn', 'checking_in', '只读状态查询暂不可用')
      }
      return
    }
    if (ctx.recoveryOnly) {
      if (custom)
        return finish('interrupted', '上次自定义流程结果未知，请人工核实，未重复执行', {
          verification: 'passive_unverified',
          deferredUrl: effectiveSite.siteUrl,
          deferredPartition: partition
        })
      const checked = await checkStatus()
      if (checked) return checked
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
            runSignal
          )
        } catch (err) {
          if (runSignal.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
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
        balance:
          ctx.recoveryBalanceBefore === undefined
            ? undefined
            : { before: ctx.recoveryBalanceBefore, unit: verify?.unitLabel },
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

    const needsNewApiHeaderForDirect = Boolean(
      effectiveSite.checkinRule.extractNewApiUserHeader ||
      (effectiveSite.verify?.enabled && effectiveSite.verify.extractNewApiUserHeader)
    )
    const directVerifyCompatible =
      !effectiveSite.verify?.enabled ||
      (effectiveSite.verify.mode === 'fetch_json' && Boolean(effectiveSite.verify.url))
    if (
      !custom &&
      effectiveSite.rules?.directHttpEnabled &&
      effectiveSite.checkinRule.mode === 'fetch' &&
      effectiveSite.checkinRule.fetchUrl &&
      !effectiveSite.rules.requireFreshLogin &&
      directVerifyCompatible &&
      (!needsNewApiHeaderForDirect || Boolean(ctx.cachedNewApiUserId))
    ) {
      const directResult = await tryDirectHttpCheckin({
        site: effectiveSite,
        partition,
        cachedNewApiUserId: ctx.cachedNewApiUserId,
        updateStatus,
        pushLog,
        signal: runSignal,
        onBalanceBaseline: ctx.onBalanceBaseline
      })
      if (directResult) {
        businessRejected = directResult.failureKind === 'business'
        submissionStarted = directResult.status !== 'cancelled'
        if (directResult.status === 'unverified') {
          const checked = await checkStatus()
          if (checked) return checked
        }
        return finish(directResult.status, directResult.message, {
          balance: directResult.balance,
          verification: directResult.verification
        })
      }
    }

    // Learned HTTP-First Fast-Path for click-mode sites (skips BrowserWindow completely when valid)
    const learnedFp = ctx.learnedFastPath
    if (
      !custom &&
      learnedFp &&
      effectiveSite.checkinRule.mode === 'click' &&
      !effectiveSite.rules?.requireFreshLogin &&
      !effectiveSite.rules?.rewardOnLogin &&
      directVerifyCompatible &&
      (!learnedFp.extractNewApiUserHeader || Boolean(ctx.cachedNewApiUserId)) &&
      (!effectiveSite.verify?.extractNewApiUserHeader || Boolean(ctx.cachedNewApiUserId))
    ) {
      const learnedSiteView: SiteConfig = {
        ...effectiveSite,
        checkinRule: {
          ...effectiveSite.checkinRule,
          mode: 'fetch',
          fetchUrl: learnedFp.url,
          fetchMethod: learnedFp.method,
          fetchHeaders: learnedFp.headers,
          fetchBody: learnedFp.body,
          extractNewApiUserHeader: learnedFp.extractNewApiUserHeader
        }
      }
      const learnedResult = await tryDirectHttpCheckin({
        site: learnedSiteView,
        partition,
        cachedNewApiUserId: ctx.cachedNewApiUserId,
        allowFallbackOnAuthOrChallenge: true,
        updateStatus,
        pushLog,
        signal: runSignal,
        onBalanceBaseline: ctx.onBalanceBaseline
      })
      if (learnedResult) {
        businessRejected = learnedResult.failureKind === 'business'
        submissionStarted = learnedResult.status !== 'cancelled'
        if (learnedResult.status === 'unverified') {
          const checked = await checkStatus()
          if (checked) return checked
        }
        return finish(learnedResult.status, learnedResult.message, {
          balance: learnedResult.balance,
          verification: learnedResult.verification
        })
      }
      // Auth/CF challenge or network mismatch -> invalidate stale fast path and self-heal in BrowserWindow
      ctx.onLearnedFastPathInvalidated?.()
    }

    if (runSignal.aborted) return finish('cancelled', '已取消本次签到')

    const showVisible = Boolean(settings.showRunnerWindowAlways || ctx.forceVisible)
    const lease = this.runner.acquireWindow(partition, showVisible)
    const { win } = lease
    const stalled = new AbortController()
    const signal = AbortSignal.any([runSignal, stalled.signal])
    let stallBudgetMs = BROWSER_STALL_TIMEOUT_MS
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    const refreshStallTimer = (): void => {
      clearTimeout(stallTimer)
      if (!signal.aborted) stallTimer = setTimeout(() => stalled.abort(), stallBudgetMs)
    }

    const waitCf = async (targetWin: AutomationWindow, stageLabel: string): Promise<void> => {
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
          stallBudgetMs = Math.max(BROWSER_STALL_TIMEOUT_MS, (softTimeoutSeconds + 5) * 1000)
          updateStatus('cf_waiting', `${stageLabel}: ${reason}，静默等待通过`)
        },
        onManualRequired: (reason) => {
          if (executionSettled || signal.aborted) return
          stallBudgetMs = Math.max(BROWSER_STALL_TIMEOUT_MS, (hardTimeoutSeconds + 5) * 1000)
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

      stallBudgetMs = BROWSER_STALL_TIMEOUT_MS
      refreshStallTimer()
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
      await sleep(500, signal)
    }

    const performActiveLogin = async (): Promise<'ok' | 'provider_auth_required' | string> => {
      if (signal.aborted) throw new Error('CANCELLED')
      if (effectiveSite.authType === 'linuxdo' || effectiveSite.authType === 'github') {
        return await performOAuthLogin({
          runner: this.runner,
          win,
          site: effectiveSite,
          provider: effectiveSite.authType,
          waitCf,
          updateStatus,
          pushLog,
          signal
        })
      }
      if (effectiveSite.authType === 'password') {
        return await performPasswordLogin({
          runner: this.runner,
          win,
          site: effectiveSite,
          password: ctx.password ?? '',
          waitCf,
          updateStatus,
          pushLog,
          signal
        })
      }
      return 'ok'
    }

    let balanceBefore: number | undefined

    const finalizeWithBalance = async (
      rawStatus: SiteRunStatus,
      rawMessage: string,
      defaultVerification: VerificationLevel = 'action_verified'
    ): Promise<SiteRunResult> => {
      if (signal.aborted) throw new Error('CANCELLED')
      if (rawStatus === 'unverified') {
        const checked = await checkStatus()
        if (checked) return checked
      }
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

      let balanceAfter = await readBalanceFromWindow(win, effectiveSite.verify, signal)
      if (
        balanceBefore !== undefined &&
        balanceAfter === balanceBefore &&
        rawStatus !== 'already_signed' &&
        (effectiveSite.verify.method ?? 'GET') === 'GET'
      ) {
        for (const delay of [400, 1100]) {
          await sleep(delay, signal)
          balanceAfter = await readBalanceFromWindow(win, effectiveSite.verify, signal)
          if (balanceAfter !== balanceBefore) break
        }
      }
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
        evalRes.verified && (evalRes.snapshot.delta ?? 0) > 0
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
      if (!canEarlyExit || maxMs <= 120) {
        await sleep(maxMs, signal)
        return
      }
      // Check immediately (0ms) so already-mounted pages incur zero artificial delay
      const targetQuery = {
        buttonSelector: isClick ? effectiveSite.checkinRule.buttonSelector : undefined,
        buttonText: isClick ? effectiveSite.checkinRule.buttonText || '签到' : undefined,
        loggedInSelector: effectiveSite.loginRule.loggedInSelector,
        requireLocalStorageUser: needsUserStorage
      }
      if (await isActionTargetMounted(win, targetQuery)) return
      const deadline = Date.now() + maxMs
      let stepMs = 60
      while (Date.now() < deadline) {
        await sleep(Math.min(stepMs, Math.max(25, deadline - Date.now())), signal)
        if (await isActionTargetMounted(win, targetQuery)) return
        stepMs = Math.min(140, stepMs + 40)
      }
    }

    const captureBalanceBefore = async (): Promise<void> => {
      if (!effectiveSite.verify?.enabled) return
      balanceBefore = await readBalanceFromWindow(win, effectiveSite.verify, signal)
      if (balanceBefore === undefined) return
      ctx.onBalanceBaseline?.(balanceBefore)
      pushLog(
        'info',
        'checking_in',
        `签到前余额快照: ${balanceBefore}${effectiveSite.verify.unitLabel ? ` ${effectiveSite.verify.unitLabel}` : ''}`
      )
    }

    const executeInWindow = async (): Promise<SiteRunResult> => {
      if (custom) {
        const wc = win.webContents
        if (workflows.checkin.find((s) => !s.disabled)?.action !== 'goto') {
          updateStatus('navigating', '打开自定义流程起始页')
          await this.runner.navigate(win, effectiveSite.siteUrl, undefined, signal)
        }
        const perform = workflowPage({
          wc,
          siteUrl: effectiveSite.siteUrl,
          signal,
          username: ctx.account ? ctx.account.username : effectiveSite.loginRule.username,
          password: ctx.password,
          show: () => {
            win.show()
            win.focus()
          }
        })
        const result = await runWorkflow(
          workflows,
          { flow: 'checkin' },
          {
            signal,
            unit: (ctx.account ?? ctx.site).resource?.unit ?? ctx.site.verify?.unitLabel,
            onTrace: (message) => updateStatus('checking_in', message),
            onSubmit: () => {
              submissionStarted = true
            },
            onBaseline: ctx.onBalanceBaseline,
            perform: async (step, dispatch, variables) => {
              stallBudgetMs = Math.max(
                BROWSER_STALL_TIMEOUT_MS,
                (step.ms ?? step.timeout ?? (step.action === 'manual' ? 120000 : 30000)) + 5000
              )
              refreshStallTimer()
              return await perform(step, dispatch, variables)
            }
          }
        )
        const status = result.status === 'completed' ? 'unverified' : result.status
        businessRejected = result.submitted && status === 'failed'
        const verified = status === 'success' || status === 'already_signed'
        updateStatus(status, result.message)
        return finish(status, result.message, {
          balance: result.balance,
          verification: verified
            ? status === 'success' && result.submitted && (result.balance?.delta ?? 0) > 0
              ? 'balance_verified'
              : 'action_verified'
            : 'passive_unverified',
          deferredUrl: verified ? undefined : effectiveSite.siteUrl,
          deferredPartition: partition
        })
      }
      updateStatus('navigating', `正在访问 ${targetUrl}`)
      submissionStarted =
        effectiveSite.checkinRule.mode === 'visit' || !!effectiveSite.rules?.rewardOnLogin
      await this.runner.navigate(win, targetUrl, undefined, signal)
      await waitCf(win, '加载目标页')

      await smartSettleWait(effectiveSite.checkinRule.settleDelayMs)

      let page = await inspectPage(win, {
        loggedInSelector: effectiveSite.loginRule.loggedInSelector,
        successKeywords: effectiveSite.checkinRule.successKeywords,
        alreadySignedKeywords: effectiveSite.checkinRule.alreadySignedKeywords,
        failureKeywords: effectiveSite.checkinRule.failureKeywords
      })

      let needsLogin = detectNeedsLogin(effectiveSite, page)
      if (
        effectiveSite.authType === 'session' &&
        (needsLogin || page.hasPasswordInput || !lessonUrl(page.url, effectiveSite.siteUrl))
      ) {
        return finish('need_manual', '请在本站重新登录后完成签到', {
          deferredUrl: targetUrl,
          deferredPartition: partition
        })
      }
      if (
        needsLogin &&
        effectiveSite.checkinRule.mode === 'visit' &&
        !effectiveSite.rules?.rewardOnLogin
      )
        submissionStarted = false

      if (effectiveSite.checkinRule.mode === 'steps') {
        if (!effectiveSite.steps?.length) {
          if (!needsLogin) await captureBalanceBefore()
          const message = '未配置 Recipe 步骤及最终断言，结果未验证'
          updateStatus('unverified', message)
          return finish('unverified', message, { verification: 'passive_unverified' })
        }
        const recipeManagesAuth = recipeStepsManageAuth(effectiveSite.steps)
        const requiresFreshLogin = effectiveSite.rules?.requireFreshLogin
        let needsModalLogin = false
        if (
          !recipeManagesAuth &&
          !needsLogin &&
          !requiresFreshLogin &&
          effectiveSite.authType !== 'manual' &&
          effectiveSite.authType !== 'session' &&
          !(effectiveSite.loginRule.loggedInSelector && page.hasLoggedInSelector)
        ) {
          const firstStep = effectiveSite.steps.find((step) => step.type !== 'wait')
          if (firstStep?.type === 'fill' || (firstStep?.type === 'click' && !firstStep.optional)) {
            const loginTrigger = await hasVisibleLoginTrigger(win, effectiveSite.authType)
            needsModalLogin =
              loginTrigger.found &&
              !(await isActionTargetMounted(win, {
                buttonSelector: firstStep.selector,
                buttonText: firstStep.type === 'click' ? firstStep.text : undefined
              }))
            if (needsModalLogin) {
              pushLog(
                'info',
                'logging_in',
                `签到动作目标未出现，检测到登录入口「${loginTrigger.label ?? '登录'}」，先登录再执行动作链`
              )
            }
          }
        }

        if (!needsLogin && (!needsModalLogin || effectiveSite.rules?.rewardOnLogin)) {
          await captureBalanceBefore()
        }

        if (!recipeManagesAuth && (needsLogin || requiresFreshLogin || needsModalLogin)) {
          if (requiresFreshLogin) {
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
          if (balanceBefore === undefined && !effectiveSite.rules?.rewardOnLogin) {
            await captureBalanceBefore()
          }
        }

        if (effectiveSite.trial?.state === 'pending' && effectiveSite.checkinRule.statusQuery) {
          const prior = await checkStatus(true)
          if (prior) return prior
          if (
            !trialWasUnsigned &&
            !effectiveSite.checkinRule.successKeywords.length &&
            !effectiveSite.verify?.enabled
          )
            return finish('need_manual', '候选签到前无法读取今日状态，请人工确认')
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
            click: async (sel, text, alternatives) => {
              if (signal.aborted) throw new Error('CANCELLED')
              await startTransientTextObserver(win, { preserveExisting: true })
              if (signal.aborted) throw new Error('CANCELLED')
              const priorSubmission = submissionStarted
              submissionStarted = true
              const result = await clickBySelectorOrText(win, sel, text, {
                strict: true,
                allowedOrigin:
                  effectiveSite.authType === 'session'
                    ? new URL(effectiveSite.siteUrl).origin
                    : undefined,
                alternatives,
                signal
              })
              submissionStarted = priorSubmission || result.clicked
              return result
            },
            extractText: (sel, regex) => extractTextFromSelector(win, sel, regex),
            writeClipboard: (text) => clipboard.writeText(text),
            fill: (sel, val) => fillSingleInput(win, sel, val),
            fetch: (params) => {
              if (signal.aborted || params.signal?.aborted) throw new Error('CANCELLED')
              submissionStarted = true
              return executePageContextFetch(win, { ...params, signal: params.signal ?? signal })
            },
            logout: () => performLogout(),
            login: () => performActiveLogin(),
            runWorkflow: async (flow) => {
              if (!workflows) throw new Error('当前账号没有可调用的流程配置')
              const account = ctx.account ?? ctx.site
              const workflowPerform = workflowPage({
                wc: win.webContents,
                siteUrl: effectiveSite.siteUrl,
                signal,
                username: ctx.account ? ctx.account.username : effectiveSite.loginRule.username,
                password: ctx.password,
                show: () => {
                  win.show()
                  win.focus()
                }
              })
              return runWorkflow(
                workflows,
                { flow },
                {
                  signal,
                  unit: account.resource?.unit ?? ctx.site.verify?.unitLabel,
                  onTrace: (message) =>
                    updateStatus(flow === 'login' ? 'logging_in' : 'checking_in', message),
                  onSubmit: () => {
                    submissionStarted = true
                  },
                  onBaseline: ctx.onBalanceBaseline,
                  perform: async (step, dispatch, variables) => {
                    stallBudgetMs = Math.max(
                      BROWSER_STALL_TIMEOUT_MS,
                      (step.ms ?? step.timeout ?? (step.action === 'manual' ? 120000 : 30000)) +
                        5000
                    )
                    refreshStallTimer()
                    return workflowPerform(step, dispatch, variables)
                  }
                }
              )
            },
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
        if (
          needsModalLogin &&
          recipeRes.status === 'unverified' &&
          submissionStarted &&
          balanceBefore !== undefined &&
          (effectiveSite.verify?.method ?? 'GET') === 'GET'
        ) {
          // Give an asynchronous click response time to update the balance once.
          await waitForDomMutationOrTimeout(win, 250, signal)
        }
        businessRejected = recipeRes.failureKind === 'business'
        return await finalizeWithBalance(recipeRes.status, recipeRes.message)
      }

      let hasLoggedInThisRun = false
      if (!needsLogin) await captureBalanceBefore()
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
        if (effectiveSite.checkinRule.mode === 'visit') submissionStarted = true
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

        if (balanceBefore === undefined) await captureBalanceBefore()
      }

      updateStatus('checking_in', `正在执行签到 (${effectiveSite.checkinRule.mode})`)

      if (effectiveSite.checkinRule.mode === 'manual') {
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
        submissionStarted = true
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
        businessRejected = business.failureKind === 'business'
        return await finalizeWithBalance(business.status, business.message)
      }

      // Default mode: 'click'
      for (let clickAttempt = 0; clickAttempt < 2; clickAttempt += 1) {
        let clickResult: {
          clicked: boolean
          matchedLabel?: string
          ambiguous?: boolean
          delivery?: 'native' | 'dom-fallback'
        } = { clicked: false }
        let redirectedBeforeClick = false
        let preClickBody = page.bodyText
        let preClickUrl = page.url
        const findDeadline = Date.now() + 6000
        let findTicks = 0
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

          const priorSubmission = submissionStarted
          submissionStarted = true
          clickResult = await clickBySelectorOrText(
            win,
            effectiveSite.checkinRule.buttonSelector,
            effectiveSite.checkinRule.buttonText || '签到',
            {
              strict: true,
              allowedOrigin:
                effectiveSite.authType === 'session'
                  ? new URL(effectiveSite.siteUrl).origin
                  : undefined,
              commonCheckinLabels: true,
              signal,
              excludeTexts: effectiveSite.checkinRule.alreadySignedKeywords
            }
          )
          submissionStarted = priorSubmission || clickResult.clicked
          if (clickResult.ambiguous) return finish('need_manual', '多个候选签到目标，请手动确认')
          if (clickResult.clicked) break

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
          if (
            page.matchedAlready &&
            page.bodyText.split(/\n/).some((line) => line.trim() === page.matchedAlready)
          ) {
            return await finalizeWithBalance(
              'already_signed',
              `今日已签到 (页面提示: ${page.matchedAlready})`,
              'action_verified'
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
            pushLog('info', 'logging_in', '未找到签到按钮，尝试按登录前动作链执行登录后重试签到')
            const loginErrResult = await runLoginAndReturn()
            if (loginErrResult) return loginErrResult
            continue
          }
          const msg = `未找到签到按钮 (${effectiveSite.checkinRule.buttonSelector || effectiveSite.checkinRule.buttonText || '签到'})`
          updateStatus('failed', msg)
          return finish('failed', msg)
        }

        const deliveryNote = clickResult.delivery === 'dom-fallback' ? '（DOM 触发）' : ''
        pushLog(
          'info',
          'checking_in',
          `已点击按钮「${clickResult.matchedLabel ?? '签到'}」${deliveryNote}，等待结果与可能的 Cloudflare 检查`
        )

        await waitForDomMutationOrTimeout(win, 180, signal)
        const postClickTitle =
          !win.isDestroyed() && typeof win.webContents.getTitle === 'function'
            ? win.webContents.getTitle() || ''
            : ''
        if (
          postClickTitle &&
          typeof isFullPageCfTitle === 'function' &&
          isFullPageCfTitle(postClickTitle)
        ) {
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
            businessRejected = business.failureKind === 'business'
            return await finalizeWithBalance(business.status, business.message)
          }

          if (postClickCf.kind === 'region_blocked') {
            throw new Error(postClickCf.reason)
          }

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
            pushLog('info', 'logging_in', `点击后跳转至登录页，等待只读核对`)
            redirectedToLogin = true
            break
          }

          await waitForDomMutationOrTimeout(win, 250, signal)
        }

        if (redirectedToLogin) {
          return await finalizeWithBalance('unverified', '点击后跳转到登录页，未重复提交')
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
    onBrowserProgress = refreshStallTimer
    refreshStallTimer()
    try {
      outcome = await raceWithAbort(executeInWindow(), signal, stopWindow)
    } catch (err) {
      const pendingBalance =
        submissionStarted && effectiveSite.verify?.enabled && balanceBefore !== undefined
          ? computeBalanceDelta(balanceBefore, undefined, effectiveSite.verify).snapshot
          : undefined
      if (err instanceof DeferredManualChallengeError) {
        const msg = `已转入手工待办队列: ${err.reason}`
        const status = submissionStarted ? 'interrupted' : 'need_manual'
        updateStatus(status, msg)
        outcome = finish(status, msg, {
          balance: pendingBalance,
          verification: submissionStarted ? 'passive_unverified' : undefined,
          deferredUrl: err.url,
          deferredPartition: partition
        })
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        if (stalled.signal.aborted) {
          const status = submissionStarted ? 'interrupted' : 'failed'
          const message = submissionStarted
            ? '站点页面长时间无响应，签到结果待确认'
            : '站点页面长时间无响应，已停止本次签到'
          updateStatus(status, message)
          outcome = finish(status, message, {
            balance: pendingBalance,
            verification: submissionStarted ? 'passive_unverified' : undefined,
            deferredUrl: submissionStarted ? targetUrl : undefined,
            deferredPartition: submissionStarted ? partition : undefined
          })
        } else if (msg === 'CANCELLED' || signal.aborted) {
          const status = submissionStarted ? 'interrupted' : 'cancelled'
          const message = submissionStarted
            ? '操作已发起后取消，结果未知，请先确认站点状态'
            : '已取消本次签到'
          updateStatus(status, message)
          outcome = finish(status, message, {
            balance: pendingBalance,
            verification: submissionStarted ? 'passive_unverified' : undefined
          })
        } else {
          const status = submissionStarted ? 'interrupted' : 'failed'
          updateStatus(status, msg)
          outcome = finish(status, msg, {
            balance: pendingBalance,
            verification: submissionStarted ? 'passive_unverified' : undefined,
            deferredUrl: submissionStarted ? targetUrl : undefined
          })
        }
      }
    } finally {
      executionSettled = true
    }

    const collectDiagnostics = async (): Promise<void> => {
      if (custom) return
      if (
        outcome.status === 'success' &&
        effectiveSite.checkinRule.mode === 'click' &&
        ctx.onLearnedFastPathDiscovered &&
        !effectiveSite.rules?.requireFreshLogin &&
        !effectiveSite.rules?.rewardOnLogin
      ) {
        const recorded = await readRecordedCheckinRequests(win)
        if (signal.aborted) return
        const learned = selectLearnedFastPathFromRequests(effectiveSite, recorded)
        if (learned) {
          if (learned.extractNewApiUserHeader && ctx.onNewApiUserIdDiscovered) {
            const uid = await extractNewApiUserIdFromWindow(win)
            if (signal.aborted) return
            if (uid) ctx.onNewApiUserIdDiscovered(uid)
          }
          ctx.onLearnedFastPathDiscovered(learned)
          pushLog(
            'info',
            'checking_in',
            `已自动学习 HTTP 快路径 (${learned.method} ${sanitizeUrlForLog(learned.url)})，下次将免窗口极速签到`
          )
        }
      }
      if (
        (outcome.status === 'success' || outcome.status === 'already_signed') &&
        ctx.onNewApiUserIdDiscovered &&
        (effectiveSite.checkinRule.extractNewApiUserHeader ||
          effectiveSite.verify?.extractNewApiUserHeader)
      ) {
        const discoveredUid = await extractNewApiUserIdFromWindow(win)
        if (signal.aborted) return
        if (discoveredUid) {
          ctx.onNewApiUserIdDiscovered(discoveredUid)
        }
      }
      if (outcome.status === 'failed' && !outcome.evidence) {
        const targetWin = this.runner.getActivePopupFor(win) ?? win
        const evidence = await captureFailureEvidence(targetWin, ctx.evidenceDir, ctx.site.id)
        if (signal.aborted) return
        if (evidence) {
          outcome = { ...outcome, evidence }
        }
      }
    }
    try {
      if (!signal.aborted) {
        stallBudgetMs = BROWSER_CLEANUP_TIMEOUT_MS
        refreshStallTimer()
        await raceWithAbort(collectDiagnostics(), signal)
      }
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      clearTimeout(stallTimer)
      try {
        if (stalled.signal.aborted && !win.isDestroyed()) win.destroy()
      } finally {
        this.runner.releaseWindow(lease, settings.showRunnerWindowAlways)
      }
    }

    return outcome
  }
}
