export interface ParsedSemver {
  raw: string
  version: string
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export interface ReleaseEligibility {
  shouldRelease: boolean
  version: string
  tag: string
  isPrerelease: boolean
  latestTag: string
  reason: string
}

export function parseSemver(raw: string): ParsedSemver | null
export function compareSemver(a: string | ParsedSemver, b: string | ParsedSemver): number
export function evaluateReleaseEligibility(
  packageVersion: string,
  existingTags?: string[]
): ReleaseEligibility
export function extractChangelogSection(changelogContent: string, version: string): string
