import { WebContentsView, type BrowserWindow, type WebFrameMain } from 'electron'
import {
  applyIframePrefixToPickedPayload,
  buildIframeSelectorPrefix,
  buildPickedElementResult,
  type RawPickedElementPayload
} from '../../shared/selector-utils'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserState,
  SiteConfig
} from '../../shared/types'
import { attachCfHeaderTracker } from './cloudflare'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'
import { getConfiguredBrowserSession, getPartitionForSite } from '../session/browser-session'
import {
  attachExternalProtocolGuards,
  classifyNavigationUrl,
  ExternalProtocolLauncher
} from '../utils/external-protocol'

const PICKER_CAPTURED_SENTINEL = '__SITESIGN_PICKER_CAPTURED__'
const PICKER_CANCELLED_SENTINEL = '__SITESIGN_PICKER_CANCELLED__'

const PICKER_INJECT_SCRIPT = `(() => {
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
  const isUnique = (sel, precollectedRoots) => {
    try { return querySelectorAllDeep(sel, document, precollectedRoots).length === 1; } catch { return false; }
  };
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
        if (node.id === '__sitesign_picker_overlay' || node.id === '__sitesign_picker_badge') continue;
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
    for (let depth = 0; cur && cur.nodeType === 1 && cur !== document.body && depth < 6; depth += 1) {
      const tag = cur.tagName.toLowerCase();
      const testid = cur.getAttribute('data-testid');
      if (testid) {
        const s = '[data-testid="' + attrEsc(testid) + '"]';
        parts.unshift(s);
        if (isUniqueInRoot(parts.join(' > '))) return parts.join(' > ');
        break;
      }
      if (cur.id && !isDynamicId(cur.id)) {
        const s = '#' + cssEsc(cur.id);
        parts.unshift(s);
        if (isUniqueInRoot(parts.join(' > '))) return parts.join(' > ');
        break;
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
    // Check nearest stable ancestor + tag/class (e.g. #checkin-phrase-form span.font-bold)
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
      text: (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
      candidates,
      fallbackPath
    };
  };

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
      console.debug('${PICKER_CANCELLED_SENTINEL}');
      return;
    }
    window.__sitesignPickedPayload = collectPayload(el);
    console.debug('${PICKER_CAPTURED_SENTINEL}');
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      console.debug('${PICKER_CANCELLED_SENTINEL}');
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
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('blur', hideHoverOverlay, true);
  document.documentElement.addEventListener('mouseleave', hideHoverOverlay, true);
  window.addEventListener('pointerdown', swallowDown, true);
  window.addEventListener('mousedown', swallowDown, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.__sitesignCleanupPicker = cleanup;
})();`

const DEFAULT_STATE: EmbeddedBrowserState = {
  open: false,
  visible: false,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false
}

export class EmbeddedBrowserManager {
  private readonly getMainWindow: () => BrowserWindow | null
  private readonly onStateChange: (state: EmbeddedBrowserState) => void
  private readonly externalProtocol: ExternalProtocolLauncher

  private view: WebContentsView | null = null
  private currentPartition: string | null = null
  private lastBounds: EmbeddedBrowserBounds = { x: 0, y: 0, width: 0, height: 0 }
  private manualPollTimer: NodeJS.Timeout | null = null
  private manualKeywordChecker: (() => Promise<boolean>) | null = null
  private onManualClosedCallback: (() => void) | null = null
  private state: EmbeddedBrowserState = { ...DEFAULT_STATE }

  constructor(params: {
    getMainWindow: () => BrowserWindow | null
    onStateChange: (state: EmbeddedBrowserState) => void
    externalProtocol?: ExternalProtocolLauncher
  }) {
    this.getMainWindow = params.getMainWindow
    this.onStateChange = params.onStateChange
    this.externalProtocol =
      params.externalProtocol ??
      new ExternalProtocolLauncher({ getParentWindow: params.getMainWindow })
  }

  getState(): EmbeddedBrowserState {
    return { ...this.state }
  }

  private emitState(): void {
    this.onStateChange(this.getState())
  }

