import { WebContentsView, type BrowserWindow } from 'electron'
import {
  buildPickedElementResult,
  type RawPickedElementPayload
} from '../../shared/selector-utils'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserState,
  SiteConfig
} from '../../shared/types'
import { attachCfHeaderTracker } from './cloudflare'
import { getConfiguredBrowserSession, getPartitionForSite } from '../session/browser-session'

const PICKER_CAPTURED_SENTINEL = '__SITESIGN_PICKER_CAPTURED__'
const PICKER_CANCELLED_SENTINEL = '__SITESIGN_PICKER_CANCELLED__'

const PICKER_INJECT_SCRIPT = `(() => {
  if (typeof window.__sitesignCleanupPicker === 'function') {
    window.__sitesignCleanupPicker();
  }
  const overlay = document.createElement('div');
  overlay.id = '__sitesign_picker_overlay';
  overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #0066cc;background:rgba(0,102,204,0.14);border-radius:6px;transition:all 50ms ease-out;display:none;box-sizing:border-box;';
  const badge = document.createElement('div');
  badge.id = '__sitesign_picker_badge';
  badge.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#0066cc;color:#ffffff;font:600 12px/1.3 ui-monospace,SFMono-Regular,Consolas,monospace;padding:3px 8px;border-radius:999px;box-shadow:0 4px 12px rgba(0,0,0,0.22);display:none;max-width:340px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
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
  const isUnique = (sel) => {
    try { return document.querySelectorAll(sel).length === 1; } catch { return false; }
  };
  const resolveTarget = (raw) => {
    if (!raw || raw === document.documentElement || raw === document.body) return raw;
    if (raw.id === '__sitesign_picker_overlay' || raw.id === '__sitesign_picker_badge') return null;
    const interactive = raw.closest('button, a, [role="button"], [role="checkbox"], input, textarea, select');
    if (interactive && interactive !== raw) {
      const rect = interactive.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.width <= 520 && rect.height <= 120) {
        return interactive;
      }
    }
    return raw;
  };
  const buildPath = (el) => {
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && cur !== document.body && depth < 6; depth += 1) {
      const tag = cur.tagName.toLowerCase();
      const testid = cur.getAttribute('data-testid');
      if (testid) {
        const s = '[data-testid="' + attrEsc(testid) + '"]';
        parts.unshift(s);
        if (isUnique(parts.join(' > '))) return parts.join(' > ');
        break;
      }
      if (cur.id && !isDynamicId(cur.id)) {
        const s = '#' + cssEsc(cur.id);
        parts.unshift(s);
        if (isUnique(parts.join(' > '))) return parts.join(' > ');
        break;
      }
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx += 1;
        sib = sib.previousElementSibling;
      }
      let sameCount = 0;
      if (cur.parentElement) {
        for (const ch of cur.parentElement.children) {
          if (ch.tagName === cur.tagName) sameCount += 1;
        }
      }
      parts.unshift(sameCount > 1 ? tag + ':nth-of-type(' + idx + ')' : tag);
      if (isUnique(parts.join(' > '))) return parts.join(' > ');
      cur = cur.parentElement;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  const collectPayload = (el) => {
    const tag = el.tagName.toLowerCase();
    const candidates = [];
    const pushCand = (selector, kind) => {
      if (!selector) return;
      if (candidates.some((c) => c.selector === selector)) return;
      candidates.push({ selector, kind, unique: isUnique(selector) });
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
    for (const attr of ['name', 'aria-controls', 'aria-label', 'autocomplete', 'placeholder']) {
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
    const fallbackPath = buildPath(el);
    pushCand(fallbackPath, 'path');
    return {
      tagName: tag,
      id: el.id || undefined,
      role: el.getAttribute('role') || undefined,
      inputType: tag === 'input' ? (el.getAttribute('type') || 'text') : undefined,
      text: (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
      candidates,
      fallbackPath
    };
  };

  let lastHovered = null;
  const onMove = (e) => {
    const el = resolveTarget(e.target);
    if (!el || el === lastHovered) return;
    lastHovered = el;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    overlay.style.display = 'block';
    overlay.style.left = rect.left + 'px';
    overlay.style.top = rect.top + 'px';
    overlay.style.width = rect.width + 'px';
    overlay.style.height = rect.height + 'px';
    const preview = el.getAttribute('data-testid')
      ? '[data-testid="' + el.getAttribute('data-testid') + '"]'
      : (el.id && !isDynamicId(el.id) ? '#' + el.id : el.tagName.toLowerCase());
    badge.textContent = preview;
    badge.style.display = 'block';
    badge.style.left = Math.max(6, Math.min(rect.left, window.innerWidth - 260)) + 'px';
    badge.style.top = (rect.top > 28 ? rect.top - 26 : rect.bottom + 6) + 'px';
  };
  const onClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = resolveTarget(e.target);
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
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    badge.remove();
    window.__sitesignCleanupPicker = null;
  };
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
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
  }) {
    this.getMainWindow = params.getMainWindow
    this.onStateChange = params.onStateChange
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

    // Keep links and _blank OAuth jumps inside the same embedded view — zero extra floating windows
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (url && url !== 'about:blank' && !view.webContents.isDestroyed()) {
        void view.webContents.loadURL(url).catch(() => {})
      }
      return { action: 'deny' }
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

    view.webContents.on('console-message', (details) => {
      const msg = details.message
      if (msg === PICKER_CAPTURED_SENTINEL && this.state.pickerActive) {
        void this.collectPickedElement()
      } else if (msg === PICKER_CANCELLED_SENTINEL && this.state.pickerActive) {
        this.state = { ...this.state, pickerActive: false }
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
        const checkOnce = async (): Promise<boolean> => {
          if (detected || !this.view || this.view.webContents.isDestroyed()) return detected
          try {
            const res = (await this.view.webContents.executeJavaScript(
              `(() => {
                const cfg = ${payload};
                const lower = (document.body?.innerText || '').toLowerCase();
                const already = cfg.alreadyKws.find((k) => k && lower.includes(k.toLowerCase()));
                const ok = cfg.successKws.find((k) => k && lower.includes(k.toLowerCase()));
                return { already, ok };
              })()`,
              true
            )) as { already?: string; ok?: string }
            if (res.already) {
              detected = true
              this.clearManualPoller()
              onDetected('already_signed', `内置浏览检测到今日已签到 (${res.already})`)
              return true
            }
            if (res.ok) {
              detected = true
              this.clearManualPoller()
              onDetected('success', `内置浏览检测到签到成功 (${res.ok})`)
              return true
            }
          } catch {
            // ignore transient navigation errors
          }
          return false
        }

        this.manualKeywordChecker = checkOnce
        this.manualPollTimer = setInterval(() => {
          void checkOnce()
        }, 1200)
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
    }
    this.emitState()
  }

  navigate(rawUrl: string): void {
    if (!this.view || this.view.webContents.isDestroyed()) return
    const trimmed = rawUrl.trim()
    if (!trimmed) return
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
    try {
      await this.view.webContents.executeJavaScript(PICKER_INJECT_SCRIPT, true)
    } catch {
      // ignore transient navigation errors
    }
  }

  private async removePickerOverlay(): Promise<void> {
    if (!this.view || this.view.webContents.isDestroyed()) return
    try {
      await this.view.webContents.executeJavaScript(
        `if (typeof window.__sitesignCleanupPicker === 'function') window.__sitesignCleanupPicker();`,
        true
      )
    } catch {
      // ignore
    }
  }

  private async collectPickedElement(): Promise<void> {
    if (!this.view || this.view.webContents.isDestroyed()) return
    try {
      const raw = (await this.view.webContents.executeJavaScript(
        `(() => { const p = window.__sitesignPickedPayload || null; window.__sitesignPickedPayload = null; return p; })()`,
        true
      )) as RawPickedElementPayload | null
      if (!raw) {
        this.state = { ...this.state, pickerActive: false }
        this.emitState()
        return
      }
      const picked = buildPickedElementResult(raw)
      this.state = {
        ...this.state,
        pickerActive: false,
        lastPicked: picked
      }
      this.emitState()
    } catch {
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
