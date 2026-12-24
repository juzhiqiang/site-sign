import { uniqueTarget, type TargetOptions } from './unique-target'
import type { BrowserWindow } from 'electron'
import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import { DISPATCH_DOM_CLICK_JS, SHADOW_DOM_QUERY_HELPER_JS } from './dom-scripts'
import { getInteractableFrames, safeExecuteInFrame, type ExecutableFrame } from './frame-utils'

export async function deliverPreparedClick(
  win: BrowserWindow,
  matchedLabel?: string
): Promise<{ clicked: boolean; matchedLabel?: string; delivery?: 'native' | 'dom-fallback' }> {
  if (win.isDestroyed()) return { clicked: false }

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
  if (
    !win.isDestroyed() &&
    win.isVisible() &&
    geometry.inViewport &&
    geometry.hitMatchesTarget &&
    typeof geometry.x === 'number' &&
    typeof geometry.y === 'number'
  ) {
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

export async function finishPreparedFrameClick(
  win: BrowserWindow,
  frame: ExecutableFrame,
  prepared: { found: boolean; clickedImmediately?: boolean; matchedLabel?: string } | undefined
): Promise<{
  clicked: boolean
  matchedLabel?: string
  delivery?: 'native' | 'dom-fallback'
} | null> {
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
  options?: TargetOptions
): Promise<{
  clicked: boolean
  ambiguous?: boolean
  matchedLabel?: string
  delivery?: 'native' | 'dom-fallback'
}> {
  if (win.isDestroyed()) return { clicked: false }
  if (options?.strict) return uniqueTarget(win.webContents, selector, text, options)
  const frames = getInteractableFrames(win.webContents)
  const parsedSelector = parseIframeSelector(selector)
  const selectorFrames = orderFramesForSelector(frames, parsedSelector)
  const textFrames = parsedSelector.isIframeScoped ? selectorFrames : frames
  const cleanText = text?.trim() || ''
  const excludeTexts = (options?.excludeTexts ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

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
