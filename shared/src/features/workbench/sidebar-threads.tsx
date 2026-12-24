import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, MessageCircle, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import type { Entry, Settings } from './session'
import { GroupContextMenu, ThreadContextMenu, type ContextMenuState } from './sidebar-thread-menu'
import {
  createGroup,
  dropThreadOnGroup,
  moveThreadToGroup,
  removeGroup,
  renameGroup,
  reorderThread,
  sortEntries,
  toggleGroup,
  type ThreadGroup,
} from './thread-groups'
import './sidebar-threads.css'

const THREAD_MIME = 'application/x-aieyra-thread'

type DropState =
  | { kind: 'thread'; id: string; position: 'before' | 'after' }
  | { kind: 'group'; id: string }
  | { kind: 'ungrouped' }

type EditorState =
  | { mode: 'create'; moveThreadId?: string }
  | { mode: 'rename'; groupId: string; initial: string }

function GroupNameBar({
  editor,
  onSubmit,
  onCancel,
}: {
  editor: EditorState
  onSubmit: (name: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(editor.mode === 'rename' ? editor.initial : '')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [editor])
  let placeholder = '输入分组名称…'
  if (editor.mode === 'rename') placeholder = '输入新分组名…'
  else if (editor.moveThreadId) placeholder = '新分组名（回车创建并移入）'
  return (
    <form
      className="group-editor"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) onSubmit(name)
      }}
    >
      <input
        ref={ref}
        type="text"
        maxLength={32}
        value={name}
        aria-label={editor.mode === 'rename' ? '重命名分组' : '新建会话分组名称'}
        placeholder={placeholder}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onCancel()
          }
        }}
      />
      <button type="submit" className="icon" aria-label="确认分组名称" disabled={!name.trim()}>
        <Check />
      </button>
      <button type="button" className="icon" aria-label="取消" onClick={onCancel}>
        <X />
      </button>
    </form>
  )
}

type DragHandlers = {
  drop?: DropState
  onDragStart: (e: DragEvent, id: string) => void
  onDragEnd: () => void
  onThreadDragOver: (e: DragEvent, targetId: string) => void
  onThreadDrop: (e: DragEvent, targetId: string) => void
  onGroupDragOver: (e: DragEvent, groupId?: string) => void
  onGroupDrop: (e: DragEvent, groupId?: string) => void
  clearDrop: () => void
}

