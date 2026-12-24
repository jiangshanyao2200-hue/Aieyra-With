import {
  createContext,
  useContext,
  useLayoutEffect,
  type ComponentProps,
} from 'react'
import type { LocalWorkbench } from '@/features/workbench/local'

export type AgentControls = ComponentProps<NonNullable<LocalWorkbench['frame']>>
export const FrameContext = createContext<(value?: AgentControls) => void>(
  () => {}
)

// The editor owns its controls. Only the active task drives the titlebar.
export function AgentFrame({ task }: AgentControls) {
  const publish = useContext(FrameContext)
  useLayoutEffect(() => {
    publish({ task })
    return () => publish()
  }, [publish, task])
  return null
}

export const phases = {
  wait: '等待回复',
  send: '已发送请求',
  receive: '已收到响应',
  prepare: '正在准备回复',
  think: '正在思考',
  work: '正在工作',
  draw: '正在绘图',
  answer: '正在回答',
  search: '正在搜索',
  export: '正在导出',
}
export type Phase = keyof typeof phases
export type Activity = { phase: Phase; started: number }
export function agentPhase(task: NonNullable<AgentControls['task']>): Phase {
  if (
    task.operation === '生图' ||
    task.operation === '改图' ||
    task.phase === '接收图片'
  )
    return 'draw'
  if (task.phase === '已发送请求') return 'send'
  if (task.phase === '已收到响应') return 'receive'
  if (task.phase === '正在准备回复') return 'prepare'
  if (task.phase === '正在回答') return 'answer'
  if (task.phase === '正在搜索') return 'search'
  if (task.operation === '构思' || task.phase === '正在思考') return 'think'
  if (['正在连接', '准备请求', '上游排队中', '等待正文', '等待响应'].includes(task.phase))
    return 'wait'
  return 'work'
}

export type WorkspaceControls = {
  activity?: Activity
}
export function isWorkspaceControls(
  value: unknown
): value is WorkspaceControls {
  if (!value || typeof value !== 'object') return false
  const { activity } = value as WorkspaceControls
  return (
    Object.keys(value).every((key) => key === 'activity') &&
    (activity === undefined ||
      (!!activity &&
        Object.hasOwn(phases, activity.phase) &&
        Number.isSafeInteger(activity.started) &&
        activity.started > 0))
  )
}
