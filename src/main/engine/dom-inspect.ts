import type { BrowserWindow } from 'electron'
import { raceWithAbort } from '../../shared/concurrency-utils'
import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import {
  classifyCloudflareSignals,
  getHeaderSignal,
  hasTurnstileChallengeSubframe,
  isFullPageCfTitle,
  type CfDecision,
  type CfDomProbe
} from './cloudflare'
import { SHADOW_DOM_QUERY_HELPER_JS } from './dom-scripts'
import type { RecordedCheckinRequest } from './fast-path-learner'
import {
  getInteractableFrames,
  safeExecuteInFrame,
  type ExecutableFrame
} from './frame-utils'
import { sleep } from './site-executor-utils'

export interface PageInspectionResult {
  url: string
  title: string
  bodyText: string
  observedTexts: string[]
  hasLoggedInSelector: boolean
  hasPasswordInput: boolean
  matchedSuccess?: string
  matchedAlready?: string
  matchedFailure?: string
}

export async function startTransientTextObserver(
  win: BrowserWindow,
  options?: { preserveExisting?: boolean }
): Promise<void> {
  if (win.isDestroyed()) return
  const preserveExisting = Boolean(options?.preserveExisting)
  const frames = getInteractableFrames(win.webContents)
  const script = `(() => {
    ${SHADOW_DOM_QUERY_HELPER_JS}
    if (${JSON.stringify(preserveExisting)} && window.__sitesignTextObserver) {
      return;
    }
    if (window.__sitesignTextObserver) {
      try { window.__sitesignTextObserver.disconnect(); } catch {}
    }
    window.__sitesignObservedTexts = [];
    window.__sitesignMutationSeq = 0;
    window.__sitesignLastConsumedSeq = 0;
    window.__sitesignMutationWaiters = [];
    const notifyMutation = () => {
      window.__sitesignMutationSeq = (window.__sitesignMutationSeq || 0) + 1;
      const waiters = window.__sitesignMutationWaiters || [];
      if (waiters.length > 0) {
        window.__sitesignMutationWaiters = [];
        for (const fn of waiters) {
          try { fn(); } catch {}
        }
      }
    };
    window.__sitesignNotifyMutation = notifyMutation;
    const record = (text) => {
      const clean = (text || '').replace(/\\s+/g, ' ').trim();
      if (clean && clean.length <= 400 && !window.__sitesignObservedTexts.includes(clean)) {
        window.__sitesignObservedTexts.push(clean);
        if (window.__sitesignObservedTexts.length > 40) {
          window.__sitesignObservedTexts.shift();
        }
        notifyMutation();
      }
    };
    window.__sitesignRecordedRequests = [];
    if (!window.__sitesignNetSpyInstalled) {
      window.__sitesignNetSpyInstalled = true;
      const pushNet = (entry) => {
        try {
          if (!Array.isArray(window.__sitesignRecordedRequests)) window.__sitesignRecordedRequests = [];
          window.__sitesignRecordedRequests.push(entry);
          if (window.__sitesignRecordedRequests.length > 15) window.__sitesignRecordedRequests.shift();
          notifyMutation();
        } catch {}
      };
      const origFetch = window.fetch;
      if (typeof origFetch === 'function') {
        window.fetch = function(input, init) {
          let reqUrl = '';
          let method = 'GET';
          let reqContentType = '';
          let reqBody = undefined;
          let hasNewApiUser = false;
          let hasDynAuth = false;
          try {
            reqUrl = typeof input === 'string' ? input : (input && input.url) || '';
            reqUrl = new URL(reqUrl, window.location.href).toString();
            method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
            if (init && typeof init.body === 'string') reqBody = init.body.slice(0, 2048);
            const rawHeaders = (init && init.headers) || (input && input.headers);
            const inspectHeader = (k, v) => {
              const lk = String(k || '').toLowerCase();
              if (lk === 'content-type') reqContentType = String(v || '');
              else if (lk === 'new-api-user') hasNewApiUser = true;
              else if (lk === 'authorization' || lk === 'x-csrf-token' || lk === 'x-xsrf-token') hasDynAuth = true;
            };
            if (rawHeaders instanceof Headers) {
              rawHeaders.forEach((v, k) => inspectHeader(k, v));
            } else if (Array.isArray(rawHeaders)) {
              for (const pair of rawHeaders) if (Array.isArray(pair)) inspectHeader(pair[0], pair[1]);
            } else if (rawHeaders && typeof rawHeaders === 'object') {
              for (const k of Object.keys(rawHeaders)) inspectHeader(k, rawHeaders[k]);
            }
          } catch {}
          const p = origFetch.apply(this, arguments);
          try {
            if (reqUrl && new URL(reqUrl).origin === window.location.origin) {
              p.then((res) => {
                try {
                  const ct = (res.headers && res.headers.get('content-type')) || '';
                  if (ct.toLowerCase().includes('text/html')) return;
                  res.clone().text().then((bodyText) => {
                    pushNet({
                      url: reqUrl,
                      method,
                      requestContentType: reqContentType || undefined,
                      requestBody: reqBody,
                      hasNewApiUserHeader: hasNewApiUser,
                      hasDynamicAuthHeader: hasDynAuth,
                      status: res.status,
                      contentType: ct,
                      bodyText: (bodyText || '').slice(0, 2000)
                    });
                  }).catch(() => {});
                } catch {}
              }).catch(() => {});
            }
          } catch {}
          return p;
        };
      }
    }
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'characterData' && m.target?.textContent) {
          record(m.target.textContent);
        }
        for (const node of m.addedNodes || []) {
          if (node.nodeType === 3) {
            record(node.textContent);
          } else if (node.nodeType === 1) {
            record(node.innerText || node.textContent);
            if (node.shadowRoot) {
              try { observer.observe(node.shadowRoot, { childList: true, subtree: true, characterData: true }); } catch {}
            }
          }
        }
      }
    });
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } else if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    try {
      for (const root of collectShadowRoots(document)) {
        if (root !== document) {
          observer.observe(root, { childList: true, subtree: true, characterData: true });
        }
      }
    } catch {}
    window.__sitesignTextObserver = observer;
  })()`
  await Promise.all(frames.map((frame) => safeExecuteInFrame(frame, script)))
}

