import { useCallback, useEffect, useRef, useState } from 'react'
import { formatLocalDate, getNextScheduledTime } from '../../shared/date'
import type {
  AppSettings,
  AppSnapshot,
  EmbeddedBrowserBounds,
  IdentityProvider,
  LiveProgressEvent,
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

export function useAppStore() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null)
  const [liveLogs, setLiveLogs] = useState<LiveLogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stateMessage, setStateMessage] = useState<{
    message: string
    status?: SiteRunStatus
  } | null>(null)
  const [runPending, setRunPending] = useState(false)
  const runPendingRef = useRef(false)
  const snapshotRef = useRef<AppSnapshot | null>(null)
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
      setLiveLogs([])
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

  const refreshSnapshot = useCallback(async () => {
    try {
      const next = await window.siteSignApi.getSnapshot()
      setSnapshot(next)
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
        setLiveLogs([])
      }

      if (event.type === 'log' && event.log) {
        const curSnap = snapshotRef.current
        const matchedSite = event.siteId
          ? curSnap?.sites.find((s) => s.id === event.siteId)
          : undefined
        const siteName =
          curSnap?.activeRun.currentSiteId === event.siteId && curSnap?.activeRun.currentSiteName
            ? curSnap.activeRun.currentSiteName
            : matchedSite?.name
        logSeqRef.current += 1
        const item: LiveLogItem = {
          id: `${event.log.timestamp}-${logSeqRef.current}`,
          siteId: event.siteId,
          siteName,
          entry: event.log
        }
        setLiveLogs((prev) => {
          const next = [...prev, item]
          return next.length > MAX_LIVE_LOGS ? next.slice(-MAX_LIVE_LOGS) : next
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
        let nextToday = prev.today

        const currentDate = formatLocalDate()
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
        if (!changed) return prev
        return {
          ...prev,
          today: nextToday,
          activeRun: nextActiveRun,
          identities: nextIdentities,
          dailyStatus: nextDailyStatus,
          runs: nextRuns,
          embeddedBrowser: nextEmbeddedBrowser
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
    const checkDateRollover = (): void => {
      const cur = snapshotRef.current
      if (!cur) return
      const localToday = formatLocalDate()
      if (localToday !== cur.today) {
        void refreshSnapshot()
      }
    }

    const timer = window.setInterval(checkDateRollover, 30_000)
    const onVisibilityOrFocus = (): void => {
      if (document.visibilityState === 'visible') {
        checkDateRollover()
      }
    }
    window.addEventListener('focus', checkDateRollover)
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
    return () => {
      window.clearInterval(timer)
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
        await refreshSnapshot()
      })
    },
    [refreshSnapshot, performAction]
  )

  const toggleSite = useCallback(
    async (siteId: string, enabled: boolean) => {
      await performAction(async () => {
        await window.siteSignApi.toggleSite(siteId, enabled)
        await refreshSnapshot()
      })
    },
    [refreshSnapshot, performAction]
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
        await refreshSnapshot()
      })
    },
    [performAction, refreshSnapshot]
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

  const openSiteInBrowser = useCallback(async (siteId: string) => {
    const nextState = await window.siteSignApi.openSiteInBrowser(siteId)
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

  const embeddedBrowserAction = useCallback(async (action: 'back' | 'forward' | 'reload') => {
    await window.siteSignApi.embeddedBrowserAction(action)
  }, [])

  const setEmbeddedBrowserPicker = useCallback(async (enabled: boolean) => {
    const nextState = await window.siteSignApi.setEmbeddedBrowserPicker(enabled)
    setSnapshot((prev) => (prev ? { ...prev, embeddedBrowser: nextState } : prev))
  }, [])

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
    setLiveLogs([])
    await window.siteSignApi.clearLogs()
    await refreshSnapshot()
  }, [refreshSnapshot])

  return {
    snapshot,
    liveLogs,
    loading,
    error,
    stateMessage,
    runPending,
    refreshSnapshot,
    upsertSite,
    deleteSite,
    toggleSite,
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
    closeEmbeddedBrowser,
    markManualSigned,
    clearBrowserCache,
    clearLogs
  }
}
