import { app, session, type Cookie, type Session } from 'electron'
import {
  buildCleanUserAgent,
  DEFAULT_ACCEPT_LANGUAGES,
  getPartitionForProvider,
  getPartitionForSite,
  GITHUB_BROWSER_PARTITION,
  LINUXDO_BROWSER_PARTITION,
  SHARED_BROWSER_PARTITION
} from '../../shared/session-utils'

export {
  buildCleanUserAgent,
  DEFAULT_ACCEPT_LANGUAGES,
  getPartitionForProvider,
  getPartitionForSite,
  GITHUB_BROWSER_PARTITION,
  LINUXDO_BROWSER_PARTITION,
  SHARED_BROWSER_PARTITION
}

const configuredPartitions = new Set<string>()
let globalUaConfigured = false

export function configureGlobalBrowserIdentity(): void {
  if (globalUaConfigured) return
  globalUaConfigured = true
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
  app.userAgentFallback = buildCleanUserAgent(app.userAgentFallback, process.versions.chrome)

  // Disable non-proxied WebRTC UDP/STUN probing across all windows and WebContentsViews
  // to eliminate Chromium p2p/socket_manager -105 (stun1.l.google.com) log spam and prevent local IP leaks.
  app.on('web-contents-created', (_event, contents) => {
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  })
}

export function getConfiguredBrowserSession(partition: string = SHARED_BROWSER_PARTITION): Session {
  const ses = session.fromPartition(partition)
  if (!configuredPartitions.has(partition)) {
    const cleanUa = buildCleanUserAgent(ses.getUserAgent(), process.versions.chrome)
    ses.setUserAgent(cleanUa, DEFAULT_ACCEPT_LANGUAGES)
    configuredPartitions.add(partition)
  }
  return ses
}

export function getKnownPartitions(): string[] {
  return [
    ...new Set([
      SHARED_BROWSER_PARTITION,
      LINUXDO_BROWSER_PARTITION,
      GITHUB_BROWSER_PARTITION,
      ...configuredPartitions
    ])
  ]
}

/**
 * Replicate cf_clearance cookies from a solved partition to other partitions
 * sharing the same host + IP + UA, avoiding redundant Cloudflare verification across accounts.
 */
export async function replicateCfClearance(
  sourcePartition: string,
  targetPartitions: string[],
  targetUrl: string
): Promise<number> {
  const uniqueTargets = [...new Set(targetPartitions)].filter((p) => p && p !== sourcePartition)
  if (uniqueTargets.length === 0) return 0

  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return 0
  }

  const sourceSes = getConfiguredBrowserSession(sourcePartition)
  const allCookies = await sourceSes.cookies.get({ url: parsed.origin })
  const clearanceCookies = allCookies.filter(
    (c: Cookie) => c.name === 'cf_clearance' && Boolean(c.value)
  )
  if (clearanceCookies.length === 0) return 0

  let replicatedCount = 0
  for (const targetPartition of uniqueTargets) {
    const targetSes = getConfiguredBrowserSession(targetPartition)
    for (const c of clearanceCookies) {
      try {
        await targetSes.cookies.set({
          url: parsed.origin,
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          secure: c.secure,
          httpOnly: c.httpOnly,
          expirationDate: c.expirationDate,
          sameSite: c.sameSite
        })
        replicatedCount += 1
      } catch {
        // ignore individual cookie replication errors
      }
    }
  }
  return replicatedCount
}

/**
 * Clear ONLY the target site's cookies and origin storage (preserving cf_clearance & OAuth provider sessions)
 * so requireFreshLogin forces a clean re-login without invalidating Linux.do / GitHub sessions.
 */
export async function clearTargetSiteAuthCookies(
  partition: string,
  targetUrl: string,
  preserveCfClearance: boolean = true
): Promise<number> {
  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return 0
  }

  const ses = getConfiguredBrowserSession(partition)
  const cookies = await ses.cookies.get({ url: parsed.origin })
  let removed = 0
  for (const c of cookies) {
    if (preserveCfClearance && c.name === 'cf_clearance') continue
    const host = (c.domain || parsed.hostname).replace(/^\./, '')
    const cookieUrl = `${c.secure ? 'https' : parsed.protocol.replace(':', '')}://${host}${c.path || '/'}`
    try {
      await ses.cookies.remove(cookieUrl, c.name)
      removed += 1
    } catch {
      // ignore individual removal errors
    }
  }
  try {
    await ses.clearStorageData({
      origin: parsed.origin,
      storages: ['localstorage']
    })
  } catch {
    // ignore if origin storage not present
  }
  return removed
}

export async function clearBrowserSessionData(
  scope: 'all' | 'cookies',
  extraPartitions: string[] = []
): Promise<void> {
  const partitions = new Set<string>([
    ...getKnownPartitions(),
    ...extraPartitions.filter((p) => typeof p === 'string' && p.trim().length > 0)
  ])
  for (const partition of partitions) {
    const ses = getConfiguredBrowserSession(partition)
    if (scope === 'cookies') {
      await ses.clearStorageData({ storages: ['cookies'] })
    } else {
      await ses.clearCache()
      await ses.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
      })
    }
  }
}
