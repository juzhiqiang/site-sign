import fs from 'fs'
import fsPromises from 'fs/promises'
import { formatLedgerKey } from '../../shared/site-utils'
import type { ManualQueueItem, RunRecoveryState, SiteDailyStatus } from '../../shared/types'

export type RunWalEntry =
  | { op: 'phase'; runId: string; key: string; phase: 'started' }
  | { op: 'baseline'; runId: string; key: string; balanceBefore: number }
  | {
      op: 'complete'
      runId: string
      key: string
      date: string
      dailyPatch: Record<string, SiteDailyStatus>
      manualQueue?: ManualQueueItem[]
    }

const walQueues = new Map<string, Promise<void>>()

/**
 * Appends a single NDJSON journal record without reading or rewriting the full
 * daily-status.json / recovery.json files during an active batch run.
 */
export function appendRunWalEntry(walPath: string, entry: RunWalEntry): Promise<void> {
  const line = `${JSON.stringify(entry)}\n`
  const prev = walQueues.get(walPath) ?? Promise.resolve()
  const next = prev
    .catch(() => {})
    .then(() => fsPromises.appendFile(walPath, line, 'utf-8'))
  walQueues.set(walPath, next)
  void next.finally(() => {
    if (walQueues.get(walPath) === next) {
      walQueues.delete(walPath)
    }
  })
  return next
}

export async function clearRunWalFile(walPath: string): Promise<void> {
  const pending = walQueues.get(walPath)
  if (pending) {
    await pending.catch(() => {})
  }
  try {
    await fsPromises.rm(walPath, { force: true })
  } catch {
    // ignore missing or locked wal cleanup
  }
}

export function clearRunWalFileSync(walPath: string): void {
  try {
    if (fs.existsSync(walPath)) {
      fs.rmSync(walPath, { force: true })
    }
  } catch {
    // ignore missing or locked wal cleanup
  }
}

function targetLedgerKey(target: { siteId: string; accountId?: string }): string {
  return formatLedgerKey(target.siteId, target.accountId)
}

/**
 * Replays complete JSON lines from an uncompacted batch WAL onto `dailyStore` and `recovery`
 * during startup. Any torn trailing line left by an abrupt crash is safely ignored.
 */
export function replayRunWal(
  walPath: string,
  dailyStore: { byDate: Record<string, Record<string, SiteDailyStatus>> },
  recovery?: RunRecoveryState
): { replayedDaily: boolean; replayedRecovery: boolean } {
  if (!fs.existsSync(walPath)) {
    return { replayedDaily: false, replayedRecovery: false }
  }
  let raw: string
  try {
    raw = fs.readFileSync(walPath, 'utf-8')
  } catch {
    return { replayedDaily: false, replayedRecovery: false }
  }

  let replayedDaily = false
  let replayedRecovery = false

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    let entry: RunWalEntry
    try {
      entry = JSON.parse(trimmed) as RunWalEntry
    } catch {
      // Torn trailing line from mid-write crash — ignore safely
      continue
    }
    if (!entry || typeof entry !== 'object' || typeof entry.runId !== 'string') continue

    if (entry.op === 'complete' && entry.date && entry.dailyPatch && typeof entry.dailyPatch === 'object') {
      if (!dailyStore.byDate[entry.date]) {
        dailyStore.byDate[entry.date] = {}
      }
      for (const [k, v] of Object.entries(entry.dailyPatch)) {
        if (v && typeof v === 'object' && typeof v.siteId === 'string' && typeof v.status === 'string') {
          dailyStore.byDate[entry.date][k] = v
          replayedDaily = true
        }
      }
    }

    if (!recovery || recovery.runId !== entry.runId) continue

    if (entry.op === 'phase') {
      for (const target of recovery.targets) {
        if (targetLedgerKey(target) === entry.key && target.phase !== entry.phase) {
          target.phase = entry.phase
          replayedRecovery = true
        }
      }
    } else if (entry.op === 'baseline' && typeof entry.balanceBefore === 'number') {
      for (const target of recovery.targets) {
        if (targetLedgerKey(target) === entry.key && target.balanceBefore !== entry.balanceBefore) {
          target.balanceBefore = entry.balanceBefore
          replayedRecovery = true
        }
      }
    } else if (entry.op === 'complete') {
      if (!recovery.completedKeys.includes(entry.key)) {
        recovery.completedKeys.push(entry.key)
        replayedRecovery = true
      }
      if (Array.isArray(entry.manualQueue)) {
        recovery.manualQueue = entry.manualQueue
        replayedRecovery = true
      }
    }
  }

  return { replayedDaily, replayedRecovery }
}
