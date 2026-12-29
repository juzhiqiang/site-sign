import { memo, useLayoutEffect, useRef, useState } from 'react'
import dagre from '@dagrejs/dagre'
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  type OnNodesChange,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  actionNames,
  flowNames,
  workflowActionLabel,
  type FlowName,
  type WorkflowAction,
  type WorkflowStep
} from '../../../shared/workflows'
import {
  connectWorkflowPath,
  workflowCanvasLinks,
  type WorkflowOutput
} from '../../../shared/workflow-graph'

interface Props {
  list: WorkflowStep[]
  flow: FlowName
  selected?: string
  locked: boolean
  onSelect: (id: string) => void
  addAction: WorkflowAction
  onAddAction: (action: WorkflowAction) => void
  onAdd: () => void
  onChange: (list: WorkflowStep[]) => void
  onError: (message: string) => void
}

interface CanvasNodeData {
  [key: string]: unknown
  step: WorkflowStep
  index: number
}

type CanvasNode = Node<CanvasNodeData, 'workflow'>

function detail(step: WorkflowStep) {
  if (step.disabled) return '已停用'
  if (step.action === 'wait') return `${step.ms ?? 0} 毫秒`
  if (step.action === 'goto') return step.url || '未设置网址'
  if (step.action === 'call') return `调用${flowNames[step.flow ?? 'login']}流程`
  return step.selector || actionNames[step.action]
}

const WorkflowNode = memo(function WorkflowNode({ data, selected }: NodeProps<CanvasNode>) {
  const { step, index } = data
  const branch = step.action === 'branch' && !step.disabled
  return (
    <div
      className={`wf-canvas-node${selected ? ' is-selected' : ''}${step.disabled ? ' is-disabled' : ''}${branch ? ' is-branch' : ''}`}
    >
      <Handle type="target" position={Position.Left} id="in" />
      <div className="wf-canvas-node-kicker">
        <span>{String(index + 1).padStart(2, '0')}</span>
        <span>{workflowActionLabel(step)}</span>
      </div>
      <strong>{step.name || '待命名'}</strong>
      <span className="wf-canvas-node-detail">{detail(step)}</span>
      {branch ? (
        <>
          <Handle type="source" position={Position.Right} id="yes" style={yesPort} />
          <Handle type="source" position={Position.Right} id="no" style={noPort} />
          <span className="wf-canvas-port-label yes" style={yesPort}>
            满足
          </span>
          <span className="wf-canvas-port-label no" style={noPort}>
            不满足
          </span>
        </>
      ) : (
        <Handle type="source" position={Position.Right} id="next" />
      )}
    </div>
  )
})

const nodeTypes = { workflow: WorkflowNode }
const nodeWidth = 220
const nodeHeight = 84
const fitOptions = { padding: 36, maxZoom: 1.25 }
const initialFitOptions = { ...fitOptions, minZoom: 0.5 }
const miniMapStyle = { width: 128, height: 82 }
const deleteKeys = ['Backspace', 'Delete']
const proOptions = { hideAttribution: true }
const yesPort = { top: 29 }
const noPort = { top: 58 }

// 端口随节点一起虚拟化。提供固定几何信息，视口外的端点无需挂载 DOM 测量。
function port(id: WorkflowOutput | 'in', top = nodeHeight / 2 - 1) {
  const input = id === 'in'
  // 端口相对卡片内边缘定位，画布坐标包含 1px 边框。
  return {
    id,
    type: input ? 'target' : 'source',
    position: input ? Position.Left : Position.Right,
    x: (input ? 1 : nodeWidth - 1) - 4.5,
    y: top + 1 - 4.5,
    width: 9,
    height: 9
  } as const
}
const branchPorts = [port('in'), port('yes', yesPort.top), port('no', noPort.top)]
const normalPorts = [port('in'), port('next')]

function initialPosition(step: WorkflowStep, index: number) {
  return step.position ?? { x: (index % 3) * 280 + 40, y: Math.floor(index / 3) * 150 + 40 }
}

function layout(list: WorkflowStep[], flow: FlowName): WorkflowStep[] {
  const graph = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}))
  graph.setGraph({ rankdir: 'LR', nodesep: 55, ranksep: 100, marginx: 40, marginy: 40 })
  list.forEach((step) => graph.setNode(step.id, { width: nodeWidth, height: nodeHeight }))
  workflowCanvasLinks(list, flow).forEach((link) => graph.setEdge(link.source, link.target))
  dagre.layout(graph)
  return list.map((step) => {
    const node = graph.node(step.id)
    return node
      ? {
          ...step,
          position: {
            x: Math.max(0, node.x - nodeWidth / 2),
            y: Math.max(0, node.y - nodeHeight / 2)
          }
        }
      : step
  })
}

function canvasNodes(
  list: WorkflowStep[],
  selected?: string,
  previous: CanvasNode[] = []
): CanvasNode[] {
  return list.map((step, index) => {
    const node = previous[index]
    if (node?.data.step === step && node.selected === (step.id === selected)) return node
    return {
      id: step.id,
      type: 'workflow',
      data: { step, index },
      position: initialPosition(step, index),
      selected: step.id === selected,
      deletable: false,
      width: nodeWidth,
      height: nodeHeight,
      measured: { width: nodeWidth, height: nodeHeight },
      handles: step.action === 'branch' && !step.disabled ? branchPorts : normalPorts
    }
  })
}

