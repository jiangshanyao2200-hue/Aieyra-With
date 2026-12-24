import { cardH, cardW, type Board, type ImageContainer, type PromptTemplate, type Work } from '../works'

export const CONTAINER_HEAD_H = 38
export const CONTAINER_PAD = 10
export const CONTAINER_GAP = 8
export const CONTAINER_MIN_W = 260
export const CONTAINER_MAX_W = 1600
export const IMAGE_FOOTER_H = 0
export const DOC_CARD_W = cardW
export const DOC_CARD_H = cardH
export const TEMPLATE_CARD_W = 280
export const TEMPLATE_CARD_H = 220

export type Rect = { x: number; y: number; w: number; h: number }

export type PackedItem = {
  work: Work
  /** Relative to container top-left */
  x: number
  y: number
  w: number
  h: number
  /** Absolute canvas coordinates */
  absX: number
  absY: number
}

export type ContainerLayout = Rect & {
  id: string
  headerH: number
  items: PackedItem[]
}

export type BoardLayout = {
  /** Absolute bounding box for EVERY work (both free works and container members) */
  workRects: Map<string, Rect>
  /** Bounding box & packed member layouts for EVERY container */
  containers: Map<string, ContainerLayout>
  /** Bounding box for EVERY canvas-placed template */
  templateRects: Map<string, Rect>
}

