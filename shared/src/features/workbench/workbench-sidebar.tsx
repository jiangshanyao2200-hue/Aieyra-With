import { PanelLeft, Plus, RefreshCw, X } from 'lucide-react'
import type { ReactNode, RefObject } from 'react'
import { local as installed } from './local'
import type { Progress } from './progress'
import type { Panel } from './run-flow'
import type { Entry, Settings, Thread, ThreadGroup } from './session'
import { SidebarThreads } from './sidebar-threads'
import { UserMenu } from './user-menu'

const seal = '/static/media/aieyra-seal.018e8f7ec8c3.webp'

export function WorkbenchSidebar(props: {
  sidebar: RefObject<HTMLElement | null>
  narrowDrawer: boolean
  mobile: boolean
  phone: boolean
  busy: boolean
  routingLocked: boolean
  user: number
  account: { name: string; avatar: string }
  thread: Thread
  history: Entry[]
  historySize: number
  groups?: ThreadGroup[]
  threadGroups?: Record<string, string>
  threadOrder?: string[]
  stage?: Progress
  polishing?: Progress
  models: ReactNode
  tools: ReactNode
  editActions: ReactNode
  onToggleSidebar: () => void
  onNavigate: (id?: string) => void
  onMoreHistory: () => void
  onUpdateSettings: (patch: Partial<Settings>) => void
  onRequestDelete: (entry: Entry) => void
  onSync: () => void
  onSignOut?: () => void
  onOpenPanel: (panel: Panel) => void
  onOpenUsage: () => void
}) {
  const {
    sidebar, narrowDrawer, mobile, phone, busy, routingLocked, user, account, thread, history,
    historySize, groups, threadGroups, threadOrder, stage, polishing, models, tools, editActions,
    onToggleSidebar, onNavigate, onMoreHistory, onUpdateSettings, onRequestDelete, onSync,
    onSignOut, onOpenPanel, onOpenUsage,
  } = props
  return (
    <aside id="workspace-menu" aria-label="工作台菜单" data-version={installed?.version} ref={sidebar} inert={narrowDrawer && !mobile}>
      {installed?.frame && <installed.frame task={stage ?? polishing} />}
      <div className="brand-row">
        <div className="wordmark">
          <img src={seal} alt="" />
          Aieyra
        </div>
        <button type="button" className="icon" aria-label="收起侧栏" onClick={onToggleSidebar}>
          {narrowDrawer ? <X /> : <PanelLeft />}
        </button>
      </div>
      <div className="drawer-list">
        <button type="button" className="new-chat" disabled={routingLocked} onClick={() => onNavigate()}>
          <Plus />
          新建对话
        </button>
        {phone && (
          <section className="phone-tools" aria-label="对话与绘画">
            <h2>对话与绘画</h2>
            {models}
            {tools}
          </section>
        )}
        {phone && history.length > 0 && !!thread.turns.length && (
          <div className="phone-actions" role="group" aria-label="管理当前对话">
            {editActions}
          </div>
        )}
        <SidebarThreads
          history={history}
          currentId={thread.id}
          historySize={historySize}
          routingLocked={routingLocked}
          groups={groups ?? []}
          threadGroups={threadGroups ?? {}}
          threadOrder={threadOrder ?? []}
          onNavigate={(id) => onNavigate(id)}
          onMoreHistory={onMoreHistory}
          onUpdateSettings={onUpdateSettings}
          onRequestDelete={onRequestDelete}
        />
      </div>
      <div className="side-bottom">
        <div className="sidebar-actions">
          <button type="button" className="plain sync-list" disabled={routingLocked} onClick={onSync}>
            <RefreshCw />
            刷新会话
          </button>
          <div id="motion-slot" />
        </div>
        <UserMenu
          signOut={onSignOut}
          privacy={() => onOpenPanel('storage')}
          companion={() => onOpenPanel('companion')}
          custom={() => onOpenPanel('provider')}
          user={user}
          person={account}
          busy={busy}
          usage={onOpenUsage}
        />
      </div>
    </aside>
  )
}
