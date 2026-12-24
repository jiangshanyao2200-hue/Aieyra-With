import {
  addWork,
  cardH,
  cardW,
  clean,
  IMAGE_GRADES,
  labels,
  nextWorkCode,
  sanitizeText,
  type ArchiveCategory,
  type ArchiveSample,
  type Board,
  type ImageContainer,
  type ImageFeedback,
  type ImageGrade,
  type PromptTemplate,
  type TrashItem,
  type Work,
} from '../works'
import { computeBoardLayout, measureWorkSize, type Rect } from './canvas-layout'

const MAX_CONTAINERS = 32
const MAX_TEMPLATES = 48
const MAX_TRASH = 48
const GRADE_SET = new Set<string>(IMAGE_GRADES)

export function nextContainerCode(containers: ImageContainer[] = []): string {
  const used = new Set(containers.map((c) => c.code))
  for (let n = 1; n <= 999; n++) {
    const code = `GRP-${String(n).padStart(2, '0')}`
    if (!used.has(code)) return code
  }
  return `GRP-${Date.now().toString(36).slice(-4).toUpperCase()}`
}

export function nextTemplateCode(templates: PromptTemplate[] = []): string {
  const used = new Set(templates.map((t) => t.code))
  for (let n = 1; n <= 999; n++) {
    const code = `TPL-${String(n).padStart(2, '0')}`
    if (!used.has(code)) return code
  }
  return `TPL-${Date.now().toString(36).slice(-4).toUpperCase()}`
}

export function findContainerByRef(containers: ImageContainer[] = [], key: string): ImageContainer | undefined {
  const cleanKey = key.trim().replace(/^@/, '')
  if (!cleanKey) return undefined
  const lower = cleanKey.toLowerCase()
  return (
    containers.find((c) => c.code.toLowerCase() === lower) ??
    containers.find((c) => c.id === cleanKey) ??
    containers.find((c) => c.title.toLowerCase() === lower)
  )
}

export function findTemplateByRef(templates: PromptTemplate[] = [], key: string): PromptTemplate | undefined {
  const cleanKey = key.trim().replace(/^@/, '')
  if (!cleanKey) return undefined
  const lower = cleanKey.toLowerCase()
  return (
    templates.find((t) => t.code.toLowerCase() === lower) ??
    templates.find((t) => t.id === cleanKey) ??
    templates.find((t) => t.name.toLowerCase() === lower)
  )
}

export function topLevelWorks(board: Board): Work[] {
  const valid = new Set((board.containers ?? []).map((c) => c.id))
  return board.works.filter((w) => !w.containerId || !valid.has(w.containerId))
}

export function worksInContainer(board: Board, containerId: string): Work[] {
  return board.works.filter((w) => w.containerId === containerId)
}

function rectsOverlap(a: Rect, b: Rect, pad = 18): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  )
}

function findFreeSpot(board: Board, preferred?: { x: number; y: number }, size?: { w: number; h: number }): { x: number; y: number } {
  const layout = computeBoardLayout(board)
  const occupied: Rect[] = [
    ...Array.from(layout.containers.values()),
    ...topLevelWorks(board).map((w) => layout.workRects.get(w.id) ?? { x: w.x, y: w.y, w: cardW, h: cardH }),
    ...Array.from(layout.templateRects.values()),
  ]
  const w = size?.w ?? cardW
  const h = size?.h ?? cardH
  const baseX = preferred ? preferred.x : 0
  const baseY = preferred ? preferred.y : 0
  for (let i = 0; i < 120; i++) {
    const x = baseX + (i % 3) * (w + 48)
    const y = baseY + Math.floor(i / 3) * (h + 52)
    if (!occupied.some((p) => rectsOverlap(p, { x, y, w, h }, 18))) {
      return { x, y }
    }
  }
  return { x: baseX, y: baseY + h + 56 }
}

