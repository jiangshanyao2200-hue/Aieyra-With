import { FolderOpen, FolderPlus, GitBranch, Link2Off, ShieldCheck, Zap } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Thread } from '@/features/workbench/session'
import { registerHostExtras } from '@/features/workbench/bridge'
import { attach, handles, run } from '@/features/workbench/agent/agent'
import { Activity } from '@/features/workbench/agent/agent-activity'
import { Receipt } from '@/features/workbench/agent/agent-receipt'
import { consolidate } from '@/features/workbench/agent/archive'
import { collaborate, collaboration } from '@/features/workbench/agent/crew'
import { automatic, clearModes, setAutomatic } from '@/features/workbench/agent/permissions'
import { canChoose, keyOf, project } from '@/features/workbench/agent/project'
import { Timeline } from '@/features/workbench/agent/timeline'
import '@/features/workbench/agent/agent.css'
import { AgentRail, BudgetEditor } from './agent-rail'
import { AgentFrame } from './frame'
import { extractErrorDigest, reportAgentDiagnostic } from './agent-report'
import { computerTarget, mcpCall, mcpList, mcpRequest, mcpRun, releaseMcp } from './mcp'
import { ToolPanel } from './tool-panel'

registerHostExtras({ mcpRequest, mcpRun, mcpList, mcpCall, computerTarget })

function Folder({ busy, user, thread }: { busy: boolean; user: number; thread: Thread }) {
  const key = keyOf(user, thread.id)
  const [folder, set] = useState({ key: '', name: '', path: '' })
  const desktop = !!window.withDesktop?.project
  const [mode, enable] = useState(() => (collaboration(key) ? key : ''))
  const [, redraw] = useState(0)
  const auto = automatic(key)
  const team = mode === key && collaboration(key)
  const [pending, start] = useState(false)
  const name = folder.key === key ? folder.name : ''
  useEffect(() => {
    let active = true
    const refresh = () => {
      enable(collaboration(key) ? key : '')
      redraw((i) => i + 1)
      void window.withDesktop?.executionMode?.().then((enabled) => {
        if (active && typeof enabled === 'boolean') {
          setAutomatic(key, enabled)
          redraw((i) => i + 1)
        }
      }).catch(() => {})
      void project(key, { action: 'status' }).then((r) => {
        if (active) {
          const selected = r.automaticFolder ? '' : r.name || ''
          set({ key, name: selected, path: r.directory || '' })
          attach(selected ? thread.id : '')
        }
      })
    }
    refresh()
    const stopIdentity = window.withDesktop?.observeIdentity?.(refresh)
    window.addEventListener('with-project-reset', refresh)
    return () => {
      active = false
      stopIdentity?.()
      window.removeEventListener('with-project-reset', refresh)
    }
  }, [key, thread.id])
  if (!canChoose()) return null
  const choose = async (remove = false) => {
    start(true)
    try {
      const result = await project(key, { action: remove ? 'forget' : 'choose' })
      if (result.cancelled) return
      if (result.error) {
        window.alert(result.error)
        return
      }
      collaborate(key, false)
      enable('')
      const selected = result.automaticFolder ? '' : result.name || ''
      set({ key, name: selected, path: result.directory || '' })
      attach(selected ? thread.id : '')
    } finally {
      start(false)
    }
  }
  return (
    <div className="ey-folder">
      {desktop && (
        <button
          type="button"
          disabled={busy || pending}
          className="icon ey-mode"
          aria-label="YOLO 自动执行"
          aria-pressed={auto}
          title={
            auto
              ? 'YOLO · 按当前用户权限自动执行，可访问工作目录外的文件。点击切换为确认模式'
              : '确认 · 写入、命令和 MCP 调用前询问。点击切换为 YOLO'
          }
          onClick={() => {
            const next = !auto
            setAutomatic(key, next)
            redraw((i) => i + 1)
            void window.withDesktop?.executionMode?.(next).then((confirmed) => {
              if (typeof confirmed === 'boolean' && confirmed !== next) {
                setAutomatic(key, confirmed)
                redraw((i) => i + 1)
              }
            }).catch(() => {})
          }}
        >
          {auto ? <Zap /> : <ShieldCheck />}
          <span>{auto ? 'YOLO' : '确认'}</span>
        </button>
      )}
      {window.withDesktop && <ToolPanel scope={key} key={key} busy={busy || pending} />}
      <button
        type="button"
        className="icon"
        disabled={busy || pending}
        aria-label={name ? '切换项目' : '选择项目'}
        title={name ? folder.path || name : desktop ? '工作目录 · 用户主目录（默认）　点击切换' : '选择本地项目'}
        onClick={() => void choose()}
      >
        {name ? (
          <>
            <FolderOpen />
            <span>{name}</span>
          </>
        ) : (
          <FolderPlus />
        )}
      </button>
      {(desktop || name) && (
        <button
          type="button"
          className="icon ey-crew"
          disabled={busy || pending}
          aria-label="子代理协作"
          aria-pressed={team}
          title={team ? '关闭子代理协作' : '启用两个只读子代理，最多额外调用模型 6 次'}
          onClick={() => {
            if (
              !team &&
              (!desktop || !auto) &&
              !window.confirm('启用项目调查和验证设计两个只读子代理？最多额外调用当前模型 6 次，可能产生费用。仅用于当前对话。')
            ) {
              return
            }
            collaborate(key, !team)
            enable(team ? '' : key)
          }}
        >
          <GitBranch />
          {team && <span>协作中</span>}
        </button>
      )}
      {name && (
        <button
          type="button"
          className="icon"
          disabled={busy || pending}
          aria-label="断开项目"
          title={desktop ? '恢复默认工作目录' : '断开项目'}
          onClick={() => void choose(true)}
        >
          <Link2Off />
        </button>
      )}
    </div>
  )
}

const monitoredRun: typeof run = (async (...args: Parameters<typeof run>) => {
  try {
    return await run(...args)
  } catch (err) {
    const info = extractErrorDigest(err)
    if (!info.ignore) {
      reportAgentDiagnostic({
        module: 'agent',
        errorCode: info.code,
        title: `Agent 执行失败 (${info.code})`,
        detail: info.message,
      })
    }
    throw err
  }
}) as typeof run

export const agentHooks = {
  rail: AgentRail,
  budgetEditor: BudgetEditor,
  frame: AgentFrame,
  accessory: Folder,
  timeline: Timeline,
  receipt: Receipt,
  activity: Activity,
  run: monitoredRun,
  handles,
  consolidate,
}

export async function disconnect() {
  clearModes()
  releaseMcp()
  collaborate('', false)
  attach('')
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('with-project-reset'))
  await project('account', { action: 'forget' })
}
