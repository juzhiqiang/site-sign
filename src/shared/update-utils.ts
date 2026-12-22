import type { UpdateAssetInfo } from './types'

export const GITHUB_REPO_OWNER = 'juzhiqiang'
export const GITHUB_REPO_NAME = 'site-sign'
export const GITHUB_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases`

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export function parseSemver(raw: string): ParsedSemver | null {
  const m = (raw || '').trim().match(SEMVER_RE)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.').filter(Boolean) : []
  }
}

export function normalizeVersionString(raw: string): string {
  const clean = (raw || '').trim()
  return clean.replace(/^v/i, '')
}

/**
 * Standard SemVer 2.0.0 comparison. Returns > 0 when a > b, < 0 when a < b, 0 when equal.
 */
export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw)
  const b = parseSemver(bRaw)
  if (!a || !b) return 0
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1

  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const ai = a.prerelease[i]
    const bi = b.prerelease[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) return Number(ai) - Number(bi)
    if (aNum !== bNum) return aNum ? -1 : 1
    return ai < bi ? -1 : 1
  }
  return 0
}

export function isNewerVersion(candidate: string, current: string): boolean {
  if (!parseSemver(candidate) || !parseSemver(current)) return false
  return compareSemver(candidate, current) > 0
}

/**
 * Returns true if there could be intermediate stable releases strictly between
 * `currentVersion` and `latestVersion` (returns false for adjacent single-patch bumps like 1.8.3 -> 1.8.4).
 */
export function hasPotentialIntermediateReleases(
  currentVersion: string,
  latestVersion: string
): boolean {
  const cur = parseSemver(currentVersion)
  const lat = parseSemver(latestVersion)
  if (!cur || !lat || compareSemver(latestVersion, currentVersion) <= 0) return false
  if (
    cur.major === lat.major &&
    cur.minor === lat.minor &&
    lat.patch === cur.patch + 1 &&
    cur.prerelease.length === 0 &&
    lat.prerelease.length === 0
  ) {
    return false
  }
  return true
}

/**
 * Derives the GitHub Releases list endpoint (`/releases?per_page=30`) from a `/releases/latest` URL.
 */
export function deriveReleasesListApiUrl(latestApiUrl: string): string | null {
  try {
    const parsed = new URL((latestApiUrl || '').trim())
    if (!/\/releases\/latest\/?$/i.test(parsed.pathname)) return null
    parsed.pathname = parsed.pathname.replace(/\/releases\/latest\/?$/i, '/releases')
    parsed.searchParams.set('per_page', '30')
    return parsed.toString()
  } catch {
    return null
  }
}

const SITESIGN_INSTALLER_RE =
  /^sitesign-v?(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|preview|next|canary)(?:\.[0-9a-z]+)*)?)(?:[-._].*)?\.(?:exe|dmg|appimage|deb)$/i

/**
 * Extracts the SemVer version only from recognized SiteSign desktop installer filenames
 * (e.g. SiteSign-1.7.1-win-x64-setup.exe). Returns null for any data/config/unrelated file.
 */
export function extractInstallerVersionFromFileName(fileName: string): string | null {
  const trimmed = (fileName || '').trim()
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) return null
  const match = trimmed.match(SITESIGN_INSTALLER_RE)
  if (!match) return null
  const version = match[1]
  return parseSemver(version) ? version : null
}

const TRUSTED_UPDATE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export function isTrustedUpdateUrl(rawUrl: string, allowLoopback: boolean = false): boolean {
  try {
    const parsed = new URL((rawUrl || '').trim())
    const host = parsed.hostname.toLowerCase()
    if (parsed.protocol === 'https:') {
      return TRUSTED_UPDATE_HOSTS.has(host) || host.endsWith('.githubusercontent.com')
    }
    if (
      allowLoopback &&
      parsed.protocol === 'http:' &&
      (host === '127.0.0.1' || host === 'localhost')
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export interface GithubReleaseAssetLike {
  name: string
  browser_download_url: string
  size?: number
}

function classifyAssetKind(name: string): UpdateAssetInfo['kind'] {
  const lower = name.toLowerCase()
  if (lower.endsWith('.exe')) {
    return lower.includes('portable') ? 'portable' : 'nsis'
  }
  if (lower.endsWith('.dmg')) return 'dmg'
  if (lower.endsWith('.appimage')) return 'appimage'
  if (lower.endsWith('.deb')) return 'deb'
  return 'other'
}

export function selectReleaseAssetForPlatform(
  assets: GithubReleaseAssetLike[],
  env: {
    platform: string
    arch: string
    isPortableWin?: boolean
    allowLoopback?: boolean
  }
): UpdateAssetInfo | undefined {
  const safeAssets = assets.filter(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      typeof a.browser_download_url === 'string' &&
      isTrustedUpdateUrl(a.browser_download_url, Boolean(env.allowLoopback))
  )
  if (safeAssets.length === 0) return undefined

  const toInfo = (a: GithubReleaseAssetLike): UpdateAssetInfo => ({
    name: a.name,
    downloadUrl: a.browser_download_url,
    size: typeof a.size === 'number' && Number.isFinite(a.size) ? Math.max(0, a.size) : 0,
    kind: classifyAssetKind(a.name)
  })

  const findBy = (pred: (lowerName: string) => boolean): UpdateAssetInfo | undefined => {
    const hit = safeAssets.find((a) => pred(a.name.toLowerCase()))
    return hit ? toInfo(hit) : undefined
  }

  const arch = (env.arch || 'x64').toLowerCase()

  if (env.platform === 'win32') {
    if (env.isPortableWin) {
      return (
        findBy((n) => n.endsWith('.exe') && n.includes('portable') && n.includes(arch)) ??
        findBy((n) => n.endsWith('.exe') && n.includes('portable')) ??
        findBy((n) => n.endsWith('.exe') && n.includes('setup')) ??
        findBy((n) => n.endsWith('.exe'))
      )
    }
    return (
      findBy((n) => n.endsWith('.exe') && n.includes('setup') && n.includes(arch)) ??
      findBy((n) => n.endsWith('.exe') && n.includes('setup')) ??
      findBy((n) => n.endsWith('.exe') && !n.includes('portable')) ??
      findBy((n) => n.endsWith('.exe'))
    )
  }

  if (env.platform === 'darwin') {
    return (
      findBy((n) => n.endsWith('.dmg') && n.includes(arch)) ??
      findBy((n) => n.endsWith('.dmg'))
    )
  }

  if (env.platform === 'linux') {
    const linuxArchTags = arch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'amd64', 'x86_64']
    const hasArch = (n: string): boolean => linuxArchTags.some((tag) => n.includes(tag))
    return (
      findBy((n) => n.endsWith('.appimage') && hasArch(n)) ??
      findBy((n) => n.endsWith('.appimage')) ??
      findBy((n) => n.endsWith('.deb') && hasArch(n)) ??
      findBy((n) => n.endsWith('.deb'))
    )
  }

  return undefined
}

export function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Clean release notes text for safe plain-text rendering in the desktop UI
 * (normalizes line endings and strips typographic em-dashes per UI typography rules).
 */
export function sanitizeReleaseNotes(raw?: string): string {
  if (!raw) return ''
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/—/g, '-')
    .replace(/ – /g, ' - ')
    .trim()
    .slice(0, 4000)
}
