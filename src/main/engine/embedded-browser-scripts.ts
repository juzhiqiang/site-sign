export const EMBEDDED_ISOLATED_WORLD_ID = 99
export const PICKER_CAPTURED_SENTINEL = '__SITESIGN_PICKER_CAPTURED__'
export const PICKER_CANCELLED_SENTINEL = '__SITESIGN_PICKER_CANCELLED__'
export const RECORDER_STEP_SENTINEL = '__SITESIGN_RECORDER_STEP__'

export const DOM_QUERY_UTILS = `
  const collectShadowRoots = (root) => {
    const roots = [root];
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
  const querySelectorAllDeep = (sel, startRoot = document, precollectedRoots = null) => {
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
            for (const item of r.querySelectorAll(seg)) matched.push(item);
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
    const results = [];
    const seen = new Set();
    const roots = precollectedRoots || collectShadowRoots(startRoot);
    for (const r of roots) {
      try {
        for (const item of r.querySelectorAll(sel)) {
          if (!seen.has(item)) {
            seen.add(item);
            results.push(item);
          }
        }
      } catch {}
    }
    return results;
  };
`

const SHARED_DOM_SELECTOR_UTILS = `
  const isDynamicId = (id) => {
    if (!id) return true;
    return /^:?r[0-9a-z]+:?$/i.test(id)
      || /_r_[0-9a-z]+_/i.test(id)
      || /^(radix|headlessui|mui|rc|el|ant|chakra|mantine|base-ui|reka|aria|react)-/i.test(id)
      || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(id)
      || /\\d{5,}/.test(id);
  };
  const isUtilClass = (cls) => {
    if (!cls || cls.includes('[') || cls.includes(']') || cls.includes(':')) return true;
    return /^(flex|inline-flex|grid|block|inline-block|hidden|relative|absolute|fixed|sticky|truncate|sr-only|notranslate|peer|group|container|cursor-|select-|pointer-events-|overflow|items-|justify-|content-|self-|place-|shrink|grow|gap-|space-|p[xytrbl]?-|m[xytrbl]?-|w-|h-|min-[wh]-|max-[wh]-|size-|text-|font-|leading-|tracking-|whitespace-|break-|bg-|from-|via-|to-|border|rounded|ring|shadow|opacity-|transition|duration-|ease-|scale-|translate-|rotate-|z-|inset|top-|right-|bottom-|left-|outline|tabular-nums|aspect-|object-)/i.test(cls);
  };
  const cssEsc = (v) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    ? CSS.escape(v)
    : String(v).replace(/([ !"#$%&'()*+,./:;<=>?@[\\\\\\]^\`{|}~])/g, '\\\\$1');
  const attrEsc = (v) => String(v).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
${DOM_QUERY_UTILS}
  const isUnique = (sel, precollectedRoots) => {
    try { return querySelectorAllDeep(sel, document, precollectedRoots).length === 1; } catch { return false; }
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
  const getDeepEventTarget = (e) => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    for (const node of path) {
      if (node && node.nodeType === 1) {
        if (
          node.id === '__sitesign_picker_overlay' ||
          node.id === '__sitesign_picker_badge' ||
          (node.dataset && node.dataset.sitesignHighlight === '1')
        ) continue;
        return node;
      }
    }
    if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      const hit = deepElementFromPoint(e.clientX, e.clientY);
      if (hit) return hit;
    }
    return e.target;
  };
  const resolveTarget = (raw) => {
    if (!raw || raw.nodeType !== 1 || raw === document.documentElement || raw === document.body) return raw;
    if (raw.id === '__sitesign_picker_overlay' || raw.id === '__sitesign_picker_badge') return null;
    if (raw.tagName === 'IFRAME' || raw.shadowRoot) return null;
    const interactive = typeof raw.closest === 'function'
      ? raw.closest('button, a, [role="button"], [role="checkbox"], input, textarea, select')
      : null;
    if (interactive && interactive !== raw) {
      const rect = interactive.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.width <= 520 && rect.height <= 120) {
        return interactive;
      }
    }
    return raw;
  };
  const buildPathInRoot = (el, rootNode) => {
    const parts = [];
    let cur = el;
    const isUniqueInRoot = (sel) => {
      try { return rootNode.querySelectorAll(sel).length === 1; } catch { return false; }
    };
    for (let depth = 0; cur && cur.nodeType === 1 && cur !== document.body && depth < 48; depth += 1) {
      const tag = cur.tagName.toLowerCase();
      const testid = cur.getAttribute('data-testid');
      if (testid) {
        const s = '[data-testid="' + attrEsc(testid) + '"]';
        const candidate = [s, ...parts].join(' > ');
        if (isUniqueInRoot(candidate)) return candidate;
      }
      if (cur.id && !isDynamicId(cur.id)) {
        const s = '#' + cssEsc(cur.id);
        const candidate = [s, ...parts].join(' > ');
        if (isUniqueInRoot(candidate)) return candidate;
      }
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx += 1;
        sib = sib.previousElementSibling;
      }
      let sameCount = 0;
      const container = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 11 ? cur.parentNode : null);
      if (container && container.children) {
        for (const ch of container.children) {
          if (ch.tagName === cur.tagName) sameCount += 1;
        }
      }
      parts.unshift(sameCount > 1 ? tag + ':nth-of-type(' + idx + ')' : tag);
      if (isUniqueInRoot(parts.join(' > '))) return parts.join(' > ');
      cur = cur.parentElement;
    }
    if (cur === document.body && parts.length) parts.unshift('body');
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  const getBestSingleSelectorInRoot = (el, rootNode) => {
    for (const attr of ['data-testid', 'data-test', 'data-cy', 'data-act']) {
      const val = el.getAttribute && el.getAttribute(attr);
      if (val && val.trim()) {
        const s = '[' + attr + '="' + attrEsc(val.trim()) + '"]';
        try { if (rootNode.querySelectorAll(s).length === 1) return s; } catch {}
      }
    }
    if (el.id && !isDynamicId(el.id)) {
      const s = '#' + cssEsc(el.id);
      try { if (rootNode.querySelectorAll(s).length === 1) return s; } catch {}
    }
    return buildPathInRoot(el, rootNode);
  };
  const buildShadowHostPrefix = (el) => {
    const hostSelectors = [];
    let root = el.getRootNode ? el.getRootNode() : document;
    for (let depth = 0; root && root instanceof ShadowRoot && root.host && depth < 6; depth += 1) {
      const host = root.host;
      const parentRoot = host.getRootNode ? host.getRootNode() : document;
      hostSelectors.unshift(getBestSingleSelectorInRoot(host, parentRoot));
      root = parentRoot;
    }
    return hostSelectors.length > 0 ? hostSelectors.join(' >>> ') + ' >>> ' : '';
  };
  const collectPayload = (el) => {
    const tag = el.tagName.toLowerCase();
    const rootNode = el.getRootNode ? el.getRootNode() : document;
    const shadowPrefix = buildShadowHostPrefix(el);
    const cachedRoots = collectShadowRoots(document);
    const candidates = [];
    const pushCand = (localSelector, kind) => {
      if (!localSelector) return;
      const fullSelector = shadowPrefix + localSelector;
      if (candidates.some((c) => c.selector === fullSelector)) return;
      candidates.push({ selector: fullSelector, kind, unique: isUnique(fullSelector, cachedRoots) });
    };
    for (const attr of ['data-testid', 'data-test', 'data-cy', 'data-act']) {
      const val = el.getAttribute(attr);
      if (val && val.trim()) {
        pushCand('[' + attr + '="' + attrEsc(val.trim()) + '"]', 'testid');
      }
    }
    if (el.id) {
      pushCand('#' + cssEsc(el.id), 'id');
    }
    for (const attr of ['name', 'aria-controls', 'aria-label', 'title', 'autocomplete', 'placeholder']) {
      const val = el.getAttribute(attr);
      if (val && val.trim() && val.trim().length <= 48) {
        pushCand(tag + '[' + attr + '="' + attrEsc(val.trim()) + '"]', 'attr');
      }
    }
    const classes = Array.from(el.classList || []).filter((c) => !isUtilClass(c)).slice(0, 2);
    if (classes.length > 0) {
      const clsSel = tag + '.' + classes.map(cssEsc).join('.');
      pushCand(clsSel, 'semantic');
    }
    let anc = el.parentElement;
    for (let d = 0; anc && d < 5; d += 1) {
      let ancSel = '';
      const aTid = anc.getAttribute && anc.getAttribute('data-testid');
      if (aTid) ancSel = '[data-testid="' + attrEsc(aTid) + '"]';
      else if (anc.id && !isDynamicId(anc.id)) ancSel = '#' + cssEsc(anc.id);
      if (ancSel) {
        if (classes.length > 0) pushCand(ancSel + ' ' + tag + '.' + cssEsc(classes[0]), 'semantic');
        const boldCls = Array.from(el.classList || []).find((c) => c === 'font-bold' || c === 'font-semibold');
        if (boldCls) pushCand(ancSel + ' ' + tag + '.' + boldCls, 'semantic');
        pushCand(ancSel + ' ' + tag, 'semantic');
        break;
      }
      anc = anc.parentElement;
    }
    const localFallback = buildPathInRoot(el, rootNode);
    const fallbackPath = shadowPrefix + localFallback;
    pushCand(localFallback, 'path');
    return {
      tagName: tag,
      id: el.id || undefined,
      role: el.getAttribute('role') || undefined,
      inputType: tag === 'input' ? (el.getAttribute('type') || 'text') : undefined,
      text: (el.isContentEditable || tag === 'textarea' || tag === 'select' || (tag === 'input' && !['button','submit','reset'].includes(el.type))) ? '' : (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
      candidates,
      fallbackPath
    };
  };
`

