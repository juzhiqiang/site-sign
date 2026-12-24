import type { BrowserWindow, Session } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import { waitForNavigationOrSleep } from './site-executor-utils'

export type CfKind = 'none' | 'js_challenge' | 'turnstile_interactive' | 'region_blocked'

export interface CfDomProbe {
  title: string
  url: string
  readyState: string
  hasChallengeDom: boolean
  hasTurnstileWidget: boolean
  turnstileVisible: boolean
  turnstileSolved: boolean
  /** Main-process subframe check (sees Turnstile iframes inside closed Shadow DOM) */
  hasTurnstileSubframe?: boolean
  bodySnippet: string
}

export interface CfHeaderSignal {
  statusCode: number
  cfMitigated: boolean
  updatedAt: number
}

export interface CfDecision {
  kind: CfKind
  reason: string
}

const CF_TITLE_PATTERNS = [
  /just a moment/i,
  /attention required/i,
  /checking your browser/i,
  /请稍候/,
  /安全检查/,
  /验证您是真人/,
  /cloudflare/i
]

export function isFullPageCfTitle(title: string): boolean {
  return CF_TITLE_PATTERNS.some((re) => re.test(title || ''))
}

const CF_BODY_PATTERNS = [
  /checking if the site connection is secure/i,
  /verify you are human/i,
  /enable javascript and cookies to continue/i,
  /ray id:/i,
  /performing security verification/i,
  /正在验证您是否是真人/
]

const REGION_BLOCK_TITLE_PATTERNS = [
  /service unavailable in your (region|country|area)/i,
  /not available in your (region|country|area)/i,
  /region\s*(not\s*supported|restricted|blocked|unavailable)/i,
  /geo[-\s]?block(ed)?/i
]

const REGION_BLOCK_BODY_PATTERNS = [
  /our services are currently unavailable in your (region|country|area)/i,
  /service(?:s)? (?:is|are) (?:currently )?(?:unavailable|not available) in your (?:region|country|location|area)/i,
  /ip geolocation by db-ip/i,
  /access (?:denied|restricted|blocked) (?:from|in) your (?:region|country|location)/i,
  /当前(?:地区|区域|国家)暂?不支持(?:访问|服务)/,
  /您所在的(?:地区|区域|国家)(?:暂?不可用|不支持|无法访问)/
]

export function isRegionBlockedPage(title: string, bodySnippet: string): boolean {
  if (REGION_BLOCK_TITLE_PATTERNS.some((re) => re.test(title || ''))) return true
  const snippet = bodySnippet || ''
  if (snippet.length < 1800 && REGION_BLOCK_BODY_PATTERNS.some((re) => re.test(snippet))) {
    return true
  }
  return false
}

export function classifyCloudflareSignals(
  probe: CfDomProbe,
  headerSignal?: CfHeaderSignal,
  now: number = Date.now()
): CfDecision {
  const recentHeader =
    headerSignal && now - headerSignal.updatedAt < 15_000 ? headerSignal : undefined

  // Interactive visible Turnstile that is not yet solved (light DOM or closed Shadow DOM subframe)
  if (
    !probe.turnstileSolved &&
    ((probe.hasTurnstileWidget && probe.turnstileVisible) || Boolean(probe.hasTurnstileSubframe))
  ) {
    return {
      kind: 'turnstile_interactive',
      reason: '检测到 Cloudflare 人机验证框（Turnstile）'
    }
  }

  // Full-page JS challenge markers in DOM or title
  const titleMatches = CF_TITLE_PATTERNS.some((re) => re.test(probe.title))
  const bodyMatches = CF_BODY_PATTERNS.some((re) => re.test(probe.bodySnippet))

  if (probe.hasChallengeDom || titleMatches) {
    return {
      kind: 'js_challenge',
      reason: `检测到 Cloudflare 安全检查页 (${probe.title || 'Challenge'})`
    }
  }

  // Origin-side IP geolocation block behind Cloudflare proxy (must fail fast instead of popping up a CF window)
  if (isRegionBlockedPage(probe.title, probe.bodySnippet)) {
    return {
      kind: 'region_blocked',
      reason: '目标站屏蔽当前出口地区 IP（地区受限），请切换代理节点后重试'
    }
  }

  if (recentHeader?.cfMitigated && (recentHeader.statusCode === 403 || recentHeader.statusCode === 503)) {
    return {
      kind: 'js_challenge',
      reason: `服务端返回 Cloudflare 质询响应 (HTTP ${recentHeader.statusCode})`
    }
  }

  if (bodyMatches && probe.bodySnippet.length < 1800) {
    return {
      kind: 'js_challenge',
      reason: '页面正文包含 Cloudflare 安全验证提示'
    }
  }

  return { kind: 'none', reason: '' }
}