export function createContainer(
  board: Board,
  rawTitle: string,
  opts?: { x?: number; y?: number; workIds?: string[] }
): { board: Board; container: ImageContainer } {
  const existing = board.containers ?? []
  if (existing.length >= MAX_CONTAINERS) throw Error('单张画布最多创建 32 个图片容器。')
  const title = clean(rawTitle.trim() || `图片容器 ${existing.length + 1}`, 90, true)
  const spot =
    opts?.x !== undefined && opts?.y !== undefined
      ? { x: opts.x, y: opts.y }
      : findFreeSpot(board)
  const container: ImageContainer = {
    id: crypto.randomUUID(),
    code: nextContainerCode(existing),
    title,
    x: spot.x,
    y: spot.y,
    updatedAt: Date.now(),
  }
  const moveSet = new Set(opts?.workIds ?? [])
  const works = moveSet.size
    ? board.works.map((w) =>
        moveSet.has(w.id) && w.kind === 'image' ? { ...w, containerId: container.id, updatedAt: Date.now() } : w
      )
    : board.works
  return {
    container,
    board: { ...board, containers: [...existing, container], works },
  }
}

export function renameContainer(board: Board, containerId: string, rawTitle: string): Board {
  const title = clean(rawTitle, 90, true)
  return {
    ...board,
    containers: (board.containers ?? []).map((c) =>
      c.id === containerId ? { ...c, title, updatedAt: Date.now() } : c
    ),
  }
}

export function moveWorksToContainer(board: Board, workIds: string[], containerId?: string): Board {
  const idSet = new Set(workIds)
  if (!idSet.size) return board
  const target = containerId ? (board.containers ?? []).find((c) => c.id === containerId) : undefined
  if (containerId && !target) throw Error('目标图片容器不存在。')
  let offset = 0
  const works = board.works.map((w) => {
    if (!idSet.has(w.id)) return w
    if (containerId) {
      if (w.kind !== 'image') return w
      return { ...w, containerId, updatedAt: Date.now() }
    }
    const prevContainer = w.containerId ? (board.containers ?? []).find((c) => c.id === w.containerId) : undefined
    const spot = findFreeSpot(board, prevContainer ? { x: prevContainer.x + cardW + 44 + offset * 36, y: prevContainer.y } : undefined)
    offset++
    const next = { ...w, x: spot.x, y: spot.y, updatedAt: Date.now() }
    delete next.containerId
    return next
  })
  return { ...board, works }
}

export function dissolveContainer(board: Board, containerId: string): Board {
  const container = (board.containers ?? []).find((c) => c.id === containerId)
  if (!container) return board
  let idx = 0
  const works = board.works.map((w) => {
    if (w.containerId !== containerId) return w
    const col = idx % 3
    const row = Math.floor(idx / 3)
    idx++
    const next = {
      ...w,
      x: container.x + col * (cardW + 32),
      y: container.y + row * (cardH + 36),
      updatedAt: Date.now(),
    }
    delete next.containerId
    return next
  })
  const containers = (board.containers ?? []).filter((c) => c.id !== containerId)
  return { ...board, works, containers: containers.length ? containers : undefined }
}

export function moveWorkOutOfContainer(board: Board, workId: string, dropX: number, dropY: number): Board {
  const target = board.works.find((w) => w.id === workId)
  if (!target || !target.containerId) return board
  const works = board.works.map((w) => {
    if (w.id !== workId) return w
    const next = { ...w, x: Math.round(dropX), y: Math.round(dropY), updatedAt: Date.now() }
    delete next.containerId
    return next
  })
  return { ...board, works }
}

export function linkWorks(board: Board, sourceId: string, targetId: string): Board {
  if (!sourceId || !targetId || sourceId === targetId) return board
  const hasSource = board.works.some((w) => w.id === sourceId)
  const hasTarget = board.works.some((w) => w.id === targetId)
  if (!hasSource || !hasTarget) return board
  const works = board.works.map((w) => {
    if (w.id !== targetId) return w
    const prev = w.sourceIds ?? []
    if (prev.includes(sourceId)) return w
    return { ...w, sourceIds: [...prev, sourceId].slice(-8), updatedAt: Date.now() }
  })
  return { ...board, works }
}

export function unlinkWorks(board: Board, sourceId: string, targetId: string): Board {
  const works = board.works.map((w) => {
    if (w.id !== targetId || !w.sourceIds?.includes(sourceId)) return w
    const next = w.sourceIds.filter((id) => id !== sourceId)
    const copy = { ...w, updatedAt: Date.now() }
    if (next.length) copy.sourceIds = next
    else delete copy.sourceIds
    return copy
  })
  return { ...board, works }
}

