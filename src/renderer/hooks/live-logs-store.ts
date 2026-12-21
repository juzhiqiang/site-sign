import { useSyncExternalStore } from 'react'
import type { StepLogEntry } from '../../shared/types'

export interface LiveLogItem {
  id: string
  siteId?: string
  siteName?: string
  entry: StepLogEntry
}

const MAX_LIVE_LOGS = 150

/**
 * Isolated external store for high-frequency live logs with rAF batching so
 * streaming check-in logs only re-render the Logs view and never re-render App / SitesWorkspace.
 */
class LiveLogsStore {
  private items: LiveLogItem[] = []
  private pending: LiveLogItem[] = []
  private rafId = 0
  private listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): LiveLogItem[] => {
    return this.items
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private flushPending(): void {
    this.rafId = 0
    if (this.pending.length === 0) return
    const combined = [...this.items, ...this.pending]
    this.pending = []
    this.items = combined.length > MAX_LIVE_LOGS ? combined.slice(-MAX_LIVE_LOGS) : combined
    this.notify()
  }

  append(item: LiveLogItem): void {
    this.pending.push(item)
    if (this.listeners.size === 0) {
      // No subscriber mounted (e.g. user is on Sites tab): merge immediately without scheduling rAF
      const combined = [...this.items, ...this.pending]
      this.pending = []
      this.items = combined.length > MAX_LIVE_LOGS ? combined.slice(-MAX_LIVE_LOGS) : combined
      return
    }
    if (!this.rafId) {
      this.rafId = window.requestAnimationFrame(() => this.flushPending())
    }
  }

  clear(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.pending = []
    if (this.items.length === 0) return
    this.items = []
    this.notify()
  }
}

export const liveLogsStore = new LiveLogsStore()

export function useLiveLogs(): LiveLogItem[] {
  return useSyncExternalStore(liveLogsStore.subscribe, liveLogsStore.getSnapshot)
}
