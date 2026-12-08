import type { SiteSignApi } from '../shared/ipc'

declare global {
  interface Window {
    siteSignApi: SiteSignApi
  }
}

export {}
