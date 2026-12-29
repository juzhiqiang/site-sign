import { isWorkflowPage, workflowOriginError } from '../../shared/workflow-origin'
import type { WebContents } from 'electron'
import { resolveSameOriginHttpUrl } from '../../shared/site-utils'
import { workflowTimeoutMs, type WorkflowStep } from '../../shared/workflows'
import { navigateWebContents, sleep } from './site-executor-utils'
import { workflowTarget, type WorkflowMatches } from './workflow-targets'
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

export async function navigateWorkflowPage(
  wc: WebContents,
  url: string,
  signal: AbortSignal,
  timeoutMs = workflowTimeoutMs('goto')
) {
  try {
    await navigateWebContents(
      {
        webContents: wc,
        isDestroyed: () => wc.isDestroyed(),
        loadURL: (address) => wc.loadURL(address)
      },
      url,
      { signal, timeoutMs }
    )
  } catch {
    throw Error('页面加载失败或超时')
  }
}

export function workflowPage(ctx: PageContext): WorkflowPort['perform'] {
  const { wc, signal, siteUrl } = ctx
  const guard = () => {
    if (wc.isDestroyed() || signal.aborted) throw Error('执行已停止')
    ctx.guard?.()
  }
  return async (s, beforeDispatch, variables) => {
    guard()
    const timeout = s.timeout ?? workflowTimeoutMs(s.action)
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
      await navigateWorkflowPage(wc, url.href, signal, timeout)
      checkPage()
      return {}
    }
    if (s.action === 'manual') ctx.show?.()
    const deadline = Date.now() + timeout
    const target = workflowTarget(wc, siteUrl, s, signal, deadline)
    let last: WorkflowMatches | undefined
    let inspectedUrl: string | undefined
    do {
      guard()
      const pageUrl = wc.getURL()
      if (!wc.isLoadingMainFrame() && isWorkflowPage(siteUrl, pageUrl)) {
        const match = await target.inspect()
        checkPage()
        inspectedUrl = pageUrl
        last = match
        if (match.complete && !match.ambiguousScope) {
          // Existence checks do not consume an element. A disappeared iframe
          // also satisfies "gone", but must not route a branch into a claim.
          if (s.action === 'gone' && !match.count) return {}
          if (s.action === 'branch' && match.scoped && match.count > 0)
            return { matched: true, summary: match.summary }
          if ((s.action === 'visible' || s.action === 'manual') && match.count > 0) return {}
          if (match.frame && !match.blocked) {
            const { frame, text } = match
            if (s.action === 'success' || s.action === 'signed') {
              if (!s.text?.trim()) throw Error('请填写包含文字')
              return {}
            }
            if (s.action === 'click' || s.action === 'submit') {
              const clicked = await target.dispatch(frame, beforeDispatch)
              if (clicked === undefined) throw Error('点击后页面已切换，结果待核实')
              if (clicked !== true) throw Error('目标被遮挡或已变化')
              await sleep(100, signal)
              return {}
            }
            if (s.action === 'extract' && text) return { text }
            if (s.action === 'balance' && text) {
              const amount = text.length <= 256 ? parseSingleAmount(text) : undefined
              if (amount === undefined) throw Error('请单独标记一个余额数字')
              return { amount }
            }
            if (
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
              const ok = await target.dispatch(frame, beforeDispatch, editScript(s, value ?? ''))
              if (ok !== true) throw Error('目标类型不匹配、不可用或选项不存在')
              return {}
            }
          }
        }
      } else last = undefined
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      // Leave time for a fresh observation even with a 100 ms branch timeout.
      const interval =
        s.action === 'branch' && remaining > 40 ? Math.ceil(remaining / 2) : remaining
      await sleep(Math.min(120, interval), signal)
    } while (Date.now() < deadline)
    checkPage()
    // A negative condition can lead directly to a real submission. Only use a
    // complete observation from the requested page, never a stale miss during navigation.
    if (
      s.action === 'branch' &&
      last?.complete &&
      last.scoped &&
      !last.ambiguousScope &&
      !last.count &&
      inspectedUrl === wc.getURL() &&
      !wc.isLoadingMainFrame()
    )
      return { matched: false, summary: last.summary }
    if (last?.blocked) throw Error('按钮仍被遮挡，未执行点击')
    if (last?.ambiguousScope && last.complete)
      throw Error(last.summary + '。请限定嵌入页的名称或上级页面')
    if (last?.complete && last.count > 1 && s.action !== 'gone')
      throw Error('目标不唯一，' + last.summary + '。请限定页面、容器或文字条件')
    throw Error('等待超时，请核对元素或文字' + (last ? ' · ' + last.summary : ''))
  }
}
