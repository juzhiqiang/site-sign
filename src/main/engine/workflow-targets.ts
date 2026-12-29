import type { WebContents } from 'electron'
import { splitIframeSelector } from '../../shared/selector-utils'
import { checksText, type WorkflowStep } from '../../shared/workflows'
import { isWorkflowPage, workflowOriginError } from '../../shared/workflow-origin'
import { getInteractableFrames, safeExecuteInFrame, type ExecutableFrame } from './frame-utils'
import {
  DOM_ELEMENT_HELPER_JS,
  SHADOW_DOM_QUERY_HELPER_JS,
  WORKFLOW_FRAME_PATH_JS,
  DISPATCH_DOM_CLICK_JS
} from './dom-scripts'
import {
  CLEAR_HIGHLIGHT_SCRIPT,
  HIGHLIGHT_MATCHES_JS,
  EMBEDDED_ISOLATED_WORLD_ID
} from './embedded-browser-scripts'
import { withRequestDeadline } from './page-fetch'

interface FrameMatch {
  visible: number
  count: number
  text?: string
  excluded?: boolean
  invalid?: boolean
  blocked?: boolean
}

export interface WorkflowMatches {
  count: number
  complete: boolean
  scoped: boolean
  ambiguousScope: boolean
  summary: string
  frame?: ExecutableFrame
  text?: string
  blocked?: boolean
}

// The frame can navigate or be hidden between discovery and dispatch. Re-evaluate
// the full live ancestry and the selector in both passes, including for edits.
const SCOPE_JS = `
const visible = el => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true});
};
const chain = workflowFramePath();
const excluded = {excluded:true,visible:0,count:0};
if (!chain || chain.some(f => !visible(f.owner))) return excluded;
const rules = cfg.frames;
if ((cfg.exact && chain.length !== rules.length) || chain.length < rules.length) return excluded;
for (let i = 0; i < rules.length; i++) {
  const {css,attr,op,value} = rules[i];
  const {owner,path,name} = chain[chain.length - rules.length + i];
  if (!owner.matches(css)) return excluded;
  if (!attr) continue;
  const actual = attr === 'name' ? name : (value.startsWith('/') ? path : location.origin + path);
  const ok = op === '*' ? actual.includes(value) : op === '^' ? actual.startsWith(value) :
    op === '$' ? actual.endsWith(value) : actual === value;
  if (!ok) return excluded;
}
`

const STATE_JS = `
const normalize = value => value.replace(/\\s+/g,' ').trim();
const state = el => {
  const text = el instanceof HTMLInputElement
    ? (el.type === 'password' ? '' : el.value)
    : (el.innerText ?? el.textContent ?? '');
  const label = el.getAttribute('aria-label') || el.getAttribute('title') || '';
  return [text.trim(),label].filter(Boolean).join(' ').slice(0,2048);
};
`

// A point inside a visible child document may still be covered in its parent.
const CLICK_JS = `
const ready = el => {
  if (!clickReady(el)) return false;
  const rect = el.getBoundingClientRect();
  let x=rect.left + rect.width/2, y=rect.top + rect.height/2;
  for (let i=chain.length-1; i>=0; i--) {
    const frame=chain[i].owner;
    const box=frame.getBoundingClientRect();
    x=box.left + (frame.clientLeft+x) * box.width/frame.offsetWidth;
    y=box.top + (frame.clientTop+y) * box.height/frame.offsetHeight;
    if (!visible(frame) || deepElementFromPoint(x,y,frame.ownerDocument) !== frame) return false;
  }
  return true;
};
el.scrollIntoView({block:'center',behavior:'instant'});
if (!ready(el)) return {...result,blocked:true};
`

const DELIVER_CLICK_JS = `
${DISPATCH_DOM_CLICK_JS}
const original = normalizeElementText(readElementLabel(el));
return dispatchDomClick(el,()=>ready(el) && normalizeElementText(readElementLabel(el))===original);
`

function pageLabel(frame: ExecutableFrame) {
  return frame.isMainFrame ? '主页面' : '嵌入页 ' + frame.id
}

