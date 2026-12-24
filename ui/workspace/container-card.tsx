import { AtSign, Check, Folder, FolderOpen, X } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type PointerEvent } from 'react'
import { GeneratingArtCard } from '../artwork'
import { workFeedback, type ImageContainer, type ImageFeedback, type Work } from '../works'
import type { ContainerLayout, PackedItem } from './canvas-layout'
import { HeartInfoButton } from './rating-bar'

export type ContainerCardProps = {
  container: ImageContainer
  layout: ContainerLayout
  refIds: string[]
  selected: string
  dropTarget: boolean
  resizing?: boolean
  wireTargetWorkId?: string
  renaming?: boolean
  infoOpenFor?: { workId: string; signal: number }
  busy: boolean
  onHeaderPointerDown: (e: PointerEvent) => void
  onResizePointerDown: (e: PointerEvent, side: 'left' | 'right') => void
  onResetWidth: () => void
  onContainerContext: (e: MouseEvent) => void
  onRenameCommit: (title: string) => void
  onRenameCancel: () => void
  onQuoteContainer: () => void
  onMemberPointerDown: (e: PointerEvent, work: Work, item: PackedItem) => void
  onMemberOpen: (id: string) => void
  onMemberContext: (e: MouseEvent, work: Work) => void
  onMemberQuote: (work: Work) => void
  onPortPointerDown: (e: PointerEvent, workId: string, side: 'left' | 'right') => void
  onUpdateFeedback: (workId: string, patch: Partial<ImageFeedback>) => void
}