function buildFrameInspectionScript(params: {
  loggedInSelector?: string
  successKeywords: string[]
  alreadySignedKeywords: string[]
  failureKeywords?: string[]
}): string {
  const payload = JSON.stringify(params)
  return `(() => {
    ${SHADOW_DOM_QUERY_HELPER_JS}
    const cfg = ${payload};
    const collectVisibleShadowText = () => {
      const chunks = [];
      for (const root of collectShadowRoots(document)) {
        if (root === document) continue;
        const host = root.host;
        if (host) {
          const hostStyle = window.getComputedStyle(host);
          if (hostStyle.display === 'none' || hostStyle.visibility === 'hidden') continue;
        }
        for (const child of root.children || []) {
          if (!child || child.tagName === 'STYLE' || child.tagName === 'SCRIPT') continue;
          const st = window.getComputedStyle(child);
          const rect = child.getBoundingClientRect();
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
          if (rect.width <= 0 || rect.height <= 0) continue;
          const t = (child.innerText || child.textContent || '').replace(/\\s+/g, ' ').trim();
          if (t) chunks.push(t);
        }
      }
      return chunks.join('\\n');
    };
    const lightBodyText = (document.body?.innerText || '').trim();
    const shadowText = collectVisibleShadowText();
    const bodyText = shadowText ? (lightBodyText ? lightBodyText + '\\n' + shadowText : shadowText) : lightBodyText;
    const observedList = Array.isArray(window.__sitesignObservedTexts)
      ? window.__sitesignObservedTexts.slice(-20)
      : [];
    const observed = observedList.join(' | ');
    const combined = observed ? bodyText + '\\n' + observed : bodyText;
    const lower = combined.toLowerCase();
    const findMatch = (list) => {
      for (const kw of list || []) {
        if (kw && lower.includes(kw.toLowerCase())) return kw;
      }
      return undefined;
    };
    const hasLoggedInSelector = cfg.loggedInSelector
      ? querySelectorAllDeep(cfg.loggedInSelector).length > 0
      : false;
    const pwdEl = document.querySelector('input[type="password"]');
    const hasPasswordInput = Boolean(
      pwdEl && pwdEl.getBoundingClientRect().height > 0 && window.getComputedStyle(pwdEl).display !== 'none'
    );
    return {
      url: window.location.href || '',
      title: document.title || '',
      bodyText: combined.slice(0, 6000),
      observedTexts: observedList,
      hasLoggedInSelector,
      hasPasswordInput,
      matchedAlready: findMatch(cfg.alreadySignedKeywords),
      matchedSuccess: findMatch(cfg.successKeywords),
      matchedFailure: findMatch(cfg.failureKeywords)
    };
  })()`
}

