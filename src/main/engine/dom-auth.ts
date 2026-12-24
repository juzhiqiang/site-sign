import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import {
  clickBySelectorOrText,
  deliverPreparedClick,
  finishPreparedFrameClick
} from './dom-actions'
import { DISPATCH_DOM_CLICK_JS, SHADOW_DOM_QUERY_HELPER_JS } from './dom-scripts'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'
import type { AutomationWindow } from './site-executor-utils'

export async function fillPasswordLoginForm(
  win: AutomationWindow,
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

export async function submitLoginForm(
  win: AutomationWindow,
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
  win: AutomationWindow,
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
  win: AutomationWindow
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

        const accordion = querySelectorAllDeep(
          'button[aria-controls*="password"][aria-expanded="false"], button[aria-controls*="login"][aria-expanded="false"], form button[aria-expanded="false"]',
          document,
          false
        ).find(isVisible);
        if (accordion) return selectTarget(accordion);

        const candidates = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .filter(isVisible)
          .map((el) => ({ el, text: getLabel(el) }))
          .filter((item) => item.text && !excludeRe.test(item.text));
        for (const needle of labels) {
          const hit = candidates.find((item) => item.text.toLowerCase() === needle);
          if (hit) return selectTarget(hit.el);
        }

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
  win: AutomationWindow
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
  win: AutomationWindow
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

export async function detectOAuthProviderError(win: AutomationWindow): Promise<string | null> {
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
  win: AutomationWindow
): Promise<{ approved: boolean; label?: string }> {
  if (win.isDestroyed()) return { approved: false }
  const url = win.webContents.getURL()
  const isConsentPath = url.includes('/oauth/authorize') || url.includes('/oauth2/authorize')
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
