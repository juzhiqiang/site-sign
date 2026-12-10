import { describe, expect, it } from 'vitest'
import {
  compareSemver,
  evaluateReleaseEligibility,
  extractChangelogSection,
  parseSemver
} from '../../scripts/release-utils.mjs'

describe('release-utils', () => {
  it('parses and compares SemVer versions including prereleases', () => {
    expect(parseSemver('v1.0.18')).toEqual({
      raw: 'v1.0.18',
      version: '1.0.18',
      major: 1,
      minor: 0,
      patch: 18,
      prerelease: []
    })
    expect(parseSemver('1.2.0-beta.2')?.prerelease).toEqual(['beta', '2'])
    expect(parseSemver('invalid')).toBeNull()
    expect(parseSemver('1.0')).toBeNull()

    expect(compareSemver('1.0.19', '1.0.18')).toBeGreaterThan(0)
    expect(compareSemver('1.1.0', '1.0.99')).toBeGreaterThan(0)
    expect(compareSemver('2.0.0', '1.99.99')).toBeGreaterThan(0)
    expect(compareSemver('1.0.18', '1.0.18')).toBe(0)
    expect(compareSemver('1.0.17', '1.0.18')).toBeLessThan(0)

    // SemVer prerelease precedence: 1.0.19-alpha.1 < 1.0.19-beta.1 < 1.0.19-beta.10 < 1.0.19
    expect(compareSemver('1.0.19-alpha.1', '1.0.18')).toBeGreaterThan(0)
    expect(compareSemver('1.0.19-beta.1', '1.0.19-alpha.1')).toBeGreaterThan(0)
    expect(compareSemver('1.0.19-beta.10', '1.0.19-beta.2')).toBeGreaterThan(0)
    expect(compareSemver('1.0.19', '1.0.19-beta.10')).toBeGreaterThan(0)
  })

  it('triggers initial release when no version tags exist yet', () => {
    const res = evaluateReleaseEligibility('1.0.18', [])
    expect(res.shouldRelease).toBe(true)
    expect(res.version).toBe('1.0.18')
    expect(res.tag).toBe('v1.0.18')
    expect(res.isPrerelease).toBe(false)
    expect(res.latestTag).toBe('')
  })

  it('blocks release when current version tag already exists', () => {
    const res = evaluateReleaseEligibility('1.0.18', ['v1.0.16', 'v1.0.18', 'v1.0.17'])
    expect(res.shouldRelease).toBe(false)
    expect(res.tag).toBe('v1.0.18')
    expect(res.latestTag).toBe('v1.0.18')
  })

  it('blocks release when package version is older than latest existing tag', () => {
    const res = evaluateReleaseEligibility('1.0.17', ['v1.0.18', 'v1.0.15'])
    expect(res.shouldRelease).toBe(false)
    expect(res.latestTag).toBe('v1.0.18')
  })

  it('triggers release only when package version is strictly newer than all existing tags', () => {
    const res = evaluateReleaseEligibility('1.0.19', ['v1.0.16', 'v1.0.18', 'non-semver-tag'])
    expect(res.shouldRelease).toBe(true)
    expect(res.version).toBe('1.0.19')
    expect(res.tag).toBe('v1.0.19')
    expect(res.latestTag).toBe('v1.0.18')
    expect(res.isPrerelease).toBe(false)

    const pre = evaluateReleaseEligibility('1.1.0-rc.1', ['v1.0.19'])
    expect(pre.shouldRelease).toBe(true)
    expect(pre.tag).toBe('v1.1.0-rc.1')
    expect(pre.isPrerelease).toBe(true)
  })

  it('rejects malformed package version', () => {
    const res = evaluateReleaseEligibility('not-a-version', ['v1.0.18'])
    expect(res.shouldRelease).toBe(false)
  })

  it('extracts the exact version section from CHANGELOG.md', () => {
    const changelog = [
      '# Changelog',
      '',
      '## [1.0.19] - 2026-12-10',
      '',
      '### Added',
      '- 自动构建与发布 Release 工作流',
      '',
      '## [1.0.18] - 2026-12-10',
      '',
      '### Changed',
      '- 性能优化'
    ].join('\n')

    expect(extractChangelogSection(changelog, '1.0.19')).toBe(
      ['### Added', '- 自动构建与发布 Release 工作流'].join('\n')
    )
    expect(extractChangelogSection(changelog, '1.0.18')).toBe(['### Changed', '- 性能优化'].join('\n'))
    expect(extractChangelogSection(changelog, '1.0.99')).toBe('')
  })
})
