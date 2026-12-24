import {
  Archive,
  AtSign,
  BookUser,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Folder,
  FolderInput,
  FolderPlus,
  Heart,
  LayoutGrid,
  MapPin,
  Maximize2,
  Pencil,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ExportImageFormat } from '../workspace-media'
import type { ArchiveCategory, ImageContainer, PromptTemplate, Work } from '../works'

export type CanvasContextTarget =
  | { kind: 'work'; work: Work; x: number; y: number }
  | { kind: 'container'; container: ImageContainer; x: number; y: number }
  | { kind: 'template'; template: PromptTemplate; x: number; y: number }
  | { kind: 'canvas'; canvasX: number; canvasY: number; x: number; y: number }

function clampPos(x: number, y: number, w = 204, h = 290) {
  if (typeof window === 'undefined') return { x, y }
  return {
    x: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8)),
    y: Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8)),
  }
}

export function CanvasContextMenu({
  target,
  containers,
  onClose,
  onOpenWork,
  onOpenWorkInfo,
  onQuoteWork,
  onCopyWork,
  onArchiveWork,
  onExportWork,
  onMoveToContainer,
  onNewContainerWithWork,
  onTrashWork,
  onDeleteWork,
  onRenameContainer,
  onQuoteContainer,
  onArchiveContainer,
  onDissolveContainer,
  onTrashContainer,
  onEditTemplate,
  onQuoteTemplate,
  onDeleteTemplate,
  onCreateContainerAt,
  onCreateCharacterAt,
  onOrganizeBoard,
  onFitBoard,
}: {
  target: CanvasContextTarget
  containers: ImageContainer[]
  onClose: () => void
  onOpenWork: (work: Work) => void
  onOpenWorkInfo: (work: Work) => void
  onQuoteWork: (work: Work) => void
  onCopyWork: (work: Work) => void
  onArchiveWork: (work: Work, category: ArchiveCategory) => void
  onExportWork: (work: Work, format: ExportImageFormat) => void
  onMoveToContainer: (workId: string, containerId?: string) => void
  onNewContainerWithWork: (workId: string) => void
  onTrashWork: (work: Work) => void
  onDeleteWork: (work: Work) => void
  onRenameContainer: (container: ImageContainer) => void
  onQuoteContainer: (container: ImageContainer) => void
  onArchiveContainer: (container: ImageContainer, category: ArchiveCategory) => void
  onDissolveContainer: (container: ImageContainer) => void
  onTrashContainer?: (container: ImageContainer) => void
  onEditTemplate: (template: PromptTemplate) => void
  onQuoteTemplate: (template: PromptTemplate) => void
  onDeleteTemplate: (template: PromptTemplate) => void
  onCreateContainerAt: (canvasX: number, canvasY: number) => void
  onCreateCharacterAt: (canvasX: number, canvasY: number) => void
  onOrganizeBoard: () => void
  onFitBoard: () => void
}) {
  const [sub, setSub] = useState<'none' | 'container' | 'archive' | 'save'>('none')
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setSub('none')
  }, [target])

  useEffect(() => {
    const ctrl = new AbortController()
    const close = () => onClose()
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return
      // Native desktop context-menu behavior: left-click outside closes the menu without triggering cards/buttons underneath;
      // right-click (button === 2) lets the new target's contextmenu open seamlessly.
      if (e.button !== 2) {
        e.preventDefault()
        e.stopPropagation()
        const swallowClick = (ce: MouseEvent) => {
          ce.preventDefault()
          ce.stopPropagation()
        }
        window.addEventListener('click', swallowClick, { capture: true, once: true })
        window.setTimeout(() => window.removeEventListener('click', swallowClick, { capture: true }), 350)
      }
      close()
    }
    const onWheel = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopImmediatePropagation()
        close()
      }
    }
    // Capture phase guarantees clicks on canvas cards, containers, ports or bottom-left docks ALWAYS close the context menu.
    window.addEventListener('pointerdown', onPointerDown, { signal: ctrl.signal, capture: true })
    window.addEventListener('wheel', onWheel, { signal: ctrl.signal, capture: true, passive: true })
    window.addEventListener('resize', close, { signal: ctrl.signal })
    window.addEventListener('blur', close, { signal: ctrl.signal })
    window.addEventListener('keydown', onKeyDown, { signal: ctrl.signal, capture: true })
    return () => ctrl.abort()
  }, [onClose])

  if (target.kind === 'canvas') {
    const pos = clampPos(target.x, target.y, 196, 176)
    const node = (
      <div
        ref={menuRef}
        className="ws-ctx-menu"
        role="menu"
        aria-label="画布右键菜单"
        style={{ left: pos.x, top: pos.y }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onCreateContainerAt(target.canvasX, target.canvasY)
          }}
        >
          <FolderPlus />
          <span>新建图片容器</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onCreateCharacterAt(target.canvasX, target.canvasY)
          }}
        >
          <BookUser />
          <span>新建角色卡</span>
        </button>
        <hr />
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onOrganizeBoard()
          }}
        >
          <LayoutGrid />
          <span>整理画布布局</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onFitBoard()
          }}
        >
          <Maximize2 />
          <span>适应画布</span>
        </button>
      </div>
    )
    return typeof document !== 'undefined' ? createPortal(node, document.body) : node
  }

  if (target.kind === 'template') {
    const pos = clampPos(target.x, target.y, 190, 148)
    const node = (
      <div
        ref={menuRef}
        className="ws-ctx-menu"
        role="menu"
        aria-label="角色卡操作菜单"
        style={{ left: pos.x, top: pos.y }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onEditTemplate(target.template)
          }}
        >
          <Pencil />
          <span>编辑档案卡</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onQuoteTemplate(target.template)
          }}
        >
          <AtSign />
          <span>引用到对话</span>
        </button>
        <hr />
        <button
          type="button"
          role="menuitem"
          className="danger"
          onClick={() => {
            onClose()
            onDeleteTemplate(target.template)
          }}
        >
          <Trash2 />
          <span>删除</span>
        </button>
      </div>
    )
    return typeof document !== 'undefined' ? createPortal(node, document.body) : node
  }

  if (target.kind === 'container') {
    const pos = clampPos(target.x, target.y, 200, 184)
    const flipLeft = typeof window !== 'undefined' && pos.x + 390 > window.innerWidth
    const node = (
      <div
        ref={menuRef}
        className="ws-ctx-menu"
        role="menu"
        aria-label="图片容器操作菜单"
        style={{ left: pos.x, top: pos.y }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onRenameContainer(target.container)
          }}
        >
          <Pencil />
          <span>重命名容器</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onQuoteContainer(target.container)
          }}
        >
          <AtSign />
          <span>引用整组</span>
        </button>
        <div
          className="ws-ctx-parent"
          data-sub={sub === 'archive' ? 'open' : undefined}
          data-flip={flipLeft ? 'left' : undefined}
          onMouseEnter={() => setSub('archive')}
          onMouseLeave={() => setSub('none')}
        >
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={sub === 'archive'}
            onClick={() => setSub((v) => (v === 'archive' ? 'none' : 'archive'))}
          >
            <Archive />
            <span>存档到</span>
            <ChevronRight className="ctx-arrow" />
          </button>
          {sub === 'archive' && (
            <div className="ws-ctx-sub" role="menu" data-flip={flipLeft ? 'left' : undefined}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose()
                  onArchiveContainer(target.container, 'character')
                }}
              >
                <BookUser />
                <span>角色档案库</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose()
                  onArchiveContainer(target.container, 'scene')
                }}
              >
                <MapPin />
                <span>场景档案库</span>
              </button>
            </div>
          )}
        </div>
        <hr />
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onDissolveContainer(target.container)
          }}
        >
          <Ungroup />
          <span>解散容器（保留图片）</span>
        </button>
        {onTrashContainer && (
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              onClose()
              onTrashContainer(target.container)
            }}
          >
            <Trash2 />
            <span>整组移入回收站</span>
          </button>
        )}
      </div>
    )
    return typeof document !== 'undefined' ? createPortal(node, document.body) : node
  }

  const { work } = target
  const isImage = work.kind === 'image'
  const pos = clampPos(target.x, target.y, 208, isImage ? 350 : 196)
  const flipLeft = typeof window !== 'undefined' && pos.x + 410 > window.innerWidth
  const flipUp = typeof window !== 'undefined' && pos.y + 260 > window.innerHeight

  const node = (
    <div
      ref={menuRef}
      className="ws-ctx-menu"
      role="menu"
      aria-label="画布作品操作菜单"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose()
          onOpenWork(work)
        }}
      >
        <Eye />
        <span>{isImage ? '放大查看' : '打开查看'}</span>
      </button>
      {isImage && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onOpenWorkInfo(work)
          }}
        >
          <Heart />
          <span>信息与评级</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose()
          onQuoteWork(work)
        }}
      >
        <AtSign />
        <span>{isImage ? '引用改图' : '引用到对话'}</span>
      </button>
      {isImage && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose()
              onCopyWork(work)
            }}
          >
            <Copy />
            <span>复制图片</span>
          </button>

          {/* Archive submenu: Character / Scene */}
          <div
            className="ws-ctx-parent"
            data-sub={sub === 'archive' ? 'open' : undefined}
            data-flip={flipLeft ? 'left' : undefined}
            onMouseEnter={() => setSub('archive')}
            onMouseLeave={() => setSub('none')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub === 'archive'}
              onClick={() => setSub((v) => (v === 'archive' ? 'none' : 'archive'))}
            >
              <Archive />
              <span>存档</span>
              <ChevronRight className="ctx-arrow" />
            </button>
            {sub === 'archive' && (
              <div
                className="ws-ctx-sub"
                role="menu"
                aria-label="存档目标"
                data-flip={flipLeft ? 'left' : undefined}
                data-flip-y={flipUp ? 'up' : undefined}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onArchiveWork(work, 'character')
                  }}
                >
                  <BookUser />
                  <span>角色档案库</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onArchiveWork(work, 'scene')
                  }}
                >
                  <MapPin />
                  <span>场景档案库</span>
                </button>
              </div>
            )}
          </div>

          {/* Save As submenu */}
          <div
            className="ws-ctx-parent"
            data-sub={sub === 'save' ? 'open' : undefined}
            data-flip={flipLeft ? 'left' : undefined}
            onMouseEnter={() => setSub('save')}
            onMouseLeave={() => setSub('none')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub === 'save'}
              onClick={() => setSub((v) => (v === 'save' ? 'none' : 'save'))}
            >
              <Download />
              <span>另存为</span>
              <ChevronRight className="ctx-arrow" />
            </button>
            {sub === 'save' && (
              <div
                className="ws-ctx-sub"
                role="menu"
                aria-label="另存格式"
                data-flip={flipLeft ? 'left' : undefined}
                data-flip-y={flipUp ? 'up' : undefined}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onExportWork(work, 'png')
                  }}
                >
                  <span>PNG 原图</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onExportWork(work, 'jpeg')
                  }}
                >
                  <span>JPG 通用</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onExportWork(work, 'webp')
                  }}
                >
                  <span>WEBP 轻量</span>
                </button>
              </div>
            )}
          </div>

          {/* Move to Container submenu */}
          <div
            className="ws-ctx-parent"
            data-sub={sub === 'container' ? 'open' : undefined}
            data-flip={flipLeft ? 'left' : undefined}
            onMouseEnter={() => setSub('container')}
            onMouseLeave={() => setSub('none')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub === 'container'}
              onClick={() => setSub((v) => (v === 'container' ? 'none' : 'container'))}
            >
              <FolderInput />
              <span>移动到容器</span>
              <ChevronRight className="ctx-arrow" />
            </button>
            {sub === 'container' && (
              <div
                className="ws-ctx-sub"
                role="menu"
                aria-label="选择目标图片容器"
                data-flip={flipLeft ? 'left' : undefined}
                data-flip-y={flipUp ? 'up' : undefined}
              >
                {containers.length > 0 ? (
                  containers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onMoveToContainer(work.id, c.id)
                        onClose()
                      }}
                    >
                      <Folder />
                      <span>
                        {c.code} · {c.title}
                      </span>
                    </button>
                  ))
                ) : (
                  <div className="ws-ctx-empty">暂无图片容器</div>
                )}
                {work.containerId && (
                  <>
                    <hr />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onMoveToContainer(work.id, undefined)
                        onClose()
                      }}
                    >
                      <X />
                      <span>移出容器到画布</span>
                    </button>
                  </>
                )}
                <hr />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onNewContainerWithWork(work.id)
                  }}
                >
                  <FolderPlus />
                  <span>新建容器并移入</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
      <hr />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose()
          onTrashWork(work)
        }}
      >
        <Trash2 />
        <span>移除（移至回收站）</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="danger"
        onClick={() => {
          onClose()
          onDeleteWork(work)
        }}
      >
        <X />
        <span>彻底删除</span>
      </button>
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(node, document.body) : node
}
