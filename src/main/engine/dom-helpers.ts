import type { BrowserWindow } from 'electron'
import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import {
  classifyCloudflareSignals,
  getHeaderSignal,
  hasTurnstileChallengeSubframe,
  isFullPageCfTitle,
  type CfDecision,
  type CfDomProbe
} from './cloudflare'
import {
  getInteractableFrames,
  safeExecuteInFrame,
  type ExecutableFrame
} from './frame-utils'

/**
 * Shared in-page helper snippet enabling open Shadow DOM traversal and `>>>`
 * shadow-piercing selectors (e.g. `#ck-widget-host >>> #fab`).
 * Uses a fast-path for standard light-DOM selectors and caches discovered shadow
 * hosts per URL to avoid scanning thousands of light-DOM nodes on every poll tick.
 */
const SHADOW_DOM_QUERY_HELPER_JS = `
const collectShadowRoots = (root) => {
  const roots = [root];
  if (root === document) {
    const href = window.location.href || '';
    const cached = window.__sitesignShadowHostCache;
    const cacheTtl = cached && cached.hosts.length === 0 ? 8000 : 3500;
    if (cached && cached.href === href && Date.now() - cached.scannedAt < cacheTtl) {
      const seen = new Set();
      // Always include direct children of documentElement/body in O(k) to catch late-mounted widgets
      for (const container of [document.documentElement, document.body]) {
        if (!container) continue;
        for (const ch of container.children || []) {
          if (ch && ch.shadowRoot && !seen.has(ch.shadowRoot)) {
            seen.add(ch.shadowRoot);
            roots.push(ch.shadowRoot);
          }
        }
      }
      for (const host of cached.hosts) {
        if (host && host.isConnected && host.shadowRoot && !seen.has(host.shadowRoot)) {
          seen.add(host.shadowRoot);
          roots.push(host.shadowRoot);
        }
      }
      return roots;
    }
    const foundHosts = [];
    const stack = [document];
    while (stack.length > 0) {
      const cur = stack.pop();
      let all = [];
      try { all = cur.querySelectorAll('*'); } catch {}
      for (const node of all) {
        if (node && node.shadowRoot) {
          foundHosts.push(node);
          roots.push(node.shadowRoot);
          stack.push(node.shadowRoot);
        }
      }
    }
    window.__sitesignShadowHostCache = { href, scannedAt: Date.now(), hosts: foundHosts };
    return roots;
  }
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    let all = [];
    try { all = cur.querySelectorAll('*'); } catch {}
    for (const node of all) {
      if (node && node.shadowRoot) {
        roots.push(node.shadowRoot);
        stack.push(node.shadowRoot);
      }
    }
  }
  return roots;
};
const querySelectorAllDeep = (sel, startRoot = document, includeShadowWhenLightMatched = true) => {
  if (!sel || !sel.trim()) return [];
  if (sel.includes('>>>')) {
    const segs = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
    if (segs.length === 0) return [];
    let currentRoots = [startRoot];
    for (let i = 0; i < segs.length; i += 1) {
      const seg = segs[i];
      const matched = [];
      for (const r of currentRoots) {
        try {
          for (const el of r.querySelectorAll(seg)) matched.push(el);
        } catch {}
      }
      if (i === segs.length - 1) return matched;
      const nextRoots = [];
      for (const host of matched) {
        if (host && host.shadowRoot) nextRoots.push(host.shadowRoot);
      }
      currentRoots = nextRoots;
      if (currentRoots.length === 0) return [];
    }
    return [];
  }
  if (!includeShadowWhenLightMatched) {
    try {
      const light = Array.from(startRoot.querySelectorAll(sel));
      if (light.length > 0) return light;
    } catch {}
  }
  const results = [];
  const seen = new Set();
  for (const r of collectShadowRoots(startRoot)) {
    try {
      for (const el of r.querySelectorAll(sel)) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    } catch {}
  }
  return results;
};
const deepElementFromPoint = (x, y) => {
  let curRoot = document;
  let hit = null;
  for (let depth = 0; depth < 8; depth += 1) {
    const next = curRoot && typeof curRoot.elementFromPoint === 'function'
      ? curRoot.elementFromPoint(x, y)
      : null;
    if (!next || next === hit) break;
    hit = next;
    if (hit.shadowRoot) {
      curRoot = hit.shadowRoot;
    } else {
      break;
    }
  }
  return hit;
};
`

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
    const record = (text) => {
      const clean = (text || '').replace(/\\s+/g, ' ').trim();
      if (clean && clean.length <= 400 && !window.__sitesignObservedTexts.includes(clean)) {
        window.__sitesignObservedTexts.push(clean);
        if (window.__sitesignObservedTexts.length > 40) {
          window.__sitesignObservedTexts.shift();
        }
      }
    };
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
  const searchCorpus = mergedObserved.length > 0 ? `${mergedBody}\n${mergedObserved.join(' | ')}` : mergedBody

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
  const loggedInFrameIds = new Set(
    orderFramesForSelector(frames, parsedLoggedIn).map((f) => f.id)
  )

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
  const loggedInFrameIds = new Set(
    orderFramesForSelector(frames, parsedLoggedIn).map((f) => f.id)
  )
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
    cf = classifyCloudflareSignals(
      { ...raw.cfProbe, hasTurnstileSubframe },
      headerSignal
    )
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

  const buttonFrameIds = new Set(
    orderFramesForSelector(frames, parsedButton).map((f) => f.id)
  )
  const loggedInFrameIds = new Set(
    orderFramesForSelector(frames, parsedLoggedIn).map((f) => f.id)
  )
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

