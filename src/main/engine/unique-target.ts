import { isWorkflowPage } from '../../shared/workflow-origin'
import type { WebContents } from 'electron'
import { parseIframeSelector, orderFramesForSelector } from '../../shared/selector-utils'
import {
  DOM_ELEMENT_HELPER_JS,
  SHADOW_DOM_QUERY_HELPER_JS,
  DISPATCH_DOM_CLICK_JS
} from './dom-scripts'
import { getInteractableFrames, safeExecuteInFrame } from './frame-utils'

/**
 * Strict unambiguous single-target clicker (`options.strict === true`).
 * Division of responsibilities with `dom-actions.ts`:
 * - `uniqueTarget`: enforces cross-frame uniqueness (rejects ambiguous >=2 matches), origin checks,
 *   strict opacity/inert visibility, and center hit-testing via `deepElementFromPoint`; used for
 *   check-in / pre-login / balance-pick safety where clicking a wrong element is unacceptable.
 * - `clickBySelectorOrText` (non-strict): heuristic fallback clicker for OAuth/login buttons with
 *   partial-text matching and native Electron mouse-input delivery (`sendInputEvent`).
 */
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
  blocked?: boolean
}
export async function uniqueTarget(
  wc: WebContents,
  selector?: string,
  text?: string,
  options: TargetOptions = {}
) {
  const frames = getInteractableFrames(wc).filter((frame) => {
    if (!options.allowedOrigin) return true
    return (
      isWorkflowPage(options.allowedOrigin, frame.url) &&
      isWorkflowPage(options.allowedOrigin, wc.getURL())
    )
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
 ${DOM_ELEMENT_HELPER_JS}
 ${commit ? DISPATCH_DOM_CLICK_JS : ''}
 const cfg=${config};
 if(cfg.allowedOrigin && location.origin!==cfg.allowedOrigin)return {count:0}
 const label=el=>normalizeElementText(readElementLabel(el))
 let nodes
 try { nodes=querySelectorAllDeep(cfg.selector||'button,a,[role="button"],input[type="submit"],input[type="button"]') } catch {return {count:0}}
 const matches=nodes.filter(el=>{
 const style=getComputedStyle(el)
 // Generic check-in labels may also appear on navigation links and floating widget launchers.
 if(cfg.generic&&(el.matches('a:not([role="button"])')||style.position==='fixed'))return false
 if(!isElementInteractable(el, true))return false
 if(el.matches('input:not([type="submit"]):not([type="button"]),textarea,iframe,[contenteditable="true"]'))return false
 return (cfg.common?['立即签到','每日签到','确认签到','今日签到','点击签到'].includes(label(el)):!cfg.text||label(el)===normalizeElementText(cfg.text))&&!cfg.exclude.some(s=>normalizeElementText(s)&&label(el).includes(normalizeElementText(s)))
 })
 if(matches.length!==1)return {count:matches.length}
 const el=matches[0], result={count:1,label:label(el).slice(0,80)}
 if(${!!options.inspectOnly})return result
 // Check before reserving a submission, and again in the dispatch script.
 // Keep covered matches in the count so ambiguity cannot silently disappear.
 el.scrollIntoView({block:'center',behavior:'instant'})
 const ready=()=>{
   if(!el.isConnected || !isElementInteractable(el,true))return false
   const r=el.getBoundingClientRect()
   let hit=deepElementFromPoint(r.left+r.width/2,r.top+r.height/2)
   while(hit && hit!==el) hit=hit.parentElement || hit.getRootNode().host
   return hit===el
 }
 if(!ready())return {...result,blocked:true}
 if(${commit}){
   const original=label(el)
   result.clicked=dispatchDomClick(el,()=>ready() && label(el)===original)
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
    if (results[index]?.blocked) return { clicked: false, count, blocked: true }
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
