import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { portalRequest } from '@/features/home/portal-api'
import { containsCredential } from '@/features/workbench/intents'
import { disconnect, registerActiveConnection } from '@/features/workbench/provider'
import {
  defaults,
  effortOptions,
  modelID,
  modelsFor,
  type Catalog,
  type Model,
  type Settings,
} from '@/features/workbench/session'
import type { Phase } from './frame'
import { workspaceImageModelsFrom, type ImageModelHealthTracker } from './image-gen-26'
import { loadMaterial } from './office'
import { runWorkspaceAgent, type WorkspaceLiveDraft, type WorkspaceLiveStats } from './workspace-agent'
import type { AskUserAnswer, AskUserRequest } from './workspace-tools'
import type { ExtractDragState, View, WireDragState } from './workspace-canvas'
import { modelForKey, modelOptionKey } from './workspace-chat-settings'
import { createContainer, findOverlapTarget, topLevelWorks, type OverlapTarget } from './workspace/board-ops'
import { computeBoardLayout, CONTAINER_MAX_W, CONTAINER_MIN_W, type PackedItem } from './workspace/canvas-layout'
import type { WorkspaceImageJobManager } from './workspace/image-jobs'
import {
  addWork,
  cardH,
  cardW,
  clean,
  emptyBoard,
  labels,
  say,
  type Board,
  type ImageContainer,
  type PromptTemplate,
  type ToolTrace,
  type Work,
} from './works'

export type Stored = { data?: Board; rev: number }

export async function storage<T>(user: number, op: string, fields: object = {}): Promise<T> {
  const response = await fetch('/local/v1/canvas' + op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    redirect: 'error',
    body: JSON.stringify({ user, ...fields }),
  })
  if (!response.ok) {
    throw Error(
      response.status === 409
        ? '另一处已保存此画布。请先导出草稿，重新载入后再编辑。'
        : '保存失败，请导出草稿。'
    )
  }
  return response.json()
}

export function useBoardSync(user: number, saved: Stored) {
  const [board, setBoard] = useState<Board>(() => saved.data || emptyBoard())
  const latest = useRef(board)
  const data = useRef({
    rev: saved.rev,
    writing: null as Promise<void> | null,
    next: null as Board | null,
    conflict: false,
  })
  const [dirty, changed] = useState(false)
  const [saveError, reportSaveError] = useState('')
  const [undo, setUndo] = useState<Board[]>([])
  const [redo, setRedo] = useState<Board[]>([])

  async function writePending() {
    const s = data.current
    try {
      while (s.next) {
        const next: Board = s.next
        if (containsCredential(next.draft)) throw Error('疑似包含凭据，请移除后再保存。')
        if (new Blob([JSON.stringify(next)]).size > 94 * 1024 * 1024) {
          throw Error('画布容量已满，请导出草稿后整理作品。')
        }
        s.rev = await storage<number>(user, '-save', { previous: s.rev, content: next })
        s.conflict = false
        if (s.next === next) s.next = null
      }
      changed(false)
      reportSaveError('')
    } catch (e) {
      const msg = (e as Error).message || ''
      if (msg.includes('另一处已保存')) s.conflict = true
      throw e
    } finally {
      s.writing = null
    }
  }

  async function flush(required = false) {
    const s = data.current
    try {
      while (s.next) {
        s.writing ??= Promise.resolve().then(writePending)
        await s.writing
      }
    } catch (e) {
      reportSaveError((e as Error).message)
      if (required) throw e
    }
  }

  function commit(next: Board, recordUndo = false) {
    if (recordUndo) {
      const before = latest.current
      setUndo((u) => [...u.slice(-11), before])
      setRedo([])
    }
    latest.current = next
    data.current.next = next
    setBoard(next)
    changed(true)
  }

  function patchBoard(p: Partial<Board>, recordUndo = false) {
    commit({ ...latest.current, ...p }, recordUndo)
  }

  function pushUndo(snapshot: Board) {
    setUndo((u) => [...u.slice(-11), snapshot])
    setRedo([])
  }

  function stepHistory(reverse: boolean): Board | undefined {
    const stack = reverse ? redo : undo
    const prior = stack.at(-1)
    if (!prior) return undefined
    const current = latest.current
    if (reverse) {
      setUndo((v) => [...v, current])
      setRedo(stack.slice(0, -1))
    } else {
      setRedo((v) => [...v, current])
      setUndo(stack.slice(0, -1))
    }
    commit(prior)
    return prior
  }

  useEffect(() => {
    if (!dirty || data.current.conflict || saveError) return
    const t = setTimeout(() => void flush(), 350)
    return () => clearTimeout(t)
  }, [board, dirty, saveError])

  return {
    board,
    latest,
    data,
    dirty,
    saveError,
    reportSaveError,
    undo,
    redo,
    commit,
    patchBoard,
    pushUndo,
    stepHistory,
    flush,
  }
}