const DISPATCH_DOM_CLICK_JS = `
const dispatchDomClick = (el) => {
  if (!el || !el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  const cx = Math.round(rect.left + rect.width / 2);
  const cy = Math.round(rect.top + rect.height / 2);
  try { el.focus({ preventScroll: true }); } catch {}
  const opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
  try { el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch {}
  try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
  try { el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch {}
  try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
  el.click();
  return true;
};
`

async function deliverPreparedClick(
  win: BrowserWindow,
  matchedLabel?: string
): Promise<{ clicked: boolean; matchedLabel?: string; delivery?: 'native' | 'dom-fallback' }> {
  if (win.isDestroyed()) return { clicked: false }

  // Wait briefly for scroll/layout to settle before measuring hit-test coordinates
  await new Promise((r) => setTimeout(r, 50))
  if (win.isDestroyed()) return { clicked: false }

  const geometry = (await win.webContents.executeJavaScript(
    `(() => {
      ${SHADOW_DOM_QUERY_HELPER_JS}
      const el = window.__sitesignClickTarget;
      if (!el || !el.isConnected) return { valid: false };
      const rect = el.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      const inViewport = cx >= 0 && cy >= 0 && cx < window.innerWidth && cy < window.innerHeight;
      let hitMatchesTarget = false;
      if (inViewport) {
        const hitEl = deepElementFromPoint(cx, cy);
        hitMatchesTarget = Boolean(hitEl && (hitEl === el || el.contains(hitEl) || hitEl.contains(el)));
      }
      return { valid: true, x: cx, y: cy, inViewport, hitMatchesTarget };
    })()`,
    true
  )) as { valid: boolean; x?: number; y?: number; inViewport?: boolean; hitMatchesTarget?: boolean }

  if (!geometry.valid) {
    return { clicked: false }
  }

  let nativeDelivered = false
  // Only dispatch native sendInputEvent when the window is actually visible; on Windows,
  // sendInputEvent on a hidden BrowserWindow can miss compositor hit-testing or un-hide the window.
  if (
    !win.isDestroyed() &&
    win.isVisible() &&
    geometry.inViewport &&
    geometry.hitMatchesTarget &&
    typeof geometry.x === 'number' &&
    typeof geometry.y === 'number'
  ) {
    // Dispatch genuine Chromium input events (isTrusted: true, fires pointerdown/mousedown/mouseup/click)
    win.webContents.sendInputEvent({ type: 'mouseMove', x: geometry.x, y: geometry.y })
    win.webContents.sendInputEvent({
      type: 'mouseDown',
      x: geometry.x,
      y: geometry.y,
      button: 'left',
      clickCount: 1
    })
    await new Promise((r) => setTimeout(r, 40))
    if (!win.isDestroyed()) {
      win.webContents.sendInputEvent({
        type: 'mouseUp',
        x: geometry.x,
        y: geometry.y,
        button: 'left',
        clickCount: 1
      })
    }
    await new Promise((r) => setTimeout(r, 80))
    if (!win.isDestroyed()) {
      nativeDelivered = (await win.webContents.executeJavaScript(
        `Boolean(window.__sitesignClickDelivered)`,
        true
      )) as boolean
    }
  }

  if (nativeDelivered) {
    if (!win.isDestroyed()) {
      await win.webContents
        .executeJavaScript(
          `(() => {
            if (window.__sitesignClickTarget && window.__sitesignClickListener) {
              try {
                window.__sitesignClickTarget.removeEventListener('click', window.__sitesignClickListener, true);
              } catch {}
            }
            window.__sitesignClickTarget = null;
            window.__sitesignClickListener = null;
          })()`,
          true
        )
        .catch(() => {})
    }
    return { clicked: true, matchedLabel, delivery: 'native' }
  }

  // Fallback: if hidden-window sendInputEvent was dropped or obscured, invoke DOM click directly on the exact element
  if (!win.isDestroyed()) {
    await win.webContents.executeJavaScript(
      `(() => {
        ${DISPATCH_DOM_CLICK_JS}
        const el = window.__sitesignClickTarget;
        if (el && window.__sitesignClickListener) {
          try {
            el.removeEventListener('click', window.__sitesignClickListener, true);
          } catch {}
        }
        window.__sitesignClickTarget = null;
        window.__sitesignClickListener = null;
        return dispatchDomClick(el);
      })()`,
      true
    )
  }

  return { clicked: true, matchedLabel, delivery: 'dom-fallback' }
}

type ClickSearchMode = 'all' | 'selector' | 'buttons' | 'links'