function findKeywordMatchInText(text: string, list?: string[]): string | undefined {
  if (!list || list.length === 0) return undefined
  const lower = text.toLowerCase()
  for (const kw of list) {
    if (kw && lower.includes(kw.toLowerCase())) return kw
  }
  return undefined
}

function mergePageInspections(
  mainResult: PageInspectionResult,
  subframeResults: PageInspectionResult[],
  params: {
    successKeywords: string[]
    alreadySignedKeywords: string[]
    failureKeywords?: string[]
  }
): PageInspectionResult {
  if (subframeResults.length === 0) return mainResult
  const bodyChunks: string[] = []
  if (mainResult.bodyText.trim()) bodyChunks.push(mainResult.bodyText.trim())
  const observedSet = new Set<string>(mainResult.observedTexts)
  let hasLoggedInSelector = mainResult.hasLoggedInSelector
  let hasPasswordInput = mainResult.hasPasswordInput

  for (const sub of subframeResults) {
    if (sub.bodyText.trim()) bodyChunks.push(sub.bodyText.trim())
    for (const obs of sub.observedTexts) {
      if (obs) observedSet.add(obs)
    }
    if (sub.hasLoggedInSelector) hasLoggedInSelector = true
    if (sub.hasPasswordInput) hasPasswordInput = true
  }

  const mergedBody = bodyChunks.join('\n').slice(0, 8000)
  const mergedObserved = [...observedSet].slice(-30)
  const searchCorpus =
    mergedObserved.length > 0 ? `${mergedBody}\n${mergedObserved.join(' | ')}` : mergedBody

  return {
    url: mainResult.url,
    title: mainResult.title,
    bodyText: mergedBody,
    observedTexts: mergedObserved,
    hasLoggedInSelector,
    hasPasswordInput,
    matchedAlready:
      mainResult.matchedAlready ??
      subframeResults.find((s) => s.matchedAlready)?.matchedAlready ??
      findKeywordMatchInText(searchCorpus, params.alreadySignedKeywords),
    matchedSuccess:
      mainResult.matchedSuccess ??
      subframeResults.find((s) => s.matchedSuccess)?.matchedSuccess ??
      findKeywordMatchInText(searchCorpus, params.successKeywords),
    matchedFailure:
      mainResult.matchedFailure ??
      subframeResults.find((s) => s.matchedFailure)?.matchedFailure ??
      findKeywordMatchInText(searchCorpus, params.failureKeywords)
  }
}

export async function inspectPage(
  win: BrowserWindow,
  params: {
    loggedInSelector?: string
    successKeywords: string[]
    alreadySignedKeywords: string[]
    failureKeywords?: string[]
  }
): Promise<PageInspectionResult> {
  const frames = getInteractableFrames(win.webContents)
  const parsedLoggedIn = parseIframeSelector(params.loggedInSelector)
  const loggedInFrameIds = new Set(orderFramesForSelector(frames, parsedLoggedIn).map((f) => f.id))

  const mainFrame = frames[0]
  const mainLoggedInSel =
    parsedLoggedIn.innerSelector && loggedInFrameIds.has(mainFrame.id)
      ? parsedLoggedIn.innerSelector
      : ''

  const mainResult = (await mainFrame.executeJavaScript(
    buildFrameInspectionScript({
      ...params,
      loggedInSelector: mainLoggedInSel
    }),
    true
  )) as PageInspectionResult

  if (frames.length <= 1) {
    return mainResult
  }

  const subResults = (
    await Promise.all(
      frames.slice(1).map((frame) => {
        const subLoggedInSel =
          parsedLoggedIn.innerSelector && loggedInFrameIds.has(frame.id)
            ? parsedLoggedIn.innerSelector
            : ''
        return safeExecuteInFrame<PageInspectionResult>(
          frame,
          buildFrameInspectionScript({
            ...params,
            loggedInSelector: subLoggedInSel
          })
        )
      })
    )
  ).filter((r): r is PageInspectionResult => Boolean(r))

  return mergePageInspections(mainResult, subResults, params)
}