  private syncNavState(): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const wc = this.view.webContents
    const url = wc.getURL() || this.state.url
    const title = wc.getTitle() || this.state.title
    this.state = {
      ...this.state,
      url,
      title,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward()
    }
    this.emitState()
  }

  private startManualPoller(): void {
    if (this.manualPollTimer || !this.manualKeywordChecker) return
    const checker = this.manualKeywordChecker
    this.manualPollTimer = setInterval(() => {
      void checker()
    }, 1200)
  }

  private clearManualPoller(): void {
    if (this.manualPollTimer) {
      clearInterval(this.manualPollTimer)
      this.manualPollTimer = null
    }
  }

  private destroyView(): void {
    this.clearManualPoller()
    const mainWin = this.getMainWindow()
    if (this.view) {
      try {
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.contentView.removeChildView(this.view)
        }
      } catch {
        // ignore if already detached
      }
      try {
        if (!this.view.webContents.isDestroyed()) {
          this.view.webContents.close()
        }
      } catch {
        // ignore
      }
      this.view = null
      this.currentPartition = null
    }
  }

  private ensureView(partition: string): WebContentsView {
    const mainWin = this.getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) {
      throw new Error('主窗口不可用')
    }

    if (this.view && !this.view.webContents.isDestroyed() && this.currentPartition === partition) {
      return this.view
    }

    this.destroyView()
    const ses = getConfiguredBrowserSession(partition)
    attachCfHeaderTracker(ses)

    const view = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    // Keep HTTP/HTTPS links inside the same embedded view while handing off custom desktop app schemes
    view.webContents.setWindowOpenHandler(({ url }) => {
      const kind = classifyNavigationUrl(url)
      if (kind === 'external_app') {
        if (this.state.open && this.state.visible) {
          const sourceUrl = !view.webContents.isDestroyed() ? view.webContents.getURL() : ''
          void this.externalProtocol.requestOpen(url, sourceUrl)
        }
        return { action: 'deny' }
      }
      if (kind === 'web' && !view.webContents.isDestroyed()) {
        void view.webContents.loadURL(url).catch(() => {})
      }
      return { action: 'deny' }
    })

    attachExternalProtocolGuards(view.webContents, {
      launcher: this.externalProtocol,
      canOpenExternal: () => this.state.open && this.state.visible
    })

    view.webContents.on('did-start-loading', () => {
      this.state = { ...this.state, loading: true }
      this.emitState()
    })

    view.webContents.on('did-stop-loading', () => {
      this.state = { ...this.state, loading: false }
      this.syncNavState()
    })

    view.webContents.on('did-navigate', () => {
      this.syncNavState()
    })

    view.webContents.on('did-navigate-in-page', () => {
      this.syncNavState()
    })

    view.webContents.on('page-title-updated', (_e, title) => {
      this.state = { ...this.state, title }
      this.emitState()
    })

    view.webContents.on('did-finish-load', () => {
      if (this.state.pickerActive) {
        void this.injectPickerOverlay()
      }
    })

    view.webContents.on('did-frame-finish-load', () => {
      if (this.state.pickerActive) {
        void this.injectPickerOverlay()
      }
    })

    view.webContents.on('console-message', (details) => {
      const msg = details.message
      if (msg === PICKER_CAPTURED_SENTINEL && this.state.pickerActive) {
        void this.collectPickedElement(details.frame)
      } else if (msg === PICKER_CANCELLED_SENTINEL && this.state.pickerActive) {
        this.state = { ...this.state, pickerActive: false }
        void this.removePickerOverlay()
        this.emitState()
      }
    })

    mainWin.contentView.addChildView(view)
    this.view = view
    this.currentPartition = partition
    return view
  }

  openSite(
    site: SiteConfig,
    options?: {
      url?: string
      partition?: string
      isManualCheckin?: boolean
      onManualKeywordDetected?: (status: 'success' | 'already_signed', message: string) => void
      onManualClosed?: () => void
    }
  ): EmbeddedBrowserState {
    // Finish any previous manual session callback cleanly
    if (this.onManualClosedCallback) {
      const prevCb = this.onManualClosedCallback
      this.onManualClosedCallback = null
      prevCb()
    }
    this.clearManualPoller()

    const partition = options?.partition || getPartitionForSite(site)
    const targetUrl = options?.url || site.checkinUrl || site.siteUrl
    const view = this.ensureView(partition)

    this.state = {
      open: true,
      visible: true,
      siteId: site.id,
      siteName: site.name,
      url: targetUrl,
      title: site.name,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      isManualCheckin: Boolean(options?.isManualCheckin),
      pickerActive: false,
      lastPicked: undefined
    }

    if (this.lastBounds.width > 0 && this.lastBounds.height > 0) {
      view.setBounds(this.lastBounds)
      view.setVisible(true)
    } else {
      view.setVisible(false)
    }

    void view.webContents.loadURL(targetUrl).catch(() => {})
    this.emitState()

    if (options?.isManualCheckin && options.onManualKeywordDetected) {
      const onDetected = options.onManualKeywordDetected
      this.onManualClosedCallback = options.onManualClosed ?? null
      let detected = false
      const successKws = site.checkinRule.successKeywords ?? []
      const alreadyKws = site.checkinRule.alreadySignedKeywords ?? []

      if (successKws.length > 0 || alreadyKws.length > 0) {
        const payload = JSON.stringify({ successKws, alreadyKws })
        const keywordProbeScript = `(() => {
          const cfg = ${payload};
          const lower = (document.body?.innerText || '').toLowerCase();
          const already = cfg.alreadyKws.find((k) => k && lower.includes(k.toLowerCase()));
          const ok = cfg.successKws.find((k) => k && lower.includes(k.toLowerCase()));
          return { already, ok };
        })()`
        const checkOnce = async (): Promise<boolean> => {
          if (detected || !this.view || this.view.webContents.isDestroyed()) return detected
          try {
            const frames = getInteractableFrames(this.view.webContents)
            const results = (
              await Promise.all(
                frames.map((frame) =>
                  safeExecuteInFrame<{ already?: string; ok?: string }>(frame, keywordProbeScript)
                )
              )
            ).filter((r): r is { already?: string; ok?: string } => Boolean(r))
            const already = results.find((r) => r.already)?.already
            const ok = results.find((r) => r.ok)?.ok
            if (already) {
              detected = true
              this.manualKeywordChecker = null
              this.clearManualPoller()
              onDetected('already_signed', `内置浏览检测到今日已签到 (${already})`)
              return true
            }
            if (ok) {
              detected = true
              this.manualKeywordChecker = null
              this.clearManualPoller()
              onDetected('success', `内置浏览检测到签到成功 (${ok})`)
              return true
            }
          } catch {
            // ignore transient navigation errors
          }
          return false
        }

        this.manualKeywordChecker = checkOnce
        this.startManualPoller()
      }
    } else {
      this.manualKeywordChecker = null
    }

    return this.getState()
  }

  setBounds(bounds: EmbeddedBrowserBounds): void {
    const clean: EmbeddedBrowserBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    }
    this.lastBounds = clean
    if (!this.view || this.view.webContents.isDestroyed()) return
    if (clean.width > 0 && clean.height > 0) {
      this.view.setBounds(clean)
      this.view.setVisible(this.state.open && this.state.visible)
    } else {
      this.view.setVisible(false)
    }
  }

  setVisible(visible: boolean): void {
    this.state = { ...this.state, visible: this.state.open && visible }
    if (this.view && !this.view.webContents.isDestroyed()) {
      const shouldShow =
        this.state.open &&
        this.state.visible &&
        this.lastBounds.width > 0 &&
        this.lastBounds.height > 0
      if (shouldShow) {
        this.view.setBounds(this.lastBounds)
      }
      this.view.setVisible(shouldShow)
      if (shouldShow) {
        this.startManualPoller()
      } else {
        this.clearManualPoller()
      }
    }
    this.emitState()
  }

  navigate(rawUrl: string): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const trimmed = rawUrl.trim()
    if (!trimmed) return
    const kind = classifyNavigationUrl(trimmed)
    if (kind === 'external_app') {
      void this.externalProtocol.requestOpen(trimmed, this.state.url)
      return
    }
    if (kind === 'blocked' && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      return
    }
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    void this.view.webContents.loadURL(normalized).catch(() => {})
  }

  performAction(action: 'back' | 'forward' | 'reload'): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const wc = this.view.webContents
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack()
    } else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward()
    } else if (action === 'reload') {
      wc.reload()
    }
  }

  private async injectPickerOverlay(): Promise<void> {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(this.view.webContents)
    await Promise.all(frames.map((frame) => safeExecuteInFrame(frame, PICKER_INJECT_SCRIPT)))
  }

  private async removePickerOverlay(): Promise<void> {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const frames = getInteractableFrames(this.view.webContents)
    await Promise.all(
      frames.map((frame) =>
        safeExecuteInFrame(
          frame,
          `if (typeof window.__sitesignCleanupPicker === 'function') window.__sitesignCleanupPicker();`
        )
      )
    )
  }

  private async collectPickedElement(sourceFrame?: WebFrameMain): Promise<void> {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const readScript = `(() => { const p = window.__sitesignPickedPayload || null; window.__sitesignPickedPayload = null; return p; })()`
    try {
      const wc = this.view.webContents
      const mainFrame = wc.mainFrame
      const mainFrameUrl = mainFrame?.url || wc.getURL() || ''
      let raw: RawPickedElementPayload | null = null
      let pickedFromSubframe = false
      let pickedFrameUrl = ''
      let pickedFrameName = ''

      if (sourceFrame && !sourceFrame.isDestroyed() && !sourceFrame.detached) {
        try {
          raw = (await sourceFrame.executeJavaScript(readScript, true)) as
            | RawPickedElementPayload
            | null
          if (raw) {
            pickedFromSubframe = Boolean(mainFrame && sourceFrame !== mainFrame)
            pickedFrameUrl = sourceFrame.url || ''
            pickedFrameName = sourceFrame.name || ''
          }
        } catch {
          raw = null
        }
      }

      if (!raw) {
        const frames = getInteractableFrames(wc)
        for (const frame of frames) {
          const cand = await safeExecuteInFrame<RawPickedElementPayload | null>(frame, readScript)
          if (cand) {
            raw = cand
            pickedFromSubframe = !frame.isMainFrame
            pickedFrameUrl = frame.url
            pickedFrameName = frame.name
            break
          }
        }
      }

      await this.removePickerOverlay()

      if (!raw) {
        this.state = { ...this.state, pickerActive: false }
        this.emitState()
        return
      }

      const normalizedRaw = pickedFromSubframe
        ? applyIframePrefixToPickedPayload(
            raw,
            buildIframeSelectorPrefix(pickedFrameUrl, mainFrameUrl, pickedFrameName)
          )
        : raw
      const picked = buildPickedElementResult(normalizedRaw)
      this.state = {
        ...this.state,
        pickerActive: false,
        lastPicked: picked
      }
      this.emitState()
    } catch {
      await this.removePickerOverlay()
      this.state = { ...this.state, pickerActive: false }
      this.emitState()
    }
  }

  async setPickerActive(enabled: boolean): Promise<EmbeddedBrowserState> {
    if (!this.view || this.view.webContents.isDestroyed() || !this.state.open) {
      this.state = { ...this.state, pickerActive: false }
      this.emitState()
      return this.getState()
    }
    if (enabled) {
      this.state = { ...this.state, pickerActive: true, lastPicked: undefined }
      this.emitState()
      await this.injectPickerOverlay()
    } else {
      this.state = { ...this.state, pickerActive: false, lastPicked: undefined }
      await this.removePickerOverlay()
      this.emitState()
    }
    return this.getState()
  }

  async close(): Promise<void> {
    if (this.manualKeywordChecker) {
      const checker = this.manualKeywordChecker
      this.manualKeywordChecker = null
      await checker().catch(() => false)
    }
    if (this.onManualClosedCallback) {
      const cb = this.onManualClosedCallback
      this.onManualClosedCallback = null
      cb()
    }
    this.destroyView()
    this.state = { ...DEFAULT_STATE }
    this.emitState()
  }

  destroy(): void {
    this.manualKeywordChecker = null
    this.onManualClosedCallback = null
    this.destroyView()
  }
}