function rectOverlapRatio(a: Rect, b: Rect): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const area = Math.max(1, Math.min(a.w * a.h, b.w * b.h))
  return (ox * oy) / area
}

export type OverlapTarget =
  | { kind: 'container'; id: string; ratio: number }
  | { kind: 'work'; id: string; ratio: number }

export function findOverlapTarget(
  board: Board,
  draggedId: string,
  x: number,
  y: number
): OverlapTarget | undefined {
  const dragged = board.works.find((w) => w.id === draggedId)
  if (!dragged || dragged.kind !== 'image') return undefined
  const layout = computeBoardLayout(board)
  const sz = measureWorkSize(dragged)
  const draggedRect: Rect = { x, y, w: sz.w, h: sz.h }
  let best: OverlapTarget | undefined
  for (const c of board.containers ?? []) {
    if (dragged.containerId === c.id) continue
    const cRect = layout.containers.get(c.id) ?? { x: c.x, y: c.y, w: cardW, h: cardH }
    const ratio = rectOverlapRatio(draggedRect, cRect)
    if (ratio >= 0.2 && (!best || ratio > best.ratio)) {
      best = { kind: 'container', id: c.id, ratio }
    }
  }
  for (const w of topLevelWorks(board)) {
    if (w.id === draggedId || w.kind !== 'image') continue
    const wRect = layout.workRects.get(w.id) ?? { x: w.x, y: w.y, w: cardW, h: cardH }
    const ratio = rectOverlapRatio(draggedRect, wRect)
    if (ratio >= 0.28 && (!best || ratio > best.ratio)) {
      best = { kind: 'work', id: w.id, ratio }
    }
  }
  return best
}

export function mergeWorksIntoNewContainer(
  board: Board,
  sourceId: string,
  targetId: string
): { board: Board; container: ImageContainer } {
  const target = board.works.find((w) => w.id === targetId)
  const source = board.works.find((w) => w.id === sourceId)
  if (!target || !source || target.kind !== 'image' || source.kind !== 'image') {
    throw Error('只能把两张图片合并为图片容器。')
  }
  const existing = board.containers ?? []
  const label = target.title.slice(0, 24) || `图片容器 ${existing.length + 1}`
  return createContainer(board, `${label} · 集合`, {
    x: target.x,
    y: target.y,
    workIds: [target.id, source.id],
  })
}

export function updateImageFeedback(
  board: Board,
  workId: string,
  patch: Partial<ImageFeedback>,
  slotIndex = 0
): Board {
  const works = board.works.map((w) => {
    if (w.id !== workId || w.kind !== 'image') return w
    const idx = Math.min(Math.max(0, slotIndex), Math.max(0, w.images.length - 1))
    const images = w.images.map((slot, i) => {
      if (i !== idx) return slot
      const prev = slot.feedback ?? {}
      const grade =
        patch.grade !== undefined
          ? GRADE_SET.has(patch.grade)
            ? (patch.grade as ImageGrade)
            : undefined
          : prev.grade
      const score =
        patch.score !== undefined
          ? Number.isFinite(patch.score) && patch.score >= 1 && patch.score <= 10
            ? Math.round(patch.score)
            : undefined
          : prev.score
      const comment =
        patch.comment !== undefined ? sanitizeText(patch.comment, 500) : prev.comment ?? ''
      const nextFb: ImageFeedback = {
        ...(grade ? { grade } : {}),
        ...(score !== undefined ? { score } : {}),
        ...(comment ? { comment } : {}),
        updatedAt: Date.now(),
      }
      const hasAny = !!(nextFb.grade || nextFb.score !== undefined || nextFb.comment)
      return { ...slot, feedback: hasAny ? nextFb : undefined }
    })
    return { ...w, images, updatedAt: Date.now() }
  })
  return { ...board, works }
}

