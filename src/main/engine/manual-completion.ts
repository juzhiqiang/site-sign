import crypto from 'node:crypto'
import { formatLocalDate } from '../../shared/date'
import { formatLedgerKey } from '../../shared/site-utils'
import type {
  ActiveRunState,
  AuthType,
  LiveProgressEvent,
  RunRecord,
  SiteDailyStatus,
  SiteRunResult
} from '../../shared/types'
import type { AppRepository } from '../storage/repository'

export interface ManualCompletionOrchestratorPort {
  removeFromManualQueue(siteId: string, accountId?: string): void
  removeSkippedSite?(siteId: string): void
  getActiveRun(): ActiveRunState
}

export interface RecordManualCompletionParams {
  repo: AppRepository
  orchestrator: ManualCompletionOrchestratorPort
  emit: (event: LiveProgressEvent) => void
  onTrayRefresh: () => void
  siteId: string
  status: 'success' | 'already_signed'
  message: string
  accountId?: string
  accountLabel?: string
}

interface TargetAccount {
  accountId?: string
  accountLabel?: string
  authType: AuthType
  ledgerKey: string
}

/**
 * Persist a manual check-in confirmation into BOTH today's daily ledger and runs history
 * so consecutive failure streaks and 7-day health trends reset immediately and stay reset
 * across restarts and subsequent days.
 */
export function recordManualCompletion({
  repo,
  orchestrator,
  emit,
  onTrayRefresh,
  siteId,
  status,
  message,
  accountId,
  accountLabel
}: RecordManualCompletionParams): {
  dailyStatus: Record<string, SiteDailyStatus>
  runRecord?: RunRecord
} {
  const today = formatLocalDate()
  const now = new Date().toISOString()
  const site = repo.getSiteByIdRaw(siteId)

  if (!site) {
    const ledgerKey = formatLedgerKey(siteId, accountId)
    const dailyStatus = repo.setSiteDailyStatus(
      {
        siteId,
        accountId,
        accountLabel,
        date: today,
        status,
        message,
        updatedAt: now
      },
      ledgerKey
    )
    orchestrator.removeFromManualQueue(siteId, accountId)
    emit({
      type: 'site_status',
      siteId,
      status,
      message,
      dailyStatus,
      activeRun: orchestrator.getActiveRun()
    })
    onTrayRefresh()
    return { dailyStatus }
  }

  let targets: TargetAccount[]
  if (accountId) {
    const matched = site.accounts?.find((a) => a.id === accountId)
    if (!matched?.enabled) return { dailyStatus: repo.getDailyStatus(today) }
    targets = [
      {
        accountId,
        accountLabel: accountLabel ?? matched?.label,
        authType: matched?.authType ?? site.authType,
        ledgerKey: formatLedgerKey(site.id, accountId)
      }
    ]
  } else if (site.accounts && site.accounts.length > 0) {
    throw new Error('请明确选择要确认的账号')
  } else {
    targets = [{ authType: site.authType, ledgerKey: site.id }]
  }

  let dailyStatus = repo.getDailyStatus(today)
  const results: SiteRunResult[] = []

  for (const target of targets) {
    dailyStatus = repo.setSiteDailyStatus(
      {
        siteId: site.id,
        accountId: target.accountId,
        accountLabel: target.accountLabel,
        date: today,
        status,
        message,
        updatedAt: now
      },
      target.ledgerKey
    )
    results.push({
      siteId: site.id,
      siteName: site.name,
      accountId: target.accountId,
      accountLabel: target.accountLabel,
      authType: target.authType,
      status,
      message,
      startedAt: now,
      finishedAt: now,
      durationMs: 0,
      logs: [{ timestamp: now, level: 'info', phase: status, message }]
    })
  }

  orchestrator.removeFromManualQueue(site.id, accountId)
  if (
    !accountId ||
    site.accounts?.every(
      (a) =>
        !a.enabled ||
        ['success', 'already_signed'].includes(dailyStatus[formatLedgerKey(site.id, a.id)]?.status)
    )
  )
    orchestrator.removeSkippedSite?.(site.id)

  const runRecord: RunRecord = {
    id: crypto.randomUUID(),
    trigger: 'manual_mark',
    date: today,
    startedAt: now,
    finishedAt: now,
    results
  }
  repo.addRun(runRecord)

  emit({
    type: 'site_status',
    siteId: site.id,
    status,
    message,
    dailyStatus,
    runRecord,
    activeRun: orchestrator.getActiveRun()
  })
  onTrayRefresh()

  return { dailyStatus, runRecord }
}