export function imageAspectRatio(work: Work): number {
  if (work.kind !== 'image') return DOC_CARD_W / DOC_CARD_H
  const first = work.images.find((s) => s.width && s.height) ?? work.images[0]
  if (first?.width && first?.height && first.width > 0 && first.height > 0) {
    return clamp(first.width / first.height, 0.45, 2.4)
  }
  const size = first?.meta?.size
  if (size) {
    const m = /^(\d+)x(\d+)$/.exec(size)
    if (m) {
      const w = Number(m[1])
      const h = Number(m[2])
      if (w > 0 && h > 0) return clamp(w / h, 0.45, 2.4)
    }
  }
  return 4 / 3
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/**
 * Adaptive card size on the canvas:
 * - Images adapt tightly to their real aspect ratio (no black bars or awkward cropping).
 * - Multi-slot image groups use a balanced 4:3 frame.
 * - Documents, tables, slides, charts, HTML use the standard card footprint.
 */
export function measureWorkSize(work: Work): { w: number; h: number } {
  if (work.kind !== 'image') return { w: DOC_CARD_W, h: DOC_CARD_H }
  if (work.images.length > 1) return { w: 320, h: 248 }
  const ratio = imageAspectRatio(work)
  const targetArea = 276 * 224
  let w = Math.sqrt(targetArea * ratio)
  let h = w / ratio
  if (w > 348) {
    w = 348
    h = w / ratio
  } else if (w < 184) {
    w = 184
    h = w / ratio
  }
  if (h > 348) {
    h = 348
    w = h * ratio
  } else if (h < 156) {
    h = 156
    w = h * ratio
  }
  return { w: Math.round(clamp(w, 168, 356)), h: Math.round(clamp(h, 148, 356)) }
}

/**
 * Smart Justified-Row Packing for Image Containers (mirrors Aieyra OS Workspace style):
 * Preserves each image's real aspect ratio while packing mixed landscape / portrait / square
 * images into crisp aligned rows with zero hollow voids, adapting container height automatically
 * whenever the user resizes container width.
 */
export function layoutContainer(container: ImageContainer, members: Work[]): ContainerLayout {
  const pad = CONTAINER_PAD
  const gap = CONTAINER_GAP
  const headerH = CONTAINER_HEAD_H
  const hasCustomW =
    typeof container.width === 'number' &&
    Number.isFinite(container.width) &&
    container.width >= CONTAINER_MIN_W
  const customOuterW = hasCustomW ? Math.round(clamp(container.width!, CONTAINER_MIN_W, CONTAINER_MAX_W)) : undefined
  const customInnerW = customOuterW !== undefined ? customOuterW - pad * 2 : undefined

  if (!members.length) {
    return {
      id: container.id,
      x: container.x,
      y: container.y,
      w: customOuterW ?? 324,
      h: headerH + 132,
      headerH,
      items: [],
    }
  }

  if (members.length === 1) {
    const only = members[0]
    const sz =
      customInnerW !== undefined
        ? (() => {
            const ar = imageAspectRatio(only)
            return { w: customInnerW, h: Math.round(clamp(customInnerW / ar, 120, 960)) }
          })()
        : measureWorkSize(only)
    const ix = pad
    const iy = headerH + pad
    return {
      id: container.id,
      x: container.x,
      y: container.y,
      w: sz.w + pad * 2,
      h: headerH + sz.h + pad * 2,
      headerH,
      items: [
        {
          work: only,
          x: ix,
          y: iy,
          w: sz.w,
          h: sz.h,
          absX: container.x + ix,
          absY: container.y + iy,
        },
      ],
    }
  }

  // Pick target inner width & responsive row density
  const count = members.length
  const targetInnerW = customInnerW ?? (count === 2 ? 660 : count <= 4 ? 680 : count <= 9 ? 760 : 880)
  const ratios = members.map((w) => ({ work: w, ar: imageAspectRatio(w) }))

  // Narrow width -> crisp single-column vertical flow preserving exact aspect ratios
  if (customInnerW !== undefined && targetInnerW <= 340) {
    const items: PackedItem[] = []
    let cursorY = headerH + pad
    for (const entry of ratios) {
      const h = Math.round(clamp(targetInnerW / entry.ar, 108, 520))
      items.push({
        work: entry.work,
        x: pad,
        y: cursorY,
        w: targetInnerW,
        h,
        absX: container.x + pad,
        absY: container.y + cursorY,
      })
      cursorY += h + gap
    }
    return {
      id: container.id,
      x: container.x,
      y: container.y,
      w: customOuterW!,
      h: Math.max(headerH + 100, cursorY - gap + pad),
      headerH,
      items,
    }
  }

  const maxPerRow =
    customInnerW !== undefined
      ? Math.round(clamp(Math.floor((targetInnerW + gap) / 145), 2, 7))
      : 4
  const targetRowH =
    customInnerW !== undefined
      ? Math.round(clamp(targetInnerW / Math.min(count, Math.max(2, Math.round(targetInnerW / 235))), 142, 260))
      : count <= 2
        ? 216
        : count <= 6
          ? 196
          : 178
  const minRowH = customInnerW !== undefined ? 104 : 136
  const maxRowH = customInnerW !== undefined ? Math.max(280, Math.round(targetInnerW * 0.62)) : 264

  // Partition items into rows so each row's natural width at targetRowH is close to targetInnerW
  const rows: Array<Array<{ work: Work; ar: number }>> = []
  let curRow: Array<{ work: Work; ar: number }> = []
  let curArSum = 0

  for (const entry of ratios) {
    const nextArSum = curArSum + entry.ar
    const curW = curArSum * targetRowH + Math.max(0, curRow.length - 1) * gap
    const nextW = nextArSum * targetRowH + curRow.length * gap

    if (curRow.length > 0 && nextW > targetInnerW * 1.16) {
      const curDiff = Math.abs(targetInnerW - curW)
      const nextDiff = Math.abs(targetInnerW - nextW)
      if (curDiff <= nextDiff || curRow.length >= maxPerRow) {
        rows.push(curRow)
        curRow = [entry]
        curArSum = entry.ar
        continue
      }
    }
    curRow.push(entry)
    curArSum = nextArSum
    if (curRow.length >= maxPerRow) {
      rows.push(curRow)
      curRow = []
      curArSum = 0
    }
  }
  if (curRow.length) rows.push(curRow)

  // Rebalance orphan last row (e.g., 4 items split as 3+1 -> 2+2) to avoid awkward hollow gaps
  if (rows.length >= 2) {
    const last = rows[rows.length - 1]
    const prev = rows[rows.length - 2]
    if (last.length === 1 && prev.length >= 3) {
      last.unshift(prev.pop()!)
    }
  }

  // Compute exact row widths and adaptive heights
  const items: PackedItem[] = []
  let cursorY = headerH + pad
  let maxUsedW = 0

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx]
    const arSum = row.reduce((acc, it) => acc + it.ar, 0)
    const gapsTotal = Math.max(0, row.length - 1) * gap
    const isLast = rIdx === rows.length - 1
    let rowH = (targetInnerW - gapsTotal) / Math.max(0.2, arSum)
    const justifyExact =
      !isLast || row.length >= 2 || (customInnerW !== undefined && rowH <= maxRowH)
    if (isLast && rows.length > 1 && row.length === 1 && customInnerW === undefined) {
      rowH = clamp(rowH, minRowH, Math.min(maxRowH, targetRowH * 1.18))
    } else if (isLast && rows.length > 1 && row.length === 1 && customInnerW !== undefined) {
      rowH = clamp(rowH, minRowH, Math.min(maxRowH, targetRowH * 1.45))
    } else {
      rowH = clamp(rowH, minRowH, maxRowH)
    }
    rowH = Math.round(rowH)

    let cursorX = pad
    const rowWidthTarget =
      justifyExact && customInnerW !== undefined
        ? targetInnerW
        : !isLast || row.length >= 2
          ? Math.round(arSum * rowH + gapsTotal)
          : Math.round(arSum * rowH)

    for (let i = 0; i < row.length; i++) {
      const entry = row[i]
      const isRowEnd = i === row.length - 1
      const idealW =
        justifyExact && customInnerW !== undefined
          ? Math.round(((targetInnerW - gapsTotal) * entry.ar) / Math.max(0.2, arSum))
          : Math.round(entry.ar * rowH)
      const w =
        isRowEnd && (row.length > 1 || (customInnerW !== undefined && justifyExact))
          ? Math.max(76, pad + rowWidthTarget - cursorX)
          : Math.max(76, idealW)
      items.push({
        work: entry.work,
        x: cursorX,
        y: cursorY,
        w,
        h: rowH,
        absX: container.x + cursorX,
        absY: container.y + cursorY,
      })
      cursorX += w + gap
    }
    const usedW = cursorX - gap - pad
    if (usedW > maxUsedW) maxUsedW = usedW
    cursorY += rowH + gap
  }

  const totalW = customOuterW ?? Math.max(CONTAINER_MIN_W, maxUsedW + pad * 2)
  const totalH = Math.max(headerH + 100, cursorY - gap + pad)

  return {
    id: container.id,
    x: container.x,
    y: container.y,
    w: totalW,
    h: totalH,
    headerH,
    items,
  }
}