export function updateImagePrompt(
  board: Board,
  workId: string,
  prompt: string,
  title?: string,
  slotIndex = 0
): Board {
  const cleanPrompt = sanitizeText(prompt, 16000)
  const cleanTitle = title?.trim() ? clean(title, 90, true) : undefined
  const works = board.works.map((w) => {
    if (w.id !== workId || w.kind !== 'image') return w
    const idx = Math.min(Math.max(0, slotIndex), Math.max(0, w.images.length - 1))
    return {
      ...w,
      ...(cleanTitle ? { title: cleanTitle } : {}),
      images: w.images.map((s, i) => (i === idx ? { ...s, prompt: cleanPrompt } : s)),
      updatedAt: Date.now(),
    }
  })
  return { ...board, works }
}

export function moveContainerToTrash(board: Board, containerId: string): Board {
  const container = board.containers?.find((c) => c.id === containerId)
  if (!container) return board
  const members = worksInContainer(board, containerId)
  if (!members.length) return dissolveContainer(board, containerId)
  if (members.length + (board.trash?.length ?? 0) > MAX_TRASH) {
    throw Error('回收站剩余位置不足，请先整理回收站。')
  }
  const group = { batch: crypto.randomUUID(), container, order: members.map((w) => w.id) }
  const ids = new Set(group.order)
  const removedAt = Date.now()
  const entries: TrashItem[] = members.map((w) => ({
    work: { ...w, containerId: undefined },
    previousContainerId: containerId,
    removedAt,
    group,
  }))
  const nextContainers = board.containers?.filter((c) => c.id !== containerId)
  return {
    ...board,
    works: board.works.filter((w) => !ids.has(w.id)),
    refs: board.refs.filter((id) => !ids.has(id)),
    containers: nextContainers?.length ? nextContainers : undefined,
    trash: [...entries, ...(board.trash ?? [])],
  }
}

export function restoreTrashGroup(board: Board, batch: string): Board {
  const items = board.trash?.filter((t) => t.group?.batch === batch) ?? []
  if (!batch || !items.length) return board
  if (board.works.length + items.length > 64) throw Error('画布剩余位置不足，无法整组还原。')
  return items.reduce((next, t) => restoreFromTrash(next, t.work.id), board)
}

export function moveWorkToTrash(board: Board, workId: string): Board {
  const target = board.works.find((w) => w.id === workId)
  if (!target) return board
  const entry: TrashItem = {
    work: { ...target, containerId: undefined },
    removedAt: Date.now(),
    ...(target.containerId ? { previousContainerId: target.containerId } : {}),
  }
  const trash = [entry, ...(board.trash ?? []).filter((t) => t.work.id !== workId)].slice(0, MAX_TRASH)
  return {
    ...board,
    works: board.works.filter((w) => w.id !== workId),
    refs: board.refs.filter((id) => id !== workId),
    trash,
  }
}

export function restoreFromTrash(board: Board, workId: string): Board {
  const item = (board.trash ?? []).find((t) => t.work.id === workId)
  if (!item) return board
  if (board.works.length >= 64) throw Error('画布已达 64 件作品上限，请先清理后再还原。')
  if (board.works.some((w) => w.id === workId)) return board
  const group = item.group
  if (group && !board.containers?.some((c) => c.id === group.container.id)) {
    const existing = board.containers ?? []
    if (existing.length >= MAX_CONTAINERS) throw Error('图片容器已满，请先整理画布。')
    const original = group.container
    const code = existing.some((c) => c.code === original.code) ? nextContainerCode(existing) : original.code
    const position = findFreeSpot(board, original)
    board = {
      ...board,
      containers: [...existing, { ...original, ...position, code, collapsed: false }],
    }
  }
  const containerExists =
    item.previousContainerId &&
    (board.containers ?? []).some((c) => c.id === item.previousContainerId)
  const spot = containerExists ? { x: item.work.x, y: item.work.y } : findFreeSpot(board, { x: item.work.x, y: item.work.y })
  const usedCodes = new Set(board.works.map((w) => w.code.toUpperCase()))
  const code = usedCodes.has(item.work.code.toUpperCase()) ? nextWorkCode(board.works, item.work.kind) : item.work.code
  const restored: Work = {
    ...item.work,
    code,
    x: spot.x,
    y: spot.y,
    ...(containerExists ? { containerId: item.previousContainerId } : {}),
    updatedAt: Date.now(),
  }
  const trash = (board.trash ?? []).filter((t) => t.work.id !== workId)
  const works = [...board.works]
  const remaining = new Set(group?.order.slice(group.order.indexOf(workId) + 1))
  const nextIdx = works.findIndex((w) => w.containerId === restored.containerId && remaining.has(w.id))
  works.splice(nextIdx < 0 ? works.length : nextIdx, 0, restored)
  return {
    ...board,
    works,
    trash: trash.length ? trash : undefined,
  }
}