export const PICKER_INJECT_SCRIPT = `(() => {
  if (typeof window.__sitesignCleanupPicker === 'function') {
    window.__sitesignCleanupPicker();
  }
  const overlay = document.createElement('div');
  overlay.id = '__sitesign_picker_overlay';
  overlay.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483646;border:2px solid #0066cc;background:rgba(0,102,204,0.14);border-radius:6px;will-change:transform;display:none;box-sizing:border-box;';
  const badge = document.createElement('div');
  badge.id = '__sitesign_picker_badge';
  badge.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483647;background:#0066cc;color:#ffffff;font:600 12px/1.3 ui-monospace,SFMono-Regular,Consolas,monospace;padding:3px 8px;border-radius:999px;box-shadow:0 4px 12px rgba(0,0,0,0.22);will-change:transform;display:none;max-width:340px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  document.documentElement.appendChild(overlay);
  document.documentElement.appendChild(badge);
  ${SHARED_DOM_SELECTOR_UTILS}

  let isSubframe = false;
  try { isSubframe = window.self !== window.top; } catch { isSubframe = true; }
  let lastHovered = null;
  let pendingMoveEvent = null;
  let moveRafId = 0;
  const hideHoverOverlay = () => {
    lastHovered = null;
    overlay.style.display = 'none';
    badge.style.display = 'none';
  };
  const applyHover = (e) => {
    const el = resolveTarget(getDeepEventTarget(e));
    if (!el) {
      hideHoverOverlay();
      return;
    }
    if (el === lastHovered) return;
    lastHovered = el;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    overlay.style.display = 'block';
    overlay.style.transform = 'translate3d(' + Math.round(rect.left) + 'px,' + Math.round(rect.top) + 'px,0)';
    overlay.style.width = Math.round(rect.width) + 'px';
    overlay.style.height = Math.round(rect.height) + 'px';
    const prefix = (isSubframe ? 'iframe ▸ ' : '') + buildShadowHostPrefix(el);
    const localPreview = el.getAttribute('data-testid')
      ? '[data-testid="' + el.getAttribute('data-testid') + '"]'
      : (el.id && !isDynamicId(el.id) ? '#' + el.id : el.tagName.toLowerCase());
    badge.textContent = prefix + localPreview;
    badge.style.display = 'block';
    const bx = Math.round(Math.max(6, Math.min(rect.left, window.innerWidth - 260)));
    const by = Math.round(rect.top > 28 ? rect.top - 26 : rect.bottom + 6);
    badge.style.transform = 'translate3d(' + bx + 'px,' + by + 'px,0)';
  };
  const onMove = (e) => {
    pendingMoveEvent = e;
    if (moveRafId) return;
    moveRafId = requestAnimationFrame(() => {
      moveRafId = 0;
      const ev = pendingMoveEvent;
      pendingMoveEvent = null;
      if (ev) applyHover(ev);
    });
  };
  const swallowDown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const onClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = resolveTarget(getDeepEventTarget(e));
    cleanup();
    if (!el) {
      window.__sitesignPickerCancelled = true;
      try { console.debug('${PICKER_CANCELLED_SENTINEL}'); } catch {}
      return;
    }
    window.__sitesignPickedPayload = collectPayload(el);
    try { console.debug('${PICKER_CAPTURED_SENTINEL}'); } catch {}
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      window.__sitesignPickerCancelled = true;
      try { console.debug('${PICKER_CANCELLED_SENTINEL}'); } catch {}
    }
  };
  const cleanup = () => {
    if (moveRafId) {
      cancelAnimationFrame(moveRafId);
      moveRafId = 0;
    }
    pendingMoveEvent = null;
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('blur', hideHoverOverlay, true);
    document.documentElement.removeEventListener('mouseleave', hideHoverOverlay, true);
    window.removeEventListener('pointerdown', swallowDown, true);
    window.removeEventListener('mousedown', swallowDown, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    badge.remove();
    window.__sitesignCleanupPicker = null;
  };
  window.__sitesignPickerCancelled = false;
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('blur', hideHoverOverlay, true);
  document.documentElement.addEventListener('mouseleave', hideHoverOverlay, true);
  window.addEventListener('pointerdown', swallowDown, true);
  window.addEventListener('mousedown', swallowDown, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.__sitesignCleanupPicker = cleanup;
})();`

