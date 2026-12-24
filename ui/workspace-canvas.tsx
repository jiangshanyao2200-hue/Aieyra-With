import {
  AtSign,
  BookUser,
  Download,
  FilePlus2,
  ImagePlus,
  MoreHorizontal,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { details, Face, icons } from './artwork'
import type { OverlapTarget } from './workspace/board-ops'
import { computeBoardLayout, type PackedItem, type Rect } from './workspace/canvas-layout'
import { ContainerCard } from './workspace/container-card'
import { HeartInfoButton } from './workspace/rating-bar'
import { TemplateCard } from './workspace/template-card'
import { useAnimatedOpen } from './use-animated-open'
import {
  cardH,
  cardW,
  workFeedback,
  type Board,
  type ImageContainer,
  type ImageFeedback,
  type PromptTemplate,
  type TrashItem,
  type Work,
} from './works'

export type View = { x: number; y: number; z: number }

export type WireDragState = {
  fromId: string
  fromSide: 'left' | 'right'
  x1: number
  y1: number
  x2: number
  y2: number
  targetWorkId?: string
}

export type ExtractDragState = {
  work: Work
  x: number
  y: number
  w: number
  h: number
  outside: boolean
}

type Props = {
  stageRef: RefObject<HTMLDivElement | null>
  board: Board
  works: Work[]
  topWorks: Work[]
  containers: ImageContainer[]
  templates: PromptTemplate[]
  trash: TrashItem[]
  trashDropActive: boolean
  overlapTarget?: OverlapTarget
  wiring?: WireDragState
  extractDrag?: ExtractDragState
  resizingContainerId?: string
  renamingContainerId: string
  infoOpenFor?: { workId: string; signal: number }
  refIds: string[]
  selected: string
  view: View
  busy: boolean
  menu: boolean
  active: boolean
  onPointerDown: (e: PointerEvent, item?: Work, container?: ImageContainer, template?: PromptTemplate) => void
  onContainerResizePointerDown: (e: PointerEvent, container: ImageContainer, side: 'left' | 'right') => void
  onResetContainerWidth: (id: string) => void
  onMemberPointerDown: (e: PointerEvent, work: Work, container: ImageContainer, item: PackedItem) => void
  onPortPointerDown: (e: PointerEvent, workId: string, side: 'left' | 'right') => void
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
  onLostCapture: () => void
  onWheel: (deltaY: number, x: number, y: number) => void
  onCanvasContext: (e: MouseEvent, canvasX: number, canvasY: number) => void
  onOpen: (id: string) => void
  onFocusWork: (id: string) => void
  onRename: (id: string, title: string) => void
  onRenameContainer: (id: string, title: string) => void
  onCancelRenameContainer: () => void
  onQuote: (w: Work) => void
  onQuoteContainer: (c: ImageContainer) => void
  onQuoteTemplate: (t: PromptTemplate) => void
  onEditTemplate: (t: PromptTemplate) => void
  onWorkContext: (e: MouseEvent, w: Work) => void
  onContainerContext: (e: MouseEvent, c: ImageContainer) => void
  onTemplateContext: (e: MouseEvent, t: PromptTemplate) => void
  onUpdateFeedback: (workId: string, patch: Partial<ImageFeedback>) => void
  onUnlinkEdge: (sourceId: string, targetId: string) => void
  onOpenArchive: () => void
  onRestoreTrash: (workId: string) => void
  onRestoreTrashGroup?: (batch: string) => void
  onPermanentDeleteTrash: (workId: string) => void
  onEmptyTrash: () => void
  onFit: () => void
  onToggleMenu: () => void
  onCloseMenu: () => void
  onExportJson: () => void
  onImportJson: () => void
  onResetCanvas: () => void
}

function edgeCurve(s: Rect, t: Rect, sameContainer: boolean): string {
  const sCx = s.x + s.w / 2
  const tCx = t.x + t.w / 2
  // Side-by-side inside same container: elegant top arc matching Aieyra OS connection.png
  if (sameContainer && Math.abs(s.y - t.y) < 40) {
    const x1 = sCx
    const y1 = s.y
    const x2 = tCx
    const y2 = t.y
    const lift = Math.min(72, Math.max(32, Math.abs(x2 - x1) * 0.22))
    return `M ${x1} ${y1} C ${x1} ${y1 - lift}, ${x2} ${y2 - lift}, ${x2} ${y2}`
  }
  const goingRight = tCx >= sCx
  const x1 = goingRight ? s.x + s.w : s.x
  const y1 = s.y + s.h / 2
  const x2 = goingRight ? t.x : t.x + t.w
  const y2 = t.y + t.h / 2
  const dx = Math.max(46, Math.abs(x2 - x1) * 0.44) * (goingRight ? 1 : -1)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

function ProvenanceEdges({
  works,
  workRects,
  wiring,
  busy,
  onUnlinkEdge,
}: {
  works: Work[]
  workRects: Map<string, Rect>
  wiring?: WireDragState
  busy: boolean
  onUnlinkEdge: (sourceId: string, targetId: string) => void
}) {
  const byId = new Map(works.map((w) => [w.id, w]))
  const edges: { key: string; sourceId: string; targetId: string; d: string }[] = []
  for (const target of works) {
    if (!target.sourceIds?.length) continue
    const tRect = workRects.get(target.id)
    if (!tRect) continue
    for (const sid of target.sourceIds) {
      const source = byId.get(sid)
      const sRect = workRects.get(sid)
      if (!source || !sRect) continue
      const sameContainer = !!(source.containerId && source.containerId === target.containerId)
      edges.push({
        key: `${sid}->${target.id}`,
        sourceId: sid,
        targetId: target.id,
        d: edgeCurve(sRect, tRect, sameContainer),
      })
    }
  }
  if (!edges.length && !wiring) return null

  const liveWirePath = wiring
    ? (() => {
        const dir = wiring.fromSide === 'right' ? 1 : -1
        const dx = Math.max(44, Math.abs(wiring.x2 - wiring.x1) * 0.42)
        return `M ${wiring.x1} ${wiring.y1} C ${wiring.x1 + dx * dir} ${wiring.y1}, ${wiring.x2 - dx * dir} ${wiring.y2}, ${wiring.x2} ${wiring.y2}`
      })()
    : ''

  return (
    <svg className="canvas-edges" aria-hidden="true">
      <defs>
        <marker
          id="ws-edge-arrow"
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#8fd2ff" />
        </marker>
      </defs>
      {edges.map((e) => (
        <g key={e.key} className="ws-edge-group">
          <path className="ws-edge-line" d={e.d} markerEnd="url(#ws-edge-arrow)" />
          {!busy && (
            <path
              className="ws-edge-hit"
              d={e.d}
              onClick={(ev) => {
                ev.stopPropagation()
                onUnlinkEdge(e.sourceId, e.targetId)
              }}
            >
              <title>点击断开连线</title>
            </path>
          )}
        </g>
      ))}
      {wiring && <path className="ws-edge-live" d={liveWirePath} markerEnd="url(#ws-edge-arrow)" />}
    </svg>
  )
}

export function WorkspaceCanvas(props: Props) {
  const {
    stageRef,
    board,
    works,
    topWorks,
    containers,
    templates,
    trash,
    trashDropActive,
    overlapTarget,
    wiring,
    extractDrag,
    resizingContainerId,
    renamingContainerId,
    infoOpenFor,
    refIds,
    selected,
    view,
    busy,
    menu,
    active,
  } = props

  const [trashOpen, setTrashOpen] = useState(false)
  const { rendered: menuRendered, closing: menuClosing } = useAnimatedOpen(menu, 140)
  const { rendered: trashRendered, closing: trashClosing } = useAnimatedOpen(trashOpen, 140)
  const trashRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!active) setTrashOpen(false)
  }, [active])

  useEffect(() => {
    if (!menu) return
    const ctrl = new AbortController()
    const close = () => props.onCloseMenu()
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target instanceof Node && !moreRef.current?.contains(e.target)) close()
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) {
          e.preventDefault()
          e.stopImmediatePropagation()
          close()
        }
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.target instanceof Node && !moreRef.current?.contains(e.target)) close()
      },
      { signal: ctrl.signal, capture: true, passive: true }
    )
    window.addEventListener('blur', close, { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [menu, props.onCloseMenu])

  useEffect(() => {
    if (!trashOpen) return
    const ctrl = new AbortController()
    const close = () => setTrashOpen(false)
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target instanceof Node && !trashRef.current?.contains(e.target)) close()
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) {
          e.preventDefault()
          e.stopImmediatePropagation()
          close()
        }
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.target instanceof Node && !trashRef.current?.contains(e.target)) close()
      },
      { signal: ctrl.signal, capture: true, passive: true }
    )
    window.addEventListener('blur', close, { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [trashOpen])

  const layout = useMemo(() => computeBoardLayout(board), [board])
  const canvasTemplates = useMemo(
    () => templates.filter((t) => typeof t.x === 'number' && typeof t.y === 'number'),
    [templates]
  )
  const gridStep = Math.max(12, Math.min(48, 22 * view.z))

  return (
    <section
      className="film-board"
      aria-label="无限画布"
      ref={stageRef}
      style={{
        backgroundPosition: `${view.x}px ${view.y}px`,
        backgroundSize: `${gridStep}px ${gridStep}px`,
      }}
      onPointerDown={(e) => props.onPointerDown(e)}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onLostPointerCapture={props.onLostCapture}
      onContextMenu={(e) => {
        if (busy) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        const canvasX = (e.clientX - rect.left - view.x) / view.z - cardW / 2
        const canvasY = (e.clientY - rect.top - view.y) / view.z - cardH / 2
        props.onCanvasContext(e, canvasX, canvasY)
      }}
      onWheel={(e) => {
        const b = e.currentTarget.getBoundingClientRect()
        props.onWheel(e.deltaY, e.clientX - b.left, e.clientY - b.top)
      }}
    >
      {/* Top-Left Functional Dock: Clean Circular Character/Archive Library Button Only */}
      <div className="ws-top-left-dock" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="ws-archive-fab"
          aria-label="角色库"
          title="角色库 / 档案库"
          onClick={props.onOpenArchive}
        >
          <BookUser />
          {templates.length > 0 && <em className="ws-fab-badge">{templates.length}</em>}
        </button>
      </div>

      {!works.length && !containers.length && !canvasTemplates.length && (
        <div className="canvas-watermark" role="img" aria-label="空画布">
          <ImagePlus aria-hidden="true" />
        </div>
      )}

      <div
        className="work-plane"
        style={{
          transform: `translate(${Math.round(view.x)}px,${Math.round(view.y)}px) scale(${view.z})`,
        }}
      >
        <ProvenanceEdges
          works={works}
          workRects={layout.workRects}
          wiring={wiring}
          busy={busy}
          onUnlinkEdge={props.onUnlinkEdge}
        />

        {containers.map((container) => {
          const cLayout = layout.containers.get(container.id)
          if (!cLayout) return null
          return (
            <ContainerCard
              key={container.id}
              container={container}
              layout={cLayout}
              refIds={refIds}
              selected={selected}
              dropTarget={overlapTarget?.kind === 'container' && overlapTarget.id === container.id}
              resizing={resizingContainerId === container.id}
              wireTargetWorkId={wiring?.targetWorkId}
              renaming={renamingContainerId === container.id}
              infoOpenFor={infoOpenFor}
              busy={busy}
              onHeaderPointerDown={(e) => props.onPointerDown(e, undefined, container)}
              onResizePointerDown={(e, side) => props.onContainerResizePointerDown(e, container, side)}
              onResetWidth={() => props.onResetContainerWidth(container.id)}
              onContainerContext={(e) => props.onContainerContext(e, container)}
              onRenameCommit={(title) => props.onRenameContainer(container.id, title)}
              onRenameCancel={props.onCancelRenameContainer}
              onQuoteContainer={() => props.onQuoteContainer(container)}
              onMemberPointerDown={(e, work, item) => props.onMemberPointerDown(e, work, container, item)}
              onMemberOpen={props.onOpen}
              onMemberContext={props.onWorkContext}
              onMemberQuote={props.onQuote}
              onPortPointerDown={props.onPortPointerDown}
              onUpdateFeedback={props.onUpdateFeedback}
            />
          )
        })}

        {canvasTemplates.map((tpl) => (
          <TemplateCard
            key={tpl.id}
            template={tpl}
            works={works}
            selected={selected === tpl.id}
            busy={busy}
            onPointerDown={(e) => props.onPointerDown(e, undefined, undefined, tpl)}
            onContextMenu={(e) => props.onTemplateContext(e, tpl)}
            onEdit={() => props.onEditTemplate(tpl)}
            onQuote={() => props.onQuoteTemplate(tpl)}
          />
        ))}

        {topWorks.map((w) => {
          const rect = layout.workRects.get(w.id) ?? { x: w.x, y: w.y, w: cardW, h: cardH }
          const isRef = refIds.includes(w.id)
          const generating = w.kind === 'image' && w.images.some((s) => s.status === 'generating')
          const mergeHighlight = overlapTarget?.kind === 'work' && overlapTarget.id === w.id
          const isWireTarget = wiring?.targetWorkId === w.id

          if (w.kind === 'image') {
            const slot = w.images.find((s) => s.src) ?? w.images[0]
            return (
              <article
                key={w.id}
                data-kind="image"
                data-work-id={w.id}
                data-code={w.code}
                data-selected={selected === w.id}
                data-quoted={isRef}
                data-generating={generating || undefined}
                data-merge-target={mergeHighlight || undefined}
                data-wire-target={isWireTarget || undefined}
                className="work-card ws-img-tile"
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                onContextMenu={(e) => props.onWorkContext(e, w)}
              >
                <button
                  type="button"
                  className="ws-tile-face"
                  aria-label={'查看 ' + w.title}
                  onPointerDown={(e) => props.onPointerDown(e, w)}
                  onClick={(e) => {
                    if (!e.detail && !busy) props.onOpen(w.id)
                  }}
                >
                  <Face w={w} />
                </button>

                {/* Always-visible top-left code pill */}
                <span className="ws-tile-code">{w.code}</span>

                {/* Always-visible top-right Heart (Info + Grade + Review) */}
                <HeartInfoButton
                  workId={w.id}
                  workCode={w.code}
                  workTitle={w.title}
                  slot={slot}
                  feedback={workFeedback(w)}
                  disabled={busy}
                  variant="card"
                  openSignal={infoOpenFor?.workId === w.id ? infoOpenFor.signal : 0}
                  onChange={(patch) => props.onUpdateFeedback(w.id, patch)}
                />

                {/* Subtle bottom-right quote action */}
                <button
                  type="button"
                  className="ws-tile-quote"
                  aria-label={'引用 ' + w.title}
                  title="引用给 Eyra"
                  aria-pressed={isRef}
                  disabled={busy}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => props.onQuote(w)}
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
                  onPointerDown={(e) => props.onPortPointerDown(e, w.id, 'left')}
                />
                <button
                  type="button"
                  className="ws-port right"
                  aria-label={`从 ${w.code} 右侧连线`}
                  title="拖拽连线"
                  data-port-work={w.id}
                  data-port-side="right"
                  disabled={busy}
                  onPointerDown={(e) => props.onPortPointerDown(e, w.id, 'right')}
                />

                {mergeHighlight && <div className="drop-overlay-hint">松开组建图片容器</div>}
              </article>
            )
          }

          const Icon = icons[w.kind]
          return (
            <article
              key={w.id}
              data-kind={w.kind}
              data-work-id={w.id}
              data-code={w.code}
              data-selected={selected === w.id}
              data-quoted={isRef}
              data-wire-target={isWireTarget || undefined}
              className="work-card"
              style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              onContextMenu={(e) => props.onWorkContext(e, w)}
            >
              <button
                type="button"
                className="work-face"
                aria-label={'查看 ' + w.title}
                onPointerDown={(e) => props.onPointerDown(e, w)}
                onClick={(e) => {
                  if (!e.detail && !busy) props.onOpen(w.id)
                }}
              >
                <Face w={w} />
              </button>
              <footer onPointerDown={(e) => props.onPointerDown(e, w)}>
                <Icon />
                <span className="work-code">{w.code}</span>
                <strong>{w.title}</strong>
                <small>{details(w)}</small>
                <button
                  type="button"
                  aria-label={'引用 ' + w.title}
                  title="引用给 Eyra"
                  aria-pressed={isRef}
                  disabled={busy}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => props.onQuote(w)}
                >
                  <AtSign />
                </button>
              </footer>
              <button
                type="button"
                className="ws-port left"
                aria-label={`从 ${w.code} 左侧连线`}
                title="拖拽连线"
                data-port-work={w.id}
                data-port-side="left"
                disabled={busy}
                onPointerDown={(e) => props.onPortPointerDown(e, w.id, 'left')}
              />
              <button
                type="button"
                className="ws-port right"
                aria-label={`从 ${w.code} 右侧连线`}
                title="拖拽连线"
                data-port-work={w.id}
                data-port-side="right"
                disabled={busy}
                onPointerDown={(e) => props.onPortPointerDown(e, w.id, 'right')}
              />
            </article>
          )
        })}

        {/* Floating ghost when long-pressing & pulling an image out of a container */}
        {extractDrag && (
          <div
            className={`ws-extract-ghost${extractDrag.outside ? ' outside' : ''}`}
            style={{
              left: extractDrag.x,
              top: extractDrag.y,
              width: extractDrag.w,
              height: extractDrag.h,
            }}
          >
            {extractDrag.work.kind === 'image' && extractDrag.work.images[0]?.src && (
              <img src={extractDrag.work.images[0].src} alt="" draggable={false} />
            )}
            <span>{extractDrag.outside ? '松开移出容器' : '向外拖动移出容器'}</span>
          </div>
        )}
      </div>

      {/* Bottom-Left Minimalist Canvas Bar: Zoom % + More + In-Place Upward Translucent Trash */}
      <div className="floating minimal-floating bottom-left" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="fit"
          aria-label="适应画布"
          title="适应画布"
          onClick={props.onFit}
        >
          {Math.round(view.z * 100)}%
        </button>
        <div className="canvas-more" ref={moreRef}>
          <button
            type="button"
            aria-label="画布菜单"
            title="画布菜单"
            aria-expanded={menu}
            onClick={props.onToggleMenu}
          >
            <MoreHorizontal />
          </button>
          {menuRendered && (
            <div
              role="menu"
              data-state={menuClosing ? 'closing' : 'open'}
              aria-label="画布菜单选项"
              onWheel={(e) => e.stopPropagation()}
            >
              <button type="button" onClick={props.onExportJson}>
                <Download />
                导出画布
              </button>
              <button type="button" disabled={busy} onClick={props.onImportJson}>
                <Upload />
                导入画布
              </button>
              <hr />
              <button type="button" disabled={busy} onClick={props.onResetCanvas}>
                <FilePlus2 />
                清空并重建画布
              </button>
            </div>
          )}
        </div>

        {/* In-Place Upward Translucent Recycle Bin */}
        <div className="ws-trash-dock" ref={trashRef}>
          <button
            type="button"
            className={`ws-trash-btn${trashOpen ? ' open' : ''}${trashDropActive ? ' drop-hot' : ''}`}
            aria-label={trash.length ? `回收站（${trash.length}）` : '回收站'}
            aria-expanded={trashOpen}
            title="回收站（拖动作品至此移除）"
            onClick={() => setTrashOpen((v) => !v)}
          >
            <Trash2 />
            {trash.length > 0 && <em className="ws-trash-badge">{trash.length}</em>}
          </button>

          {trashRendered && (
            <section
              className="ws-trash-pop"
              data-state={trashClosing ? 'closing' : 'open'}
              aria-label="画布回收站"
              onWheel={(e) => e.stopPropagation()}
            >
              <header className="ws-trash-pop-head">
                <Trash2 />
                <span>回收站</span>
                <small>{trash.length}</small>
                {trash.length > 0 && (
                  <button
                    type="button"
                    className="ws-trash-clear"
                    disabled={busy}
                    onClick={() => {
                      setTrashOpen(false)
                      props.onEmptyTrash()
                    }}
                  >
                    清空
                  </button>
                )}
                <button type="button" className="ws-trash-x" aria-label="关闭回收站" onClick={() => setTrashOpen(false)}>
                  <X />
                </button>
              </header>
              {trash.length === 0 ? (
                <p className="ws-trash-empty">回收站为空</p>
              ) : (
                <div className="ws-trash-list">
                  {trash.map((entry) => {
                    const thumb =
                      entry.work.kind === 'image' ? entry.work.images.find((s) => s.src)?.src : undefined
                    return (
                      <div key={entry.work.id} className="ws-trash-item">
                        {thumb ? (
                          <img src={thumb} alt={entry.work.title} />
                        ) : (
                          <span className="ws-trash-thumb-code">{entry.work.code}</span>
                        )}
                        <div className="ws-trash-meta">
                          <strong>
                            <em>{entry.work.code}</em> {entry.work.title}
                          </strong>
                          <small>
                            {entry.group ? `${entry.group.container.title} · ` : ''}
                            {new Date(entry.removedAt).toLocaleTimeString()}
                          </small>
                        </div>
                        {entry.group && props.onRestoreTrashGroup && (
                          <button
                            type="button"
                            className="ws-trash-group-btn"
                            aria-label={`整组还原 ${entry.group.container.title}`}
                            title="整组还原到原容器"
                            disabled={busy}
                            onClick={() => props.onRestoreTrashGroup?.(entry.group!.batch)}
                          >
                            整组
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`还原 ${entry.work.title}`}
                          title="还原"
                          disabled={busy}
                          onClick={() => props.onRestoreTrash(entry.work.id)}
                        >
                          <RotateCcw />
                        </button>
                        <button
                          type="button"
                          className="danger"
                          aria-label={`彻底删除 ${entry.work.title}`}
                          title="彻底删除"
                          disabled={busy}
                          onClick={() => props.onPermanentDeleteTrash(entry.work.id)}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </section>
  )
}