export function ContainerCard({
  container,
  layout,
  refIds,
  selected,
  dropTarget,
  resizing = false,
  wireTargetWorkId,
  renaming = false,
  infoOpenFor,
  busy,
  onHeaderPointerDown,
  onResizePointerDown,
  onResetWidth,
  onContainerContext,
  onRenameCommit,
  onRenameCancel,
  onQuoteContainer,
  onMemberPointerDown,
  onMemberOpen,
  onMemberContext,
  onMemberQuote,
  onPortPointerDown,
  onUpdateFeedback,
}: ContainerCardProps) {
  const [editing, setEditing] = useState(renaming)
  const [draft, setDraft] = useState(container.title)

  useEffect(() => {
    if (renaming) {
      setDraft(container.title)
      setEditing(true)
    } else {
      setEditing(false)
    }
  }, [renaming, container.title])

  const commitRename = () => {
    const cleanTitle = draft.trim()
    setEditing(false)
    if (cleanTitle && cleanTitle !== container.title) {
      onRenameCommit(cleanTitle)
    } else {
      onRenameCancel()
    }
  }

  return (
    <section
      className="ws-container-frame"
      data-kind="container"
      data-code={container.code}
      data-container-id={container.id}
      data-selected={selected === container.id}
      data-drop-target={dropTarget || undefined}
      data-resizing={resizing || undefined}
      style={{
        left: layout.x,
        top: layout.y,
        width: layout.w,
        height: layout.h,
      }}
      aria-label={`图片容器 ${container.title}`}
    >
      {/* Container Top Bar: Drag moves container; Right-click opens container menu */}
      <header
        className="ws-container-topbar"
        style={{ height: layout.headerH }}
        onPointerDown={onHeaderPointerDown}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onContainerContext(e)
        }}
        onDoubleClick={(e) => {
          if (busy) return
          e.stopPropagation()
          setDraft(container.title)
          setEditing(true)
        }}
      >
        <Folder className="ws-container-ico" />
        <span className="ws-container-code">{container.code}</span>
        {editing ? (
          <form
            className="ws-container-inline-rename"
            onPointerDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              commitRename()
            }}
          >
            <input
              autoFocus
              maxLength={90}
              aria-label="容器名称"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setEditing(false)
                  onRenameCancel()
                }
              }}
            />
            <button type="submit" aria-label="保存容器名称" onMouseDown={(e) => e.preventDefault()}>
              <Check />
            </button>
            <button
              type="button"
              aria-label="取消"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setEditing(false)
                onRenameCancel()
              }}
            >
              <X />
            </button>
          </form>
        ) : (
          <strong className="ws-container-title" title={`${container.title}（双击重命名，右键更多操作）`}>
            {container.title}
          </strong>
        )}
        <small className="ws-container-count">{layout.items.length} 张</small>
        <button
          type="button"
          className="ws-container-quote"
          aria-label={'引用容器 ' + container.title}
          title="引用整组给 Eyra"
          disabled={busy || !layout.items.length}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onQuoteContainer()
          }}
        >
          <AtSign />
        </button>
      </header>

      {/* Container Body: Direct Adaptive Packed Image Tiles (No Modal Drawer!) */}
      {layout.items.length === 0 ? (
        <div
          className="ws-container-empty-box"
          style={{ top: layout.headerH }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onContainerContext(e)
          }}
        >
          <FolderOpen />
          <small>拖入图片或文件夹</small>
        </div>
      ) : (
        layout.items.map((item) => {
          const w = item.work
          const slot = w.kind === 'image' ? w.images.find((s) => s.src) ?? w.images[0] : undefined
          const isRef = refIds.includes(w.id)
          const generating = w.kind === 'image' && w.images.some((s) => s.status === 'generating')
          const isWireTarget = wireTargetWorkId === w.id
          return (
            <article
              key={w.id}
              className="work-card ws-img-tile ws-in-container"
              data-kind={w.kind}
              data-work-id={w.id}
              data-code={w.code}
              data-selected={selected === w.id}
              data-quoted={isRef}
              data-generating={generating || undefined}
              data-wire-target={isWireTarget || undefined}
              style={{
                left: item.x,
                top: item.y,
                width: item.w,
                height: item.h,
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onMemberContext(e, w)
              }}
            >
              <button
                type="button"
                className="ws-tile-face"
                aria-label={'查看 ' + w.title}
                onPointerDown={(e) => onMemberPointerDown(e, w, item)}
                onClick={(e) => {
                  if (!e.detail && !busy) onMemberOpen(w.id)
                }}
              >
                {slot?.src ? (
                  <img src={slot.src} alt={w.title} draggable={false} decoding="sync" />
                ) : (
                  <GeneratingArtCard
                    title={w.title}
                    error={slot?.error || (slot?.status === 'error' ? '生成失败' : undefined)}
                  />
                )}
              </button>

              {/* Always-visible top-left code pill */}
              <span className="ws-tile-code">{w.code}</span>

              {/* Always-visible top-right Heart (Info + Grade + Review) */}
              {w.kind === 'image' && (
                <HeartInfoButton
                  workId={w.id}
                  workCode={w.code}
                  workTitle={w.title}
                  slot={slot}
                  feedback={workFeedback(w)}
                  disabled={busy}
                  variant="card"
                  openSignal={infoOpenFor?.workId === w.id ? infoOpenFor.signal : 0}
                  onChange={(patch) => onUpdateFeedback(w.id, patch)}
                />
              )}

              {/* Subtle bottom-right quote action on hover */}
              <button
                type="button"
                className="ws-tile-quote"
                aria-label={'引用 ' + w.title}
                title="引用给 Eyra"
                aria-pressed={isRef}
                disabled={busy}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  onMemberQuote(w)
                }}
              >
                <AtSign />
              </button>

              {/* Left & Right Connection Ports */}
              <button
                type="button"
                className="ws-port left"
                aria-label={`从 ${w.code} 左侧连线`}
                title="拖拽连线"
                data-port-work={w.id}
                data-port-side="left"
                disabled={busy}
                onPointerDown={(e) => onPortPointerDown(e, w.id, 'left')}
              />
              <button
                type="button"
                className="ws-port right"
                aria-label={`从 ${w.code} 右侧连线`}
                title="拖拽连线"
                data-port-work={w.id}
                data-port-side="right"
                disabled={busy}
                onPointerDown={(e) => onPortPointerDown(e, w.id, 'right')}
              />
            </article>
          )
        })
      )}

      {dropTarget && <div className="drop-overlay-hint">松开放入容器</div>}

      {/* Left & Right Edge Resize Handles (width-resizable, height auto-adapts & reflows images) */}
      <div
        className="ws-container-resize left"
        role="separator"
        aria-orientation="vertical"
        aria-label={`调整容器 ${container.code} 左侧宽度`}
        title="拖拽调节容器宽度（高度自适应排版），双击恢复自动宽度"
        onPointerDown={(e) => {
          if (busy) return
          e.stopPropagation()
          onResizePointerDown(e, 'left')
        }}
        onDoubleClick={(e) => {
          if (busy) return
          e.stopPropagation()
          onResetWidth()
        }}
      />
      <div
        className="ws-container-resize right"
        role="separator"
        aria-orientation="vertical"
        aria-label={`调整容器 ${container.code} 右侧宽度`}
        title="拖拽调节容器宽度（高度自适应排版），双击恢复自动宽度"
        onPointerDown={(e) => {
          if (busy) return
          e.stopPropagation()
          onResizePointerDown(e, 'right')
        }}
        onDoubleClick={(e) => {
          if (busy) return
          e.stopPropagation()
          onResetWidth()
        }}
      />
    </section>
  )
}