function useThreadDrag({
  ordered,
  threadOrder,
  threadGroups,
  groups,
  onUpdateSettings,
  onClearMenu,
}: {
  ordered: Entry[]
  threadOrder: string[]
  threadGroups: Record<string, string>
  groups: ThreadGroup[]
  onUpdateSettings: (patch: Partial<Settings>) => void
  onClearMenu: () => void
}): DragHandlers {
  const [drop, setDrop] = useState<DropState>()
  const draggingId = useRef('')

  const readDragId = (e: DragEvent) => draggingId.current || e.dataTransfer.getData(THREAD_MIME) || ''

  const onDragStart = (e: DragEvent, id: string) => {
    draggingId.current = id
    onClearMenu()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(THREAD_MIME, id)
    e.dataTransfer.setData('text/plain', id)
  }

  const onDragEnd = () => {
    draggingId.current = ''
    setDrop(undefined)
  }

  const onThreadDragOver = (e: DragEvent, targetId: string) => {
    const src = readDragId(e)
    if (!src || src === targetId) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const position = e.clientY - rect.top > rect.height / 2 ? 'after' : 'before'
    setDrop((old) =>
      old?.kind === 'thread' && old.id === targetId && old.position === position
        ? old
        : { kind: 'thread', id: targetId, position }
    )
  }

  const onThreadDrop = (e: DragEvent, targetId: string) => {
    const src = readDragId(e)
    const position = drop?.kind === 'thread' && drop.id === targetId ? drop.position : 'before'
    onDragEnd()
    if (!src || src === targetId) return
    e.preventDefault()
    e.stopPropagation()
    onUpdateSettings(reorderThread(ordered, threadOrder, threadGroups, src, targetId, position))
  }

  const onGroupDragOver = (e: DragEvent, groupId?: string) => {
    if (!readDragId(e)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setDrop((old) => {
      if (groupId) return old?.kind === 'group' && old.id === groupId ? old : { kind: 'group', id: groupId }
      return old?.kind === 'ungrouped' ? old : { kind: 'ungrouped' }
    })
  }

  const onGroupDrop = (e: DragEvent, groupId?: string) => {
    const src = readDragId(e)
    onDragEnd()
    if (!src) return
    e.preventDefault()
    e.stopPropagation()
    onUpdateSettings(dropThreadOnGroup(ordered, threadOrder, threadGroups, groups, src, groupId))
  }

  return {
    drop,
    onDragStart,
    onDragEnd,
    onThreadDragOver,
    onThreadDrop,
    onGroupDragOver,
    onGroupDrop,
    clearDrop: () => setDrop(undefined),
  }
}

function ThreadRow({
  item,
  active,
  disabled,
  drag,
  onSelect,
  onContext,
}: {
  item: Entry
  active: boolean
  disabled: boolean
  drag: DragHandlers
  onSelect: (id: string) => void
  onContext: (e: MouseEvent, item: Entry) => void
}) {
  const dropPos = drag.drop?.kind === 'thread' && drag.drop.id === item.id ? drag.drop.position : undefined
  return (
    <button
      type="button"
      className="thread-row"
      data-thread-id={item.id}
      data-drop={dropPos}
      draggable={!disabled}
      aria-current={active}
      title={item.title}
      disabled={disabled}
      onClick={() => onSelect(item.id)}
      onContextMenu={(e) => onContext(e, item)}
      onDragStart={(e) => drag.onDragStart(e, item.id)}
      onDragOver={(e) => drag.onThreadDragOver(e, item.id)}
      onDragEnd={drag.onDragEnd}
      onDrop={(e) => drag.onThreadDrop(e, item.id)}
    >
      <MessageCircle />
      <span>{item.title}</span>
    </button>
  )
}

function GroupSection({
  group,
  items,
  currentId,
  disabled,
  drag,
  onToggle,
  onNavigate,
  onGroupContext,
  onThreadContext,
}: {
  group: ThreadGroup
  items: Entry[]
  currentId: string
  disabled: boolean
  drag: DragHandlers
  onToggle: (groupId: string) => void
  onNavigate: (id: string) => void
  onGroupContext: (e: MouseEvent, group: ThreadGroup) => void
  onThreadContext: (e: MouseEvent, entry: Entry) => void
}) {
  const isDrop = drag.drop?.kind === 'group' && drag.drop.id === group.id
  return (
    <section className="thread-group" data-group-id={group.id}>
      <button
        type="button"
        className="thread-group-head"
        aria-expanded={!group.collapsed}
        data-drop={isDrop ? 'group' : undefined}
        onClick={() => onToggle(group.id)}
        onContextMenu={(e) => onGroupContext(e, group)}
        onDragOver={(e) => drag.onGroupDragOver(e, group.id)}
        onDrop={(e) => drag.onGroupDrop(e, group.id)}
      >
        {group.collapsed ? <ChevronRight className="grp-chev" /> : <ChevronDown className="grp-chev" />}
        {group.collapsed ? <Folder /> : <FolderOpen />}
        <span>{group.name}</span>
        <small>{items.length}</small>
      </button>
      {!group.collapsed && (
        <div
          className="thread-group-list"
          onDragOver={(e) => drag.onGroupDragOver(e, group.id)}
          onDrop={(e) => drag.onGroupDrop(e, group.id)}
        >
          {items.map((item) => (
            <ThreadRow
              key={item.id}
              item={item}
              active={item.id === currentId}
              disabled={disabled}
              drag={drag}
              onSelect={onNavigate}
              onContext={onThreadContext}
            />
          ))}
          {items.length === 0 && <div className="thread-group-empty">拖动会话到此处</div>}
        </div>
      )}
    </section>
  )
}

export function SidebarThreads({
  history,
  currentId,
  historySize,
  routingLocked,
  groups,
  threadGroups,
  threadOrder,
  onNavigate,
  onMoreHistory,
  onUpdateSettings,
  onRequestDelete,
}: {
  history: Entry[]
  currentId: string
  historySize: number
  routingLocked: boolean
  groups: ThreadGroup[]
  threadGroups: Record<string, string>
  threadOrder: string[]
  onNavigate: (id: string) => void
  onMoreHistory: () => void
  onUpdateSettings: (patch: Partial<Settings>) => void
  onRequestDelete: (entry: Entry) => void
}) {
  const [menu, setMenu] = useState<ContextMenuState>()
  const [editor, setEditor] = useState<EditorState>()

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(undefined)
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.thread-ctx, .thread-ctx-sub')) return
      close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [menu])

  const ordered = useMemo(() => sortEntries(history, threadOrder), [history, threadOrder])
  const groupIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups])
  const buckets = useMemo(() => {
    const byGroup = new Map<string, Entry[]>()
    for (const g of groups) byGroup.set(g.id, [])
    const ungrouped: Entry[] = []
    for (const entry of ordered) {
      const gid = threadGroups[entry.id]
      const list = gid && groupIds.has(gid) ? byGroup.get(gid) : undefined
      if (list) list.push(entry)
      else ungrouped.push(entry)
    }
    return { byGroup, ungrouped }
  }, [ordered, groups, groupIds, threadGroups])

  const drag = useThreadDrag({
    ordered,
    threadOrder,
    threadGroups,
    groups,
    onUpdateSettings,
    onClearMenu: () => setMenu(undefined),
  })

  const openThreadMenu = (e: MouseEvent, entry: Entry) => {
    if (routingLocked) return
    e.preventDefault()
    e.stopPropagation()
    setMenu({ kind: 'thread', entry, x: e.clientX, y: e.clientY })
  }

  const openGroupMenu = (e: MouseEvent, group: ThreadGroup) => {
    if (routingLocked) return
    e.preventDefault()
    e.stopPropagation()
    setMenu({ kind: 'group', group, x: e.clientX, y: e.clientY })
  }

  const handleSubmitGroup = (rawName: string) => {
    if (!editor) return
    if (editor.mode === 'rename') {
      onUpdateSettings({ groups: renameGroup(groups, editor.groupId, rawName) })
    } else {
      const { groups: nextGroups, created } = createGroup(groups, rawName)
      if (created) {
        const nextMap = editor.moveThreadId
          ? moveThreadToGroup(threadGroups, editor.moveThreadId, created.id)
          : threadGroups
        onUpdateSettings({ groups: nextGroups, threadGroups: nextMap })
      }
    }
    setEditor(undefined)
  }

  const showHeader = history.length > 0 || groups.length > 0 || Boolean(editor)
  const visibleUngrouped = buckets.ungrouped.slice(0, historySize)

  return (
    <>
      {showHeader && (
        <div className="history-head">
          <h2 className="history-label">
            最近对话 <small>{history.length}</small>
          </h2>
          <button
            type="button"
            className="icon group-add-btn"
            aria-label="新建会话分组"
            title="新建会话分组"
            disabled={routingLocked}
            onClick={() => {
              setMenu(undefined)
              setEditor({ mode: 'create' })
            }}
          >
            <FolderPlus />
          </button>
        </div>
      )}
      {editor && (
        <GroupNameBar
          key={editor.mode === 'rename' ? `rename:${editor.groupId}` : `create:${editor.moveThreadId ?? ''}`}
          editor={editor}
          onSubmit={handleSubmitGroup}
          onCancel={() => setEditor(undefined)}
        />
      )}
      <nav
        className="history"
        aria-label="最近对话"
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drag.clearDrop()
        }}
      >
        {groups.map((group) => (
          <GroupSection
            key={group.id}
            group={group}
            items={buckets.byGroup.get(group.id) ?? []}
            currentId={currentId}
            disabled={routingLocked}
            drag={drag}
            onToggle={(id) => onUpdateSettings({ groups: toggleGroup(groups, id) })}
            onNavigate={onNavigate}
            onGroupContext={openGroupMenu}
            onThreadContext={openThreadMenu}
          />
        ))}
        {groups.length > 0 && (
          <div
            className="thread-ungrouped-label"
            data-drop={drag.drop?.kind === 'ungrouped' ? 'group' : undefined}
            onDragOver={(e) => drag.onGroupDragOver(e, undefined)}
            onDrop={(e) => drag.onGroupDrop(e, undefined)}
          >
            未分组 <small>{buckets.ungrouped.length}</small>
          </div>
        )}
        {visibleUngrouped.map((item) => (
          <ThreadRow
            key={item.id}
            item={item}
            active={item.id === currentId}
            disabled={routingLocked}
            drag={drag}
            onSelect={onNavigate}
            onContext={openThreadMenu}
          />
        ))}
        {buckets.ungrouped.length > historySize && (
          <button type="button" className="plain" onClick={onMoreHistory}>
            更多对话
          </button>
        )}
      </nav>
      {menu?.kind === 'thread' && (
        <ThreadContextMenu
          entry={menu.entry}
          x={menu.x}
          y={menu.y}
          groups={groups}
          currentGroupId={threadGroups[menu.entry.id]}
          onMove={(threadId, groupId) =>
            onUpdateSettings(dropThreadOnGroup(ordered, threadOrder, threadGroups, groups, threadId, groupId))
          }
          onNewGroup={(moveThreadId) => setEditor({ mode: 'create', moveThreadId })}
          onDelete={onRequestDelete}
          onClose={() => setMenu(undefined)}
        />
      )}
      {menu?.kind === 'group' && (
        <GroupContextMenu
          group={menu.group}
          x={menu.x}
          y={menu.y}
          onRename={(group) => setEditor({ mode: 'rename', groupId: group.id, initial: group.name })}
          onRemove={(groupId) => onUpdateSettings(removeGroup(groups, threadGroups, groupId))}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  )
}