export function workflowTarget(
  wc: WebContents,
  siteUrl: string,
  step: WorkflowStep,
  signal?: AbortSignal,
  deadline = Date.now() + 6000
) {
  const origin = new URL(siteUrl).origin
  const { frames, innerSelector } = splitIframeSelector(step.selector)
  const exact = step.frameScope === 'exact'
  const clicking = step.action === 'click' || step.action === 'submit'
  const read = step.action === 'extract' || step.action === 'balance'
  const config = JSON.stringify({
    origin,
    deadline,
    frames,
    exact,
    selector: innerSelector,
    text: checksText(step.action) ? step.text?.trim() : undefined
  })
  // Only supply the requested state predicate to the page. Never include input
  // values in inspection or return page text for diagnostic and status checks.
  const script = (body: string, preview = false) => `(() => {
    const cfg = ${config};
    if (location.origin !== cfg.origin || Date.now() >= cfg.deadline) return;
    ${preview ? CLEAR_HIGHLIGHT_SCRIPT + ';' : ''}
    ${WORKFLOW_FRAME_PATH_JS}
    ${SCOPE_JS}
    ${SHADOW_DOM_QUERY_HELPER_JS}
    ${STATE_JS}
    ${clicking ? DOM_ELEMENT_HELPER_JS : ''}
    try {
      for (const part of cfg.selector.split('>>>')) document.querySelector(part.trim());
    } catch {return {invalid:true};}
    const nodes = querySelectorAllDeep(cfg.selector).filter(el=>visible(el) && !el.closest('[data-sitesign-highlight="1"]'));
    const matches = ${clicking ? 'nodes.filter(isStrictClickTarget)' : 'cfg.text ? nodes.filter(el => normalize(state(el)).includes(normalize(cfg.text))) : nodes'};
    const result = {visible:nodes.length, count:matches.length};
    ${body}
    return result;
  })()`
  const uniqueTarget = `
    if (matches.length !== 1) return result;
    const el = matches[0];
    ${clicking ? CLICK_JS : ''}
  `
  const probe = script(uniqueTarget + (read ? 'result.text = state(el);' : ''))
  const highlight = (frame: ExecutableFrame) =>
    script(
      `
    ${HIGHLIGHT_MATCHES_JS}
    highlightMatches(matches, ${JSON.stringify(pageLabel(frame) + ' ')});
  `,
      true
    )
  // A navigation can destroy a frame without settling its executeJavaScript promise.
  // Bound each read so a replacement can be discovered, and never replay a dispatch.
  const dispatch = async (frame: ExecutableFrame, beforeDispatch: () => void, edit = '') => {
    const code = script(uniqueTarget + (clicking ? DELIVER_CLICK_JS : edit))
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw Error('等待超时，未执行操作')
    beforeDispatch()
    try {
      return await withRequestDeadline(
        () =>
          !clicking && frame.isMainFrame
            ? wc
                .executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], true)
                .catch(() => false)
            : safeExecuteInFrame(frame, code),
        signal,
        remaining
      )
    } catch (error) {
      if (error instanceof Error && error.message === 'REQUEST_TIMEOUT')
        throw Error('操作后页面未响应，结果待核实', { cause: error })
      throw error
    }
  }
  const inspect = async (preview = false): Promise<WorkflowMatches> => {
    const originError = workflowOriginError(siteUrl, wc.getURL())
    if (originError) throw Error(originError)
    const candidates = getInteractableFrames(wc).filter(
      (f) =>
        isWorkflowPage(siteUrl, f.url) &&
        (preview || (frames.length ? !f.isMainFrame : !exact || f.isMainFrame))
    )
    const remaining = Math.max(0, deadline - Date.now())
    const results = await withRequestDeadline(
      () =>
        Promise.all(
          candidates.map((frame) =>
            safeExecuteInFrame<FrameMatch>(frame, preview ? highlight(frame) : probe)
          )
        ),
      signal,
      preview ? remaining : Math.min(remaining, 1000)
    ).catch((error) => {
      if (error instanceof Error && error.message === 'REQUEST_TIMEOUT') return undefined
      throw error
    })
    if (!results)
      return {
        count: 0,
        complete: false,
        scoped: false,
        ambiguousScope: false,
        summary: '页面未响应，请检查嵌入页是否已加载'
      }
    if (results.some((r) => r?.invalid)) throw Error('元素定位规则无效')
    let visible = 0,
      count = 0,
      pageCount = 0
    const details: string[] = []
    let index = -1
    for (const [i, r] of results.entries()) {
      if (!r || r.excluded) continue
      pageCount++
      visible += r.visible
      count += r.count
      if (r.count) index = i
      if (r.visible || (exact && frames.length)) {
        details.push(pageLabel(candidates[i]) + ' 符合 ' + r.count + '/' + r.visible)
      }
    }
    const complete =
      results.every(Boolean) && !wc.isLoadingMainFrame() && isWorkflowPage(siteUrl, wc.getURL())
    const scoped = pageCount > 0
    const ambiguousScope =
      pageCount > 1 && frames.some((f) => exact || f.attr || f.css !== 'iframe')
    const unique = count === 1 && complete && !ambiguousScope ? results[index] : undefined
    const summary = !complete
      ? '页面正在变化，请稍后检查'
      : !scoped && frames.length
        ? '未找到指定的可见嵌入页'
        : (ambiguousScope ? '嵌入页不唯一，匹配 ' + pageCount + ' 页。' : '') +
          '可见 ' +
          visible +
          '，符合 ' +
          count +
          (details.length
            ? '（' + details.slice(0, 6).join('，') + (details.length > 6 ? ' 等' : '') + '）'
            : '')
    return {
      count,
      complete,
      scoped,
      ambiguousScope,
      summary,
      frame: unique ? candidates[index] : undefined,
      text: unique?.text,
      blocked: unique?.blocked
    }
  }
  return { inspect, dispatch }
}
