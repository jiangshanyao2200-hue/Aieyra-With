import { Check, ChevronRight, Folder, FolderInput, FolderPlus, Pencil, Trash2, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Entry } from './session'
import type { ThreadGroup } from './thread-groups'

export type ContextMenuState =
  | { kind: 'thread'; entry: Entry; x: number; y: number }
  | { kind: 'group'; group: ThreadGroup; x: number; y: number }

function clampPosition(x: number, y: number, w = 188, h = 152) {
  if (typeof window === 'undefined') return { x, y }
  const maxX = Math.max(8, window.innerWidth - w - 8)
  const maxY = Math.max(8, window.innerHeight - h - 8)
  return { x: Math.min(Math.max(8, x), maxX), y: Math.min(Math.max(8, y), maxY) }
}

function renderMenuPortal(node: ReactNode) {
  if (typeof document === 'undefined') return node
  return createPortal(node, document.body)
}

function MoveSubmenu({
  entryId,
  groups,
  currentGroupId,
  flipLeft,
  flipUp,
  onMove,
  onNewGroup,
  onClose,
}: {
  entryId: string
  groups: ThreadGroup[]
  currentGroupId?: string
  flipLeft: boolean
  flipUp: boolean
  onMove: (threadId: string, groupId?: string) => void
  onNewGroup: (moveThreadId: string) => void
  onClose: () => void
}) {
  return (
    <div
      className="thread-ctx-sub"
      role="menu"
      aria-label="移动到分组"
      data-flip={flipLeft ? 'left' : undefined}
      data-flip-y={flipUp ? 'up' : undefined}
    >
      {groups.length > 0 ? (
        groups.map((g) => (
          <button
            type="button"
            role="menuitem"
            key={g.id}
            className="thread-ctx-item"
            data-selected={currentGroupId === g.id || undefined}
            onClick={() => {
              onMove(entryId, g.id)
              onClose()
            }}
          >
            <Folder />
            <span>{g.name}</span>
            {currentGroupId === g.id && <Check className="ctx-check" />}
          </button>
        ))
      ) : (
        <div className="thread-ctx-empty">暂无分组</div>
      )}
      {currentGroupId && (
        <>
          <hr />
          <button
            type="button"
            role="menuitem"
            className="thread-ctx-item"
            onClick={() => {
              onMove(entryId, undefined)
              onClose()
            }}
          >
            <X />
            <span>移出分组</span>
          </button>
        </>
      )}
      <hr />
      <button
        type="button"
        role="menuitem"
        className="thread-ctx-item"
        onClick={() => {
          onClose()
          onNewGroup(entryId)
        }}
      >
        <FolderPlus />
        <span>新建分组并移入</span>
      </button>
    </div>
  )
}

export function ThreadContextMenu({
  entry,
  x,
  y,
  groups,
  currentGroupId,
  onMove,
  onNewGroup,
  onDelete,
  onClose,
}: {
  entry: Entry
  x: number
  y: number
  groups: ThreadGroup[]
  currentGroupId?: string
  onMove: (threadId: string, groupId?: string) => void
  onNewGroup: (moveThreadId: string) => void
  onDelete: (entry: Entry) => void
  onClose: () => void
}) {
  const [subOpen, setSubOpen] = useState(false)
  const pos = clampPosition(x, y, 190, 152)
  const flipLeft = typeof window !== 'undefined' && pos.x + 380 > window.innerWidth
  const flipUp = typeof window !== 'undefined' && pos.y + 260 > window.innerHeight

  return renderMenuPortal(
    <div
      className="thread-ctx"
      role="menu"
      aria-label="会话操作菜单"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className="thread-ctx-parent"
        data-sub={subOpen ? 'open' : undefined}
        data-flip={flipLeft ? 'left' : undefined}
        onMouseEnter={() => setSubOpen(true)}
        onMouseLeave={() => setSubOpen(false)}
      >
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={subOpen}
          className="thread-ctx-item"
          onClick={() => setSubOpen((v) => !v)}
        >
          <FolderInput />
          <span>移动到</span>
          <ChevronRight className="ctx-arrow" />
        </button>
        {subOpen && (
          <MoveSubmenu
            entryId={entry.id}
            groups={groups}
            currentGroupId={currentGroupId}
            flipLeft={flipLeft}
            flipUp={flipUp}
            onMove={onMove}
            onNewGroup={onNewGroup}
            onClose={onClose}
          />
        )}
      </div>
      <button
        type="button"
        role="menuitem"
        className="thread-ctx-item"
        onClick={() => {
          onClose()
          onNewGroup(entry.id)
        }}
      >
        <FolderPlus />
        <span>新建会话分组</span>
      </button>
      <hr />
      <button
        type="button"
        role="menuitem"
        className="thread-ctx-item danger"
        onClick={() => {
          onClose()
          onDelete(entry)
        }}
      >
        <Trash2 />
        <span>删除</span>
      </button>
    </div>
  )
}

export function GroupContextMenu({
  group,
  x,
  y,
  onRename,
  onRemove,
  onClose,
}: {
  group: ThreadGroup
  x: number
  y: number
  onRename: (group: ThreadGroup) => void
  onRemove: (groupId: string) => void
  onClose: () => void
}) {
  const pos = clampPosition(x, y, 176, 98)
  return renderMenuPortal(
    <div
      className="thread-ctx"
      role="menu"
      aria-label="分组操作菜单"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="thread-ctx-item"
        onClick={() => {
          onClose()
          onRename(group)
        }}
      >
        <Pencil />
        <span>重命名分组</span>
      </button>
      <hr />
      <button
        type="button"
        role="menuitem"
        className="thread-ctx-item danger"
        onClick={() => {
          onClose()
          onRemove(group.id)
        }}
      >
        <Trash2 />
        <span>删除分组</span>
      </button>
    </div>
  )
}
