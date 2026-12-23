import type { SiteAccount, SiteConfig } from './types'

/**
 * Race an arbitrary promise against an optional AbortSignal.
 * When the signal aborts (or is already aborted), invokes `onAbort` once,
 * suppresses any late rejection from the original promise, and rejects
 * immediately with `Error('CANCELLED')`.
 */
export function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbort?: () => void
): Promise<T> {
  if (!signal) return promise

  const invokeOnAbort = (): void => {
    try {
      onAbort?.()
    } catch {
      // ignore cleanup callback failures during abort
    }
  }

  if (signal.aborted) {
    promise.catch(() => {})
    invokeOnAbort()
    return Promise.reject(new Error('CANCELLED'))
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const handleAbort = (): void => {
      if (settled) return
      settled = true
      invokeOnAbort()
      reject(new Error('CANCELLED'))
    }

    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', handleAbort)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', handleAbort)
        reject(err)
      }
    )
  })
}

/**
 * Extract normalized host key for conflict detection.
 * Tasks targeting the same site host always run serially to avoid rate-limit
 * collisions and allow cf_clearance replication between sibling accounts.
 */
export function getSiteHostKey(site: SiteConfig): string {
  const raw = (site.checkinUrl || site.siteUrl || '').trim()
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
    if (host) return host
  } catch {
    // fallback to site id
  }
  return site.id
}

/**
 * Compute all conflict keys for a site x account execution task.
 * Since RunnerWindowManager allocates an independent BrowserWindow lease and
 * owner-scoped OAuth popups per concurrent task, distinct websites sharing the
 * same OAuth partition (e.g. multiple Linux.do sites) can safely execute in parallel,
 * while tasks targeting the same hostname always serialize to protect rate limits
 * and multi-account cf_clearance replication.
 */
export function getTaskConflictKeys(site: SiteConfig, _account?: SiteAccount): string[] {
  const host = getSiteHostKey(site)
  return [`host:${host}`]
}

/**
 * Execute tasks with up to `maxConcurrency` workers (or per-lane limits via `laneLimits`)
 * while strictly serializing any tasks that share a conflict key (e.g. same host).
 * Results are returned in the exact original input order.
 */
export async function runConflictAwarePool<T, R>(params: {
  items: T[]
  maxConcurrency: number
  getConflictKeys: (item: T) => string[]
  getLane?: (item: T) => string
  laneLimits?: Record<string, number>
  getPrerequisite?: (item: T) => Promise<unknown> | undefined
  signal?: AbortSignal
  worker: (item: T, index: number) => Promise<R>
}): Promise<Array<R | undefined>> {
  const { items, getConflictKeys, getLane, laneLimits, getPrerequisite, signal, worker } =
    params
  const hasLaneLimits = Boolean(getLane && laneLimits)
  const fallbackLimit = Math.max(1, Math.min(4, Math.floor(params.maxConcurrency) || 1))
  const totalLimit = hasLaneLimits
    ? Math.max(
        1,
        Math.min(
          32,
          Object.values(laneLimits!).reduce((sum, n) => sum + Math.max(1, Math.floor(n) || 1), 0)
        )
      )
    : fallbackLimit
  const results: Array<R | undefined> = new Array(items.length).fill(undefined)

  if (items.length === 0) return results

  // Fast path: single-lane concurrency = 1 preserves exact sequential execution without overhead
  if (!hasLaneLimits && totalLimit === 1 && !getPrerequisite) {
    for (let i = 0; i < items.length; i += 1) {
      if (signal?.aborted) break
      results[i] = await worker(items[i], i)
    }
    return results
  }

  const pendingPrerequisites = new Map<Promise<unknown>, Promise<void>>()
  const pending = items.map((item, index) => {
    const prerequisite = getPrerequisite?.(item)
    if (prerequisite && !pendingPrerequisites.has(prerequisite)) {
      const ready = (): void => {
        pendingPrerequisites.delete(prerequisite)
      }
      pendingPrerequisites.set(prerequisite, prerequisite.then(ready, ready))
    }
    return {
      item,
      index,
      keys: getConflictKeys(item),
      lane: getLane ? getLane(item) : 'default',
      prerequisite
    }
  })
  const activeKeys = new Set<string>()
  const activeByLane = new Map<string, number>()
  const running = new Set<Promise<void>>()

  const getLimitForLane = (lane: string): number => {
    if (!hasLaneLimits) return fallbackLimit
    const raw = laneLimits?.[lane]
    return Math.max(1, Math.min(32, Math.floor(raw ?? fallbackLimit) || 1))
  }

  const pickNextEligibleIndex = (): number => {
    for (let i = 0; i < pending.length; i += 1) {
      const candidate = pending[i]
      if (candidate.prerequisite && pendingPrerequisites.has(candidate.prerequisite)) continue
      const laneRunning = activeByLane.get(candidate.lane) ?? 0
      if (laneRunning >= getLimitForLane(candidate.lane)) continue
      if (candidate.keys.every((k) => !activeKeys.has(k))) {
        return i
      }
    }
    return -1
  }

  while (pending.length > 0 || running.size > 0) {
    while (running.size < totalLimit && pending.length > 0) {
      if (signal?.aborted) break
      const nextIdx = pickNextEligibleIndex()
      if (nextIdx < 0) break

      const [entry] = pending.splice(nextIdx, 1)
      for (const key of entry.keys) {
        activeKeys.add(key)
      }
      activeByLane.set(entry.lane, (activeByLane.get(entry.lane) ?? 0) + 1)

      const taskPromise = (async () => {
        try {
          results[entry.index] = await worker(entry.item, entry.index)
        } finally {
          for (const key of entry.keys) {
            activeKeys.delete(key)
          }
          const remainingLane = (activeByLane.get(entry.lane) ?? 1) - 1
          if (remainingLane <= 0) activeByLane.delete(entry.lane)
          else activeByLane.set(entry.lane, remainingLane)
        }
      })()

      running.add(taskPromise)
      const removeTask = (): void => {
        running.delete(taskPromise)
      }
      void taskPromise.then(removeTask, removeTask)
    }

    const waitForPrerequisites = !signal?.aborted && pendingPrerequisites.size > 0
    if (running.size === 0 && !waitForPrerequisites) break
    const next = Promise.race(
      waitForPrerequisites ? [...running, ...pendingPrerequisites.values()] : running
    )
    if (running.size > 0) {
      await next
    } else {
      try {
        await raceWithAbort(next, signal)
      } catch (error) {
        if (!signal?.aborted) throw error
      }
    }
  }

  return results
}
