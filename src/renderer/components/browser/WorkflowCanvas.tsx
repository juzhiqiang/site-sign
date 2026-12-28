import { useCallback, useMemo } from 'react'
import dagre from '@dagrejs/dagre'
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  actionNames,
  flowNames,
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
  flow: FlowName
  selected: boolean
}

type CanvasNode = Node<CanvasNodeData, 'workflow'>

function detail(step: WorkflowStep) {
  if (step.disabled) return '已停用'
  if (step.action === 'wait') return `${step.ms ?? 0} 毫秒`
  if (step.action === 'goto') return step.url || '未设置网址'
  if (step.action === 'call') return `调用${flowNames[step.flow ?? 'login']}流程`
  return step.selector || actionNames[step.action]
}

function WorkflowNode({ data }: NodeProps<CanvasNode>) {
  const { step, index, selected } = data
  const branch = step.action === 'branch'
  return (
    <div
      className={`wf-canvas-node${selected ? ' is-selected' : ''}${step.disabled ? ' is-disabled' : ''}`}
    >
      <Handle type="target" position={Position.Left} id="in" />
      <div className="wf-canvas-node-kicker">
        <span>{String(index + 1).padStart(2, '0')}</span>
        <span>{actionNames[step.action]}</span>
      </div>
      <strong>{step.name || '待命名'}</strong>
      <span className="wf-canvas-node-detail">{detail(step)}</span>
      {branch ? (
        <>
          <Handle type="source" position={Position.Right} id="yes" style={{ top: '36%' }} />
          <Handle type="source" position={Position.Right} id="no" style={{ top: '70%' }} />
          <span className="wf-canvas-port-label yes">满足</span>
          <span className="wf-canvas-port-label no">不满足</span>
        </>
      ) : (
        <Handle type="source" position={Position.Right} id="next" />
      )}
    </div>
  )
}

const nodeTypes = { workflow: WorkflowNode }
const nodeWidth = 220
const nodeHeight = 84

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

function outputFor(connection: { sourceHandle?: string | null }): WorkflowOutput {
  return connection.sourceHandle === 'yes'
    ? 'yes'
    : connection.sourceHandle === 'no'
      ? 'no'
      : 'next'
}

export function WorkflowCanvas({
  list,
  flow,
  selected,
  locked,
  onSelect,
  addAction,
  onAddAction,
  onAdd,
  onChange,
  onError
}: Props) {
  const nodes = useMemo<CanvasNode[]>(
    () =>
      list.map((step, index) => ({
        id: step.id,
        type: 'workflow',
        position: initialPosition(step, index),
        data: { step, index, flow, selected: step.id === selected }
      })),
    [flow, list, selected]
  )
  const edges = useMemo<Edge[]>(
    () =>
      workflowCanvasLinks(list, flow).map((link) => ({
        id: link.id,
        source: link.source,
        target: link.target,
        sourceHandle: link.output,
        label: link.label,
        animated: link.explicit,
        type: 'smoothstep',
        className: link.explicit ? 'wf-canvas-edge explicit' : 'wf-canvas-edge'
      })),
    [flow, list]
  )
  const connect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return
      try {
        onChange(
          connectWorkflowPath(
            list,
            flow,
            connection.source,
            outputFor(connection),
            connection.target
          )
        )
      } catch (error) {
        onError(error instanceof Error ? error.message : '连线无效')
      }
    },
    [flow, list, onChange, onError]
  )
  const deleteEdge = useCallback(
    (edge: Edge) => {
      const source = list.find((step) => step.id === edge.source)
      if (!source) return
      try {
        onChange(connectWorkflowPath(list, flow, edge.source, outputFor(edge), null))
      } catch (error) {
        onError(error instanceof Error ? error.message : '无法删除连线')
      }
    },
    [flow, list, onChange, onError]
  )
  const changePosition = useCallback(
    (_event: unknown, node: CanvasNode) => {
      onChange(
        list.map((step) => (step.id === node.id ? { ...step, position: node.position } : step))
      )
    },
    [list, onChange]
  )
  const autoLayout = () => onChange(layout(list, flow))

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
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesConnectable={!locked}
        nodesDraggable={!locked}
        elementsSelectable={!locked}
        fitView
        fitViewOptions={{ padding: 0.22 }}
        onNodeClick={(_event, node) => onSelect(node.id)}
        onNodeDragStop={changePosition}
        onConnect={connect}
        onEdgesDelete={(deleted) => deleted.forEach(deleteEdge)}
        deleteKeyCode={locked ? null : ['Backspace', 'Delete']}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} />
        <MiniMap pannable zoomable nodeColor="var(--accent-primary)" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  )
}
