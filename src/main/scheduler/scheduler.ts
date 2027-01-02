import { formatLocalDate, formatLocalTime, isValidScheduleTime } from '../../shared/date'
import { hasAutoCheckinTarget, isSiteAutoCompletedToday } from '../../shared/site-utils'
import type { AppSettings, SiteConfig, SiteDailyStatus } from '../../shared/types'

export interface ScheduleEvaluationInput {
  now: Date
  settings: AppSettings
  sites: readonly SiteConfig[]
  dailyStatus: Record<string, SiteDailyStatus>
  hasTriggeredKey: (key: string) => boolean
  allowCatchUp: boolean
}

export interface ScheduleDecision {
  shouldTrigger: boolean
  triggerType?: 'scheduled' | 'catchup'
  scheduleKey?: string
  /** Every passed, untriggered slot a catch-up run covers; all are consumed together. */
  consumedKeys?: string[]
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
          scheduleKey: `${today}@${latestPassed}`,
          consumedKeys: passedUntriggered.map((t) => `${today}@${t}`)
        }
      }
    }
  }

  return { shouldTrigger: false }
}

export class CheckinScheduler {
  private timer: NodeJS.Timeout | null = null
  private startupTimer: NodeJS.Timeout | null = null
  private ticking = false
  private failures = new Map<string, { count: number; retryAfter: number }>()
  private readonly onIdle?: () => Promise<unknown>
  private readonly getContext: () => {
    settings: AppSettings
    sites: readonly SiteConfig[]
    dailyStatus: Record<string, SiteDailyStatus>
    isRunning: boolean
  }
  private readonly hasTriggeredKey: (key: string) => boolean
  private readonly markTriggeredKey: (key: string) => void
  private readonly onTrigger: (trigger: 'scheduled' | 'catchup') => Promise<void>

  constructor(params: {
    onIdle?: () => Promise<unknown>
    getContext: () => {
      settings: AppSettings
      sites: readonly SiteConfig[]
      dailyStatus: Record<string, SiteDailyStatus>
      isRunning: boolean
    }
    hasTriggeredKey: (key: string) => boolean
    markTriggeredKey: (key: string) => void
    onTrigger: (trigger: 'scheduled' | 'catchup') => Promise<void>
  }) {
    this.onIdle = params.onIdle
    this.getContext = params.getContext
    this.hasTriggeredKey = params.hasTriggeredKey
    this.markTriggeredKey = params.markTriggeredKey
    this.onTrigger = params.onTrigger
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick(false).catch((error) =>
        console.error('定时执行失败', error instanceof Error ? error.message : '未知错误')
      )
    }, 30_000)

    if (process.env.SITESIGN_DISABLE_STARTUP_CATCHUP !== '1') {
      this.startupTimer = setTimeout(() => {
        void this.tick(true).catch((error) =>
          console.error('启动补跑失败', error instanceof Error ? error.message : '未知错误')
        )
      }, 5_000)
    }
  }

  onSystemResume(): void {
    setTimeout(() => {
      void this.tick(true).catch((error) =>
        console.error('唤醒补跑失败', error instanceof Error ? error.message : '未知错误')
      )
    }, 3_000)
  }

  async tick(allowCatchUp: boolean): Promise<void> {
    if (this.ticking) return
    const ctx = this.getContext()
    if (ctx.isRunning) return

    const decision = evaluateScheduleTick({
      now: new Date(),
      settings: ctx.settings,
      sites: ctx.sites,
      dailyStatus: ctx.dailyStatus,
      hasTriggeredKey: this.hasTriggeredKey,
      allowCatchUp: allowCatchUp || ctx.settings.catchUpMissedSchedule
    })

    if (!decision.shouldTrigger && this.onIdle) {
      this.ticking = true
      try {
        await this.onIdle()
      } finally {
        this.ticking = false
      }
      return
    }
    if (decision.shouldTrigger && decision.scheduleKey && decision.triggerType) {
      const failed = this.failures.get(decision.scheduleKey)
      if (failed && (failed.count >= 3 || failed.retryAfter > Date.now())) return
      this.ticking = true
      try {
        await this.onTrigger(decision.triggerType)
        this.markTriggeredKey(decision.scheduleKey)
        for (const key of decision.consumedKeys ?? []) {
          this.markTriggeredKey(key)
        }
        this.failures.delete(decision.scheduleKey)
      } catch (error) {
        this.failures.set(decision.scheduleKey, {
          count: (failed?.count ?? 0) + 1,
          retryAfter: Date.now() + 30_000
        })
        throw error
      } finally {
        this.ticking = false
      }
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