function buildClickScript(params: {
  selector: string
  text: string
  excludeTexts: string[]
  immediateDomClick: boolean
  mode: ClickSearchMode
}): string {
  const payload = JSON.stringify(params)
  return `(() => {
      ${SHADOW_DOM_QUERY_HELPER_JS}
      ${DISPATCH_DOM_CLICK_JS}
      const { selector, text, excludeTexts, immediateDomClick, mode } = ${payload};
      const isExcluded = (label) => {
        if (!excludeTexts || excludeTexts.length === 0) return false;
        const lower = label.toLowerCase();
        return excludeTexts.some((ex) => ex && lower.includes(ex));
      };
      const isVisible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          style.pointerEvents !== 'none' &&
          !el.disabled &&
          el.getAttribute('aria-disabled') !== 'true'
        );
      };
      const registerTarget = (el) => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const label = (el.innerText || el.value || el.getAttribute('aria-label') || selector || text)
          .replace(/\\s+/g, ' ')
          .trim()
          .slice(0, 80);
        if (immediateDomClick) {
          dispatchDomClick(el);
          return { found: true, clickedImmediately: true, matchedLabel: label };
        }
        if (window.__sitesignClickTarget && window.__sitesignClickListener) {
          try {
            window.__sitesignClickTarget.removeEventListener('click', window.__sitesignClickListener, true);
          } catch {}
        }
        window.__sitesignClickDelivered = false;
        window.__sitesignClickTarget = el;
        const onClick = () => {
          window.__sitesignClickDelivered = true;
        };
        window.__sitesignClickListener = onClick;
        el.addEventListener('click', onClick, { capture: true, once: true });
        return { found: true, clickedImmediately: false, matchedLabel: label };
      };

      if (selector && (mode === 'all' || mode === 'selector')) {
        try {
          const direct = querySelectorAllDeep(selector).find((el) => {
            if (!isVisible(el)) return false;
            const label = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
            return !isExcluded(label);
          });
          if (direct) return registerTarget(direct);
        } catch {}
      }

      if (text && mode !== 'selector') {
        const needle = text.toLowerCase();
        const maxPartialLen = Math.max(28, needle.length + 20);
        const matchInPool = (candidates) => {
          const exact = candidates.find((el) => {
            const label = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
            return label === needle && !isExcluded(label);
          });
          if (exact) return exact;
          const partials = candidates
            .map((el) => ({
              el,
              label: (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase()
            }))
            .filter((item) => item.label.includes(needle) && item.label.length <= maxPartialLen && !isExcluded(item.label))
            .sort((a, b) => a.label.length - b.label.length);
          return partials.length > 0 ? partials[0].el : null;
        };

        if (mode === 'all' || mode === 'buttons') {
          const lightButtons = Array.from(
            document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')
          ).filter(isVisible);
          const hitLightBtn = matchInPool(lightButtons);
          if (hitLightBtn) return registerTarget(hitLightBtn);

          const lightButtonSet = new Set(lightButtons);
          const shadowButtons = querySelectorAllDeep(
            'button, [role="button"], input[type="submit"], input[type="button"]'
          ).filter((el) => !lightButtonSet.has(el) && isVisible(el));
          const hitShadowBtn = matchInPool(shadowButtons);
          if (hitShadowBtn) return registerTarget(hitShadowBtn);
        }

        if (mode === 'all' || mode === 'links') {
          const lightLinks = Array.from(document.querySelectorAll('a')).filter(isVisible);
          const hitLightLink = matchInPool(lightLinks);
          if (hitLightLink) return registerTarget(hitLightLink);

          const lightLinkSet = new Set(lightLinks);
          const shadowLinks = querySelectorAllDeep('a').filter(
            (el) => !lightLinkSet.has(el) && isVisible(el)
          );
          const hitShadowLink = matchInPool(shadowLinks);
          if (hitShadowLink) return registerTarget(hitShadowLink);
        }
      }

      return { found: false };
    })()`
}

async function finishPreparedFrameClick(
  win: BrowserWindow,
  frame: ExecutableFrame,
  prepared: { found: boolean; clickedImmediately?: boolean; matchedLabel?: string } | undefined
): Promise<{ clicked: boolean; matchedLabel?: string; delivery?: 'native' | 'dom-fallback' } | null> {
  if (!prepared?.found || win.isDestroyed()) return null
  if (prepared.clickedImmediately || !frame.isMainFrame) {
    return { clicked: true, matchedLabel: prepared.matchedLabel, delivery: 'dom-fallback' }
  }
  return await deliverPreparedClick(win, prepared.matchedLabel)
}