export function permanentlyDeleteWork(board: Board, workId: string): Board {
  const trash = (board.trash ?? []).filter((t) => t.work.id !== workId)
  const templates = board.templates?.map((t) => ({
    ...t,
    refWorkIds: t.refWorkIds.filter((id) => id !== workId),
  }))
  return {
    ...board,
    works: board.works.filter((w) => w.id !== workId),
    refs: board.refs.filter((id) => id !== workId),
    trash: trash.length ? trash : undefined,
    ...(templates ? { templates } : {}),
  }
}

export function emptyTrash(board: Board): Board {
  const removedIds = new Set((board.trash ?? []).map((t) => t.work.id))
  const templates =
    removedIds.size && board.templates
      ? board.templates.map((t) => ({
          ...t,
          refWorkIds: t.refWorkIds.filter((id) => !removedIds.has(id)),
        }))
      : board.templates
  return { ...board, trash: undefined, ...(templates ? { templates } : {}) }
}

export function savePromptTemplate(
  board: Board,
  input: {
    id?: string
    name: string
    prompt: string
    category?: ArchiveCategory
    folder?: string
    samples?: ArchiveSample[]
    rules?: string
    refWorkIds?: string[]
    notes?: string
    x?: number
    y?: number
    placeOnCanvas?: boolean
  }
): { board: Board; template: PromptTemplate } {
  const name = clean(input.name, 80, true)
  const samples = (input.samples ?? [])
    .filter((s) => s && typeof s.src === 'string' && s.src.startsWith('data:image/'))
    .slice(0, 12)
    .map((s) => ({
      id: s.id || crypto.randomUUID(),
      src: s.src,
      ...(s.title ? { title: sanitizeText(s.title, 90) } : {}),
      prompt: sanitizeText(s.prompt, 16000),
      ...(s.width ? { width: s.width } : {}),
      ...(s.height ? { height: s.height } : {}),
    }))
  const prompt = sanitizeText(input.prompt, 16000)
  if (!prompt && !samples.length) {
    throw Error('请填写提示词或添加至少一张参考图。')
  }
  const validIds = new Set(board.works.filter((w) => w.kind === 'image').map((w) => w.id))
  const refWorkIds = [...new Set((input.refWorkIds ?? []).filter((id) => validIds.has(id)))].slice(0, 12)
  // Auto-capture image snapshots & original prompts from referenced works if explicit samples weren't supplied
  const resolvedSamples: ArchiveSample[] =
    samples.length > 0
      ? samples
      : refWorkIds.flatMap((id) => {
          const w = board.works.find((x) => x.id === id)
          if (!w || w.kind !== 'image') return []
          return w.images
            .filter((s) => s.src)
            .slice(0, 2)
            .map((s) => ({
              id: s.id || crypto.randomUUID(),
              src: s.src,
              title: w.title,
              prompt: s.prompt || '',
              width: s.width,
              height: s.height,
            }))
        })
  const rules = sanitizeText(input.rules, 2000)
  const notes = sanitizeText(input.notes, 1000)
  const folder = sanitizeText(input.folder, 48)
  const existing = board.templates ?? []
  const prev = input.id ? existing.find((t) => t.id === input.id) : undefined
  if (!prev && existing.length >= MAX_TEMPLATES) throw Error('最多保存 48 份档案卡/模板。')
  const shouldPlace = input.placeOnCanvas !== false
  const spot =
    !shouldPlace
      ? undefined
      : input.x !== undefined && input.y !== undefined
        ? { x: input.x, y: input.y }
        : prev?.x !== undefined && prev?.y !== undefined
          ? { x: prev.x, y: prev.y }
          : findFreeSpot(board)
  const template: PromptTemplate = {
    id: prev?.id ?? crypto.randomUUID(),
    code: prev?.code ?? nextTemplateCode(existing),
    name,
    prompt: prompt || resolvedSamples.map((s) => s.prompt).filter(Boolean).join('\n') || name,
    category: input.category ?? prev?.category ?? 'character',
    ...(folder ? { folder } : {}),
    ...(resolvedSamples.length ? { samples: resolvedSamples } : {}),
    ...(rules ? { rules } : {}),
    refWorkIds,
    ...(notes ? { notes } : {}),
    version: prev ? prev.version + 1 : 1,
    ...(spot ? { x: spot.x, y: spot.y } : {}),
    updatedAt: Date.now(),
  }
  const templates = prev
    ? existing.map((t) => (t.id === prev.id ? template : t))
    : [...existing, template]
  const folders = folder
    ? [...new Set([...(board.archiveFolders ?? []), folder])].slice(0, 32)
    : board.archiveFolders
  return {
    template,
    board: { ...board, templates, ...(folders?.length ? { archiveFolders: folders } : {}) },
  }
}

