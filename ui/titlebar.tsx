import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  House,
  ArrowLeft,
  RotateCw,
  Sparkles,
  Layers,
  ArrowUpCircle,
  Minus,
  Square,
  Copy,
  X,
} from 'lucide-react'
import { Brand } from './brand'
import { agentPhase, type WorkspaceControls, type AgentControls } from './frame'
import './titlebar.css'

const links = {
  website: 'https://api.aieyra.cn/',
  account: 'https://api.aieyra.cn/dashboard',
  ranking: 'https://api.aieyra.cn/dashboard?tab=ranking',
  prices: 'https://api.aieyra.cn/model-prices',
  cloud: 'https://os.aieyra.cn/',
  community: 'https://qm.qq.com/q/vBtTlvQ2Ag',
  store: 'https://pay.ldxp.cn/shop/aieyra',
}
type Page = keyof typeof links
export type SiteState = {
  state: 'local' | 'idle' | 'loading' | 'ready' | 'error'
  host?: string
  back?: boolean
  visit?: View
}
type Shell = {
  site?(
    action: 'sync' | 'reload' | 'back' | 'home' | 'login' | 'sign-out',
    input?: { active: boolean; top: number; account: number }
  ): Promise<void>
  observeIdentity?(notify: () => void): () => void
  observeSite?(notify: (state: SiteState) => void): () => void
  opticalText?(value:string):Promise<string>
  readPublicPage?(value:string,id:string):Promise<string>
  publicSearch?(query:string,id?:string):Promise<string>
  cancelSearch?(id:string):Promise<void>
  mounted?(): Promise<void>
  update?(
    action: 'status' | 'check' | 'disable' | 'enable' | 'restart' | 'apply'
  ): Promise<import('./updates').UpdateState>
  hub?(
    action: 'overview' | 'submit-feedback' | 'vote-feedback' | 'delete-feedback' | 'report-agent-issue',
    input?: Record<string, unknown>
  ): Promise<unknown>
  storage?(
    action: 'info' | 'open' | 'migrate' | 'reset'
  ): Promise<{
    portable?: boolean
    dataRoot?: string
    defaultDataRoot?: string
    custom?: boolean
    bytes?: number
    lastError?: string
    ok?: boolean
    cancelled?: boolean
    migrating?: boolean
    to?: string
    error?: string
  }>
  project(
    scope: string,
    input: Record<string, unknown>
  ): Promise<import('@/features/workbench/agent/project').Reply>
  executionMode?(value?: boolean): Promise<boolean>
  observeProjectOutput?(
    notify: (payload: { scope: string; action: string; output: string }) => void
  ): () => void
  connection?(
    input: Record<string, unknown>
  ): Promise<import('./support').ClientInfo>
  minimize(): Promise<void>
  toggle(): Promise<void>
  close(): Promise<void>
  open(page: Page): Promise<void>
  observe(notify: (max: boolean) => void): () => void
  retention(): Promise<{ available: boolean; enabled: boolean }>
  remember(value: boolean): Promise<boolean>
}
declare global {
  interface Window {
    withDesktop?: Shell
  }
}

