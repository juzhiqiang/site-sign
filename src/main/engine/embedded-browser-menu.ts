import {
  clipboard,
  Menu,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import type { EmbeddedBrowserActionType, SiteConfig } from '../../shared/types'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'

export function attachEmbeddedContextMenu(params: {
  wc: WebContents
  getMainWindow: () => BrowserWindow | null
  isPickerActive: () => boolean
  onTogglePicker: (enabled: boolean) => void
}): void {
  const { wc, getMainWindow, isPickerActive, onTogglePicker } = params
  wc.on('context-menu', (_event, ctx) => {
    const mainWin = getMainWindow()
    if (!mainWin || mainWin.isDestroyed() || wc.isDestroyed()) return

    const template: MenuItemConstructorOptions[] = [
      {
        label: '后退',
        enabled: wc.navigationHistory.canGoBack(),
        click: () => wc.navigationHistory.goBack()
      },
      {
        label: '前进',
        enabled: wc.navigationHistory.canGoForward(),
        click: () => wc.navigationHistory.goForward()
      },
      {
        label: '重新加载',
        click: () => wc.reload()
      },
      { type: 'separator' }
    ]

    if (ctx.isEditable) {
      template.push(
        { label: '剪切', role: 'cut', enabled: ctx.editFlags.canCut },
        { label: '复制', role: 'copy', enabled: ctx.editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: ctx.editFlags.canPaste },
        { label: '全选', role: 'selectAll', enabled: ctx.editFlags.canSelectAll },
        { type: 'separator' }
      )
    } else if (ctx.selectionText) {
      template.push({ label: '复制选中文本', role: 'copy' }, { type: 'separator' })
    }

    if (ctx.linkURL && isHttpOrHttpsUrl(ctx.linkURL)) {
      template.push(
        {
          label: '复制链接地址',
          click: () => clipboard.writeText(ctx.linkURL)
        },
        {
          label: '在系统浏览器中打开链接',
          click: () => void shell.openExternal(ctx.linkURL).catch(() => {})
        },
        { type: 'separator' }
      )
    }

    template.push(
      {
        label: isPickerActive() ? '退出元素拾取' : '拾取页面元素',
        click: () => onTogglePicker(!isPickerActive())
      },
      {
        label: '审查元素 (DevTools)',
        click: () => {
          if (!wc.isDestroyed()) {
            wc.openDevTools({ mode: 'detach' })
            wc.inspectElement(ctx.x, ctx.y)
          }
        }
      }
    )

    const menu = Menu.buildFromTemplate(template)
    menu.popup({ window: mainWin })
  })
}

export function attachEmbeddedKeyboardShortcuts(params: {
  wc: WebContents
  onOpenFind: () => void
  onCloseFindIfActive: () => boolean
  onAction: (action: EmbeddedBrowserActionType) => void
}): void {
  const { wc, onOpenFind, onCloseFindIfActive, onAction } = params
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const mod = input.control || input.meta
    const key = input.key.toLowerCase()

    if (mod && !input.alt && key === 'f') {
      event.preventDefault()
      onOpenFind()
      return
    }
    if ((mod && !input.alt && key === 'r') || input.key === 'F5') {
      event.preventDefault()
      onAction('reload')
      return
    }
    if (mod && !input.alt && (key === '=' || key === '+')) {
      event.preventDefault()
      onAction('zoom_in')
      return
    }
    if (mod && !input.alt && key === '-') {
      event.preventDefault()
      onAction('zoom_out')
      return
    }
    if (mod && !input.alt && key === '0') {
      event.preventDefault()
      onAction('zoom_reset')
      return
    }
    if (input.alt && input.key === 'ArrowLeft') {
      event.preventDefault()
      onAction('back')
      return
    }
    if (input.alt && input.key === 'ArrowRight') {
      event.preventDefault()
      onAction('forward')
      return
    }
    if (input.key === 'F12' || (mod && input.shift && key === 'i')) {
      event.preventDefault()
      onAction('devtools')
      return
    }
    if (input.key === 'Escape' && onCloseFindIfActive()) {
      event.preventDefault()
    }
  })
}

let manualCheckId = 0

export function createManualKeywordChecker(params: {
  wc: WebContents
  site: SiteConfig
  onDetected: (status: 'success' | 'already_signed', message: string) => void
  onStopPolling: () => void
}): (() => Promise<boolean>) | null {
  const { wc, site, onDetected, onStopPolling } = params
  const successKws = site.checkinRule.successKeywords ?? []
  const alreadyKws = site.checkinRule.alreadySignedKeywords ?? []

  if (successKws.length === 0 && alreadyKws.length === 0) {
    return null
  }

  let detected = false
  const payload = JSON.stringify({
    successKws,
    alreadyKws,
    failureKws: site.checkinRule.failureKeywords ?? [],
    id: ++manualCheckId
  })
  const keywordProbeScript = `(() => {
    const cfg = ${payload};
    const counts=()=>{
      const text=(document.body?.innerText||'').toLowerCase()
      return Object.fromEntries([...cfg.successKws,...cfg.alreadyKws,...cfg.failureKws].filter(k=>k.trim()).map(k=>[k,text.split(k.toLowerCase()).length-1]))
    }
    if(window.__siteSignManual?.id!==cfg.id){
      const state={id:cfg.id,before:null,at:0}
      state.capture=event=>{
        if(event.isTrusted||navigator.userActivation.isActive){
          state.before=counts()
          state.at=Date.now()
        }
      }
      if(window.__siteSignManual?.capture)document.removeEventListener('click',window.__siteSignManual.capture,true)
      window.__siteSignManual=state
      document.addEventListener('click',state.capture,true)
    }
    const {before,at}=window.__siteSignManual
    if(!before||Date.now()-at>15000)return {}
    const after=counts()
    const fresh=k=>after[k]>(before[k]??0)
    if(cfg.failureKws.some(fresh)){
      window.__siteSignManual.before=null
      return {failed:true}
    }
    return {already:cfg.alreadyKws.find(fresh),ok:cfg.successKws.find(fresh)}
  })()`

  return async (): Promise<boolean> => {
    if (detected || wc.isDestroyed()) return detected
    try {
      const frames = getInteractableFrames(wc)
      const results = (
        await Promise.all(
          frames.map((frame) =>
            safeExecuteInFrame<{ already?: string; ok?: string; failed?: boolean }>(
              frame,
              keywordProbeScript
            )
          )
        )
      ).filter((r): r is { already?: string; ok?: string; failed?: boolean } => Boolean(r))
      if (detected || wc.isDestroyed()) return detected
      if (results.some((r) => r.failed)) return false
      const already = results.find((r) => r.already)?.already
      const ok = results.find((r) => r.ok)?.ok
      if (already) {
        detected = true
        onStopPolling()
        onDetected('already_signed', `内置浏览检测到今日已签到 (${already})`)
        return true
      }
      if (ok) {
        detected = true
        onStopPolling()
        onDetected('success', `内置浏览检测到签到成功 (${ok})`)
        return true
      }
    } catch {
      // ignore transient navigation errors
    }
    return false
  }
}