export function addArchiveFolder(board: Board, rawName: string): Board {
  const name = clean(rawName, 48, true)
  const folders = [...new Set([...(board.archiveFolders ?? []), name])].slice(0, 32)
  return { ...board, archiveFolders: folders }
}

export function deleteArchiveFolder(board: Board, folderName: string): Board {
  const folders = (board.archiveFolders ?? []).filter((f) => f !== folderName)
  const templates = board.templates?.map((t) => {
    if (t.folder !== folderName) return t
    const copy = { ...t }
    delete copy.folder
    return copy
  })
  return {
    ...board,
    archiveFolders: folders.length ? folders : undefined,
    ...(templates ? { templates } : {}),
  }
}

/**
 * Deploy a character/scene archive card onto the infinite canvas:
 * - Multi-sample card -> creates a dedicated image container holding all reference images with their original prompts.
 * - Single-sample card -> places the image directly on the canvas preserving its prompt.
 */
export function deployArchiveToCanvas(
  board: Board,
  templateId: string,
  pos?: { x: number; y: number }
): { board: Board; focusId: string } {
  const tpl = (board.templates ?? []).find((t) => t.id === templateId)
  if (!tpl) throw Error('未找到对应的档案卡。')
  const samples: ArchiveSample[] =
    tpl.samples && tpl.samples.length > 0
      ? tpl.samples
      : tpl.refWorkIds.flatMap((id) => {
          const w = board.works.find((x) => x.id === id)
          if (!w || w.kind !== 'image') return []
          return w.images
            .filter((s) => s.src)
            .slice(0, 1)
            .map((s) => ({
              id: s.id,
              src: s.src,
              title: w.title,
              prompt: s.prompt || tpl.prompt,
              width: s.width,
              height: s.height,
            }))
        })
  if (!samples.length) {
    // Prompt-only card: place template card itself on canvas
    const spot = pos ?? findFreeSpot(board)
    const templates = (board.templates ?? []).map((t) =>
      t.id === tpl.id ? { ...t, x: spot.x, y: spot.y, updatedAt: Date.now() } : t
    )
    return { board: { ...board, templates }, focusId: tpl.id }
  }
  const works = [...board.works]
  const spot = pos ?? findFreeSpot(board)
  const createdIds: string[] = []
  for (const [i, s] of samples.entries()) {
    const itemTitle = s.title || (samples.length > 1 ? `${tpl.name} #${i + 1}` : tpl.name)
    const added = addWork(
      works,
      itemTitle.slice(0, 90),
      {
        kind: 'image',
        operation: 'import',
        images: [
          {
            id: crypto.randomUUID(),
            src: s.src,
            prompt: s.prompt || tpl.prompt,
            width: s.width,
            height: s.height,
            status: 'ready',
          },
        ],
      },
      { anchor: { x: spot.x - cardW - 52, y: spot.y } }
    )
    if (samples.length === 1) {
      added.x = spot.x
      added.y = spot.y
    }
    createdIds.push(added.id)
  }
  const nextBoard: Board = { ...board, works }
  if (createdIds.length >= 2) {
    const grouped = createContainer(nextBoard, tpl.name, { x: spot.x, y: spot.y, workIds: createdIds })
    return { board: grouped.board, focusId: grouped.container.id }
  }
  return { board: nextBoard, focusId: createdIds[0] }
}

