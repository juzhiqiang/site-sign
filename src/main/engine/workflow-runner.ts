import {
  flowNames,
  validateProofText,
  type WorkflowReport,
  type WorkflowRun,
  type WorkflowSet,
  type WorkflowStep,
  type FlowName
} from '../../shared/workflows'
import { computeBalanceSnapshot } from './balance-verifier'

class DeclaredFailure extends Error {}

interface Observation {
  matched?: boolean
  summary?: string
  amount?: number
  text?: string
}
export interface WorkflowPort {
  /** Only top-level check-in entry points provide this. Recipes keep their live page. */
  openCheckinPage?: () => Promise<void>
  perform: (
    step: WorkflowStep,
    beforeDispatch: () => void,
    variables: ReadonlyMap<string, string>
  ) => Promise<Observation>
  onSubmit?: () => void
  onBaseline?: (value: number) => void
  onTrace?: (message: string) => void
  signal?: AbortSignal
  unit?: string
}
export async function runWorkflow(
  set: WorkflowSet,
  run: WorkflowRun,
  port: WorkflowPort
): Promise<WorkflowReport> {
  const trace: string[] = []
  const variables = new Map<string, string>()
  const log = (s: string) => {
    trace.push(s)
    port.onTrace?.(s)
  }
  let submitted = false,
    confirmed = false,
    already = false,
    budget = 300
  let before: number | undefined, after: number | undefined
  let position = ''
  let currentStep: WorkflowReport['failedAt']
  const report = (status: WorkflowReport['status'], message: string): WorkflowReport => {
    const balance =
      before === undefined && after === undefined
        ? undefined
        : computeBalanceSnapshot(before, after, {
            enabled: true,
            mode: 'dom_selector',
            unitLabel: port.unit
          }).snapshot
    return { trace, submitted, status, message, balance }
  }

  async function perform(s: WorkflowStep) {
    let dispatched = false
    for (let attempt = 0; ; attempt++) {
      if (port.signal?.aborted) throw Error('CANCELLED')
      try {
        return await port.perform(
          s,
          () => {
            dispatched = true
            if (s.action === 'submit') {
              if (submitted) throw Error('本次流程已经提交过签到')
              port.onSubmit?.()
              submitted = true
              confirmed = false
            }
          },
          variables
        )
      } catch (err) {
        if (dispatched || attempt >= (s.retries ?? 0) || port.signal?.aborted) throw err
        log(position + ' · 重试 ' + (attempt + 1))
      }
    }
  }

  async function execute(flow: FlowName, stack: FlowName[]) {
    if (stack.includes(flow)) throw Error('禁止循环调用')
    const list = set[flow]
    const root = !stack.length
    let i = root && run.startId ? list.findIndex((s) => s.id === run.startId) : 0
    if (i < 0 || !list.some((s) => !s.disabled)) throw Error(flowNames[flow] + '流程没有可执行步骤')
    while (i < list.length) {
      const s = list[i]
      if (s.disabled) {
        i++
        continue
      }
      if (--budget < 0) throw Error('执行超过 300 步')
      if (port.signal?.aborted) throw Error('CANCELLED')
      position = flowNames[flow] + ' ' + (i + 1) + ' · ' + s.name
      currentStep = { flow, id: s.id }
      const current = position
      log(current)
      let next: string | null | undefined = s.to
      if (s.action === 'call' && s.flow) {
        await execute(s.flow, [...stack, flow])
        position = current
        currentStep = { flow, id: s.id }
      } else if (s.action === 'end') return
      else if (s.action === 'fail') throw new DeclaredFailure('命中失败分支')
      else {
        const observation = await perform(s)
        if (s.action === 'branch') {
          next = observation.matched ? s.to : s.otherwise
          log(
            current +
              (observation.matched ? ' · 满足' : ' · 不满足') +
              ' → ' +
              (next === null
                ? '结束当前路径'
                : (list.find((t) => t.id === next)?.name ?? '下一步')) +
              (observation.summary ? ' · ' + observation.summary : '')
          )
        }
        if (s.action === 'extract' && s.variable && observation.text !== undefined) {
          variables.set(s.variable, observation.text)
          log('已提取变量 ' + s.variable)
        }
        if (s.action === 'balance' && observation.amount !== undefined) {
          const n = observation.amount
          if (run.flow === 'checkin' && !submitted && !confirmed && before === undefined) {
            before = n
            port.onBaseline?.(n)
          } else after = n
          log('余额 ' + n)
        }
        if (s.action === 'signed' && flow === 'checkin') already = true
        if (s.action === 'success' && flow === 'checkin') confirmed = true
      }
      log(current + ' · 完成')
      if (already || (root && run.single)) return
      if (next === null) return
      i = next ? list.findIndex((t) => t.id === next) : i + 1
      if (i < 0) throw Error('目标步骤不存在')
    }
  }

  try {
    // Older persisted flows may contain empty confirmation text. Check before any dispatch.
    const checked = new Set<FlowName>()
    const preflight = (flow: FlowName) => {
      if (checked.has(flow)) return
      checked.add(flow)
      validateProofText(set[flow], flow)
      for (const s of set[flow]) {
        if (!s.disabled && s.action === 'call' && s.flow) preflight(s.flow)
      }
    }
    preflight(run.flow)
    if (port.signal?.aborted) throw Error('CANCELLED')
    if (port.openCheckinPage && run.flow === 'checkin' && !run.startId && !run.single) {
      const first = set.checkin.find((step) => !step.disabled)
      if (first && first.action !== 'goto') {
        log('打开自定义流程起始页')
        await port.openCheckinPage()
      }
    }
    await execute(run.flow, [])
    if (already) return report('already_signed', '已确认今日已签')
    if (confirmed) return report('success', '已命中签到成功标识')
    if (submitted || (!run.single && run.flow === 'checkin'))
      return report('unverified', '未命中签到成功标识，请核实')
    return report('completed', '测试完成')
  } catch (error) {
    if (port.signal?.aborted) return report(submitted ? 'interrupted' : 'cancelled', '已停止流程')
    const failure = report(
      submitted && !(error instanceof DeclaredFailure) ? 'interrupted' : 'failed',
      (position ? position + ' · ' : '') + (error instanceof Error ? error.message : '执行失败')
    )
    if (currentStep) failure.failedAt = currentStep
    return failure
  }
}
