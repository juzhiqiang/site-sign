import type { AttemptState, RunRecord, SiteDailyStatus, SiteRunResult } from '../../shared/types'

export function requiresReconciliation(previous?: SiteDailyStatus) {
  return (
    !!previous &&
    (['interrupted', 'unverified'].includes(previous.status) ||
      (previous.submitted === true &&
        !previous.businessRejected &&
        !['success', 'already_signed'].includes(previous.status)))
  )
}

export function attemptState(
  previous: SiteDailyStatus | undefined,
  result: SiteRunResult,
  trigger: RunRecord['trigger'],
  cancelled: boolean
): AttemptState {
  const identityRetry = trigger === 'auto_retry' && previous?.recoveryReason === 'identity'
  const state: AttemptState = {
    businessRejected: result.businessRejected,
    submitted: result.submitted === true || requiresReconciliation(previous),
    retryCount: (previous?.retryCount ?? 0) + Number(trigger === 'auto_retry' && !identityRetry),
    identityRetried: identityRetry || previous?.identityRetried === true,
    scheduledOrigin:
      trigger === 'scheduled' ||
      trigger === 'catchup' ||
      (trigger === 'auto_retry' && previous?.scheduledOrigin === true)
  }
  if (cancelled || ['success', 'already_signed', 'cancelled'].includes(result.status)) return state
  if (result.businessRejected) return { ...state, recoveryReason: 'rule' }
  if (state.submitted || result.status === 'unverified' || result.status === 'interrupted')
    return { ...state, recoveryReason: 'uncertain' }
  if (result.status === 'auth_required') return { ...state, recoveryReason: 'identity' }
  if (result.status !== 'failed') return { ...state, recoveryReason: 'manual' }
  const timeout =
    /页面.*(加载超时|长时间无响应)|导航超时|加载.*超时|ERR_TIMED_OUT|NAVIGATION_TIMEOUT/i.test(
      result.message
    )
  const network =
    /ERR_(CONNECTION_(?:RESET|REFUSED|CLOSED|TIMED_OUT)|INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE)|ECONNRESET|EAI_AGAIN|网络连接中断/i.test(
      result.message
    )
  if (!timeout && !network) return { ...state, recoveryReason: 'rule' }
  state.recoveryReason = timeout ? 'timeout' : 'network'
  const delay = (timeout ? [30] : [30, 120])[state.retryCount ?? 0]
  if (delay && ['scheduled', 'catchup', 'manual_all', 'auto_retry'].includes(trigger)) {
    state.nextRetryAt = new Date(Date.now() + delay * 1000).toISOString()
  }
  return state
}

export function hasPendingRetry(
  entry: SiteDailyStatus | undefined,
  updatedAt: string,
  date: string
): entry is SiteDailyStatus & { nextRetryAt: string } {
  return (
    !!entry &&
    entry.date === date &&
    entry.status === 'failed' &&
    !entry.submitted &&
    entry.updatedAt >= updatedAt &&
    !!entry.nextRetryAt &&
    Number.isFinite(Date.parse(entry.nextRetryAt))
  )
}

// Pending retries run in the idle loop. Changed rules may run on the next normal schedule.
export function holdScheduledTask(
  entry: SiteDailyStatus | undefined,
  updatedAt: string,
  date: string
) {
  if (!entry || entry.date !== date || entry.updatedAt < updatedAt || entry.status !== 'failed')
    return false
  return (
    hasPendingRetry(entry, updatedAt, date) || (entry.recoveryReason === 'rule' && !entry.submitted)
  )
}
