import { resolveSameOriginHttpUrl } from './site-utils'
import type { SiteUpsertInput } from './types'

/** Keep a stable same-origin page or hash route, never OAuth codes and query credentials. */
export function lessonUrl(value: string, siteUrl: string) {
  const url = resolveSameOriginHttpUrl(value, siteUrl)
  if (!url) return
  url.search = ''
  url.hash = /^#\/[^/]/.test(url.hash) ? url.hash.split(/[?&]/)[0] : ''
  return url.href
}
export function guidedSite(input: string, name: string): SiteUpsertInput {
  const address = input.trim()
  const full = /^[a-z][a-z\d+.-]*:/i.test(address) ? address : 'https://' + address
  const siteUrl = lessonUrl(full, full)
  if (!siteUrl) throw new Error('请输入有效的 HTTP 或 HTTPS 网址，不能包含账号密码')
  return {
    name: name.trim() || new URL(siteUrl).hostname,
    siteUrl,
    enabled: true,
    autoCheckin: false,
    authType: 'session',
    sessionScope: 'isolated',
    loginRule: {},
    checkinRule: {
      mode: 'manual',
      successKeywords: [],
      alreadySignedKeywords: [],
      failureKeywords: ['签到失败', '领取失败', '操作失败']
    }
  }
}
