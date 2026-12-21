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
 * Execute tasks with up to `maxConcurrency` workers while strictly serializing
 * any tasks that share a conflict key (e.g. same host or same session partition).
 * Results are returned in the exact original input order.
 */
export async function runConflictAwarePool<T, R>(params: {
  items: T[]
  maxConcurrency: number
  getConflictKeys: (item: T) => string[]
  shouldPauseDispatch?: () => boolean
  signal?: AbortSignal
  worker: (item: T, index: number) => Promise<R>
}): Promise<Array<R | undefined>> {
  const { items, getConflictKeys, shouldPauseDispatch, signal, worker } = params
  const limit = Math.max(1, Math.min(4, Math.floor(params.maxConcurrency) || 1))
  const results: Array<R | undefined> = new Array(items.length).fill(undefined)

  if (items.length === 0) return results

  // Fast path: concurrency = 1 preserves exact sequential execution without overhead
  if (limit === 1) {
    for (let i = 0; i < items.length; i += 1) {
      if (signal?.aborted) break
      results[i] = await worker(items[i], i)
    }
    return results
  }

  const pending: Array<{ item: T; index: number; keys: string[] }> = items.map((item, index) => ({
    item,
    index,
    keys: getConflictKeys(item)
  }))
  const activeKeys = new Set<string>()
  const running = new Set<Promise<void>>()

  const pickNextEligibleIndex = (): number => {
    for (let i = 0; i < pending.length; i += 1) {
      const candidate = pending[i]
      if (candidate.keys.every((k) => !activeKeys.has(k))) {
        return i
      }
    }
    return -1
  }

  while (pending.length > 0 || running.size > 0) {
    while (running.size < limit && pending.length > 0) {
      if (signal?.aborted) break
      if (shouldPauseDispatch?.() && running.size > 0) break
      const nextIdx = pickNextEligibleIndex()
      if (nextIdx < 0) break

      const [entry] = pending.splice(nextIdx, 1)
      for (const key of entry.keys) {
        activeKeys.add(key)
      }

      const taskPromise = (async () => {
        try {
          results[entry.index] = await worker(entry.item, entry.index)
        } finally {
          for (const key of entry.keys) {
            activeKeys.delete(key)
          }
        }
      })()

      running.add(taskPromise)
      void taskPromise.finally(() => {
        running.delete(taskPromise)
      })
    }

    if (running.size === 0) {
      // Aborted with remaining pending items
      break
    }

    await Promise.race(running)
  }

  return results
}
