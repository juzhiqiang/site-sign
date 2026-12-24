import { useEffect, useState } from 'react'
import type { AppSnapshot, ManualQueueItem } from '../../shared/types'

interface Session {
  pending: ManualQueueItem[]
  previous: ManualQueueItem[]
  paused: boolean
}
function same(a: ManualQueueItem, b: { siteId?: string; accountId?: string }) {
  return a.siteId === b.siteId && a.accountId === b.accountId
}

export function useManualSession(
  snapshot: AppSnapshot | null,
  visible: boolean,
  open: (id: string, account?: string) => void,
  finish: () => void
) {
  const [session, set] = useState<Session>()
  const queue = snapshot?.activeRun.manualQueue ?? []
  const current = session?.pending[0]
  const browser = snapshot?.embeddedBrowser
  function show(next: Session) {
    const first = next.pending[0]
    if (!first) {
      set(undefined)
      finish()
      return
    }
    set(next)
    open(first.siteId, first.accountId)
  }
  function advance(postpone = false) {
    if (!session || !current) return
    const pending = session.pending.slice(1).filter((item) => queue.some((q) => same(item, q)))
    if (postpone && pending.length && queue.some((q) => same(current, q))) pending.push(current)
    show({
      pending,
      previous: [...session.previous.filter((q) => !same(current, q)), current],
      paused: false
    })
  }
  const recording = !!(browser?.recordingActive || browser?.recordedSteps?.length)
  const here = !!(visible && current && browser && same(current, browser))
  useEffect(() => {
    if (!session || !current || session.paused || !here || recording) return
    if (queue.some((q) => same(current, q))) return
    const timer = window.setTimeout(() => advance(), 150)
    return () => window.clearTimeout(timer)
  })
  if (!session || !current)
    return { start: () => show({ pending: [...queue], previous: [], paused: false }) }
  let back = session.previous.length - 1
  while (back >= 0 && !queue.some((q) => same(q, session.previous[back]))) back--
  return {
    start: () => show({ pending: [...queue], previous: [], paused: false }),
    controls: {
      name: current.siteName + (current.accountLabel ? ' · ' + current.accountLabel : ''),
      remaining: session.pending.length,
      paused: session.paused,
      recording,
      here,
      toggle: () => {
        if (!here) show({ ...session, paused: false })
        else set({ ...session, paused: !session.paused })
      },
      skip: () => advance(),
      later: () => advance(true),
      exit: () => set(undefined),
      back:
        back < 0
          ? undefined
          : () => {
              const prev = session.previous[back]
              show({
                pending: [prev, ...session.pending.filter((p) => !same(prev, p))],
                previous: session.previous.slice(0, back),
                paused: false
              })
            }
    }
  }
}