export async function clickBySelectorOrText(
  win: BrowserWindow,
  selector?: string,
  text?: string,
  options?: { excludeTexts?: string[] }
): Promise<{ clicked: boolean; matchedLabel?: string; delivery?: 'native' | 'dom-fallback' }> {
  if (win.isDestroyed()) return { clicked: false }
  const frames = getInteractableFrames(win.webContents)
  const parsedSelector = parseIframeSelector(selector)
  const selectorFrames = orderFramesForSelector(frames, parsedSelector)
  const textFrames = parsedSelector.isIframeScoped ? selectorFrames : frames
  const cleanText = text?.trim() || ''
  const excludeTexts = (options?.excludeTexts ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  // Fast-path for standard single-frame pages: 1 IPC covers selector + buttons + links
  if (frames.length === 1 && !parsedSelector.isIframeScoped) {
    const mainFrame = frames[0]
    const prepared = await safeExecuteInFrame<{
      found: boolean
      clickedImmediately?: boolean
      matchedLabel?: string
    }>(
      mainFrame,
      buildClickScript({
        selector: parsedSelector.innerSelector,
        text: cleanText,
        excludeTexts,
        immediateDomClick: !win.isVisible(),
        mode: 'all'
      })
    )
    const done = await finishPreparedFrameClick(win, mainFrame, prepared)
    return done ?? { clicked: false }
  }

  // Pass 1: explicit selector across ordered target frames (iframe-scoped skips mainFrame)
  if (parsedSelector.innerSelector) {
    for (const frame of selectorFrames) {
      if (win.isDestroyed()) return { clicked: false }
      const prepared = await safeExecuteInFrame<{
        found: boolean
        clickedImmediately?: boolean
        matchedLabel?: string
      }>(
        frame,
        buildClickScript({
          selector: parsedSelector.innerSelector,
          text: '',
          excludeTexts,
          immediateDomClick: !frame.isMainFrame || !win.isVisible(),
          mode: 'selector'
        })
      )
      const done = await finishPreparedFrameClick(win, frame, prepared)
      if (done) return done
    }
  }

  // Pass 2: text matching — prioritize <button> across ALL frames before falling back to <a> links
  // so an embedded iframe's check-in button beats an outer sidebar navigation link.
  if (cleanText) {
    for (const mode of ['buttons', 'links'] as const) {
      for (const frame of textFrames) {
        if (win.isDestroyed()) return { clicked: false }
        const prepared = await safeExecuteInFrame<{
          found: boolean
          clickedImmediately?: boolean
          matchedLabel?: string
        }>(
          frame,
          buildClickScript({
            selector: '',
            text: cleanText,
            excludeTexts,
            immediateDomClick: !frame.isMainFrame || !win.isVisible(),
            mode
          })
        )
        const done = await finishPreparedFrameClick(win, frame, prepared)
        if (done) return done
      }
    }
  }

  return { clicked: false }
}

export async function fillPasswordLoginForm(
  win: BrowserWindow,
  params: {
    username: string
    password: string
    usernameSelector?: string
    passwordSelector?: string
  }
): Promise<{ filled: boolean; error?: string }> {
  const defaultUserSel =
    'input[type="email"], input[name="username"], input[name="account"], input[name="login"], input[autocomplete="email"], input[autocomplete="username"], input[type="text"], input:not([type])'
  const parsedUser = parseIframeSelector(params.usernameSelector)
  const parsedPass = parseIframeSelector(params.passwordSelector)
  const frames = getInteractableFrames(win.webContents)
  const targetFrames = parsedUser.isIframeScoped
    ? orderFramesForSelector(frames, parsedUser)
    : parsedPass.isIframeScoped
      ? orderFramesForSelector(frames, parsedPass)
      : frames

  let lastError: string | undefined
  for (const frame of targetFrames) {
    const payload = JSON.stringify({
      username: params.username,
      password: params.password,
      usernameSelector: parsedUser.innerSelector
        ? `${parsedUser.innerSelector}, ${defaultUserSel}`
        : defaultUserSel,
      passwordSelector: parsedPass.innerSelector || 'input[type="password"]'
    })
    const res = await safeExecuteInFrame<{ filled: boolean; error?: string }>(
      frame,
      `(() => {
        ${SHADOW_DOM_QUERY_HELPER_JS}
        const cfg = ${payload};
        const isVisible = (el) => {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        };
        const setNativeValue = (el, val) => {
          const proto = Object.getPrototypeOf(el);
          const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
            || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          el.focus();
          if (descriptor && descriptor.set) {
            descriptor.set.call(el, val);
          } else {
            el.value = val;
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };

        const userInput = querySelectorAllDeep(cfg.usernameSelector, document, false).find(isVisible);
        const passInput = querySelectorAllDeep(cfg.passwordSelector, document, false).find(isVisible);
        if (!userInput) return { filled: false, error: '未找到可见的账号输入框' };
        if (!passInput) return { filled: false, error: '未找到可见的密码输入框' };

        setNativeValue(userInput, cfg.username);
        setNativeValue(passInput, cfg.password);
        return { filled: true };
      })()`
    )
    if (res?.filled) return res
    if (res?.error && !lastError) lastError = res.error
  }
  return { filled: false, error: lastError || '未找到可见的账号密码输入框' }
}

export async function extractNewApiUserIdFromWindow(
  win: BrowserWindow
): Promise<string | undefined> {
  if (win.isDestroyed()) return undefined
  try {
    const userId = (await win.webContents.executeJavaScript(
      `(() => {
        try {
          const raw = window.localStorage.getItem('user');
          if (!raw) return '';
          const parsed = JSON.parse(raw);
          const id = parsed?.id ?? parsed?.user?.id ?? parsed?.data?.id;
          return id !== undefined && id !== null ? String(id).trim() : '';
        } catch {
          return '';
        }
      })()`,
      true
    )) as string
    return userId ? userId : undefined
  } catch {
    return undefined
  }
}

export async function fillSingleInput(
  win: BrowserWindow,
  selector: string,
  value: string
): Promise<{ filled: boolean; error?: string }> {
  const parsed = parseIframeSelector(selector)
  const frames = orderFramesForSelector(getInteractableFrames(win.webContents), parsed)
  const payload = JSON.stringify({ selector: parsed.innerSelector, value })
  const script = `(() => {
    ${SHADOW_DOM_QUERY_HELPER_JS}
    const cfg = ${payload};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !el.disabled;
    };
    const all = querySelectorAllDeep(cfg.selector);
    const el = all.find(isVisible) || all[0];
    if (!el) return { filled: false, error: '未找到输入框元素' };
    const proto = Object.getPrototypeOf(el);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
      || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
      || Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    el.focus();
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, cfg.value);
    } else {
      el.value = cfg.value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { filled: true };
  })()`

  let lastError: string | undefined
  for (const frame of frames) {
    const res = await safeExecuteInFrame<{ filled: boolean; error?: string }>(frame, script)
    if (res?.filled) return res
    if (res?.error) lastError = res.error
  }
  return { filled: false, error: lastError || '未找到输入框元素' }
}

export async function extractTextFromSelector(
  win: BrowserWindow,
  selector: string,
  regex?: string
): Promise<{ found: boolean; text?: string; error?: string }> {
  const parsed = parseIframeSelector(selector)
  const frames = orderFramesForSelector(getInteractableFrames(win.webContents), parsed)
  const payload = JSON.stringify({ selector: parsed.innerSelector, regex: regex?.trim() || '' })
  const script = `(() => {
    ${SHADOW_DOM_QUERY_HELPER_JS}
    const cfg = ${payload};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    let all = [];
    try {
      all = querySelectorAllDeep(cfg.selector);
    } catch (e) {
      return { found: false, error: '选择器语法无效: ' + String(e) };
    }
    const el = all.find(isVisible) || all[0];
    if (!el) return { found: false, error: '未找到目标文案元素' };
    let text = (el.innerText || el.textContent || el.value || '').trim();
    if (cfg.regex) {
      try {
        const re = new RegExp(cfg.regex);
        const m = text.match(re);
        if (!m) return { found: false, error: '正则未匹配到目标文案' };
        text = (m[1] !== undefined ? m[1] : m[0]).trim();
      } catch (e) {
        return { found: false, error: '正则表达式无效: ' + String(e) };
      }
    }
    if (!text) return { found: false, error: '目标元素文案为空' };
    return { found: true, text };
  })()`

  let lastError: string | undefined
  for (const frame of frames) {
    const res = await safeExecuteInFrame<{ found: boolean; text?: string; error?: string }>(
      frame,
      script
    )
    if (res?.found) return res
    if (res?.error) lastError = res.error
  }
  return { found: false, error: lastError || '未找到目标文案元素' }
}

export async function submitLoginForm(
  win: BrowserWindow,
  submitSelector?: string
): Promise<{ submitted: boolean }> {
  const clicked = await clickBySelectorOrText(
    win,
    submitSelector || 'button[type="submit"], input[type="submit"]',
    '登录'
  )
  if (clicked.clicked) return { submitted: true }
  const enClicked = await clickBySelectorOrText(win, undefined, 'Sign in')
  if (enClicked.clicked) return { submitted: true }
  const loginClicked = await clickBySelectorOrText(win, undefined, 'Log in')
  if (loginClicked.clicked) return { submitted: true }

  // Fallback: submit form containing password input across interactable frames
  for (const frame of getInteractableFrames(win.webContents)) {
    const submittedForm = await safeExecuteInFrame<boolean>(
      frame,
      `(() => {
        const pwd = document.querySelector('input[type="password"]');
        const form = pwd?.closest('form');
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.submit();
          return true;
        }
        return false;
      })()`
    )
    if (submittedForm) return { submitted: true }
  }
  return { submitted: false }
}

export async function hasVisibleLoginTrigger(
  win: BrowserWindow,
  providerHint?: 'linuxdo' | 'github' | 'password'
): Promise<{ found: boolean; label?: string }> {
  if (win.isDestroyed()) return { found: false }
  const hint = providerHint || ''
  const script = `(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    };
    const getLabel = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
    const directLogin = Array.from(document.querySelectorAll('[data-act="login"]')).find(isVisible);
    if (directLogin) {
      return { found: true, label: getLabel(directLogin).slice(0, 50) || '登录' };
    }
    const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')).filter(isVisible);
    const loginRe = /^(登录|登陆|登录\\s*\\/\\s*注册|注册\\s*\\/\\s*登录|立即登录|去登录|账号登录|sign\\s*in|log\\s*in|login)$/i;
    for (const el of candidates) {
      const txt = getLabel(el);
      if (txt && loginRe.test(txt)) {
        return { found: true, label: txt.slice(0, 50) };
      }
    }
    const hint = ${JSON.stringify(hint)};
    if (hint === 'linuxdo' || hint === 'github') {
      const provRe = hint === 'linuxdo' ? /linux\\.?do/i : /github/i;
      for (const el of candidates) {
        const txt = getLabel(el);
        if (txt && txt.length <= 40 && provRe.test(txt) && /登录|继续|login|sign|continue|oauth/i.test(txt)) {
          return { found: true, label: txt.slice(0, 50) };
        }
      }
    }
    return { found: false };
  })()`
  for (const frame of getInteractableFrames(win.webContents)) {
    const res = await safeExecuteInFrame<{ found: boolean; label?: string }>(frame, script)
    if (res?.found) return res
  }
  return { found: false }
}

export async function clickLoginModalTrigger(
  win: BrowserWindow
): Promise<{ clicked: boolean; matchedLabel?: string }> {
  if (win.isDestroyed()) return { clicked: false }

  const labels = ['登录 / 注册', '立即登录', '去登录', '登录', 'Sign in', 'Log in', 'Login']
  const frames = getInteractableFrames(win.webContents)

  for (const frame of frames) {
    if (win.isDestroyed()) return { clicked: false }
    const payload = JSON.stringify({
      labels: labels.map((l) => l.toLowerCase()),
      immediateDomClick: !frame.isMainFrame || !win.isVisible()
    })

    const prepared = await safeExecuteInFrame<{
      found: boolean
      clickedImmediately?: boolean
      matchedLabel?: string
    }>(
      frame,
      `(() => {
        ${SHADOW_DOM_QUERY_HELPER_JS}
        ${DISPATCH_DOM_CLICK_JS}
        const { labels, immediateDomClick } = ${payload};
        const excludeRe = /linux|github|google|微信|wechat|退出|登出|logout|sign\\s*out|管理|记录/i;
        const isVisible = (el) => {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            style.pointerEvents !== 'none' &&
            !el.disabled &&
            el.getAttribute('aria-disabled') !== 'true'
          );
        };
        const getLabel = (el) =>
          (el.innerText || el.value || el.getAttribute('aria-label') || '')
            .replace(/\\s+/g, ' ')
            .trim();
        const selectTarget = (el) => {
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          const label = getLabel(el).slice(0, 80);
          if (immediateDomClick) {
            dispatchDomClick(el);
            return { found: true, clickedImmediately: true, matchedLabel: label };
          }
          if (window.__sitesignClickTarget && window.__sitesignClickListener) {
            try {
              window.__sitesignClickTarget.removeEventListener('click', window.__sitesignClickListener, true);
            } catch {}
          }
          window.__sitesignClickDelivered = false;
          window.__sitesignClickTarget = el;
          const onClick = () => {
            window.__sitesignClickDelivered = true;
          };
          window.__sitesignClickListener = onClick;
          el.addEventListener('click', onClick, { capture: true, once: true });
          return { found: true, clickedImmediately: false, matchedLabel: label };
        };

        // 1. Collapsed password/login accordion toggles
        const accordion = querySelectorAllDeep(
          'button[aria-controls*="password"][aria-expanded="false"], button[aria-controls*="login"][aria-expanded="false"], form button[aria-expanded="false"]',
          document,
          false
        ).find(isVisible);
        if (accordion) return selectTarget(accordion);

        // 2. Exact short login trigger buttons (prefer header "登录 / 注册" over large showcase cards)
        const candidates = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .filter(isVisible)
          .map((el) => ({ el, text: getLabel(el) }))
          .filter((item) => item.text && !excludeRe.test(item.text));
        for (const needle of labels) {
          const hit = candidates.find((item) => item.text.toLowerCase() === needle);
          if (hit) return selectTarget(hit.el);
        }

        // 3. Fallback explicit modal login attribute
        const direct = querySelectorAllDeep('[data-act="login"]', document, false).find(isVisible);
        if (direct) return selectTarget(direct);

        return { found: false };
      })()`
    )

    const done = await finishPreparedFrameClick(win, frame, prepared)
    if (done) return { clicked: done.clicked, matchedLabel: done.matchedLabel }
  }
  return { clicked: false }
}

export async function checkTermsAgreementsIfPresent(
  win: BrowserWindow
): Promise<{ checked: boolean; count: number; labels: string[] }> {
  if (win.isDestroyed()) return { checked: false, count: 0, labels: [] }
  const script = `(() => {
    const termsRe = /协议|隐私|同意|条款|规范|政策|terms|privacy|agree|policy/i;
    const excludeRe = /记住|自动登录|保持登录|remember|keep me/i;
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const getContextText = (el) => {
      const aria = el.getAttribute('aria-label') || '';
      const label = el.closest('label');
      if (label) return (label.innerText || label.textContent || aria).replace(/\\s+/g, ' ').trim();
      if (el.id) {
        const linked = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (linked) return (linked.innerText || linked.textContent || aria).replace(/\\s+/g, ' ').trim();
      }
      const parent = el.parentElement;
      const grand = parent?.parentElement;
      const raw = (parent?.innerText || grand?.innerText || aria || '').replace(/\\s+/g, ' ').trim();
      return raw.slice(0, 220);
    };

    const labels = [];
    let count = 0;

    // 1. Native <input type="checkbox">
    const nativeBoxes = Array.from(document.querySelectorAll('input[type="checkbox"]'));
    for (const box of nativeBoxes) {
      if (box.disabled || box.checked) continue;
      const ctx = getContextText(box);
      if (!ctx || !termsRe.test(ctx) || excludeRe.test(ctx)) continue;
      if (isVisible(box)) {
        box.click();
      } else {
        box.checked = true;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
      count += 1;
      labels.push(ctx.slice(0, 60));
    }

    // 2. Custom ARIA checkboxes (Reka UI / Radix UI / Base UI / Ant Design / Element Plus)
    const ariaBoxes = Array.from(document.querySelectorAll('[role="checkbox"]'));
    for (const box of ariaBoxes) {
      if (!isVisible(box)) continue;
      if (box.disabled || box.getAttribute('aria-disabled') === 'true') continue;
      const ariaChecked = box.getAttribute('aria-checked');
      const dataState = box.getAttribute('data-state');
      if (ariaChecked === 'true' || dataState === 'checked') continue;
      const ctx = getContextText(box);
      if (!ctx || !termsRe.test(ctx) || excludeRe.test(ctx)) continue;
      box.click();
      count += 1;
      labels.push(ctx.slice(0, 60));
    }

    return { checked: count > 0, count, labels };
  })()`

  let totalCount = 0
  const allLabels: string[] = []
  for (const frame of getInteractableFrames(win.webContents)) {
    const res = await safeExecuteInFrame<{ checked: boolean; count: number; labels: string[] }>(
      frame,
      script
    )
    if (res?.checked) {
      totalCount += res.count
      allLabels.push(...res.labels)
    }
  }
  return { checked: totalCount > 0, count: totalCount, labels: allLabels }
}

export async function inspectOAuthDiagnostics(
  win: BrowserWindow
): Promise<{ title: string; alerts: string[]; buttons: string[]; bodyTail: string }> {
  if (win.isDestroyed()) return { title: '', alerts: [], buttons: [], bodyTail: '' }
  try {
    return (await win.webContents.executeJavaScript(
      `(() => {
        const isVisible = (el) => {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        };
        const alerts = Array.from(document.querySelectorAll('[role="alert"], .alert, .error, .text-danger, .text-red-500'))
          .filter(isVisible)
          .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
          .filter((t) => t && t.length <= 160)
          .slice(0, 3);
        const buttons = Array.from(document.querySelectorAll('button, a, input[type="submit"], [role="button"]'))
          .filter(isVisible)
          .map((el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim())
          .filter((t) => t && t.length <= 40)
          .slice(0, 8);
        const cleanBody = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
        return {
          title: (document.title || '').trim(),
          alerts,
          buttons,
          bodyTail: cleanBody.length > 180 ? cleanBody.slice(-180) : cleanBody
        };
      })()`,
      true
    )) as { title: string; alerts: string[]; buttons: string[]; bodyTail: string }
  } catch {
    return { title: '', alerts: [], buttons: [], bodyTail: '' }
  }
}

export async function detectOAuthProviderError(
  win: BrowserWindow
): Promise<string | null> {
  if (win.isDestroyed()) return null
  try {
    return (await win.webContents.executeJavaScript(
      `(() => {
        const text = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
        const url = window.location.href || '';
        const patterns = [
          { code: 'unauthorized_client', re: /unauthorized_client|not authorized to request an authorization code/i },
          { code: 'invalid_client', re: /invalid_client|client.*not found|无效的客户端/i },
          { code: 'redirect_uri_mismatch', re: /redirect_uri_mismatch|redirect uri.*mismatch|回调地址不匹配/i },
          { code: 'invalid_scope', re: /invalid_scope/i }
        ];
        for (const p of patterns) {
          if (p.re.test(text) || p.re.test(url)) {
            const snippet = text.slice(0, 140);
            return snippet ? p.code + ': ' + snippet : p.code;
          }
        }
        return null;
      })()`,
      true
    )) as string | null
  } catch {
    return null
  }
}

export async function tryAutoApproveOAuthConsent(
  win: BrowserWindow
): Promise<{ approved: boolean; label?: string }> {
  if (win.isDestroyed()) return { approved: false }
  const url = win.webContents.getURL()
  const isConsentPath =
    url.includes('/oauth/authorize') || url.includes('/oauth2/authorize')
  if (!isConsentPath) return { approved: false }

  const immediateDomClick = !win.isVisible()
  const payload = JSON.stringify({
    immediateDomClick,
    consentExcludeTexts: [
      'cancel',
      'deny',
      'reject',
      'decline',
      'back',
      'logout',
      'sign out',
      '取消',
      '拒绝',
      '不同意',
      '返回',
      '退出',
      '登出',
      '日志',
      '记录',
      '管理',
      '设置',
      '首页',
      '帮助'
    ],
    selectors: [
      'button#js-oauth-authorize-btn',
      'button[name="authorize"][value="1"]',
      'button[data-oauth-approve]',
      'a[href*="/oauth2/approve"]',
      'a[href*="approve"]',
      'button[type="submit"].btn-primary',
      'a.btn-primary',
      'form[action*="authorize"] button[type="submit"]:not([name="deny"]):not([value="deny"]):not([value="0"]):not([value="cancel"])',
      'form[action*="approve"] button[type="submit"]:not([value="0"])',
      'form[action*="authorize"] input[type="submit"]:not([name="deny"]):not([value="deny"]):not([value="0"]):not([value="cancel"])',
      'form[action*="approve"] input[type="submit"]:not([value="0"])'
    ],
    labels: [
      '允许',
      '批准',
      '立即授权',
      '确认授权',
      '允许授权',
      '授权',
      '同意',
      '确认',
      '接受',
      '信任',
      '继续',
      'Authorize',
      'Approve',
      'Allow',
      'Accept',
      'Confirm',
      'Continue',
      'Grant'
    ].map((l) => l.toLowerCase())
  })

  try {
    const prepared = (await win.webContents.executeJavaScript(
      `(() => {
        ${SHADOW_DOM_QUERY_HELPER_JS}
        ${DISPATCH_DOM_CLICK_JS}
        const cfg = ${payload};

        // If the primary OAuth approve button exists but is still disabled (anti-clickjacking countdown),
        // wait for it to unlock instead of falling through to other buttons.
        const primary = document.querySelector(
          'button#js-oauth-authorize-btn, button[name="authorize"][value="1"], button[data-oauth-approve]'
        );
        if (primary && (primary.disabled || primary.getAttribute('aria-disabled') === 'true')) {
          return { found: false };
        }

        const isVisible = (el) => {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            style.pointerEvents !== 'none' &&
            !el.disabled &&
            el.getAttribute('aria-disabled') !== 'true'
          );
        };
        const getLabel = (el) =>
          (el.innerText || el.value || el.getAttribute('aria-label') || '')
            .replace(/\\s+/g, ' ')
            .trim();
        const isExcluded = (label) => {
          const lower = label.toLowerCase();
          return cfg.consentExcludeTexts.some((ex) => ex && lower.includes(ex));
        };
        const selectTarget = (el, fallbackLabel) => {
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          const label = (getLabel(el) || fallbackLabel || el.tagName).slice(0, 80);
          if (cfg.immediateDomClick) {
            dispatchDomClick(el);
            return { found: true, clickedImmediately: true, matchedLabel: label };
          }
          if (window.__sitesignClickTarget && window.__sitesignClickListener) {
            try {
              window.__sitesignClickTarget.removeEventListener('click', window.__sitesignClickListener, true);
            } catch {}
          }
          window.__sitesignClickDelivered = false;
          window.__sitesignClickTarget = el;
          const onClick = () => {
            window.__sitesignClickDelivered = true;
          };
          window.__sitesignClickListener = onClick;
          el.addEventListener('click', onClick, { capture: true, once: true });
          return { found: true, clickedImmediately: false, matchedLabel: label };
        };

        // 1. Explicit priority selectors
        for (const sel of cfg.selectors) {
          try {
            const hit = querySelectorAllDeep(sel, document, false).find((el) => {
              if (!isVisible(el)) return false;
              const txt = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
              return !isExcluded(txt);
            });
            if (hit) return selectTarget(hit, sel);
          } catch {}
        }

        // 2. Priority text labels
        const navOrDenyRe = /日志|记录|管理|设置|首页|应用|帮助|取消|拒绝|不同意|返回|退出|登出|log|history|manage|settings|cancel|deny|reject|decline|back|logout|sign out/i;
        const actionEls = Array.from(
          document.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')
        ).filter(isVisible);
        const labeledEls = actionEls.map((el) => ({ el, text: getLabel(el), lower: getLabel(el).toLowerCase() }));

        for (const needle of cfg.labels) {
          const exact = labeledEls.find((item) => item.lower === needle && !navOrDenyRe.test(item.text));
          if (exact) return selectTarget(exact.el, exact.text);
          const partial = labeledEls.find(
            (item) => item.lower.includes(needle) && item.text.length <= 24 && !navOrDenyRe.test(item.text)
          );
          if (partial) return selectTarget(partial.el, partial.text);
        }

        // 3. Fallback for Tailwind/custom OAuth consent pages (e.g. connect.linux.do)
        const denyRe = /取消|拒绝|不同意|返回|退出|登出|cancel|deny|reject|decline|back|logout|sign out/i;
        const formCandidates = Array.from(
          document.querySelectorAll('form button[type="submit"], form button:not([type]), form input[type="submit"], main a[href*="approve"], a[href*="oauth2/approve"]')
        );
        for (const el of formCandidates) {
          if (!isVisible(el)) continue;
          const txt = getLabel(el);
          if (denyRe.test(txt)) continue;
          return selectTarget(el, txt || el.tagName);
        }

        const exactDenyRe = /^(取消|拒绝|不同意|deny|cancel|reject|decline)$/i;
        for (const item of labeledEls) {
          if (!exactDenyRe.test(item.text)) continue;
          const container = item.el.parentElement || item.el.closest('div, form');
          if (!container) continue;
          const siblings = Array.from(
            container.querySelectorAll('button, a, input[type="submit"], [role="button"]')
          ).filter((s) => s !== item.el && isVisible(s));
          for (const sib of siblings) {
            const txt = getLabel(sib);
            if (!txt || denyRe.test(txt)) continue;
            return selectTarget(sib, txt || sib.tagName);
          }
        }

        return { found: false };
      })()`,
      true
    )) as { found: boolean; clickedImmediately?: boolean; matchedLabel?: string }

    if (!prepared.found) return { approved: false }
    if (prepared.clickedImmediately) {
      return { approved: true, label: prepared.matchedLabel }
    }
    const delivered = await deliverPreparedClick(win, prepared.matchedLabel)
    return { approved: delivered.clicked, label: delivered.matchedLabel }
  } catch {
    return { approved: false }
  }
}

/** Covers dispatch and body consumption, including transports that fail to settle on abort. */
export async function withRequestDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  timeoutMs = 30_000
): Promise<T> {
  if (signal?.aborted) throw new Error('CANCELLED')
  const deadline = new AbortController()
  const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
  // A custom reason and a disposable timer keep timeout/cancellation distinct and release it on success.
  const timer = setTimeout(
    () => deadline.abort(new Error('REQUEST_TIMEOUT')),
    Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 30_000
  )
  let removeListener = (): void => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = (): void => {
      reject(new Error(signal?.aborted ? 'CANCELLED' : 'REQUEST_TIMEOUT'))
    }
    requestSignal.addEventListener('abort', abort, { once: true })
    removeListener = () => requestSignal.removeEventListener('abort', abort)
  })
  try {
    return await Promise.race([aborted, operation(requestSignal)])
  } finally {
    clearTimeout(timer)
    removeListener()
  }
}

