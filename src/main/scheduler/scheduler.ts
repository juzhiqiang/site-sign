import { formatLocalDate, formatLocalTime, isValidScheduleTime } from '../../shared/date'
import { hasAutoCheckinTarget, isSiteAutoCompletedToday } from '../../shared/site-utils'
import type { AppSettings, SiteConfig, SiteDailyStatus } from '../../shared/types'

export interface ScheduleEvaluationInput {
  now: Date
  settings: AppSettings
  sites: SiteConfig[]
  dailyStatus: Record<string, SiteDailyStatus>
  hasTriggeredKey: (key: string) => boolean
  allowCatchUp: boolean
}

export interface ScheduleDecision {
  shouldTrigger: boolean
  triggerType?: 'scheduled' | 'catchup'
  scheduleKey?: string
}

export function evaluateScheduleTick(input: ScheduleEvaluationInput): ScheduleDecision {
  const { now, settings, sites, dailyStatus, hasTriggeredKey, allowCatchUp } = input
  if (!settings.scheduleEnabled) return { shouldTrigger: false }

  const validTimes = [...new Set(settings.scheduleTimes.filter(isValidScheduleTime))].sort()
  if (validTimes.length === 0) return { shouldTrigger: false }

  const enabledAutoSites = sites.filter((s) => hasAutoCheckinTarget(s))
  if (enabledAutoSites.length === 0) return { shouldTrigger: false }

  const today = formatLocalDate(now)
  const currentTime = formatLocalTime(now)

  // 1. Exact minute match
  for (const t of validTimes) {
    const key = `${today}@${t}`
    if (currentTime === t && !hasTriggeredKey(key)) {
      return {
        shouldTrigger: true,
        triggerType: 'scheduled',
        scheduleKey: key
      }
    }
  }

  // 2. Missed schedule catch-up (e.g., PC woke from sleep or app launched after scheduled time)
  if (allowCatchUp && settings.catchUpMissedSchedule) {
    const passedUntriggered = validTimes.filter(
      (t) => t < currentTime && !hasTriggeredKey(`${today}@${t}`)
    )
    if (passedUntriggered.length > 0) {
      const hasPendingAutoSite = enabledAutoSites.some(
        (site) => !isSiteAutoCompletedToday(site, dailyStatus)
      )
      if (hasPendingAutoSite) {
        const latestPassed = passedUntriggered[passedUntriggered.length - 1]
        return {
          shouldTrigger: true,
          triggerType: 'catchup',
          scheduleKey: `${today}@${latestPassed}`
        }
      }
    }
  }

  return { shouldTrigger: false }
}

export class CheckinScheduler {
  private timer: NodeJS.Timeout | null = null
  private startupTimer: NodeJS.Timeout | null = null
  private readonly getContext: () => {
    settings: AppSettings
    sites: SiteConfig[]
    dailyStatus: Record<string, SiteDailyStatus>
    isRunning: boolean
  }
  private readonly hasTriggeredKey: (key: string) => boolean
  private readonly markTriggeredKey: (key: string) => void
  private readonly onTrigger: (trigger: 'scheduled' | 'catchup') => Promise<void>

  constructor(params: {
    getContext: () => {
      settings: AppSettings
      sites: SiteConfig[]
      dailyStatus: Record<string, SiteDailyStatus>
      isRunning: boolean
    }
    hasTriggeredKey: (key: string) => boolean
    markTriggeredKey: (key: string) => void
    onTrigger: (trigger: 'scheduled' | 'catchup') => Promise<void>
  }) {
    this.getContext = params.getContext
    this.hasTriggeredKey = params.hasTriggeredKey
    this.markTriggeredKey = params.markTriggeredKey
    this.onTrigger = params.onTrigger
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick(false)
    }, 30_000)

    if (process.env.SITESIGN_DISABLE_STARTUP_CATCHUP !== '1') {
      this.startupTimer = setTimeout(() => {
        void this.tick(true)
      }, 5_000)
    }
  }

  onSystemResume(): void {
    setTimeout(() => {
      void this.tick(true)
    }, 3_000)
  }

  async tick(allowCatchUp: boolean): Promise<void> {
    const ctx = this.getContext()
    if (ctx.isRunning) return

    const decision = evaluateScheduleTick({
      now: new Date(),
      settings: ctx.settings,
      sites: ctx.sites,
      dailyStatus: ctx.dailyStatus,
      hasTriggeredKey: this.hasTriggeredKey,
      allowCatchUp
    })

    if (decision.shouldTrigger && decision.scheduleKey && decision.triggerType) {
      this.markTriggeredKey(decision.scheduleKey)
      await this.onTrigger(decision.triggerType)
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
  }
}