export function shouldEscalateToManual(params: {
  kind: CfKind
  elapsedMs: number
  autoWaitSeconds: number
  turnstileGraceMs?: number
  idleElapsedMs?: number
  idleTimeoutSeconds?: number
}): boolean {
  const {
    kind,
    elapsedMs,
    autoWaitSeconds,
    turnstileGraceMs = 3500,
    idleElapsedMs,
    idleTimeoutSeconds
  } = params
  if (kind === 'none' || kind === 'region_blocked') return false
  if (kind === 'turnstile_interactive') {
    return elapsedMs >= turnstileGraceMs
  }
  if (
    typeof idleElapsedMs === 'number' &&
    typeof idleTimeoutSeconds === 'number' &&
    idleTimeoutSeconds > 0 &&
    idleElapsedMs >= Math.max(3, idleTimeoutSeconds) * 1000
  ) {
    return true
  }
  return elapsedMs >= Math.max(2, autoWaitSeconds) * 1000
}

const trackedSessions = new WeakSet<Session>()
const headerSignalsByWebContents = new Map<number, CfHeaderSignal>()

export function attachCfHeaderTracker(ses: Session): void {
  if (trackedSessions.has(ses)) return
  trackedSessions.add(ses)

  ses.webRequest.onHeadersReceived(
    { urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] },
    (details, callback) => {
      if (typeof details.webContentsId === 'number') {
        const headers = details.responseHeaders ?? {}
        const cfMitigatedKey = Object.keys(headers).find((k) => k.toLowerCase() === 'cf-mitigated')
        const cfMitigatedVal = cfMitigatedKey
          ? (headers[cfMitigatedKey] ?? []).join(',').toLowerCase()
          : ''
        const serverKey = Object.keys(headers).find((k) => k.toLowerCase() === 'server')
        const serverVal = serverKey ? (headers[serverKey] ?? []).join(',').toLowerCase() : ''

        const isMitigated =
          cfMitigatedVal.includes('challenge') ||
          (serverVal.includes('cloudflare') &&
            (details.statusCode === 403 || details.statusCode === 503))

        if (isMitigated) {
          headerSignalsByWebContents.set(details.webContentsId, {
            statusCode: details.statusCode,
            cfMitigated: true,
            updatedAt: Date.now()
          })
        } else if (details.statusCode >= 200 && details.statusCode < 400) {
          headerSignalsByWebContents.delete(details.webContentsId)
        }
      }
      callback({ cancel: false })
    }
  )
}

export function clearHeaderSignal(webContentsId: number): void {
  headerSignalsByWebContents.delete(webContentsId)
}

export function getHeaderSignal(webContentsId: number): CfHeaderSignal | undefined {
  return headerSignalsByWebContents.get(webContentsId)
}

export function hasTurnstileChallengeSubframe(win: BrowserWindow): boolean {
  try {
    const mainFrame = win.webContents.mainFrame
    if (!mainFrame) return false
    return mainFrame.framesInSubtree.some((frame) => {
      if (frame === mainFrame) return false
      const frameUrl = (frame.url || '').toLowerCase()
      return frameUrl.includes('challenges.cloudflare.com')
    })
  } catch {
    return false
  }
}