let pageFetchSequence = 0

export async function executePageContextFetch(
  win: BrowserWindow,
  params: {
    url: string
    method: 'GET' | 'POST'
    headers?: Record<string, string>
    body?: string
    extractNewApiUserHeader?: boolean
    signal?: AbortSignal
    timeoutMs?: number
  }
): Promise<{ ok: boolean; status: number; bodyText: string; error?: string }> {
  if (params.signal?.aborted) throw new Error('CANCELLED')
  const { signal, timeoutMs, ...config } = params
  const payload = JSON.stringify(config)
  const key = JSON.stringify(`sitesign-${Date.now()}-${++pageFetchSequence}`)
  try {
    return await withRequestDeadline(
      async (requestSignal) => {
        const cancelInPage = (): void => {
          if (win.isDestroyed()) return
          void win.webContents
            .executeJavaScript(
              `(() => {
          const requests = globalThis.__siteSignFetchRequests ||= new Map();
          const entry = requests.get(${key}) || {};
          entry.cancelled = true;
          requests.set(${key}, entry);
          entry.controller?.abort();
        })()`,
              true
            )
            .catch(() => {})
        }
        requestSignal.addEventListener('abort', cancelInPage, { once: true })
        try {
          return await win.webContents.executeJavaScript(
            `(async () => {
      const requests = globalThis.__siteSignFetchRequests ||= new Map();
      const entry = requests.get(${key}) || {};
      const controller = new AbortController();
      entry.controller = controller;
      requests.set(${key}, entry);
      if (entry.cancelled) controller.abort();
      const cfg = ${payload};
      const headers = Object.assign({ Accept: 'application/json, text/plain, */*' }, cfg.headers || {});
      if (cfg.body && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      if (cfg.extractNewApiUserHeader) {
        try {
          const rawUser = localStorage.getItem('user');
          if (rawUser) {
            const parsed = JSON.parse(rawUser);
            const uid = parsed?.id ?? parsed?.user_id;
            if (uid !== undefined && uid !== null) {
              headers['New-Api-User'] = String(uid);
            }
          }
        } catch {}
      }
      try {
        if (controller.signal.aborted) throw new Error('CANCELLED');
        const res = await fetch(cfg.url, {
          method: cfg.method,
          credentials: 'include',
          headers,
          signal: controller.signal,
          body: cfg.method === 'POST' && cfg.body ? cfg.body : undefined
        });
        const text = await res.text();
        return { ok: res.ok, status: res.status, bodyText: text };
      } catch (e) {
        return { ok: false, status: 0, bodyText: '', error: String(e) };
      } finally {
        requests.delete(${key});
      }
    })()`,
            true
          )
        } finally {
          requestSignal.removeEventListener('abort', cancelInPage)
        }
      },
      signal,
      timeoutMs
    )
  } catch (error) {
    if (signal?.aborted) throw new Error('CANCELLED', { cause: error })
    return {
      ok: false,
      status: 0,
      bodyText: '',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