function canvasEdges(list: WorkflowStep[], flow: FlowName): Edge[] {
  return workflowCanvasLinks(list, flow).map(({ id, source, target, output, explicit, label }) => ({
    id,
    source,
    target,
    sourceHandle: output,
    ariaLabel: label,
    type: 'smoothstep',
    className: explicit ? 'wf-canvas-edge explicit' : 'wf-canvas-edge'
  }))
}

// React Flow 持有拖动、选择和视口。仅在编辑器的草稿发生变化时同步模型。
function useCanvasDraft({ list, flow, selected, onChange }: Props) {
  const [canvas, init] = useState<ReactFlowInstance<CanvasNode>>()
  const [nodes] = useState(() => canvasNodes(list, selected))
  const [edges] = useState(() => canvasEdges(list, flow))
  const fitAfterLayout = useRef(false)
  const previous = useRef(list)
  useLayoutEffect(() => {
    const old = previous.current
    if (!canvas || old === list) return
    previous.current = list
    canvas.setNodes((current) => canvasNodes(list, selected, current))
    const routesChanged =
      list.length !== old.length ||
      list.some((step, i) => {
        const prior = old[i]
        return (
          step.id !== prior.id ||
          step.action !== prior.action ||
          step.disabled !== prior.disabled ||
          step.to !== prior.to ||
          step.otherwise !== prior.otherwise
        )
      })
    if (routesChanged) canvas.setEdges(canvasEdges(list, flow))
    if (fitAfterLayout.current) {
      fitAfterLayout.current = false
      void canvas.fitView(fitOptions)
    } else if (list.length > old.length) {
      const index = list.findIndex((step) => step.id === selected)
      if (index < 0) return
      const { x, y } = initialPosition(list[index], index)
      void canvas.setCenter(x + nodeWidth / 2, y + nodeHeight / 2, {
        zoom: Math.max(0.5, canvas.getZoom())
      })
    }
  }, [canvas, flow, list, selected])
  const autoLayout = () => {
    fitAfterLayout.current = true
    onChange(layout(list, flow))
  }
  return { nodes, edges, init, autoLayout }
}

export function WorkflowCanvas(props: Props) {
  const { list, flow, locked, onSelect, addAction, onAddAction, onAdd, onChange, onError } = props
  const { nodes, edges, init, autoLayout } = useCanvasDraft(props)
  const changeNodes: OnNodesChange<CanvasNode> = (changes) => {
    if (locked) return
    const active = changes.getByType('select').find((change) => change.selected)
    if (active) onSelect(active.id)
    const moved = changes
      .getByType('position')
      .filter((change) => !change.dragging && change.position)
    if (!moved.length) return
    const positions = new Map(moved.map(({ id, position }) => [id, position]))
    onChange(
      list.map((step) => {
        const position = positions.get(step.id)
        return position ? { ...step, position } : step
      })
    )
  }

  function changePaths(paths: Pick<Edge, 'source' | 'sourceHandle'>[], target: string | null) {
    if (locked) return
    try {
      let next = list
      for (const { source, sourceHandle } of paths) {
        const output = sourceHandle === 'yes' || sourceHandle === 'no' ? sourceHandle : 'next'
        next = connectWorkflowPath(next, flow, source, output, target)
      }
      onChange(next)
    } catch (error) {
      onError(error instanceof Error ? error.message : '连线无效')
    }
  }

  return (
    <div className="wf-canvas" data-testid="workflow-diagram">
      <div className="wf-canvas-toolbar">
        <span>蓝图画布 · {flowNames[flow]}</span>
        <select
          aria-label="蓝图节点类型"
          disabled={locked}
          value={addAction}
          onChange={(event) => onAddAction(event.target.value as WorkflowAction)}
        >
          {Object.entries(actionNames).map(([value, title]) => (
            <option key={value} value={value}>
              {title}
            </option>
          ))}
        </select>
        <button type="button" className="btn-secondary" disabled={locked} onClick={onAdd}>
          添加节点
        </button>
        <button type="button" className="btn-secondary" disabled={locked} onClick={autoLayout}>
          自动布局
        </button>
        <span className="wf-canvas-help">拖动节点移动，拖动端口连接路径，选中节点后编辑属性</span>
      </div>
      <ReactFlow<CanvasNode, Edge>
        onInit={init}
        defaultNodes={nodes}
        defaultEdges={edges}
        onlyRenderVisibleElements
        elevateEdgesOnSelect={false}
        nodeDragThreshold={0}
        minZoom={0.01}
        nodeTypes={nodeTypes}
        nodesConnectable={!locked}
        nodesDraggable={!locked}
        elementsSelectable={!locked}
        fitView
        fitViewOptions={initialFitOptions}
        onNodesChange={changeNodes}
        onConnect={(connection) => changePaths([connection], connection.target)}
        onBeforeDelete={async ({ edges: deleted }) => {
          // 校验通过后由草稿同步连线，避免误删停用节点的顺序路径。
          if (deleted.length) changePaths(deleted, null)
          return false
        }}
        deleteKeyCode={locked ? null : deleteKeys}
        proOptions={proOptions}
      >
        <Background gap={20} size={1} />
        <MiniMap style={miniMapStyle} pannable zoomable nodeColor="var(--accent-primary)" />
        <Controls showInteractive={false} fitViewOptions={fitOptions} />
      </ReactFlow>
    </div>
  )
}
