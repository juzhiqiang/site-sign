import { isWorkflowPage, workflowOriginError } from '../../shared/workflow-origin'
import type { WebContents } from 'electron'
import { resolveSameOriginHttpUrl } from '../../shared/site-utils'
import { orderFramesForSelector, parseIframeSelector } from '../../shared/selector-utils'
import type { WorkflowStep } from '../../shared/workflows'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'
import { SHADOW_DOM_QUERY_HELPER_JS } from './dom-scripts'
import { EMBEDDED_ISOLATED_WORLD_ID } from './embedded-browser-scripts'
import { navigateWebContents, sleep } from './site-executor-utils'
import { uniqueTarget } from './unique-target'
import { parseSingleAmount } from './balance-verifier'
import type { WorkflowPort } from './workflow-runner'

interface PageContext {
  wc: WebContents
  siteUrl: string
  signal: AbortSignal
  username?: string
  password?: string
  guard?: () => void
  show?: () => void
}
interface Match {
  count: number
  text?: string
  invalid?: boolean
}
function targetScript(origin: string, selector: string, body: string) {
  return `(()=>{
 ${SHADOW_DOM_QUERY_HELPER_JS}
 if(location.origin!==${JSON.stringify(origin)})return;
 const selector=${JSON.stringify(selector)}
 try{for(const part of selector.split('>>>'))document.querySelector(part.trim())}catch{return {invalid:true}}
 const nodes=querySelectorAllDeep(selector).filter(el=>el.getClientRects().length && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))
 if(nodes.length!==1)return {count:nodes.length}
 const el=nodes[0]
 ${body}
 })()`
}

function editScript(s: WorkflowStep, value: string) {
  return `
 const action=${JSON.stringify(s.action)}
 if(el.matches(':disabled,[readonly]')||el.closest('[inert]'))return false
 el.scrollIntoView({block:'center',behavior:'instant'})
 if(action==='scroll')return true
 if(action==='hover'){
 for(const type of ['mouseover','mouseenter','mousemove'])el.dispatchEvent(new MouseEvent(type,{bubbles:true,view:window}))
 return true
 }
 if(action==='check'||action==='uncheck'){
 if(!el.matches('input[type=checkbox]'))return false
 if(el.checked!==(action==='check'))el.click()
 return true
 }
 if(action==='password'){
 if(!(el instanceof HTMLInputElement)||el.type!=='password'||el.autocomplete==='new-password')return false
 }else if(action==='select'){
 if(!(el instanceof HTMLSelectElement))return false
 }else if(!(el instanceof HTMLTextAreaElement)&&!(el instanceof HTMLInputElement&&['email','text','tel','search','number','url'].includes(el.type)))return false
 if(el.autocomplete==='one-time-code')return false
 const value=${JSON.stringify(value)}
 const option=action==='select'?[...el.options].find(o=>o.value===value||o.text===value):null
 if(action==='select'&&!option)return false
 const proto=el instanceof HTMLSelectElement?HTMLSelectElement.prototype:el instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,option?option.value:value)
 el.dispatchEvent(new Event('input',{bubbles:true}))
 el.dispatchEvent(new Event('change',{bubbles:true}))
 return true`
}