type PoolConnectionMeta = {
  id: string
  name: string
  host: string
  baseUrl: string
  responses: boolean
}

export function useWorkspaceModels(
  user: number,
  board: Board,
  patchBoard: (patch: Partial<Board>) => void
) {
  const [catalog, loadCatalog] = useState<Catalog>({})
  const [globalPool, setGlobalPool] = useState<{ chat: Model[]; image: Model[] }>({ chat: [], image: [] })
  const [attempt, reload] = useState(0)
  const [failure, warn] = useState('')
  const [loading, load] = useState(true)

  useEffect(() => {
    const c = new AbortController()
    load(true)
    warn('')
    void portalRequest<Catalog>('/api/user/workbench-models', c.signal, { user })
      .then((data) => {
        if (!c.signal.aborted) loadCatalog(data)
      })
      .catch(() => {
        if (!c.signal.aborted) warn('模型列表暂不可用，请刷新重试。')
      })
      .finally(() => {
        if (!c.signal.aborted) load(false)
      })
    return () => c.abort()
  }, [user, attempt])

  // Sync custom model pool configured at the global Avatar menu; keys remain isolated in parent Workers.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== parent || e.origin !== location.origin || e.data?.app !== 'canvas-pool') return
      if (e.data.user !== user) return
      const models = e.data.models as { chat?: Model[]; image?: Model[] } | undefined
      const connections = Array.isArray(e.data.connections) ? (e.data.connections as PoolConnectionMeta[]) : []
      disconnect()
      for (const conn of connections) {
        const proxyWorker = {
          postMessage(msg: { request?: unknown }, transfer?: Transferable[]) {
            parent.postMessage(
              { app: 'with-canvas', page: 'provider-call', user, connectionId: conn.id, request: msg.request },
              location.origin,
              transfer
            )
          },
          terminate() {},
        } as unknown as Worker
        registerActiveConnection({
          id: conn.id,
          name: conn.name,
          worker: proxyWorker,
          user,
          host: conn.host,
          baseUrl: conn.baseUrl,
          responses: conn.responses,
        })
      }
      setGlobalPool({
        chat: Array.isArray(models?.chat) ? models.chat : [],
        image: Array.isArray(models?.image) ? models.image : [],
      })
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      disconnect()
    }
  }, [user])

  const chatModels = useMemo(() => [...modelsFor(catalog, 'chat'), ...globalPool.chat], [catalog, globalPool.chat])
  const imageModels = useMemo(
    () => workspaceImageModelsFrom([...modelsFor(catalog, 'image'), ...globalPool.image]),
    [catalog, globalPool.image]
  )
  const chatModel: Model | undefined = useMemo(() => {
    if (board.chatModelKey) {
      const matched = modelForKey(chatModels, board.chatModelKey)
      if (matched) return matched
    }
    return chatModels.find((m) => !m.external && m.capabilities?.vision) ?? chatModels[0]
  }, [chatModels, board.chatModelKey])

  const imageModel: Model | undefined = useMemo(() => {
    if (board.imageModelKey) {
      const matched = modelForKey(imageModels, board.imageModelKey)
      if (matched) return matched
    }
    return imageModels[0]
  }, [imageModels, board.imageModelKey])

  const requested = chatModel && (board.parameters?.[modelID('chat', chatModel)] ?? chatModel.defaultEffort)
  const effort = effortOptions(chatModel).find(([id]) => id === requested)?.[0] ?? ''
  const preferences: Settings = {
    ...defaults,
    chat: chatModel,
    image: imageModel,
    effort,
    favorites: board.favorites,
    parameters: board.parameters,
    budget: board.budget ?? defaults.budget,
  }
  function apply(patch: Partial<Settings>) {
    patchBoard({
      ...(patch.chat ? { chatModelKey: modelOptionKey(patch.chat) } : {}),
      ...(patch.image ? { imageModelKey: modelOptionKey(patch.image) } : {}),
      ...(patch.budget ? { budget: patch.budget } : {}),
      ...(patch.parameters ? { parameters: patch.parameters } : {}),
      ...(patch.favorites ? { favorites: patch.favorites } : {}),
    })
  }
  return {
    chatModel,
    imageModel,
    bar: { chatModels, imageModels, preferences, loading, failure, refresh: () => reload((n) => n + 1), apply },
  }
}