export function computeBoardLayout(board: Board): BoardLayout {
  const workRects = new Map<string, Rect>()
  const containers = new Map<string, ContainerLayout>()
  const templateRects = new Map<string, Rect>()
  const validContainers = new Set((board.containers ?? []).map((c) => c.id))

  for (const c of board.containers ?? []) {
    const members = board.works.filter((w) => w.containerId === c.id)
    const layout = layoutContainer(c, members)
    containers.set(c.id, layout)
    for (const item of layout.items) {
      workRects.set(item.work.id, {
        x: item.absX,
        y: item.absY,
        w: item.w,
        h: item.h,
      })
    }
  }

  for (const w of board.works) {
    if (w.containerId && validContainers.has(w.containerId)) continue
    const sz = measureWorkSize(w)
    workRects.set(w.id, { x: w.x, y: w.y, w: sz.w, h: sz.h })
  }

  for (const t of board.templates ?? []) {
    if (typeof t.x === 'number' && typeof t.y === 'number') {
      templateRects.set(t.id, { x: t.x, y: t.y, w: TEMPLATE_CARD_W, h: TEMPLATE_CARD_H })
    }
  }

  return { workRects, containers, templateRects }
}

export function estimateDataUrlBytes(src?: string): number {
  if (!src) return 0
  const comma = src.indexOf(',')
  if (comma < 0) return src.length
  const b64 = src.slice(comma + 1)
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad)
}

export function formatFileBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function templateHasCanvasPos(t: PromptTemplate): boolean {
  return typeof t.x === 'number' && typeof t.y === 'number'
}