async function probeWindowForCf(win: BrowserWindow): Promise<CfDomProbe | null> {
  if (win.isDestroyed()) return null
  try {
    const hasTurnstileSubframe = hasTurnstileChallengeSubframe(win)
    const domProbe = (await win.webContents.executeJavaScript(
      `(() => {
        const challengeSelectors = [
          '#challenge-running',
          '#challenge-stage',
          '#cf-challenge-running',
          '.cf-browser-verification',
          'form#challenge-form',
          '#turnstile-wrapper'
        ];
        const hasChallengeDom = challengeSelectors.some((sel) => Boolean(document.querySelector(sel)));
        const isElVisible = (el) => {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 10 && rect.height > 10 && style.visibility !== 'hidden' && style.display !== 'none';
        };
        const turnstileEls = Array.from(document.querySelectorAll(
          'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [data-cf-turnstile], [data-sitesign-turnstile]'
        ));
        let hasTurnstileWidget = turnstileEls.length > 0;
        let turnstileVisible = turnstileEls.some(isElVisible);

        // Explicitly rendered Turnstile (window.turnstile.render into a plain <div>) puts its iframe
        // inside a closed Shadow DOM, leaving a light-DOM hidden <input name="cf-turnstile-response">.
        const tokenInputs = Array.from(
          document.querySelectorAll('input[name="cf-turnstile-response"], input[data-cf-turnstile-response]')
        );
        const turnstileSolved = tokenInputs.some(
          (inp) => typeof inp.value === 'string' && inp.value.trim().length > 0
        );
        if (!turnstileVisible && tokenInputs.length > 0) {
          hasTurnstileWidget = true;
          for (const inp of tokenInputs) {
            let parent = inp.parentElement;
            for (let depth = 0; depth < 3 && parent; depth += 1) {
              if (isElVisible(parent)) {
                turnstileVisible = true;
                break;
              }
              parent = parent.parentElement;
            }
            if (turnstileVisible) break;
          }
        }

        const bodyText = (document.body?.innerText || '').trim().slice(0, 2000);
        return {
          title: document.title || '',
          url: window.location.href || '',
          readyState: document.readyState || 'loading',
          hasChallengeDom,
          hasTurnstileWidget,
          turnstileVisible,
          turnstileSolved,
          bodySnippet: bodyText
        };
      })()`,
      true
    )) as CfDomProbe
    return {
      ...domProbe,
      hasTurnstileSubframe
    }
  } catch {
    return null
  }
}

export async function detectCfInWindow(win: BrowserWindow): Promise<CfDecision> {
  if (win.isDestroyed()) return { kind: 'none', reason: '' }
  const nativeTitle = win.webContents.getTitle() || ''
  if (isFullPageCfTitle(nativeTitle)) {
    return {
      kind: 'js_challenge',
      reason: `检测到 Cloudflare 安全检查页 (${nativeTitle})`
    }
  }
  const probe = await probeWindowForCf(win)
  if (!probe) return { kind: 'none', reason: '' }
  const headerSignal = headerSignalsByWebContents.get(win.webContents.id)
  return classifyCloudflareSignals(probe, headerSignal)
}