export function showWorkbench() {
  window.dispatchEvent(new Event('with-workbench'))
}
export function openPublic(page: Page) {
  if (!Object.hasOwn(links, page)) return
  if (window.withDesktop) void window.withDesktop.open(page)
  else window.open(links[page], '_blank', 'noopener,noreferrer')
}
export type View = 'home' | 'desk' | 'canvas' | 'updates'
type Props = {
  page: View
  site: SiteState
  user?: number
  login: () => void
  visit: (page: View) => void
  busy: boolean
  workspace?: WorkspaceControls
  agent?: AgentControls
}
const homeSection = { id: 'home', name: 'Home', Icon: House, tip: '官网首页' } as const
const memberSections = [
  { id: 'desk', name: 'Agent', Icon: Sparkles, tip: '对话与任务' },
  { id: 'canvas', name: 'Workspace', Icon: Layers, tip: '创作画布' },
] as const
const updateSection = { id: 'updates', name: '更新', Icon: ArrowUpCircle, tip: '增量更新与反馈' } as const
const idle = () => () => {}
export function Titlebar({
  page,
  site,
  user,
  login,
  visit,
  busy,
  workspace,
  agent,
}: Props) {
  const home = page === 'home',
    canvas = page === 'canvas'
  const shell = window.withDesktop
  const [large, setLarge] = useState(false)
  useEffect(() => shell?.observe(setLarge), [shell])
  const task = agent?.task
  const getPhase = () => (task ? agentPhase(task) : undefined)
  const phase = useSyncExternalStore(task?.subscribe ?? idle, getPhase, getPhase)
  const current = canvas
    ? workspace?.activity
    : !home && task && phase
      ? { phase, started: task.started }
      : undefined
  return (
    <header className="with-titlebar" aria-label="应用顶栏">
      <div className="with-leading" data-view={page}>
        {home && site.state !== 'local' && (
          <div className="with-browser" role="group" aria-label="官网导航">
            <button
              type="button"
              title="返回上一页"
              aria-label="返回上一页"
              disabled={!site.back}
              onClick={() => void shell?.site?.('back')}
            >
              <ArrowLeft />
            </button>
            <button
              type="button"
              title="刷新官网"
              aria-label="刷新官网"
              onClick={() => void shell?.site?.('reload')}
            >
              <RotateCw />
            </button>
            {site.host && site.host !== 'api.aieyra.cn' && (
              <span>{site.host}</span>
            )}
          </div>
        )}
        <Brand page={page} activity={current} />
      </div>
      <nav aria-label="应用导航" data-page={page} data-signed-in={user ? 'true' : 'false'}>
        {(user
          ? [homeSection, ...memberSections, ...(shell?.hub ? [updateSection] : [])]
          : [homeSection]
        ).map(({ name, id, Icon, tip }, i) => {
          const running =
            page !== id &&
            (id === 'desk'
              ? task
              : id === 'canvas'
                ? workspace?.activity
                : false)
          const emerged = id !== 'home'
          return (
            <button
              key={id}
              type="button"
              data-view={id}
              className={emerged ? 'with-nav-emerge' : undefined}
              style={emerged ? ({ '--nav-i': i } as CSSProperties) : undefined}
              aria-label={name}
              title={
                name +
                ' · ' +
                tip +
                '　Alt+' +
                (i + 1) +
                (running ? ' · 任务进行中' : '')
              }
              aria-pressed={page === id}
              data-running={!!running || undefined}
              onClick={() =>
                home && id === 'home' && site.state !== 'local'
                  ? void shell?.site?.('home')
                  : visit(id)
              }
            >
              <Icon aria-hidden="true" />
              <span>{name}</span>
            </button>
          )
        })}
      </nav>
      <div className="with-end">
        {busy && (
          <span className="with-checking" role="status">
            正在连接…
          </span>
        )}
        {!busy && !user && (!home || site.state !== 'local') && (
          <button className="with-enter" type="button" onClick={login}>
            {site.state === 'local' ? '首页登录' : '网页登录'}
          </button>
        )}
        <div id="with-account" />
        {shell && (
          <div className="with-window" role="group" aria-label="窗口控制">
            <button
              type="button"
              title="最小化"
              aria-label="最小化"
              onClick={() => void shell.minimize()}
            >
              <Minus />
            </button>
            <button
              type="button"
              title={large ? '还原' : '最大化'}
              aria-label={large ? '还原' : '最大化'}
              onClick={() => void shell.toggle()}
            >
              {large ? <Copy /> : <Square />}
            </button>
            <button
              type="button"
              className="with-close"
              title="关闭"
              aria-label="关闭"
              onClick={() => void shell.close()}
            >
              <X />
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
