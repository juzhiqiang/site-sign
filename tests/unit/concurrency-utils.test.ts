import { describe, expect, it, vi } from 'vitest'
import {
  getSiteHostKey,
  getTaskConflictKeys,
  raceWithAbort,
  runConflictAwarePool
} from '../../src/shared/concurrency-utils'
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

  it('supports dual-lane concurrency limits (high-concurrency HTTP lane + bounded browser lane) while honoring conflict keys', async () => {
    const items = [
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `http-${i}`,
        lane: 'http',
        keys: [`host:h${i}.example.com`]
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `browser-${i}`,
        lane: 'browser',
        keys: [`host:b${i}.example.com`]
      }))
    ]

    let activeHttp = 0
    let maxHttp = 0
    let activeBrowser = 0
    let maxBrowser = 0

    const results = await runConflictAwarePool({
      items,
      maxConcurrency: 2,
      getConflictKeys: (item) => item.keys,
      getLane: (item) => item.lane,
      laneLimits: { http: 8, browser: 2 },
      worker: async (item) => {
        if (item.lane === 'http') {
          activeHttp += 1
          maxHttp = Math.max(maxHttp, activeHttp)
        } else {
          activeBrowser += 1
          maxBrowser = Math.max(maxBrowser, activeBrowser)
        }
        await new Promise((r) => setTimeout(r, 30))
        if (item.lane === 'http') activeHttp -= 1
        else activeBrowser -= 1
        return item.id
      }
    })

    expect(results).toHaveLength(12)
    expect(maxHttp).toBeGreaterThanOrEqual(6)
    expect(maxBrowser).toBeLessThanOrEqual(2)
  })
})

describe('raceWithAbort', () => {
  it('resolves with the original value when the signal never aborts and detaches its listener', async () => {
    const controller = new AbortController()
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')
    await expect(raceWithAbort(Promise.resolve(42), controller.signal)).resolves.toBe(42)
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('rejects immediately with CANCELLED and fires onAbort when aborted while the promise is still pending', async () => {
    const controller = new AbortController()
    const onAbort = vi.fn()
    const never = new Promise<string>(() => {})
    const racing = raceWithAbort(never, controller.signal, onAbort)
    controller.abort()
    await expect(racing).rejects.toThrow('CANCELLED')
    expect(onAbort).toHaveBeenCalledTimes(1)
  })

  it('rejects right away without waiting when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const onAbort = vi.fn()
    await expect(
      raceWithAbort(new Promise<void>(() => {}), controller.signal, onAbort)
    ).rejects.toThrow('CANCELLED')
    expect(onAbort).toHaveBeenCalledTimes(1)
  })

  it('passes through the original rejection when the promise fails before any abort', async () => {
    const controller = new AbortController()
    await expect(
      raceWithAbort(Promise.reject(new Error('boom')), controller.signal)
    ).rejects.toThrow('boom')
  })

  it('behaves like a plain await when no signal is provided', async () => {
    await expect(raceWithAbort(Promise.resolve('ok'))).resolves.toBe('ok')
  })
})