function bringWindowToFront(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.setAlwaysOnTop(true)
  win.focus()
  setTimeout(() => {
    if (!win.isDestroyed()) {
      win.setAlwaysOnTop(false)
    }
  }, 450)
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

export interface WaitCfOptions {
  siteName: string
  /** Soft silent wait seconds before escalating to manual confirmation */
  autoWaitSeconds: number
  /** Hard manual/total timeout seconds */
  manualTimeoutSeconds: number
  /** Optional idle seconds without URL/title progress before early escalation */
  idleTimeoutSeconds?: number
  /** If true, defer manual challenge to need_manual queue instead of blocking with a popup */
  deferToManualQueue?: boolean
  autoHideAfterCf: boolean
  alwaysShowWindow: boolean
  signal?: AbortSignal
  onWaiting?: (reason: string) => void
  onManualRequired?: (reason: string) => void
  onCleared?: (wasManual: boolean) => void
}

export interface WaitCfResult {
  encounteredCf: boolean
  requiredManual: boolean
  deferredToManualQueue?: boolean
  deferredReason?: string
  deferredUrl?: string
}

export async function waitForPageReadyAndClearCF(
  win: BrowserWindow,
  options: WaitCfOptions
): Promise<WaitCfResult> {
  const {
    siteName,
    autoWaitSeconds,
    manualTimeoutSeconds,
    idleTimeoutSeconds,
    deferToManualQueue,
    autoHideAfterCf,
    alwaysShowWindow,
    signal
  } = options

  attachCfHeaderTracker(win.webContents.session)

  let encounteredCf = false
  let requiredManual = false
  let cfStartedAt: number | null = null
  let manualStartedAt: number | null = null
  let lastProgressSignature = ''
  let lastProgressAt = Date.now()
  let consecutiveCleanTicks = 0
  const overallDeadline = Date.now() + (Math.max(10, autoWaitSeconds) + Math.max(30, manualTimeoutSeconds)) * 1000

  let windowClosedByUser = false
  const onClose = (): void => {
    windowClosedByUser = true
  }
  win.once('closed', onClose)

  try {
    while (Date.now() < overallDeadline) {
      if (signal?.aborted || windowClosedByUser || win.isDestroyed()) {
        throw new Error('CANCELLED')
      }

      // Main-process title check avoids running executeJavaScript on full-page Cloudflare interstitials,
      // which can otherwise interfere with Turnstile integrity checks.
      const nativeTitle = win.webContents.getTitle() || ''
      const nativeUrl = win.webContents.getURL() || ''
      const headerSignal = headerSignalsByWebContents.get(win.webContents.id)
      let decision: CfDecision
      let readyState = 'complete'

      if (isFullPageCfTitle(nativeTitle)) {
        decision = {
          kind: 'js_challenge',
          reason: `检测到 Cloudflare 安全检查页 (${nativeTitle})`
        }
      } else {
        const probe = await raceWithAbort(probeWindowForCf(win), signal)
        if (!probe) {
          await sleep(500, signal)
          continue
        }
        readyState = probe.readyState
        decision = classifyCloudflareSignals(probe, headerSignal)
      }

      if (decision.kind === 'region_blocked') {
        throw new Error(decision.reason)
      }

      if (decision.kind !== 'none') {
        consecutiveCleanTicks = 0
        const sig = `${decision.kind}|${nativeTitle}|${nativeUrl}`
        if (sig !== lastProgressSignature) {
          lastProgressSignature = sig
          lastProgressAt = Date.now()
        }

        if (!encounteredCf) {
          encounteredCf = true
          cfStartedAt = Date.now()
          lastProgressAt = cfStartedAt
          options.onWaiting?.(decision.reason)
        }

        const now = Date.now()
        const elapsedMs = now - (cfStartedAt ?? now)
        const idleElapsedMs = now - lastProgressAt

        if (
          !requiredManual &&
          shouldEscalateToManual({
            kind: decision.kind,
            elapsedMs,
            autoWaitSeconds,
            idleElapsedMs,
            idleTimeoutSeconds
          })
        ) {
          if (deferToManualQueue) {
            return {
              encounteredCf: true,
              requiredManual: true,
              deferredToManualQueue: true,
              deferredReason: decision.reason,
              deferredUrl: nativeUrl
            }
          }

          requiredManual = true
          manualStartedAt = now
          win.setTitle(`[等待 Cloudflare 验证] ${siteName} 完成后将自动继续`)
          bringWindowToFront(win)
          options.onManualRequired?.(decision.reason)
        } else if (requiredManual) {
          const manualElapsed = now - (manualStartedAt ?? now)
          if (manualElapsed >= manualTimeoutSeconds * 1000) {
            throw new Error(`Cloudflare 人工验证超时 (${manualTimeoutSeconds} 秒)`)
          }
        }

        await waitForNavigationOrSleep(win, requiredManual ? 1100 : 800, signal)
        continue
      }

      // No CF detected
      if (readyState === 'loading') {
        consecutiveCleanTicks = 0
        await waitForNavigationOrSleep(win, 400, signal)
        continue
      }

      consecutiveCleanTicks += 1
      const requiredCleanTicks = encounteredCf ? 2 : 1
      if (consecutiveCleanTicks >= requiredCleanTicks) {
        if (encounteredCf) {
          if (requiredManual && autoHideAfterCf && !alwaysShowWindow && !win.isDestroyed()) {
            win.hide()
          }
          options.onCleared?.(requiredManual)
        }
        return { encounteredCf, requiredManual }
      }

      await waitForNavigationOrSleep(win, 550, signal)
    }

    throw new Error('等待页面就绪与 Cloudflare 验证超时')
  } finally {
    if (!win.isDestroyed()) {
      win.removeListener('closed', onClose)
    }
  }
}