export function useViewport(opts: {
  latest: React.MutableRefObject<Board>
  busy: boolean
  onSelect: (id: string) => void
  onOpenWork: (id: string) => void
  onOpenTemplate?: (id: string) => void
  onPushUndo: (before: Board) => void
  onPatchBoard: (patch: Partial<Board>) => void
  onDropToContainer: (workId: string, containerId: string, before: Board) => void
  onMergeWorks: (sourceId: string, targetId: string, before: Board) => void
  onExtractFromContainer: (workId: string, dropX: number, dropY: number, before: Board) => void
  onLinkWorks: (sourceId: string, targetId: string, before: Board) => void
  onTrashWork: (workId: string, before: Board) => void
}) {
  const { latest, busy } = opts
  const [view, setView] = useState<View>({ x: 0, y: 0, z: 1 })
  const [overlapTarget, setOverlapTarget] = useState<OverlapTarget>()
  const [trashDropActive, setTrashDropActive] = useState(false)
  const [wiring, setWiring] = useState<WireDragState>()
  const [extractDrag, setExtractDrag] = useState<ExtractDragState>()
  const [resizingContainerId, setResizingContainerId] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const fitted = useRef(true)
  const drag = useRef<
    | {
        kind: 'canvas' | 'work' | 'container' | 'container-resize' | 'template' | 'member' | 'wire'
        x: number
        y: number
        id: number
        point: View
        item?: Work
        container?: ImageContainer
        resizeSide?: 'left' | 'right'
        resizeStartW?: number
        resizeStartX?: number
        template?: PromptTemplate
        memberItem?: PackedItem
        wireFromId?: string
        wireFromSide?: 'left' | 'right'
        wireStartX?: number
        wireStartY?: number
        before: Board
        moved: boolean
      }
    | undefined
  >(undefined)

  function clientToCanvas(clientX: number, clientY: number, v: View) {
    const rect = stage.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return {
      x: (clientX - rect.left - v.x) / v.z,
      y: (clientY - rect.top - v.y) / v.z,
    }
  }

  function fitItems(items?: Work[], containers?: ImageContainer[], templates?: PromptTemplate[]) {
    fitted.current = true
    const el = stage.current
    if (!el || !el.clientWidth) return
    const cur = latest.current
    const synthetic: Board = {
      ...cur,
      ...(items ? { works: items } : {}),
      ...(containers ? { containers } : {}),
      ...(templates ? { templates } : {}),
    }
    const layout = computeBoardLayout(synthetic)
    const boxes = [
      ...Array.from(layout.containers.values()),
      ...topLevelWorks(synthetic).map((f) => layout.workRects.get(f.id)!).filter(Boolean),
      ...Array.from(layout.templateRects.values()),
    ]
    if (!boxes.length) {
      setView({ x: el.clientWidth / 2, y: el.clientHeight / 2, z: 1 })
      return
    }
    const left = Math.min(...boxes.map((f) => f.x))
    const right = Math.max(...boxes.map((f) => f.x + f.w))
    const top = Math.min(...boxes.map((f) => f.y))
    const bottom = Math.max(...boxes.map((f) => f.y + f.h))
    const w = el.clientWidth
    const h = el.clientHeight - 124
    const z = Math.max(0.1, Math.min(1.25, (w - 48) / Math.max(120, right - left), h / Math.max(120, bottom - top)))
    setView({ x: (w - (right + left) * z) / 2, y: (h - (bottom + top) * z) / 2 + 54, z })
  }

  function focusWork(id: string) {
    opts.onSelect(id)
    const board = latest.current
    const el = stage.current
    if (!el || !el.clientWidth) return
    const layout = computeBoardLayout(board)
    const rect = layout.containers.get(id) ?? layout.workRects.get(id) ?? layout.templateRects.get(id)
    if (!rect) return
    fitted.current = false
    setView((cur) => {
      const z = Math.max(
        0.35,
        Math.min(1.15, Math.max(cur.z, 0.85), (el.clientWidth - 64) / rect.w, (el.clientHeight - 124) / rect.h)
      )
      return {
        x: el.clientWidth / 2 - (rect.x + rect.w / 2) * z,
        y: (el.clientHeight - 16) / 2 - (rect.y + rect.h / 2) * z,
        z,
      }
    })
  }

  function zoom(k: number, x?: number, y?: number) {
    fitted.current = false
    const el = stage.current!
    const a = x ?? el.clientWidth / 2
    const b = y ?? el.clientHeight / 2
    setView((v) => {
      const z = Math.max(0.1, Math.min(3.5, v.z * k))
      return { x: a - ((a - v.x) * z) / v.z, y: b - ((b - v.y) * z) / v.z, z }
    })
  }

  function onPointerDown(e: PointerEvent, item?: Work, container?: ImageContainer, template?: PromptTemplate) {
    if (e.button !== 0 || (busy && (item || container || template))) return
    e.stopPropagation()
    opts.onSelect(item?.id || container?.id || template?.id || '')
    stage.current?.setPointerCapture(e.pointerId)
    drag.current = {
      kind: item ? 'work' : container ? 'container' : template ? 'template' : 'canvas',
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      item,
      container,
      template,
      point: view,
      before: latest.current,
      moved: false,
    }
  }

  useEffect(() => {
    if (!busy) return
    drag.current = undefined
    setOverlapTarget(undefined)
    setWiring(undefined)
    setExtractDrag(undefined)
    setResizingContainerId('')
    setTrashDropActive(false)
  }, [busy])

  function onContainerResizePointerDown(e: PointerEvent, container: ImageContainer, side: 'left' | 'right') {
    if (e.button !== 0 || busy) return
    e.stopPropagation()
    const layout = computeBoardLayout(latest.current)
    const rect = layout.containers.get(container.id)
    if (!rect) return
    opts.onSelect(container.id)
    drag.current = {
      kind: 'container-resize',
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      point: view,
      container,
      resizeSide: side,
      resizeStartW: rect.w,
      resizeStartX: container.x,
      before: latest.current,
      moved: false,
    }
    const cancelIfOutside = () => {
      if (drag.current?.kind === 'container-resize' && !drag.current.moved) {
        drag.current = undefined
      }
    }
    window.addEventListener('pointerup', cancelIfOutside, { once: true, capture: true })
    window.addEventListener('blur', cancelIfOutside, { once: true })
  }

  function onMemberPointerDown(e: PointerEvent, work: Work, container: ImageContainer, item: PackedItem) {
    if (e.button !== 0 || busy) return
    e.stopPropagation()
    opts.onSelect(work.id)
    stage.current?.setPointerCapture(e.pointerId)
    drag.current = {
      kind: 'member',
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      item: work,
      container,
      memberItem: item,
      point: view,
      before: latest.current,
      moved: false,
    }
  }

  function onPortPointerDown(e: PointerEvent, workId: string, side: 'left' | 'right') {
    if (e.button !== 0 || busy) return
    e.stopPropagation()
    e.preventDefault()
    const layout = computeBoardLayout(latest.current)
    const rect = layout.workRects.get(workId)
    if (!rect) return
    const x1 = side === 'right' ? rect.x + rect.w : rect.x
    const y1 = rect.y + rect.h / 2
    stage.current?.setPointerCapture(e.pointerId)
    drag.current = {
      kind: 'wire',
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      point: view,
      wireFromId: workId,
      wireFromSide: side,
      wireStartX: x1,
      wireStartY: y1,
      before: latest.current,
      moved: false,
    }
    setWiring({ fromId: workId, fromSide: side, x1, y1, x2: x1, y2: y1 })
  }

  function isOverTrash(clientX: number, clientY: number): boolean {
    const trashEl = stage.current?.querySelector('.ws-trash-btn')
    if (!trashEl) return false
    const r = trashEl.getBoundingClientRect()
    return clientX >= r.left - 18 && clientX <= r.right + 18 && clientY >= r.top - 18 && clientY <= r.bottom + 18
  }

  function findWorkUnderPoint(canvasX: number, canvasY: number, excludeId: string): string | undefined {
    const layout = computeBoardLayout(latest.current)
    for (const [id, r] of layout.workRects) {
      if (id === excludeId) continue
      if (canvasX >= r.x - 16 && canvasX <= r.x + r.w + 16 && canvasY >= r.y - 12 && canvasY <= r.y + r.h + 12) {
        return id
      }
    }
    return undefined
  }

  function onPointerMove(e: PointerEvent) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y

    if (d.kind === 'wire' && d.wireFromId && d.wireFromSide) {
      const pt = clientToCanvas(e.clientX, e.clientY, d.point)
      const targetWorkId = findWorkUnderPoint(pt.x, pt.y, d.wireFromId)
      setWiring({
        fromId: d.wireFromId,
        fromSide: d.wireFromSide,
        x1: d.wireStartX ?? pt.x,
        y1: d.wireStartY ?? pt.y,
        x2: pt.x,
        y2: pt.y,
        targetWorkId,
      })
      d.moved = true
      return
    }

    if (d.kind === 'member' && d.item && d.container && d.memberItem) {
      if (!d.moved && Math.hypot(dx, dy) < 10) return
      d.moved = true
      const nextX = d.memberItem.absX + dx / d.point.z
      const nextY = d.memberItem.absY + dy / d.point.z
      const layout = computeBoardLayout(latest.current)
      const cRect = layout.containers.get(d.container.id)
      const cx = nextX + d.memberItem.w / 2
      const cy = nextY + d.memberItem.h / 2
      const outside =
        !cRect || cx < cRect.x - 8 || cx > cRect.x + cRect.w + 8 || cy < cRect.y - 8 || cy > cRect.y + cRect.h + 8
      setExtractDrag({
        work: d.item,
        x: nextX,
        y: nextY,
        w: d.memberItem.w,
        h: d.memberItem.h,
        outside,
      })
      const overTrash = isOverTrash(e.clientX, e.clientY)
      setTrashDropActive(overTrash)
      setOverlapTarget(overTrash || !outside ? undefined : findOverlapTarget(latest.current, d.item.id, nextX, nextY))
      return
    }

    if (d.kind === 'container-resize' && d.container && d.resizeSide) {
      if (!d.moved && Math.abs(dx) < 2) return
      if (!d.moved) {
        opts.onPushUndo(d.before)
        setResizingContainerId(d.container.id)
        try {
          stage.current?.setPointerCapture(d.id)
        } catch {
          // Ignore if pointer already released
        }
      }
      const delta = dx / d.point.z
      const startW = d.resizeStartW ?? 480
      const startX = d.resizeStartX ?? d.container.x
      const rawW = d.resizeSide === 'right' ? startW + delta : startW - delta
      const nextW = Math.round(Math.min(CONTAINER_MAX_W, Math.max(CONTAINER_MIN_W, rawW)))
      const nextX = d.resizeSide === 'left' ? startX + (startW - nextW) : startX
      opts.onPatchBoard({
        containers: (latest.current.containers ?? []).map((c) =>
          c.id === d.container!.id ? { ...c, x: nextX, width: nextW, updatedAt: Date.now() } : c
        ),
      })
      fitted.current = false
      d.moved = true
      return
    }

    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (d.kind === 'work' && d.item) {
      if (!d.moved) opts.onPushUndo(d.before)
      const nextX = d.item.x + dx / d.point.z
      const nextY = d.item.y + dy / d.point.z
      const nextWorks = latest.current.works.map((w) =>
        w.id === d.item!.id ? { ...w, x: nextX, y: nextY } : w
      )
      opts.onPatchBoard({ works: nextWorks })
      const overTrash = isOverTrash(e.clientX, e.clientY)
      setTrashDropActive(overTrash)
      setOverlapTarget(overTrash ? undefined : findOverlapTarget(latest.current, d.item.id, nextX, nextY))
    } else if (d.kind === 'container' && d.container) {
      if (!d.moved) opts.onPushUndo(d.before)
      const nextX = d.container.x + dx / d.point.z
      const nextY = d.container.y + dy / d.point.z
      opts.onPatchBoard({
        containers: (latest.current.containers ?? []).map((c) =>
          c.id === d.container!.id ? { ...c, x: nextX, y: nextY } : c
        ),
      })
    } else if (d.kind === 'template' && d.template) {
      if (!d.moved) opts.onPushUndo(d.before)
      const nextX = (d.template.x ?? 0) + dx / d.point.z
      const nextY = (d.template.y ?? 0) + dy / d.point.z
      opts.onPatchBoard({
        templates: (latest.current.templates ?? []).map((t) =>
          t.id === d.template!.id ? { ...t, x: nextX, y: nextY } : t
        ),
      })
    } else {
      setView({ ...d.point, x: d.point.x + dx, y: d.point.y + dy })
    }
    fitted.current = false
    d.moved = true
  }

  function onPointerUp(e: PointerEvent) {
    const d = drag.current
    drag.current = undefined
    const target = overlapTarget
    const overTrash = trashDropActive
    const activeWire = wiring
    const activeExtract = extractDrag
    setOverlapTarget(undefined)
    setTrashDropActive(false)
    setWiring(undefined)
    setExtractDrag(undefined)
    setResizingContainerId('')
    if (!d || d.id !== e.pointerId) return

    if (d.kind === 'container-resize') return

    if (d.kind === 'wire') {
      if (activeWire?.targetWorkId && activeWire.fromId !== activeWire.targetWorkId) {
        const sourceId = activeWire.fromSide === 'left' ? activeWire.targetWorkId : activeWire.fromId
        const targetId = activeWire.fromSide === 'left' ? activeWire.fromId : activeWire.targetWorkId
        opts.onLinkWorks(sourceId, targetId, d.before)
      }
      return
    }

    if (d.kind === 'member' && d.item) {
      if (!d.moved && !busy) {
        opts.onOpenWork(d.item.id)
        return
      }
      if (d.moved && !busy) {
        if (overTrash) {
          opts.onTrashWork(d.item.id, d.before)
        } else if (activeExtract?.outside) {
          if (target?.kind === 'container') {
            opts.onDropToContainer(d.item.id, target.id, d.before)
          } else {
            opts.onExtractFromContainer(d.item.id, activeExtract.x, activeExtract.y, d.before)
          }
        }
      }
      return
    }

    if (!d.moved && !busy) {
      if (d.kind === 'work' && d.item) opts.onOpenWork(d.item.id)
      else if (d.kind === 'template' && d.template) opts.onOpenTemplate?.(d.template.id)
      return
    }
    if (d.moved && d.kind === 'work' && d.item && !busy) {
      if (overTrash) {
        opts.onTrashWork(d.item.id, d.before)
      } else if (target?.kind === 'container') {
        opts.onDropToContainer(d.item.id, target.id, d.before)
      } else if (target?.kind === 'work') {
        opts.onMergeWorks(d.item.id, target.id, d.before)
      }
    }
  }

  useEffect(() => {
    const el = stage.current
    if (!el) return
    fitItems()
    const resize = new ResizeObserver(() => {
      if (fitted.current && !drag.current) fitItems()
    })
    resize.observe(el)
    return () => resize.disconnect()
  }, [])

  return {
    view,
    stage,
    overlapTarget,
    trashDropActive,
    wiring,
    extractDrag,
    resizingContainerId,
    fitItems,
    focusWork,
    zoom,
    onPointerDown,
    onContainerResizePointerDown,
    onMemberPointerDown,
    onPortPointerDown,
    onPointerMove,
    onPointerUp,
    onLostCapture: () => {
      drag.current = undefined
      setOverlapTarget(undefined)
      setTrashDropActive(false)
      setWiring(undefined)
      setExtractDrag(undefined)
      setResizingContainerId('')
    },
  }
}

