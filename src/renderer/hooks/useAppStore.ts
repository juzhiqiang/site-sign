import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { formatLocalDate, getNextScheduledTime } from '../../shared/date'
import type {
  AppSettings,
  AppSnapshot,
  EmbeddedBrowserActionType,
  EmbeddedBrowserBounds,
  EmbeddedBrowserSessionActionType,
  IdentityProvider,
  LiveProgressEvent,
  SiteDailyStatus,
  SiteRunStatus,
  SiteUpsertInput,
  StepLogEntry
} from '../../shared/types'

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

const liveLogsStore = new LiveLogsStore()

export function useLiveLogs(): LiveLogItem[] {
  return useSyncExternalStore(liveLogsStore.subscribe, liveLogsStore.getSnapshot)
}

function extractDoneDailyStatus(
  dailyStatus: Record<string, SiteDailyStatus>,
  today: string,
  prevDone?: Record<string, SiteDailyStatus>
): Record<string, SiteDailyStatus> {
  const next: Record<string, SiteDailyStatus> = {}
  let nextCount = 0
  let sameAsPrev = Boolean(prevDone)
  for (const key of Object.keys(dailyStatus)) {
    const entry = dailyStatus[key]
    if (
      entry &&
      entry.date === today &&
      (entry.status === 'success' || entry.status === 'already_signed')
    ) {
      next[key] = entry
      nextCount += 1
      if (sameAsPrev && prevDone![key] !== entry) {
        sameAsPrev = false
      }
    }
  }
  if (sameAsPrev && prevDone && Object.keys(prevDone).length === nextCount) {
    return prevDone
  }
  return next
}