export function workflowPage(ctx: PageContext): WorkflowPort['perform'] {
  const { wc, signal, siteUrl } = ctx
  const origin = new URL(siteUrl).origin
  const guard = () => {
    if (wc.isDestroyed() || signal.aborted) throw Error('执行已停止')
    ctx.guard?.()
  }
  return async (s, beforeDispatch, variables) => {
    guard()
    const timeout = s.timeout ?? (s.action === 'manual' ? 120000 : 6000)
    const checkPage = () => {
      guard()
      const error = workflowOriginError(siteUrl, wc.getURL())
      if (error) throw Error(error)
    }
    if (s.action === 'wait') {
      await sleep(s.ms!, signal)
      return {}
    }
    if (s.action === 'goto' || s.action === 'refresh') {
      if (s.action === 'refresh') checkPage()
      const url = resolveSameOriginHttpUrl(s.action === 'refresh' ? wc.getURL() : s.url!, siteUrl)
      if (!url) throw Error('仅允许本站地址')
      beforeDispatch()
      try {
        await navigateWebContents(
          {
            webContents: wc,
            isDestroyed: () => wc.isDestroyed(),
            loadURL: (address) => wc.loadURL(address)
          },
          url.href,
          { signal, timeoutMs: s.timeout ?? 30000 }
        )
      } catch {
        throw Error('页面加载失败或超时')
      }
      checkPage()
      return {}
    }
    if (s.action === 'manual') ctx.show?.()
    const deadline = Date.now() + timeout
    const parsed = parseIframeSelector(s.selector)
    const inspect = targetScript(
      origin,
      parsed.innerSelector,
      `
 const text=el instanceof HTMLInputElement ? el.value : (el.innerText||el.textContent||'').trim()
 const label=el.getAttribute('aria-label')||el.getAttribute('title')||''
 const state=[text,label].filter(Boolean).join(' ').slice(0,2048)
 return {count:1,text:state,disabled:el.matches(':disabled,[aria-disabled=true]')}`
    )
    let blocked = false
    do {
      guard()
      if (!wc.isLoadingMainFrame() && isWorkflowPage(siteUrl, wc.getURL())) {
        if (s.action === 'click' || s.action === 'submit') {
          let dispatched = false
          const result = await uniqueTarget(wc, s.selector, undefined, {
            allowedOrigin: origin,
            signal,
            beforeDispatch: () => {
              checkPage()
              beforeDispatch()
              dispatched = true
            }
          })
          blocked = !!result.blocked
          if (result.ambiguous) throw Error('目标不唯一，请重新标记')
          if (result.clicked) {
            await sleep(100, signal)
            return {}
          }
          if (dispatched) throw Error('目标被遮挡或已变化')
        } else {
          const frames = orderFramesForSelector(
            getInteractableFrames(wc).filter((f) => isWorkflowPage(siteUrl, f.url)),
            parsed
          )
          const results = await Promise.all(
            frames.map((f) => safeExecuteInFrame<Match>(f, inspect))
          )
          checkPage()
          if (results.some((r) => r?.invalid)) throw Error('元素定位规则无效')
          const count = results.reduce((sum, r) => sum + (r?.count ?? 0), 0)
          if (count > 1) throw Error('目标不唯一，请重新标记')
          const index = results.findIndex((r) => r?.count === 1)
          const text = results[index]?.text ?? ''
          const matched = index >= 0 && (!s.text || text.includes(s.text))
          if (results.every(Boolean) && !wc.isLoadingMainFrame()) {
            if (s.action === 'branch') return { matched }
            if (s.action === 'gone' && !matched) return {}
            if (['visible', 'manual'].includes(s.action) && matched) return {}
            if (['success', 'signed'].includes(s.action) && !!s.text?.trim() && matched) return {}
            if (s.action === 'extract' && text) return { text }
            if (s.action === 'balance' && text) {
              const amount = text.length <= 256 ? parseSingleAmount(text) : undefined
              if (amount === undefined) throw Error('请单独标记一个余额数字')
              return { amount }
            }
            if (
              index >= 0 &&
              [
                'username',
                'password',
                'fill',
                'select',
                'check',
                'uncheck',
                'hover',
                'scroll'
              ].includes(s.action)
            ) {
              const frame = frames[index]
              const credential = s.action === 'password' || s.action === 'username'
              if (credential && !frame.isMainFrame) throw Error('账号与密码仅可填入本站主页面')
              const value = credential
                ? s.action === 'password'
                  ? ctx.password
                  : ctx.username
                : (s.text ?? '').replace(/\{\{([\w-]+)\}\}/g, (_, key: string) => {
                    const v = variables.get(key)
                    if (v === undefined) throw Error('未提取变量 ' + key)
                    return v
                  })
              if (credential && !value) throw Error('请先配置该账号的登录凭据')
              const code = targetScript(origin, parsed.innerSelector, editScript(s, value ?? ''))
              checkPage()
              beforeDispatch()
              const ok = frame.isMainFrame
                ? await wc
                    .executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], true)
                    .catch(() => false)
                : await safeExecuteInFrame(frame, code)
              if (ok !== true) throw Error('目标类型不匹配、不可用或选项不存在')
              return {}
            }
          }
        }
      }
      await sleep(120, signal)
    } while (Date.now() < deadline)
    checkPage()
    if (blocked) throw Error('按钮仍被遮挡，未执行点击')
    throw Error('等待超时，请核对元素或文字')
  }
}
