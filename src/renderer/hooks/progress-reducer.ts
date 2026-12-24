import type { AppSnapshot, LiveProgressEvent, SiteDailyStatus } from '../../shared/types'

export function extractDoneDailyStatus(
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

export function applyDoneDailyStatusPatch(
  prevDone: Record<string, SiteDailyStatus>,
  patch: Record<string, SiteDailyStatus>,
  currentDate: string
): Record<string, SiteDailyStatus> {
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
}

export function applyProgressEventToSnapshot(
  prev: AppSnapshot | null,
  event: LiveProgressEvent,
  currentDate: string
): AppSnapshot | null {
  if (!prev) return prev
  let changed = !!event.changedSite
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
    sites: event.changedSite
      ? prev.sites.map((s) => (s.id === event.changedSite!.id ? event.changedSite! : s))
      : prev.sites,
    today: nextToday,
    activeRun: nextActiveRun,
    identities: nextIdentities,
    dailyStatus: nextDailyStatus,
    runs: nextRuns,
    embeddedBrowser: nextEmbeddedBrowser,
    update: nextUpdate
  }
}