export function deletePromptTemplate(board: Board, templateId: string): Board {
  const templates = (board.templates ?? []).filter((t) => t.id !== templateId)
  return { ...board, templates: templates.length ? templates : undefined }
}

export function organizeBoard(board: Board): Board {
  const layout = computeBoardLayout(board)
  const containers = board.containers ?? []
  const freeWorks = topLevelWorks(board)
  const canvasTemplates = (board.templates ?? []).filter((t) => typeof t.x === 'number' && typeof t.y === 'number')
  const gapX = 48
  const gapY = 52
  const maxRowW = 1180

  let curX = 0
  let curY = 0
  let rowH = 0
  const place = (w: number, h: number) => {
    if (curX > 0 && curX + w > maxRowW) {
      curX = 0
      curY += rowH + gapY
      rowH = 0
    }
    const pos = { x: curX, y: curY }
    curX += w + gapX
    if (h > rowH) rowH = h
    return pos
  }

  const nextContainers = containers.map((c) => {
    const r = layout.containers.get(c.id)
    const pos = place(r?.w ?? cardW, r?.h ?? cardH)
    return { ...c, x: pos.x, y: pos.y }
  })
  const posById = new Map<string, { x: number; y: number }>()
  for (const w of freeWorks) {
    const r = layout.workRects.get(w.id)
    posById.set(w.id, place(r?.w ?? cardW, r?.h ?? cardH))
  }
  const nextWorks = board.works.map((w) => {
    const pos = posById.get(w.id)
    return pos ? { ...w, x: pos.x, y: pos.y } : w
  })
  const tplPos = new Map<string, { x: number; y: number }>()
  for (const t of canvasTemplates) {
    const r = layout.templateRects.get(t.id)
    tplPos.set(t.id, place(r?.w ?? 280, r?.h ?? 220))
  }
  const nextTemplates = (board.templates ?? []).map((t) => {
    const pos = tplPos.get(t.id)
    return pos ? { ...t, x: pos.x, y: pos.y } : t
  })
  return {
    ...board,
    ...(nextContainers.length ? { containers: nextContainers } : {}),
    ...(nextTemplates.length ? { templates: nextTemplates } : {}),
    works: nextWorks,
  }
}

export type MentionOption =
  | { kind: 'container'; container: ImageContainer; count: number }
  | { kind: 'template'; template: PromptTemplate }
  | { kind: 'work'; work: Work }

export function buildMentionOptions(
  works: Work[],
  containers: ImageContainer[],
  templates: PromptTemplate[],
  query: string,
  scopedContainerId?: string
): MentionOption[] {
  const q = query.trim().toLowerCase()
  if (scopedContainerId) {
    return works
      .filter(
        (w) =>
          w.containerId === scopedContainerId &&
          `${w.code} ${w.title}`.toLowerCase().includes(q)
      )
      .reverse()
      .map((work) => ({ kind: 'work', work }))
  }
  const opts: MentionOption[] = []
  for (const c of [...containers].reverse()) {
    const count = works.filter((w) => w.containerId === c.id).length
    if (`${c.code} ${c.title} 容器`.toLowerCase().includes(q)) {
      opts.push({ kind: 'container', container: c, count })
    }
  }
  for (const t of [...templates].reverse()) {
    if (`${t.code} ${t.name} 模板`.toLowerCase().includes(q)) {
      opts.push({ kind: 'template', template: t })
    }
  }
  const validContainers = new Set(containers.map((c) => c.id))
  for (const w of [...works].reverse()) {
    const inContainer = !!w.containerId && validContainers.has(w.containerId)
    if (inContainer && !q) continue
    if (`${w.code} ${w.title} ${labels[w.kind]}`.toLowerCase().includes(q)) {
      opts.push({ kind: 'work', work: w })
    }
  }
  return opts
}