/**
 * Combined single-IPC inspection of page content + Cloudflare / Turnstile status.
 * Halves main<->renderer IPC round-trips during post-click polling loops, and aggregates
 * interactable subframes when embedded iframes are present.
 */
export async function inspectPageWithCf(
  win: BrowserWindow,
  params: {
    loggedInSelector?: string
    successKeywords: string[]
    alreadySignedKeywords: string[]
    failureKeywords?: string[]
  }
): Promise<{ page: PageInspectionResult; cf: CfDecision }> {
  const nativeTitle = win.webContents.getTitle() || ''
  const hasTurnstileSubframe = hasTurnstileChallengeSubframe(win)
  const frames = getInteractableFrames(win.webContents)
  const parsedLoggedIn = parseIframeSelector(params.loggedInSelector)
  const loggedInFrameIds = new Set(orderFramesForSelector(frames, parsedLoggedIn).map((f) => f.id))
  const mainFrame = frames[0]
  const mainLoggedInSel =
    parsedLoggedIn.innerSelector && loggedInFrameIds.has(mainFrame.id)
      ? parsedLoggedIn.innerSelector
      : ''

  const payload = JSON.stringify({
    ...params,
    loggedInSelector: mainLoggedInSel
  })

  const mainPromise = mainFrame.executeJavaScript(
    `(() => {
      ${SHADOW_DOM_QUERY_HELPER_JS}
      const cfg = ${payload};
      const collectVisibleShadowText = () => {
        const chunks = [];
        for (const root of collectShadowRoots(document)) {
          if (root === document) continue;
          const host = root.host;
          if (host) {
            const hostStyle = window.getComputedStyle(host);
            if (hostStyle.display === 'none' || hostStyle.visibility === 'hidden') continue;
          }
          for (const child of root.children || []) {
            if (!child || child.tagName === 'STYLE' || child.tagName === 'SCRIPT') continue;
            const st = window.getComputedStyle(child);
            const rect = child.getBoundingClientRect();
            if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
            if (rect.width <= 0 || rect.height <= 0) continue;
            const t = (child.innerText || child.textContent || '').replace(/\\s+/g, ' ').trim();
            if (t) chunks.push(t);
          }
        }
        return chunks.join('\\n');
      };
      const lightBodyText = (document.body?.innerText || '').trim();
      const shadowText = collectVisibleShadowText();
      const bodyText = shadowText ? (lightBodyText ? lightBodyText + '\\n' + shadowText : shadowText) : lightBodyText;
      const observedList = Array.isArray(window.__sitesignObservedTexts)
        ? window.__sitesignObservedTexts.slice(-20)
        : [];
      const observed = observedList.join(' | ');
      const combined = observed ? bodyText + '\\n' + observed : bodyText;
      const lower = combined.toLowerCase();
      const findMatch = (list) => {
        for (const kw of list || []) {
          if (kw && lower.includes(kw.toLowerCase())) return kw;
        }
        return undefined;
      };
      const hasLoggedInSelector = cfg.loggedInSelector
        ? querySelectorAllDeep(cfg.loggedInSelector, document, false).length > 0
        : false;
      const pwdEl = document.querySelector('input[type="password"]');
      const hasPasswordInput = Boolean(
        pwdEl && pwdEl.getBoundingClientRect().height > 0 && window.getComputedStyle(pwdEl).display !== 'none'
      );

      // Inline CF DOM probe (same logic as probeWindowForCf)
      const challengeSelectors = [
        '#challenge-running',
        '#challenge-stage',
        '#cf-challenge-running',
        '.cf-browser-verification',
        'form#challenge-form',
        '#turnstile-wrapper'
      ];
      const hasChallengeDom = challengeSelectors.some((sel) => Boolean(document.querySelector(sel)));
      const isCfVisible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 10 && rect.height > 10 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const turnstileEls = Array.from(document.querySelectorAll(
        'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [data-cf-turnstile], [data-sitesign-turnstile]'
      ));
      let hasTurnstileWidget = turnstileEls.length > 0;
      let turnstileVisible = turnstileEls.some(isCfVisible);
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
            if (isCfVisible(parent)) {
              turnstileVisible = true;
              break;
            }
            parent = parent.parentElement;
          }
          if (turnstileVisible) break;
        }
      }

      return {
        page: {
          url: window.location.href || '',
          title: document.title || '',
          bodyText: combined.slice(0, 6000),
          observedTexts: observedList,
          hasLoggedInSelector,
          hasPasswordInput,
          matchedAlready: findMatch(cfg.alreadySignedKeywords),
          matchedSuccess: findMatch(cfg.successKeywords),
          matchedFailure: findMatch(cfg.failureKeywords)
        },
        cfProbe: {
          title: document.title || '',
          url: window.location.href || '',
          readyState: document.readyState || 'loading',
          hasChallengeDom,
          hasTurnstileWidget,
          turnstileVisible,
          turnstileSolved,
          bodySnippet: lightBodyText.slice(0, 2000)
        }
      };
    })()`,
    true
  ) as Promise<{ page: PageInspectionResult; cfProbe: CfDomProbe }>

  const subPromise =
    frames.length > 1
      ? Promise.all(
          frames.slice(1).map((frame) => {
            const subLoggedInSel =
              parsedLoggedIn.innerSelector && loggedInFrameIds.has(frame.id)
                ? parsedLoggedIn.innerSelector
                : ''
            return safeExecuteInFrame<PageInspectionResult>(
              frame,
              buildFrameInspectionScript({
                ...params,
                loggedInSelector: subLoggedInSel
              })
            )
          })
        )
      : Promise.resolve([])

  const [raw, subRaw] = await Promise.all([mainPromise, subPromise])
  const subResults = subRaw.filter((r): r is PageInspectionResult => Boolean(r))
  const mergedPage = mergePageInspections(raw.page, subResults, params)

  let cf: CfDecision
  if (isFullPageCfTitle(nativeTitle)) {
    cf = { kind: 'js_challenge', reason: `检测到 Cloudflare 安全检查页 (${nativeTitle})` }
  } else {
    const headerSignal = getHeaderSignal(win.webContents.id)
    cf = classifyCloudflareSignals({ ...raw.cfProbe, hasTurnstileSubframe }, headerSignal)
  }
  return { page: mergedPage, cf }
}