export const CLEANUP_PICKER_SCRIPT = `if (typeof window.__sitesignCleanupPicker === 'function') window.__sitesignCleanupPicker();`

export const READ_PICKER_STATE_SCRIPT = `(() => {
  const payload = window.__sitesignPickedPayload || null;
  const cancelled = Boolean(window.__sitesignPickerCancelled);
  window.__sitesignPickedPayload = null;
  window.__sitesignPickerCancelled = false;
  return { payload, cancelled };
})()`

export const CLEAR_HIGHLIGHT_SCRIPT = `(() => {
  const host = document.getElementById('__sitesign_highlight_layer');
  if (host) host.remove();
})()`

export function buildHighlightSelectorScript(innerSelector: string): string {
  const encodedSelector = JSON.stringify(innerSelector)
  return `(() => {
    const prev = document.getElementById('__sitesign_highlight_layer');
    if (prev) prev.remove();
    const sel = ${encodedSelector};
    if (!sel || !sel.trim()) return { matchCount: 0 };
    ${SHARED_DOM_SELECTOR_UTILS}
    try {
      const matched = querySelectorAllDeep(sel, document);
      if (matched.length === 0) return { matchCount: 0 };
      const layer = document.createElement('div');
      layer.id = '__sitesign_highlight_layer';
      layer.dataset.sitesignHighlight = '1';
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;';
      const limit = Math.min(matched.length, 16);
      for (let i = 0; i < limit; i += 1) {
        const el = matched[i];
        if (!el || typeof el.getBoundingClientRect !== 'function') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const box = document.createElement('div');
        box.dataset.sitesignHighlight = '1';
        box.style.cssText = 'position:fixed;left:' + Math.round(rect.left) + 'px;top:' + Math.round(rect.top) + 'px;width:' + Math.round(rect.width) + 'px;height:' + Math.round(rect.height) + 'px;border:2px solid #16a34a;background:rgba(22,163,74,0.16);border-radius:6px;box-sizing:border-box;pointer-events:none;';
        const tag = document.createElement('span');
        tag.dataset.sitesignHighlight = '1';
        tag.textContent = '#' + (i + 1);
        tag.style.cssText = 'position:absolute;top:-20px;left:0;background:#16a34a;color:#fff;font:600 11px/1.2 ui-monospace,SFMono-Regular,Consolas,monospace;padding:2px 6px;border-radius:999px;white-space:nowrap;';
        box.appendChild(tag);
        layer.appendChild(box);
      }
      document.documentElement.appendChild(layer);
      return { matchCount: matched.length };
    } catch (err) {
      return { matchCount: 0, error: String(err && err.message ? err.message : err) };
    }
  })()`
}