type EntryLike = {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void
  createReader?: () => { readEntries: (cb: (entries: EntryLike[]) => void, err?: (e: unknown) => void) => void }
}

async function readDirectoryEntry(entry: EntryLike, limit = 32): Promise<File[]> {
  const out: File[] = []
  let visited = 0
  const maxNodes = 500
  const maxDepth = 8
  const readOne = (f: EntryLike) =>
    new Promise<File | null>((resolve) => {
      if (!f.file) return resolve(null)
      f.file((file) => resolve(file), () => resolve(null))
    })
  const walk = async (node: EntryLike, depth: number): Promise<void> => {
    if (out.length >= limit || depth > maxDepth || visited >= maxNodes) return
    visited++
    if (node.isFile) {
      const f = await readOne(node)
      if (f) out.push(f)
      return
    }
    if (node.isDirectory && node.createReader) {
      const reader = node.createReader()
      const readBatch = () =>
        new Promise<EntryLike[]>((resolve) => {
          reader.readEntries((entries) => resolve(entries), () => resolve([]))
        })
      for (;;) {
        const entries = await readBatch()
        if (!entries.length || out.length >= limit || visited >= maxNodes) break
        for (const child of entries) {
          await walk(child, depth + 1)
          if (out.length >= limit || visited >= maxNodes) break
        }
      }
    }
  }
  await walk(entry, 0)
  return out
}