/**
 * Lightweight check used by smart early-exit settle wait to skip redundant fixed delays
 * once a target action button, logged-in marker, or login form is already mounted.
 */
export async function isActionTargetMounted(
  win: BrowserWindow,
  params: {
    buttonSelector?: string
    buttonText?: string
    loggedInSelector?: string
    requireLocalStorageUser?: boolean
  }
): Promise<boolean> {
  if (win.isDestroyed()) return false
  const frames = getInteractableFrames(win.webContents)
  const parsedButton = parseIframeSelector(params.buttonSelector)
  const parsedLoggedIn = parseIframeSelector(params.loggedInSelector)

  const buttonFrameIds = new Set(orderFramesForSelector(frames, parsedButton).map((f) => f.id))
  const loggedInFrameIds = new Set(orderFramesForSelector(frames, parsedLoggedIn).map((f) => f.id))
  const textFrameIds = new Set(
    (parsedButton.isIframeScoped ? orderFramesForSelector(frames, parsedButton) : frames).map(
      (f) => f.id
    )
  )

  const checkInFrame = async (frame: ExecutableFrame): Promise<boolean> => {
    const checkLocalStorage = Boolean(params.requireLocalStorageUser) && frame.isMainFrame
    const frameBtnSel =
      parsedButton.innerSelector && buttonFrameIds.has(frame.id)
        ? parsedButton.innerSelector
        : ''
    const frameLoggedSel =
      parsedLoggedIn.innerSelector && loggedInFrameIds.has(frame.id)
        ? parsedLoggedIn.innerSelector
        : ''
    const frameBtnText =
      params.buttonText?.trim() && textFrameIds.has(frame.id) ? params.buttonText.trim() : ''

    if (!checkLocalStorage && !frameBtnSel && !frameLoggedSel && !frameBtnText) {
      return false
    }

    const payload = JSON.stringify({
      buttonSelector: frameBtnSel,
      buttonText: frameBtnText,
      loggedInSelector: frameLoggedSel,
      requireLocalStorageUser: checkLocalStorage
    })

    const hit = await safeExecuteInFrame<boolean>(
      frame,
      `(() => {
        ${SHADOW_DOM_QUERY_HELPER_JS}
        const cfg = ${payload};
        if (cfg.requireLocalStorageUser) {
          try {
            const raw = window.localStorage.getItem('user');
            if (raw) {
              const parsed = JSON.parse(raw);
              const uid = parsed?.id ?? parsed?.user_id ?? parsed?.user?.id ?? parsed?.data?.id;
              if (uid !== undefined && uid !== null && String(uid).trim()) return true;
            }
          } catch {}
        }
        const isVis = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = window.getComputedStyle(el);
          return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled;
        };
        if (cfg.loggedInSelector && querySelectorAllDeep(cfg.loggedInSelector, document, false).some(isVis)) {
          return true;
        }
        if (cfg.buttonSelector && querySelectorAllDeep(cfg.buttonSelector, document, false).some(isVis)) {
          return true;
        }
        if (cfg.buttonText) {
          const needle = cfg.buttonText.toLowerCase();
          const maxLen = Math.max(28, needle.length + 20);
          const btns = querySelectorAllDeep('button, [role="button"], input[type="submit"], input[type="button"]', document, true).filter(isVis);
          for (const el of btns) {
            const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
            if (label && label.length <= maxLen && label.includes(needle)) return true;
          }
        }
        return false;
      })()`
    )
    return Boolean(hit)
  }

  for (const frame of frames) {
    if (await checkInFrame(frame)) return true
  }
  return false
}

