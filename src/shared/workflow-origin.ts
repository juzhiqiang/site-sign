import { resolveSameOriginHttpUrl } from './site-utils'
import type { WorkflowSet } from './workflows'

export function isWorkflowPage(siteUrl: string, pageUrl: string): boolean {
  // Unlike goto steps, a live document must already have an absolute URL.
  return URL.canParse(pageUrl) && !!resolveSameOriginHttpUrl(pageUrl, siteUrl)
}

export function workflowOriginError(siteUrl: string, pageUrl: string): string | undefined {
  if (isWorkflowPage(siteUrl, pageUrl)) return
  const page = resolveSameOriginHttpUrl(pageUrl, pageUrl)
  const actual = page?.origin ?? '不是可执行的 HTTP(S) 页面'
  return `配置站点 ${new URL(siteUrl).origin}，当前页面 ${actual}。请在流程编辑器核对站点地址`
}

// This only decides whether to offer a change. It never grants access to the page.
export function canUpdateWorkflowOrigin(siteUrl: string, targetOrigin: string): boolean {
  const site = resolveSameOriginHttpUrl(siteUrl, siteUrl)
  const target = resolveSameOriginHttpUrl(targetOrigin, targetOrigin)
  if (!site || !target || target.origin !== targetOrigin || target.origin === site.origin)
    return false
  if (site.protocol === 'https:' && target.protocol !== 'https:') return false
  const host = target.hostname
  return (
    host === site.hostname ||
    host === 'www.' + site.hostname ||
    (host.includes('.') && site.hostname.slice(site.hostname.indexOf('.') + 1) === host)
  )
}

// Only rebase URLs already configured by the user. Never persist a redirect query or fragment.
export function rebaseSiteUrl(raw: string, siteUrl: string, origin: string): string {
  const url = resolveSameOriginHttpUrl(raw, siteUrl)
  if (!url || !(raw.trim().startsWith('//') || URL.canParse(raw))) return raw
  return origin + url.href.slice(url.origin.length)
}

export function rebaseWorkflow(set: WorkflowSet, siteUrl: string, origin: string): WorkflowSet {
  const copy = structuredClone(set)
  for (const list of [copy.login, copy.checkin, copy.balance]) {
    for (const step of list) {
      if (step.action === 'goto' && step.url) step.url = rebaseSiteUrl(step.url, siteUrl, origin)
    }
  }
  return copy
}
