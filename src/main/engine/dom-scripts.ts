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

export const DISPATCH_DOM_CLICK_JS = `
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
