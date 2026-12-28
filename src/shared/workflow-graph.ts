import { flowNames, validateFlowGraph, type FlowName, type WorkflowStep } from './workflows'

export type WorkflowOutput = 'next' | 'yes' | 'no'

export interface WorkflowCanvasLink {
  id: string
  source: string
  target: string
  output: WorkflowOutput
  label?: string
  explicit: boolean
}

function isTerminal(step: WorkflowStep, flow: FlowName) {
  return (
    step.action === 'end' ||
    step.action === 'fail' ||
    (flow === 'checkin' && step.action === 'signed')
  )
}

function destination(
  step: WorkflowStep,
  index: number,
  list: WorkflowStep[],
  key: 'to' | 'otherwise'
) {
  const value = step[key]
  return value === undefined ? list[index + 1]?.id : (value ?? undefined)
}

export function workflowCanvasLinks(list: WorkflowStep[], flow: FlowName): WorkflowCanvasLink[] {
  const links: WorkflowCanvasLink[] = []
  list.forEach((step, index) => {
    if (step.disabled) {
      const target = list[index + 1]?.id
      if (target)
        links.push({
          id: `${step.id}:next`,
          source: step.id,
          target,
          output: 'next',
          explicit: false
        })
      return
    }
    if (isTerminal(step, flow)) return
    if (step.action === 'branch') {
      const yes = destination(step, index, list, 'to')
      const no = destination(step, index, list, 'otherwise')
      if (yes)
        links.push({
          id: `${step.id}:yes`,
          source: step.id,
          target: yes,
          output: 'yes',
          label: '满足',
          explicit: step.to !== undefined
        })
      if (no)
        links.push({
          id: `${step.id}:no`,
          source: step.id,
          target: no,
          output: 'no',
          label: '不满足',
          explicit: step.otherwise !== undefined
        })
      return
    }
    const target = destination(step, index, list, 'to')
    if (target)
      links.push({
        id: `${step.id}:next`,
        source: step.id,
        target,
        output: 'next',
        explicit: step.to !== undefined
      })
  })
  return links
}

export function connectWorkflowPath(
  list: WorkflowStep[],
  flow: FlowName,
  sourceId: string,
  output: WorkflowOutput,
  targetId: string | null
): WorkflowStep[] {
  const source = list.find((step) => step.id === sourceId)
  if (!source) throw Error('找不到连线起点')
  if (targetId !== null && !list.some((step) => step.id === targetId))
    throw Error('只能连接当前流程中的节点')
  if (targetId === sourceId) throw Error('节点不能连接到自身')
  if ((output === 'yes' || output === 'no') !== (source.action === 'branch'))
    throw Error('连线端口与步骤类型不匹配')
  if (source.disabled || isTerminal(source, flow)) throw Error('此节点没有可编辑的后继路径')

  const field = output === 'no' ? 'otherwise' : 'to'
  const next = list.map((step) => (step.id === sourceId ? { ...step, [field]: targetId } : step))
  try {
    validateFlowGraph(next, flow)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : flowNames[flow] + '流程连线无效', {
      cause: error
    })
  }
  return next
}