export async function extractDroppedFilesAndFolders(
  dt: DataTransfer
): Promise<{ files: File[]; folderName?: string }> {
  const items = Array.from(dt.items ?? [])
  const entries = items
    .map((it) => (it as unknown as { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry?.())
    .filter((e): e is EntryLike => !!e)
  const dirEntry = entries.find((e) => e.isDirectory)
  if (dirEntry) {
    const files: File[] = []
    for (const e of entries) {
      files.push(...(await readDirectoryEntry(e, 32 - files.length)))
    }
    return { files, folderName: dirEntry.name }
  }
  const files = Array.from(dt.files ?? [])
  const rel = files[0]?.webkitRelativePath
  const folderName = rel && rel.includes('/') ? rel.split('/')[0] : undefined
  return { files, folderName }
}

export async function importFilesToBoard(
  items: File[],
  signal: AbortSignal,
  getBoard: () => Board,
  commit: (next: Board, recordUndo?: boolean) => void,
  opts?: { folderName?: string; autoGroupImages?: boolean }
): Promise<{ list: Work[]; firstId: string; containerId?: string }> {
  if (
    getBoard().works.length + items.length > 64 ||
    items.reduce((a, b) => a + b.size, 0) > 80 * 1024 * 1024
  ) {
    throw Error('文件过多，请分批导入。')
  }
  const added: { title: string; payload: Awaited<ReturnType<typeof loadMaterial>> }[] = []
  for (const file of items) {
    signal.throwIfAborted()
    try {
      const payload = await loadMaterial(file)
      const title = clean(
        file.name.replace(/\.[^.]+$/, '').slice(0, 90) || labels[payload.kind],
        90,
        true
      )
      added.push({ title, payload })
    } catch (err) {
      // Skip unsupported auxiliary files inside a dropped folder; fail directly on explicit single file
      if (!opts?.folderName) throw err
    }
  }
  if (!added.length) throw Error('未找到支持导入的图片或文档文件。')
  signal.throwIfAborted()
  const cur = getBoard()
  const list = [...cur.works]
  const created = added.map((a) => addWork(list, a.title, a.payload))
  const imageIds = created.filter((w) => w.kind === 'image').map((w) => w.id)
  const allIds = created.map((w) => w.id)
  const shouldGroup = (opts?.autoGroupImages !== false) && (imageIds.length >= 2 || (!!opts?.folderName && imageIds.length >= 1))

  if (shouldGroup) {
    const baseBoard: Board = { ...cur, works: list }
    const title = opts?.folderName || `导入图组 (${imageIds.length})`
    const grouped = createContainer(baseBoard, title, { workIds: imageIds })
    const mentioned = Array.from(new Set([...cur.refs, ...allIds])).slice(0, 12)
    commit({ ...grouped.board, refs: mentioned }, true)
    return { list: grouped.board.works, firstId: grouped.container.id, containerId: grouped.container.id }
  }

  const mentioned = Array.from(new Set([...cur.refs, ...allIds])).slice(0, 12)
  commit({ ...cur, works: list, refs: mentioned }, true)
  return { list, firstId: allIds[0] }
}

export async function sendWorkspaceTurn(opts: {
  user: number
  chatModel: Model
  imageModel?: Model
  imageModels?: Model[]
  imageHealth?: ImageModelHealthTracker
  effort: string
  budget: number
  refs: Work[]
  request: string
  signal: AbortSignal
  getBoard: () => Board
  commit: (next: Board, recordUndo?: boolean) => void
  pushUndo?: (snapshot: Board) => void
  flush: (required?: boolean) => Promise<void>
  focusWork: (id: string) => void
  fitWorks: (works: Work[]) => void
  askUser?: (req: AskUserRequest, signal: AbortSignal) => Promise<AskUserAnswer>
  imageJobManager?: WorkspaceImageJobManager
  autoInspectCallback?: boolean
  inspectCodes?: string[]
  systemCallbackDisplay?: string
  onLiveText: (text: string) => void
  onLiveTools: (tools: ToolTrace[]) => void
  onLiveDraft?: (draft?: WorkspaceLiveDraft) => void
  onLiveStats?: (stats: WorkspaceLiveStats) => void
  onPhase: (phase: Phase) => void
  onStatus: (label: string) => void
}) {
  const before = opts.getBoard()
  await opts.flush(true)
  opts.signal.throwIfAborted()
  const isCallback = !!opts.autoInspectCallback
  const withUser = isCallback
    ? say(before, 'user', opts.systemCallbackDisplay || opts.request, { systemCallback: true })
    : say(
        { ...before, draft: '', refs: [] },
        'user',
        opts.request,
        opts.refs.length
          ? { refs: opts.refs.map((w) => ({ code: w.code, title: w.title, kind: w.kind })) }
          : undefined
      )
  opts.commit(withUser)
  let streamedText = ''
  let streamedTools: ToolTrace[] = []
  try {
    const outcome = await runWorkspaceAgent({
      user: opts.user,
      chatModel: opts.chatModel,
      imageModel: opts.imageModel,
      imageModels: opts.imageModels,
      imageHealth: opts.imageHealth,
      effort: opts.effort,
      budget: opts.budget,
      refs: opts.refs,
      request: opts.request,
      signal: opts.signal,
      getBoard: opts.getBoard,
      commit: opts.commit,
      pushUndo: opts.pushUndo,
      flush: opts.flush,
      focusWork: opts.focusWork,
      fitWorks: opts.fitWorks,
      askUser: opts.askUser,
      imageJobManager: opts.imageJobManager,
      autoInspectCallback: opts.autoInspectCallback,
      inspectCodes: opts.inspectCodes,
      onStream: (text) => {
        streamedText = text
        opts.onLiveText(text)
      },
      onTools: (tools) => {
        streamedTools = tools
        opts.onLiveTools(tools)
      },
      onPhase: opts.onPhase,
      onStatus: opts.onStatus,
      onLiveDraft: opts.onLiveDraft,
      onStats: opts.onLiveStats,
    })
    opts.commit(
      say(
        opts.getBoard(),
        'assistant',
        outcome.text,
        {
          ...(outcome.tools.length ? { tools: outcome.tools } : {}),
          ...(outcome.meta ? { meta: outcome.meta } : {}),
        }
      )
    )
  } catch (err) {
    if (opts.signal.aborted) {
      const stopped = streamedTools.map((t) =>
        t.status === 'running' ? { ...t, status: 'stopped' as const } : t
      )
      if (streamedText || stopped.length) {
        opts.commit(
          say(
            opts.getBoard(),
            'assistant',
            streamedText || '已停止本次操作，已完成的作品保留在画布上。',
            stopped.length ? { tools: stopped } : undefined
          )
        )
      } else if (!isCallback) {
        opts.commit(before)
      }
    } else if (!streamedTools.length) {
      if (!isCallback) opts.commit(before)
    } else {
      opts.commit(
        say(opts.getBoard(), 'assistant', streamedText || '部分工具已完成，但后续回复未能完成。', {
          tools: streamedTools.map((t) =>
            t.status === 'running' ? { ...t, status: 'error' as const } : t
          ),
        })
      )
    }
    throw err
  }
}
