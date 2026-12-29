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
  popupParent?: { depth: number; children: number }
}

export interface WorkflowMatches {
  count: number
  scope: 'present' | 'missing' | 'ambiguous' | 'unknown'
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
const rules = cfg.popup ? cfg.frames.slice(0,chain.length) : cfg.frames;
if ((cfg.exact && chain.length !== rules.length) || chain.length < rules.length) return excluded;
const matchesFrame = ({css,attr,op,value}, {owner,path,name}) => {
  if (!owner.matches(css)) return false;
  if (!attr) return true;
  const actual = attr === 'name' ? name : (value.startsWith('/') ? path : location.origin + path);
  return op === '*' ? actual.includes(value) : op === '^' ? actual.startsWith(value) :
    op === '$' ? actual.endsWith(value) : actual === value;
};
if (!rules.every((rule,i) => matchesFrame(rule,chain[chain.length - rules.length + i]))) return excluded;
`

// A missing WebFrameMain is not proof that a popup is closed. Each parent in the
// exact path reports its visible containers. Only the target frame reads the marker.
const POPUP_PARENT_JS = `
if (document.readyState === 'loading' || !document.body) return;
if (chain.length < cfg.frames.length) {
  const rule = cfg.frames[chain.length];
  const children = querySelectorAllDeep(rule.css, document, {maxAgeMs:0}).filter(owner => {
    if (!visible(owner)) return false;
    if (!rule.attr) return true;
    const child = owner.contentDocument;
    if (child && child.location.origin === cfg.origin &&
        matchesFrame(rule,{owner,path:child.location.pathname,name:child.defaultView.name})) return true;
    // A loading, inaccessible or redirected container may still be the requested
    // one. Its declared identity can veto a miss, never establish a positive match.
    if (rule.attr === 'src' && !owner.getAttribute('src')) return !child || child.location.origin !== cfg.origin;
    return matchesFrame(rule,{owner,path:new URL(owner.src || 'about:blank').pathname,name:owner.name});
  }).length;
  return {...excluded,popupParent:{depth:chain.length,children}};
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

// Require a continuous path from the main page. Conflicting observations during
// a mount or navigation must be polled again, never treated as a closed dialog.
function popupScope(
  results: (FrameMatch | undefined)[],
  depth: number,
  pages: number
): WorkflowMatches['scope'] {
  const parents = results.flatMap((result) => result?.popupParent ?? [])
  parents.sort((a, b) => a.depth - b.depth)
  for (let i = 0; i < depth; i++) {
    const parent = parents[i]
    if (parent?.depth !== i) return 'unknown'
    if (parent.children > 1) return 'ambiguous'
    if (parent.children === 0)
      return parents.length === i + 1 && pages === 0 ? 'missing' : 'unknown'
  }
  if (parents.length !== depth || pages === 0) return 'unknown'
  return pages === 1 ? 'present' : 'ambiguous'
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
  const popup = step.action === 'branch' && step.condition === 'popup'
  const exact = popup || step.frameScope === 'exact'
  const clicking = step.action === 'click' || step.action === 'submit'
  const read = step.action === 'extract' || step.action === 'balance'
  const config = JSON.stringify({
    origin,
    deadline,
    frames,
    exact,
    popup,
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
    try {
      const empty = document.createDocumentFragment();
      for (const part of cfg.selector.split('>>>')) empty.querySelector(part.trim());
      if (cfg.popup) for (const rule of cfg.frames) empty.querySelector(rule.css);
    } catch {return {invalid:true};}
    ${popup ? POPUP_PARENT_JS : ''}
    ${STATE_JS}
    ${clicking ? DOM_ELEMENT_HELPER_JS : ''}
    // After an opener runs, a new shadow host can appear between polls. Bound
    // cached roots to two polling intervals and the remaining step budget.
    const maxAgeMs = cfg.popup ? 0 : Math.min(240, cfg.deadline - Date.now());
    const nodes = querySelectorAllDeep(cfg.selector, document, {maxAgeMs})
      .filter(el=>visible(el) && !el.closest('[data-sitesign-highlight="1"]'));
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
        (preview || (frames.length ? popup || !f.isMainFrame : !exact || f.isMainFrame))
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
        scope: 'unknown',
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
    let scope: WorkflowMatches['scope']
    if (results.some((r) => !r) || wc.isLoadingMainFrame() || !isWorkflowPage(siteUrl, wc.getURL()))
      scope = 'unknown'
    else if (popup) scope = popupScope(results, frames.length, pageCount)
    else if (pageCount > 1 && frames.some((f) => exact || f.attr || f.css !== 'iframe'))
      scope = 'ambiguous'
    else scope = pageCount ? 'present' : 'missing'
    const unique = count === 1 && scope === 'present' ? results[index] : undefined
    let summary =
      '可见 ' +
      visible +
      '，符合 ' +
      count +
      (details.length
        ? '（' + details.slice(0, 6).join('，') + (details.length > 6 ? ' 等' : '') + '）'
        : '')
    if (scope === 'unknown')
      summary = popup ? '无法确认弹窗状态，请检查页面是否已加载且同源' : '页面正在变化，请稍后检查'
    else if (scope === 'ambiguous')
      summary = popup
        ? '嵌入页不唯一，弹窗路径匹配到多个页面'
        : '嵌入页不唯一，匹配 ' + pageCount + ' 页。' + summary
    else if (popup)
      summary =
        (count ? '弹窗已出现，' : visible ? '弹窗标识文字未匹配，' : '弹窗未出现，') + summary
    else if (scope === 'missing' && frames.length) summary = '未找到指定的可见嵌入页'
    return {
      count,
      scope,
      summary,
      frame: unique ? candidates[index] : undefined,
      text: unique?.text,
      blocked: unique?.blocked
    }
  }
  return { inspect, dispatch }
}
