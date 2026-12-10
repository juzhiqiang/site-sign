import { describe, expect, it } from 'vitest'
import { getSiteHostKey, getTaskConflictKeys, runConflictAwarePool } from '../../src/shared/concurrency-utils'
import type { SiteConfig } from '../../src/shared/types'

function makeSite(id: string, url: string, authType: SiteConfig['authType'] = 'password'): SiteConfig {
  const now = new Date().toISOString()
  return {
    id,
    name: id,
    siteUrl: url,
    authType,
    enabled: true,
    sessionScope: authType === 'password' ? 'isolated' : 'shared',
    loginRule: {},
    checkinRule: { mode: 'click', successKeywords: [], alreadySignedKeywords: [] },
    createdAt: now,
    updatedAt: now
  }
}

describe('concurrency-utils', () => {
  it('allows distinct-host sites sharing Linux.do partition to run in parallel while serializing same-host sites', () => {
    const s1 = makeSite('s1', 'https://www.Alpha.example.com/checkin', 'linuxdo')
    const s2 = makeSite('s2', 'https://beta.example.com/checkin', 'linuxdo')
    const s3 = makeSite('s3', 'https://alpha.example.com/profile', 'password')

    expect(getSiteHostKey(s1)).toBe('alpha.example.com')
    expect(getSiteHostKey(s3)).toBe('alpha.example.com')

    const k1 = getTaskConflictKeys(s1)
    const k2 = getTaskConflictKeys(s2)
    const k3 = getTaskConflictKeys(s3)

    // s1 & s2 are distinct hosts (even though both use Linux.do) -> disjoint keys!
    expect(k1.some((k) => k2.includes(k))).toBe(false)
    // s1 & s3 share the same host -> must serialize!
    expect(k1.some((k) => k3.includes(k))).toBe(true)
  })

  it('runs disjoint-host & disjoint-partition tasks concurrently while serializing conflicting tasks', async () => {
    const items = [
      { id: 'a1', keys: ['host:a.com', 'partition:p-linuxdo'], delay: 40 },
      { id: 'a2', keys: ['host:a.com', 'partition:p-github'], delay: 20 }, // conflicts with a1 on host:a.com
      { id: 'b1', keys: ['host:b.com', 'partition:p-github'], delay: 40 }, // disjoint from a1 -> runs in parallel!
      { id: 'c1', keys: ['host:c.com', 'partition:p-linuxdo'], delay: 20 } // conflicts with a1 on partition:p-linuxdo
    ]

    const inFlight = new Set<string>()
    let maxObservedConcurrency = 0
    const overlapPairs: string[] = []

    const results = await runConflictAwarePool({
      items,
      maxConcurrency: 2,
      getConflictKeys: (item) => item.keys,
      worker: async (item) => {
        for (const activeId of inFlight) {
          overlapPairs.push(`${activeId}+${item.id}`)
        }
        inFlight.add(item.id)
        maxObservedConcurrency = Math.max(maxObservedConcurrency, inFlight.size)
        await new Promise((r) => setTimeout(r, item.delay))
        inFlight.delete(item.id)
        return item.id.toUpperCase()
      }
    })

    // Results preserve original input order
    expect(results).toEqual(['A1', 'A2', 'B1', 'C1'])
    // Concurrency actually reached 2
    expect(maxObservedConcurrency).toBe(2)
    // a1 and b1 ran concurrently
    expect(overlapPairs.some((p) => p === 'a1+b1' || p === 'b1+a1')).toBe(true)
    // Conflicting pairs NEVER overlapped
    expect(overlapPairs.some((p) => p.includes('a1') && p.includes('a2'))).toBe(false)
    expect(overlapPairs.some((p) => p.includes('a1') && p.includes('c1'))).toBe(false)
    expect(overlapPairs.some((p) => p.includes('a2') && p.includes('b1'))).toBe(false)
  })
})
