import type { IdentityProvider, SiteAccount, SiteConfig } from './types'

export const SHARED_BROWSER_PARTITION = 'persist:sitesign-browser'
export const LINUXDO_BROWSER_PARTITION = 'persist:sitesign-linuxdo'
export const GITHUB_BROWSER_PARTITION = 'persist:sitesign-github'
export const DEFAULT_ACCEPT_LANGUAGES = 'zh-CN,zh,en-US,en'

export function getPartitionForProvider(provider: IdentityProvider): string {
  return provider === 'linuxdo' ? LINUXDO_BROWSER_PARTITION : GITHUB_BROWSER_PARTITION
}

export function buildCleanUserAgent(rawUa: string, chromeVersionInput?: string): string {
  const rawChrome = chromeVersionInput || '136.0.0.0'
  const majorChrome = rawChrome.split('.')[0] || '136'
  const reducedChrome = `${majorChrome}.0.0.0`

  if (!rawUa) {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${reducedChrome} Safari/537.36`
  }

  return rawUa
    .replace(/\sElectron\/[\d.]+/gi, '')
    .replace(/\ssite-sign\/[\d.]+/gi, '')
    .replace(/Chrome\/(\d+)\.[\d.]+/i, 'Chrome/$1.0.0.0')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function getPartitionForSite(
  site?: Pick<SiteConfig, 'id' | 'authType' | 'sessionScope' | 'partition'>,
  account?: Pick<SiteAccount, 'id' | 'authType' | 'partition'>
): string {
  if (account?.partition?.trim()) {
    return account.partition.trim()
  }
  if (account) {
    if (account.authType === 'linuxdo') return LINUXDO_BROWSER_PARTITION
    if (account.authType === 'github') return GITHUB_BROWSER_PARTITION
    return `persist:sitesign-acct-${account.id}`
  }
  if (site?.partition?.trim()) {
    return site.partition.trim()
  }
  if (!site) return SHARED_BROWSER_PARTITION
  if (site.authType === 'linuxdo') return LINUXDO_BROWSER_PARTITION
  if (site.authType === 'github') return GITHUB_BROWSER_PARTITION
  if (site.sessionScope === 'isolated') {
    return `persist:sitesign-site-${site.id}`
  }
  return SHARED_BROWSER_PARTITION
}
