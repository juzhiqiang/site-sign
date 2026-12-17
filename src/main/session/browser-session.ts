import { app, session, type BrowserWindow, type Cookie, type Session } from 'electron'
import { cookieBelongsToSiteHost } from '../../shared/site-utils'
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

const SAFE_WEB_PERMISSIONS = new Set(['clipboard-sanitized-write'])

export function getConfiguredBrowserSession(partition: string = SHARED_BROWSER_PARTITION): Session {
  const ses = session.fromPartition(partition)
  if (!configuredPartitions.has(partition)) {
    const cleanUa = buildCleanUserAgent(ses.getUserAgent(), process.versions.chrome)
    ses.setUserAgent(cleanUa, DEFAULT_ACCEPT_LANGUAGES)
    ses.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(SAFE_WEB_PERMISSIONS.has(permission))
    )
    ses.setPermissionCheckHandler((_contents, permission) =>
      SAFE_WEB_PERMISSIONS.has(permission)
    )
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
  await Promise.all(
    uniqueTargets.map(async (targetPartition) => {
      const targetSes = getConfiguredBrowserSession(targetPartition)
      await Promise.all(
        clearanceCookies.map(async (c) => {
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
        })
      )
    })
  )
  return replicatedCount
}

/**
 * Non-auth public site configuration keys preserved in localStorage on logout.
 * New-API / One-API / Veloera cache public `/api/status` (including `linuxdo_client_id`
 * and `github_client_id`) under `status`; nuking it causes premature OAuth clicks to
 * navigate with `client_id=undefined` -> `unauthorized_client`.
 */
const PRESERVED_PUBLIC_LOCALSTORAGE_KEYS = [
  'status',
  'system_name',
  'theme',
  'i18nextLng',
  'locale',
  'lang'
]

/**
 * Clear ONLY the target site's cookies and auth storage (preserving cf_clearance, OAuth provider
 * sessions, and public non-auth SPA config such as New-API `localStorage.status`)
 * so requireFreshLogin forces a clean re-login without breaking OAuth client_id resolution.
 */
export async function clearTargetSiteAuthCookies(
  partition: string,
  targetUrl: string,
  preserveCfClearance: boolean = true,
  activeWindow?: BrowserWindow
): Promise<number> {
  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return 0
  }

  const ses = getConfiguredBrowserSession(partition)
  // Fetch all partition cookies and filter by target site host so non-root path cookies
  // (e.g. path=/api or /auth) and subdomain cookies (e.g. api.example.com) are also cleared.
  const allCookies = await ses.cookies.get({})
  const cookies = allCookies.filter((c: Cookie) =>
    cookieBelongsToSiteHost(c.domain || '', parsed.hostname)
  )
  let removed = 0
  await Promise.all(
    cookies.map(async (c) => {
      if (preserveCfClearance && c.name === 'cf_clearance') return
      const host = (c.domain || parsed.hostname).replace(/^\./, '')
      const cookieUrl = `${c.secure ? 'https' : parsed.protocol.replace(':', '')}://${host}${c.path || '/'}`
      try {
        await ses.cookies.remove(cookieUrl, c.name)
        removed += 1
      } catch {
        // ignore individual removal errors
      }
    })
  )

  let selectivelyCleared = false
  if (activeWindow && !activeWindow.isDestroyed()) {
    try {
      const currentOrigin = new URL(activeWindow.webContents.getURL()).origin
      if (currentOrigin === parsed.origin) {
        selectivelyCleared = await activeWindow.webContents.executeJavaScript(
          `(() => {
            try {
              const keep = new Set(${JSON.stringify(PRESERVED_PUBLIC_LOCALSTORAGE_KEYS)});
              for (const key of Object.keys(window.localStorage)) {
                if (!keep.has(key)) {
                  window.localStorage.removeItem(key);
                }
              }
              window.sessionStorage.clear();
              return true;
            } catch {
              return false;
            }
          })()`,
          true
        )
      }
    } catch {
      selectivelyCleared = false
    }
  }

  if (!selectivelyCleared) {
    try {
      await ses.clearStorageData({
        origin: parsed.origin,
        storages: ['localstorage']
      })
    } catch {
      // ignore if origin storage not present
    }
  }
  try {
    await ses.clearStorageData({
      origin: parsed.origin,
      storages: ['indexdb']
    })
  } catch {
    // ignore if indexdb not present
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
  await Promise.all(
    [...partitions].map(async (partition) => {
      const ses = getConfiguredBrowserSession(partition)
      if (scope === 'cookies') {
        await ses.clearStorageData({ storages: ['cookies'] })
      } else {
        await ses.clearCache()
        await ses.clearStorageData({
          storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
        })
      }
    })
  )
}