/**
 * Event-driven wait that wakes up in ~1-5ms as soon as the page's MutationObserver
 * or XHR/fetch spy observes new content, avoiding fixed 220ms/300ms sleeps.
 * Gracefully falls back to `sleep(timeoutMs, signal)` for destroyed/mocked windows.
 */
export async function waitForDomMutationOrTimeout(
  win: BrowserWindow,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw new Error('CANCELLED')
  if (
    !win ||
    win.isDestroyed() ||
    typeof win.webContents?.executeJavaScript !== 'function'
  ) {
    await sleep(timeoutMs, signal)
    return
  }
  const safeMs = Math.max(10, Math.min(timeoutMs, 5000))
  try {
    await raceWithAbort(
      win.webContents.executeJavaScript(
        `new Promise((resolve) => {
          if (!Array.isArray(window.__sitesignMutationWaiters)) {
            setTimeout(() => resolve(false), ${safeMs});
            return;
          }
          const curSeq = window.__sitesignMutationSeq || 0;
          const consumedSeq = window.__sitesignLastConsumedSeq || 0;
          if (curSeq > consumedSeq) {
            window.__sitesignLastConsumedSeq = curSeq;
            resolve(true);
            return;
          }
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            window.__sitesignLastConsumedSeq = window.__sitesignMutationSeq || 0;
            resolve(true);
          };
          const timer = setTimeout(finish, ${safeMs});
          window.__sitesignMutationWaiters.push(finish);
        })`,
        true
      ),
      signal
    )
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.message === 'CANCELLED')) {
      throw new Error('CANCELLED', { cause: err })
    }
    await sleep(Math.min(50, safeMs), signal)
  }
}

export async function readRecordedCheckinRequests(
  win: BrowserWindow
): Promise<RecordedCheckinRequest[]> {
  if (!win || win.isDestroyed() || typeof win.webContents?.executeJavaScript !== 'function') {
    return []
  }
  try {
    const raw = (await win.webContents.executeJavaScript(
      `Array.isArray(window.__sitesignRecordedRequests) ? window.__sitesignRecordedRequests.slice() : []`,
      true
    )) as RecordedCheckinRequest[]
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}
