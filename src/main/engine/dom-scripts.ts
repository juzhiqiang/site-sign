/**
 * Shared in-page helper snippet enabling open Shadow DOM traversal and `>>>`
 * shadow-piercing selectors (e.g. `#ck-widget-host >>> #fab`).
 * Uses a fast-path for standard light-DOM selectors and caches discovered shadow
 * hosts per URL to avoid scanning thousands of light-DOM nodes on every poll tick.
 */
export const SHADOW_DOM_QUERY_HELPER_JS = `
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
const querySelectorAllDeep = (sel, startRoot = document, option = true) => {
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
  const precollectedRoots = Array.isArray(option) ? option : null;
  const includeShadowWhenLightMatched = typeof option === 'boolean' ? option : true;
  if (!precollectedRoots && !includeShadowWhenLightMatched) {
    try {
      const light = Array.from(startRoot.querySelectorAll(sel));
      if (light.length > 0) return light;
    } catch {}
  }
  const results = [];
  const seen = new Set();
  const roots = precollectedRoots || collectShadowRoots(startRoot);
  for (const r of roots) {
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
const deepElementFromPoint = (x, y, startRoot = document) => {
  let curRoot = startRoot;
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

// Traverse the live embedding chain. A cross-origin or detached ancestor cannot
// provide a trustworthy scope, even if its descendant has a same-origin URL.
export const WORKFLOW_FRAME_PATH_JS = `
const workflowFramePath = () => {
  const chain = [];
  try {
    for (let w = window; w !== w.top; w = w.parent) {
      const owner = w.frameElement;
      if (!owner || !owner.isConnected || w.parent.location.origin !== location.origin) return null;
      chain.unshift({ owner, path: w.location.pathname, name: w.name });
    }
    return chain;
  } catch { return null; }
};
`

export const DISPATCH_DOM_CLICK_JS = `
const dispatchDomClick = (el, stillReady) => {
  if (!el || !el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  const opts = {
    bubbles: true, cancelable: true, composed: true, view: window, button: 0,
    clientX: Math.round(rect.left + rect.width / 2), clientY: Math.round(rect.top + rect.height / 2)
  };
  // Some controls activate on press/release or dispatch their own click.
  // After that transition, never issue a second activation on the new state.
  let activated = false;
  let started = false;
  const markClick = () => { activated = true; };
  el.addEventListener('click', markClick, true);
  try {
    try { el.focus({ preventScroll: true }); } catch {}
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      if (activated || !el.isConnected || (stillReady && !stillReady())) break;
      started = true;
      const buttons = type.endsWith('down') ? 1 : 0;
      if (type === 'click' && typeof el.click === 'function') el.click();
      else if (type.startsWith('pointer')) {
        el.dispatchEvent(new PointerEvent(type, { ...opts, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      } else el.dispatchEvent(new MouseEvent(type, { ...opts, buttons }));
    }
  } finally {
    el.removeEventListener('click', markClick, true);
  }
  return started || activated;
};
`

/**
 * Shared in-page element text & interactability primitives reused by both
 * strict `uniqueTarget()` and heuristic `clickBySelectorOrText()`.
 */
export const DOM_ELEMENT_HELPER_JS = `
const normalizeElementText = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
const readElementLabel = (el, fallback = '') =>
  (el.innerText || el.getAttribute('aria-label') || el.value || el.textContent || fallback)
    .replace(/\\s+/g, ' ')
    .trim();
const isElementInteractable = (el, strictMode = false) => {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  const style = window.getComputedStyle(el);
  if (!rect.width || !rect.height || style.pointerEvents === 'none') return false;
  if (strictMode) {
    if (
      style.visibility !== 'visible' ||
      (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true })) ||
      el.matches(':disabled') ||
      el.closest('button:disabled,[inert],[aria-disabled="true"],[hidden]')
    ) {
      return false;
    }
    return true;
  }
  return (
    style.visibility !== 'hidden' &&
    style.display !== 'none' &&
    !el.disabled &&
    el.getAttribute('aria-disabled') !== 'true'
  );
};
const isStrictClickTarget = (el) => isElementInteractable(el, true) &&
  !el.matches('input:not([type="submit"]):not([type="button"]),textarea,iframe,[contenteditable="true"]');
const clickReady = (el) => {
  if (!el.isConnected || !isStrictClickTarget(el)) return false;
  const r = el.getBoundingClientRect();
  let hit = deepElementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  while (hit && hit !== el) hit = hit.parentElement || hit.getRootNode().host;
  return hit === el;
};
`
