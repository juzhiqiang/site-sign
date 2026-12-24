import type { LearnedFastPath, SiteConfig } from './types'

type QuerySite = Pick<SiteConfig, 'siteUrl' | 'checkinUrl' | 'checkinRule' | 'steps'>

// A GET may itself be the check-in. Reject that endpoint even if parameters or fragments differ.
export function readOnlyUrl(
  site: QuerySite,
  value: string,
  learned?: LearnedFastPath,
  base = site.siteUrl
): string | undefined {
  try {
    const url = new URL(value, base)
    if (
      !value.trim() ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.origin !== new URL(site.siteUrl).origin
    )
      return
    const rule = site.checkinRule
    const page = site.checkinUrl || site.siteUrl
    const actions: string[] = []
    if (rule.mode === 'visit') actions.push(page)
    if (rule.fetchMethod === 'GET' && rule.fetchUrl) actions.push(rule.fetchUrl)
    if (learned?.method === 'GET') actions.push(learned.url)
    for (const step of site.steps ?? []) {
      if (step.type === 'fetch' && step.method === 'GET') actions.push(step.url)
    }
    const endpoint = (u: URL) => u.origin + decodeURIComponent(u.pathname).replace(/\/+$/, '')
    if (
      actions.some(
        (action) =>
          endpoint(new URL(action, page)) === endpoint(url) ||
          endpoint(new URL(action, site.siteUrl)) === endpoint(url)
      )
    )
      return
    return url.href
  } catch {
    return undefined
  }
}
