import type { WebContents } from 'electron'
import { parseIframeSelector, orderFramesForSelector } from '../../shared/selector-utils'
import { SHADOW_DOM_QUERY_HELPER_JS } from './dom-scripts'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'

export interface TargetOptions {
  allowedOrigin?: string
  strict?: boolean
  commonCheckinLabels?: boolean
  excludeTexts?: string[]
  alternatives?: string[]
  beforeDispatch?: () => void
  inspectOnly?: boolean
  signal?: AbortSignal
}
interface Match {
  count: number
  label?: string
  clicked?: boolean
}
export async function uniqueTarget(
  wc: WebContents,
  selector?: string,
  text?: string,
  options: TargetOptions = {}
) {
  const frames = getInteractableFrames(wc).filter((frame) => {
    if (!options.allowedOrigin) return true
    try {
      return (
        new URL(frame.url).origin === options.allowedOrigin &&
        new URL(wc.getURL()).origin === options.allowedOrigin
      )
    } catch {
      return false
    }
  })
  const primary = parseIframeSelector(selector)
  const rules = [
    ...(selector ? [{ selector }] : []),
    ...(text?.trim() ? [{ text }] : []),
    ...(options.commonCheckinLabels && text === '签到' ? [{ text: '签到', fallback: true }] : []),
    ...(options.alternatives ?? []).slice(0, 8).map((value) => ({ selector: value }))
  ]
  for (const rule of rules) {
    const parsed = 'selector' in rule ? parseIframeSelector(rule.selector) : primary
    const candidates = orderFramesForSelector(frames, parsed)
    const config = JSON.stringify({
      allowedOrigin: options.allowedOrigin,
      selector: 'selector' in rule ? parsed.innerSelector : '',
      text: 'text' in rule ? rule.text : '',
      generic: options.commonCheckinLabels && text === '签到' && !('selector' in rule),
      common: 'fallback' in rule,
      exclude: options.excludeTexts || []
    })
    const script = (commit: boolean) => `(() => {
 ${SHADOW_DOM_QUERY_HELPER_JS}
 const cfg=${config};
 if(cfg.allowedOrigin && location.origin!==cfg.allowedOrigin)return {count:0}
 const clean=s=>(s||'').trim().replace(/\\s+/g,' ').toLowerCase()
 const label=el=>clean(el.innerText||el.getAttribute('aria-label')||el.value||el.textContent)
 let nodes
 try { nodes=querySelectorAllDeep(cfg.selector||'button,a,[role="button"],input[type="submit"],input[type="button"]') } catch {return {count:0}}
 const matches=nodes.filter(el=>{
 const rect=el.getBoundingClientRect(), style=getComputedStyle(el)
 // Generic check-in labels may also appear on navigation links and floating widget launchers.
 if(cfg.generic&&(el.matches('a:not([role="button"])')||style.position==='fixed'))return false
 if(!rect.width||!rect.height||style.visibility!=='visible'||style.pointerEvents==='none'||!el.checkVisibility({checkOpacity:true})||el.matches(':disabled')||el.closest('[inert],[aria-disabled="true"],[hidden]'))return false
 if(el.matches('input:not([type="submit"]):not([type="button"]),textarea,iframe,[contenteditable="true"]'))return false
 return (cfg.common?['立即签到','每日签到','确认签到','今日签到','点击签到'].includes(label(el)):!cfg.text||label(el)===clean(cfg.text))&&!cfg.exclude.some(s=>clean(s)&&label(el).includes(clean(s)))
 })
 if(matches.length!==1)return {count:matches.length}
 const el=matches[0], result={count:1,label:label(el).slice(0,80)}
 if(${commit}){
 el.scrollIntoView({block:'center',behavior:'instant'})
 const r=el.getBoundingClientRect()
 const hit=deepElementFromPoint(r.left+r.width/2,r.top+r.height/2)
 if(!el.isConnected||!hit||!(hit===el||el.contains(hit)))return {count:0}
 el.click()
 result.clicked=true
 }
 return result
 })()`
    const results = await Promise.all(
      candidates.map((f) => safeExecuteInFrame<Match>(f, script(false)))
    )
    if (results.some((r) => !r)) return { clicked: false, count: 0 }
    const count = results.reduce((sum, r) => sum + (r?.count ?? 0), 0)
    if (count > 1) return { clicked: false, count, ambiguous: true }
    if (!count) continue
    const index = results.findIndex((r) => r?.count === 1)
    if (options.inspectOnly) return { clicked: false, count, matchedLabel: results[index]?.label }
    if (options.signal?.aborted) throw new Error('CANCELLED')
    options.beforeDispatch?.()
    // Do not retry if navigation destroys the frame before delivery can be acknowledged.
    const result = await safeExecuteInFrame<Match>(candidates[index], script(true))
    if (!result) throw new Error('点击后页面已切换，结果待核实')
    return {
      clicked: !!result.clicked,
      count: result.count,
      ambiguous: result.count > 1,
      matchedLabel: result.label,
      delivery: 'dom-fallback' as const
    }
  }
  return { clicked: false, count: 0 }
}