export function buildRecorderScript(clickOnly: boolean) {
  return `(() => {
  if (typeof window.__sitesignCleanupRecorder === 'function') {
    window.__sitesignCleanupRecorder();
  }
  ${SHARED_DOM_SELECTOR_UTILS}
  window.__sitesignRecordedQueue = window.__sitesignRecordedQueue || [];
  const pushRecorded = (action, el, value) => {
    const payload = collectPayload(el);
    window.__sitesignRecordedQueue.push({ action, payload, value });
    try { console.debug('${RECORDER_STEP_SENTINEL}'); } catch {}
  };
  const onClick = (e) => {
    const target = resolveTarget(getDeepEventTarget(e));
    if (!target || target === document.documentElement || target === document.body) return;
    const tag = target.tagName.toLowerCase();
    const inputType = tag === 'input' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    const isTextInput = (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(inputType)) || tag === 'textarea';
    if (isTextInput || target.isContentEditable || target.closest('[contenteditable=true]')) return;
    pushRecorded('click', target);
  };
  const onChange = (e) => {
    if (${clickOnly}) return;
    const target = getDeepEventTarget(e);
    if (!target || target.nodeType !== 1) return;
    const tag = target.tagName.toLowerCase();
    const inputType = tag === 'input' ? (target.getAttribute('type') || 'text').toLowerCase() : '';
    if (tag === 'input' && ['button', 'submit', 'reset', 'checkbox', 'radio', 'file'].includes(inputType)) return;
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return;
    const hints=[inputType,target.name,target.id,target.autocomplete,target.placeholder,target.getAttribute('aria-label')].join(' ')
    if(/password|passwd|pwd|otp|captcha|verification|verify|secret|token|code|pin|one-time|cc-|card|cvc|cvv|hidden|密码|密钥|口令|验证码|动态码|安全码/i.test(hints))return
    if(target.form?.querySelector('input[type="password"]'))return
    const safeVal = String(target.value || '').slice(0, 200);
    pushRecorded('fill', target, safeVal);
  };
  const cleanup = () => {
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('change', onChange, true);
    window.__sitesignCleanupRecorder = null;
  };
  window.addEventListener('click', onClick, true);
  window.addEventListener('change', onChange, true);
  window.__sitesignCleanupRecorder = cleanup;
})();`
}
export const RECORDER_INJECT_SCRIPT = buildRecorderScript(false)
export const CLEANUP_RECORDER_SCRIPT = `if (typeof window.__sitesignCleanupRecorder === 'function') window.__sitesignCleanupRecorder();`

export const DRAIN_RECORDED_QUEUE_SCRIPT = `(() => {
  const q = Array.isArray(window.__sitesignRecordedQueue) ? window.__sitesignRecordedQueue : [];
  window.__sitesignRecordedQueue = [];
  return q;
})()`