export function useAppStore() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null)
  const [doneDailyStatus, setDoneDailyStatus] = useState<Record<string, SiteDailyStatus>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stateMessage, setStateMessage] = useState<{
    message: string
    status?: SiteRunStatus
  } | null>(null)
  const [runPending, setRunPending] = useState(false)
  const runPendingRef = useRef(false)
  const snapshotRef = useRef<AppSnapshot | null>(null)
  const siteNameByIdRef = useRef<Map<string, string>>(new Map())
  const lastRunIdRef = useRef<string | undefined>(undefined)
  const logSeqRef = useRef(0)

  const performAction = useCallback(async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const requestRun = useCallback(
    async (action: () => Promise<void>) => {
      if (runPendingRef.current || snapshotRef.current?.activeRun.running) return
      runPendingRef.current = true
      setRunPending(true)
      liveLogsStore.clear()
      setStateMessage(null)
      try {
        await performAction(action)
      } finally {
        runPendingRef.current = false
        setRunPending(false)
      }
    },
    [performAction]
  )

  useEffect(() => {
    snapshotRef.current = snapshot
  }, [snapshot])

  useEffect(() => {
    const map = new Map<string, string>()
    if (snapshot?.sites) {
      for (const s of snapshot.sites) {
        map.set(s.id, s.name)
      }
    }
    siteNameByIdRef.current = map
  }, [snapshot?.sites])

  const refreshSnapshot = useCallback(async () => {
    try {
      const next = await window.siteSignApi.getSnapshot()
      setSnapshot(next)
      setDoneDailyStatus((prev) => extractDoneDailyStatus(next.dailyStatus, next.today, prev))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    window.siteSignApi
      .getSnapshot()
      .then((next) => {
        if (!active) return
        setSnapshot(next)
        setDoneDailyStatus((prev) => extractDoneDailyStatus(next.dailyStatus, next.today, prev))
        setError(null)
      })
      .catch((err: unknown) => {
        if (!active) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    const unsubscribe = window.siteSignApi.onProgress((event: LiveProgressEvent) => {
      if (event.type === 'state' && event.message) {
        setStateMessage({
          message: event.message,
          status: event.status ?? event.activeRun?.currentStatus
        })
      }
      if (event.activeRun?.runId && event.activeRun.runId !== lastRunIdRef.current) {
        lastRunIdRef.current = event.activeRun.runId
        liveLogsStore.clear()
      }

      if (event.type === 'log' && event.log) {
        const curSnap = snapshotRef.current
        const siteName =
          curSnap?.activeRun.currentSiteId === event.siteId && curSnap?.activeRun.currentSiteName
            ? curSnap.activeRun.currentSiteName
            : event.siteId
              ? siteNameByIdRef.current.get(event.siteId)
              : undefined
        logSeqRef.current += 1
        liveLogsStore.append({
          id: `${event.log.timestamp}-${logSeqRef.current}`,
          siteId: event.siteId,
          siteName,
          entry: event.log
        })
        if (
          !event.activeRun &&
          !event.identities &&
          !event.dailyStatus &&
          !event.dailyStatusPatch &&
          !event.runRecord &&
          !event.embeddedBrowser &&
          !event.update
        ) {
          return
        }
      }

      const currentDate = formatLocalDate()
      if (event.dailyStatus) {
        setDoneDailyStatus((prevDone) =>
          extractDoneDailyStatus(event.dailyStatus!, currentDate, prevDone)
        )
      } else if (event.dailyStatusPatch) {
        const patch = event.dailyStatusPatch
        setDoneDailyStatus((prevDone) => {
          let mutated = false
          let next: Record<string, SiteDailyStatus> | null = null
          for (const key of Object.keys(patch)) {
            const entry = patch[key]
            const isDone =
              Boolean(entry) &&
              entry.date === currentDate &&
              (entry.status === 'success' || entry.status === 'already_signed')
            if (isDone) {
              if (prevDone[key] !== entry) {
                next = next ?? { ...prevDone }
                next[key] = entry
                mutated = true
              }
            } else if (key in prevDone) {
              next = next ?? { ...prevDone }
              delete next[key]
              mutated = true
            }
          }
          return mutated && next ? next : prevDone
        })
      }

      setSnapshot((prev) => {
        if (!prev) return prev
        let changed = false
        let nextActiveRun = prev.activeRun
        let nextIdentities = prev.identities
        let nextDailyStatus = prev.dailyStatus
        let nextRuns = prev.runs
        let nextEmbeddedBrowser = prev.embeddedBrowser
        let nextUpdate = prev.update
        let nextToday = prev.today

        if (currentDate !== prev.today) {
          nextToday = currentDate
          changed = true
        }

        if (event.activeRun) {
          nextActiveRun = event.activeRun
          changed = true
        }
        if (event.identities) {
          nextIdentities = event.identities
          changed = true
        }
        if (event.dailyStatus) {
          nextDailyStatus = event.dailyStatus
          changed = true
        } else if (event.dailyStatusPatch) {
          nextDailyStatus = { ...prev.dailyStatus, ...event.dailyStatusPatch }
          changed = true
        }
        if (event.runRecord) {
          const exists = prev.runs.some((r) => r.id === event.runRecord!.id)
          if (!exists) {
            nextRuns = [event.runRecord, ...prev.runs]
            changed = true
          }
        }
        if (event.embeddedBrowser) {
          nextEmbeddedBrowser = event.embeddedBrowser
          changed = true
        }
        if (event.update) {
          nextUpdate = event.update
          changed = true
        }
        if (!changed) return prev
        return {
          ...prev,
          today: nextToday,
          activeRun: nextActiveRun,
          identities: nextIdentities,
          dailyStatus: nextDailyStatus,
          runs: nextRuns,
          embeddedBrowser: nextEmbeddedBrowser,
          update: nextUpdate
        }
      })
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  // Auto-refresh snapshot across midnight (00:00) or when returning to window on a new day
  useEffect(() => {
    let midnightTimer: number | null = null

    const checkDateRollover = (): void => {
      const cur = snapshotRef.current
      if (!cur) return
      const localToday = formatLocalDate()
      if (localToday !== cur.today) {
        void refreshSnapshot()
      }
    }

    const scheduleNextMidnight = (): void => {
      if (midnightTimer !== null) {
        window.clearTimeout(midnightTimer)
      }
      const now = new Date()
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1,
        0
      )
      const delayMs = Math.max(1000, Math.min(86_405_000, nextMidnight.getTime() - now.getTime()))
      midnightTimer = window.setTimeout(() => {
        midnightTimer = null
        checkDateRollover()
        scheduleNextMidnight()
      }, delayMs)
    }

    scheduleNextMidnight()
    const onVisibilityOrFocus = (): void => {
      if (document.visibilityState === 'visible') {
        checkDateRollover()
        scheduleNextMidnight()
      }
    }
    window.addEventListener('focus', checkDateRollover)
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
    return () => {
      if (midnightTimer !== null) window.clearTimeout(midnightTimer)
      window.removeEventListener('focus', checkDateRollover)
      document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    }
  }, [refreshSnapshot])

  const upsertSite = useCallback(async (input: SiteUpsertInput) => {
    setError(null)
    try {
      const site = await window.siteSignApi.upsertSite(input)
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              sites: prev.sites.some((s) => s.id === site.id)
                ? prev.sites.map((s) => (s.id === site.id ? site : s))
                : [...prev.sites, site]
            }
          : prev
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }, [])

  const deleteSite = useCallback(
    async (siteId: string) => {
      await performAction(async () => {
        await window.siteSignApi.deleteSite(siteId)
        setSnapshot((prev) =>
          prev ? { ...prev, sites: prev.sites.filter((s) => s.id !== siteId) } : prev
        )
      })
    },
    [performAction]
  )

  const toggleSite = useCallback(
    async (siteId: string, enabled: boolean) => {
      await performAction(async () => {
        const updated = await window.siteSignApi.toggleSite(siteId, enabled)
        setSnapshot((prev) =>
          prev
            ? { ...prev, sites: prev.sites.map((s) => (s.id === updated.id ? updated : s)) }
            : prev
        )
      })
    },
    [performAction]
  )

  const toggleSiteAutoCheckin = useCallback(
    async (siteId: string, autoCheckin: boolean) => {
      await performAction(async () => {
        const updated = await window.siteSignApi.toggleSiteAutoCheckin(siteId, autoCheckin)
        setSnapshot((prev) =>
          prev
            ? { ...prev, sites: prev.sites.map((s) => (s.id === updated.id ? updated : s)) }
            : prev
        )
      })
    },
    [performAction]
  )

  const toggleSitesAutoCheckin = useCallback(
    async (siteIds: string[], autoCheckin: boolean) => {
      await performAction(async () => {
        const updatedList = await window.siteSignApi.toggleSitesAutoCheckin(siteIds, autoCheckin)
        const byId = new Map(updatedList.map((s) => [s.id, s]))
        setSnapshot((prev) =>
          prev
            ? { ...prev, sites: prev.sites.map((s) => byId.get(s.id) ?? s) }
            : prev
        )
      })
    },
    [performAction]
  )

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const updated = await window.siteSignApi.updateSettings(patch)
    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            settings: updated,
            nextScheduledTime: updated.scheduleEnabled
              ? getNextScheduledTime(updated.scheduleTimes)
              : undefined
          }
        : prev
    )
    return updated
  }, [])

  const checkIdentity = useCallback(async (provider: IdentityProvider) => {
    await window.siteSignApi.checkIdentity(provider)
  }, [])

  const openIdentityLogin = useCallback(async (provider: IdentityProvider) => {
    await window.siteSignApi.openIdentityLogin(provider)
  }, [])

  const runAll = useCallback(async () => {
    await requestRun(() => window.siteSignApi.runAll())
  }, [requestRun])

  const runSingle = useCallback(
    async (siteId: string) => {
      await requestRun(() => window.siteSignApi.runSingle(siteId))
    },
    [requestRun]
  )

  const runSelected = useCallback(
    async (siteIds: string[], failedOnly = false) => {
      if (!siteIds.length) return
      await requestRun(() => window.siteSignApi.runSelected(siteIds, failedOnly))
    },
    [requestRun]
  )

  const runAccount = useCallback(
    async (siteId: string, accountId: string) => {
      await requestRun(() => window.siteSignApi.runAccount(siteId, accountId))
    },
    [requestRun]
  )

  const toggleSelected = useCallback(
    async (siteIds: string[], enabled: boolean) => {
      if (!siteIds.length) return
      await performAction(async () => {
        await window.siteSignApi.toggleSelected(siteIds, enabled)
        const idSet = new Set(siteIds)
        const nowIso = new Date().toISOString()
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                sites: prev.sites.map((s) =>
                  idSet.has(s.id) ? { ...s, enabled, updatedAt: nowIso } : s
                )
              }
            : prev
        )
      })
    },
    [performAction]
  )

  const dryRunSite = useCallback(async (input: SiteUpsertInput) => {
    return await window.siteSignApi.dryRunSite(input)
  }, [])

  const resumeSkipped = useCallback(
    async (provider?: IdentityProvider) => {
      await requestRun(() => window.siteSignApi.resumeSkipped(provider))
    },
    [requestRun]
  )

  const clearSkippedSites = useCallback(async (provider?: IdentityProvider) => {
    await window.siteSignApi.clearSkippedSites(provider)
  }, [])

  const openManualQueueItem = useCallback(async (siteId: string, accountId?: string) => {
    await window.siteSignApi.openManualQueueItem(siteId, accountId)
  }, [])

  const clearManualQueue = useCallback(async () => {
    await window.siteSignApi.clearManualQueue()
  }, [])

  const cancelRun = useCallback(async () => {
    await performAction(() => window.siteSignApi.cancelRun())
  }, [performAction])

  const focusRunnerWindow = useCallback(async () => {
    await window.siteSignApi.focusRunnerWindow()
  }, [])

  const openManualSite = useCallback(async (siteId: string) => {
    await window.siteSignApi.openManualSite(siteId)
  }, [])

  const openSiteInBrowser = useCallback(async (siteId: string, accountId?: string) => {
    const nextState = await window.siteSignApi.openSiteInBrowser(siteId, accountId)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

  const setEmbeddedBrowserBounds = useCallback(async (bounds: EmbeddedBrowserBounds) => {
    await window.siteSignApi.setEmbeddedBrowserBounds(bounds)
  }, [])

  const setEmbeddedBrowserVisible = useCallback(async (visible: boolean) => {
    await window.siteSignApi.setEmbeddedBrowserVisible(visible)
  }, [])

  const navigateEmbeddedBrowser = useCallback(async (url: string) => {
    await window.siteSignApi.navigateEmbeddedBrowser(url)
  }, [])

  const embeddedBrowserAction = useCallback(async (action: EmbeddedBrowserActionType) => {
    const nextState = await window.siteSignApi.embeddedBrowserAction(action)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

  const setEmbeddedBrowserPicker = useCallback(async (enabled: boolean) => {
    const nextState = await window.siteSignApi.setEmbeddedBrowserPicker(enabled)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

  const highlightEmbeddedBrowserSelector = useCallback(async (selector: string) => {
    return await window.siteSignApi.highlightEmbeddedBrowserSelector(selector)
  }, [])

  const setEmbeddedBrowserRecording = useCallback(async (enabled: boolean) => {
    const nextState = await window.siteSignApi.setEmbeddedBrowserRecording(enabled)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

  const editEmbeddedBrowserRecording = useCallback(async (action: 'undo' | 'clear') => {
    const nextState = await window.siteSignApi.editEmbeddedBrowserRecording(action)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

  const switchEmbeddedBrowserTab = useCallback(async (tabId: string) => {
    const nextState = await window.siteSignApi.switchEmbeddedBrowserTab(tabId)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

  const closeEmbeddedBrowserTab = useCallback(async (tabId: string) => {
    const nextState = await window.siteSignApi.closeEmbeddedBrowserTab(tabId)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
    return nextState
  }, [])

  const findInEmbeddedBrowser = useCallback(
    async (query: string, options?: { forward?: boolean; findNext?: boolean }) => {
      await window.siteSignApi.findInEmbeddedBrowser(query, options)
    },
    []
  )

  const getEmbeddedBrowserSessionInfo = useCallback(async () => {
    return await window.siteSignApi.getEmbeddedBrowserSessionInfo()
  }, [])

  const embeddedBrowserSessionAction = useCallback(
    async (action: EmbeddedBrowserSessionActionType) => {
      return await window.siteSignApi.embeddedBrowserSessionAction(action)
    },
    []
  )

  const closeEmbeddedBrowser = useCallback(async () => {
    await window.siteSignApi.closeEmbeddedBrowser()
  }, [])

  const markManualSigned = useCallback(async (siteId: string, alreadySigned?: boolean) => {
    await window.siteSignApi.markManualSigned(siteId, alreadySigned)
  }, [])

  const clearBrowserCache = useCallback(async (scope: 'all' | 'cookies') => {
    await window.siteSignApi.clearBrowserCache(scope)
  }, [])

  const clearLogs = useCallback(async () => {
    liveLogsStore.clear()
    await performAction(async () => {
      await window.siteSignApi.clearLogs()
      setSnapshot((prev) => (prev ? { ...prev, runs: [] } : prev))
    })
  }, [performAction])

  const checkForUpdates = useCallback(async () => {
    const next = await window.siteSignApi.checkForUpdates()
    setSnapshot((prev) => (prev ? { ...prev, update: next } : prev))
    return next
  }, [])

  const downloadUpdate = useCallback(async () => {
    const next = await window.siteSignApi.downloadUpdate()
    setSnapshot((prev) => (prev ? { ...prev, update: next } : prev))
    return next
  }, [])

  const cancelUpdateDownload = useCallback(async () => {
    const next = await window.siteSignApi.cancelUpdateDownload()
    setSnapshot((prev) => (prev ? { ...prev, update: next } : prev))
    return next
  }, [])

  const installUpdate = useCallback(async () => {
    return await window.siteSignApi.installUpdate()
  }, [])

  const openReleasePage = useCallback(async () => {
    await window.siteSignApi.openReleasePage()
  }, [])

  const dismissUpdateNotice = useCallback(async () => {
    const next = await window.siteSignApi.dismissUpdateNotice()
    setSnapshot((prev) => (prev ? { ...prev, update: next } : prev))
    return next
  }, [])

  return {
    snapshot,
    doneDailyStatus,
    loading,
    error,
    stateMessage,
    runPending,
    refreshSnapshot,
    upsertSite,
    deleteSite,
    toggleSite,
    toggleSiteAutoCheckin,
    toggleSitesAutoCheckin,
    updateSettings,
    checkIdentity,
    openIdentityLogin,
    runAll,
    runSingle,
    runSelected,
    runAccount,
    toggleSelected,
    dryRunSite,
    resumeSkipped,
    clearSkippedSites,
    openManualQueueItem,
    clearManualQueue,
    cancelRun,
    focusRunnerWindow,
    openManualSite,
    openSiteInBrowser,
    setEmbeddedBrowserBounds,
    setEmbeddedBrowserVisible,
    navigateEmbeddedBrowser,
    embeddedBrowserAction,
    setEmbeddedBrowserPicker,
    highlightEmbeddedBrowserSelector,
    setEmbeddedBrowserRecording,
    editEmbeddedBrowserRecording,
    switchEmbeddedBrowserTab,
    closeEmbeddedBrowserTab,
    findInEmbeddedBrowser,
    getEmbeddedBrowserSessionInfo,
    embeddedBrowserSessionAction,
    closeEmbeddedBrowser,
    markManualSigned,
    clearBrowserCache,
    clearLogs,
    checkForUpdates,
    downloadUpdate,
    cancelUpdateDownload,
    installUpdate,
    openReleasePage,
    dismissUpdateNotice
  }
}
