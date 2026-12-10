const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/**
 * Parse a SemVer string (with optional leading `v`).
 * Returns null if the input is not a valid SemVer 2.0.0 version (ignoring build metadata).
 */
export function parseSemver(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const match = SEMVER_RE.exec(trimmed)
  if (!match) return null

  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const prereleaseRaw = match[4]
  const prerelease = prereleaseRaw ? prereleaseRaw.split('.') : []

  // Reject empty prerelease identifiers like "1.0.0-alpha..1"
  if (prerelease.some((part) => part.length === 0)) {
    return null
  }

  return {
    raw: trimmed,
    version: `${major}.${minor}.${patch}${prereleaseRaw ? `-${prereleaseRaw}` : ''}`,
    major,
    minor,
    patch,
    prerelease
  }
}

function comparePrerelease(aParts, bParts) {
  const aIsRelease = aParts.length === 0
  const bIsRelease = bParts.length === 0
  if (aIsRelease && bIsRelease) return 0
  if (aIsRelease) return 1
  if (bIsRelease) return -1

  const len = Math.max(aParts.length, bParts.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= aParts.length) return -1
    if (i >= bParts.length) return 1
    const a = aParts[i]
    const b = bParts[i]
    if (a === b) continue

    const aNum = /^\d+$/.test(a)
    const bNum = /^\d+$/.test(b)
    if (aNum && bNum) {
      const diff = Number(a) - Number(b)
      if (diff !== 0) return diff
      continue
    }
    if (aNum) return -1
    if (bNum) return 1
    return a < b ? -1 : 1
  }
  return 0
}

/**
 * Compare two SemVer version strings.
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareSemver(a, b) {
  const parsedA = typeof a === 'string' ? parseSemver(a) : a
  const parsedB = typeof b === 'string' ? parseSemver(b) : b
  if (!parsedA || !parsedB) {
    throw new Error(`Invalid semver comparison: "${String(a)}" vs "${String(b)}"`)
  }
  if (parsedA.major !== parsedB.major) return parsedA.major - parsedB.major
  if (parsedA.minor !== parsedB.minor) return parsedA.minor - parsedB.minor
  if (parsedA.patch !== parsedB.patch) return parsedA.patch - parsedB.patch
  return comparePrerelease(parsedA.prerelease, parsedB.prerelease)
}

/**
 * Decide whether the current package.json version qualifies as a brand-new release version.
 *
 * Rules:
 * 1. packageVersion must be a valid SemVer string.
 * 2. Tag `v<version>` (or `<version>`) must NOT already exist in existingTags.
 * 3. If SemVer tags already exist, packageVersion must be strictly greater than the highest existing tag.
 */
export function evaluateReleaseEligibility(packageVersion, existingTags = []) {
  const parsed = parseSemver(packageVersion)
  if (!parsed) {
    return {
      shouldRelease: false,
      version: String(packageVersion ?? '').trim(),
      tag: '',
      isPrerelease: false,
      latestTag: '',
      reason: `package.json 版本号 "${String(packageVersion ?? '')}" 不是合法的 SemVer 格式，跳过打包。`
    }
  }

  const targetTag = `v${parsed.version}`
  const isPrerelease = parsed.prerelease.length > 0

  const parsedTags = []
  let exactCollision = false

  for (const rawTag of existingTags) {
    const tag = String(rawTag ?? '').trim()
    if (!tag) continue
    if (tag === targetTag || tag === parsed.version) {
      exactCollision = true
    }
    const parsedTag = parseSemver(tag)
    if (parsedTag) {
      if (parsedTag.version === parsed.version) {
        exactCollision = true
      }
      parsedTags.push({ tag, parsed: parsedTag })
    }
  }

  parsedTags.sort((left, right) => compareSemver(right.parsed, left.parsed))
  const latest = parsedTags[0] ?? null
  const latestTag = latest ? latest.tag : ''

  if (exactCollision) {
    return {
      shouldRelease: false,
      version: parsed.version,
      tag: targetTag,
      isPrerelease,
      latestTag,
      reason: `版本标签 ${targetTag} 已存在，需在 package.json 升级至新版本号后才会触发自动打包。`
    }
  }

  if (latest && compareSemver(parsed, latest.parsed) <= 0) {
    return {
      shouldRelease: false,
      version: parsed.version,
      tag: targetTag,
      isPrerelease,
      latestTag,
      reason: `当前版本 ${parsed.version} 不高于最新已发布标签 ${latestTag}，跳过自动打包。`
    }
  }

  const reason = latest
    ? `检测到新版本 ${parsed.version}（高于最新标签 ${latestTag}），即将触发自动打包并发布 ${targetTag}。`
    : `仓库尚无历史版本标签，检测到首个待发布版本 ${parsed.version}，即将触发自动打包并发布 ${targetTag}。`

  return {
    shouldRelease: true,
    version: parsed.version,
    tag: targetTag,
    isPrerelease,
    latestTag,
    reason
  }
}

/**
 * Extract the markdown body for a specific version heading from CHANGELOG.md.
 * Matches headings such as `## [1.0.18] - 2026-12-10` or `## 1.0.18`.
 */
export function extractChangelogSection(changelogContent, version) {
  if (typeof changelogContent !== 'string' || !version) return ''
  const cleanVersion = String(version).trim().replace(/^v/, '')
  if (!cleanVersion) return ''

  const escaped = cleanVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const headingRe = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(?:\\s|$)`)
  const lines = changelogContent.replace(/\r\n/g, '\n').split('\n')

  let collecting = false
  const body = []

  for (const line of lines) {
    if (!collecting) {
      if (headingRe.test(line)) {
        collecting = true
      }
      continue
    }
    if (/^##\s+/.test(line)) {
      break
    }
    body.push(line)
  }

  return body.join('\n').trim()
}
