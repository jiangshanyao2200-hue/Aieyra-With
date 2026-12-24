import { exportImageBlob } from '../workspace-media'
import { workFeedback, type Board, type ImageContainer, type Work } from '../works'
import { topLevelWorks } from './board-ops'
import { computeBoardLayout } from './canvas-layout'

export type ImageDigest = {
  code: string
  title: string
  size?: string
  count?: number
  container?: string
  grade?: string
  comment?: string
  prompt?: string
}

export function buildImageDigest(work: Work, container?: ImageContainer, slotIndex = 0): ImageDigest {
  if (work.kind !== 'image') {
    return { code: work.code, title: work.title }
  }
  const slot = work.images[slotIndex] ?? work.images.find((s) => s.src) ?? work.images[0]
  const fb = workFeedback(work, slotIndex)
  const size =
    slot?.width && slot?.height
      ? `${slot.width}x${slot.height}`
      : slot?.meta?.size || undefined
  const prompt = (slot?.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  return {
    code: work.code,
    title: work.title,
    ...(size ? { size } : {}),
    ...(work.images.length > 1 ? { count: work.images.length } : {}),
    ...(container ? { container: container.code } : {}),
    ...(fb?.grade ? { grade: fb.grade } : {}),
    ...(fb?.comment ? { comment: fb.comment.replace(/\s+/g, ' ').trim().slice(0, 80) } : {}),
    ...(prompt ? { prompt } : {}),
  }
}

export function formatImageDigestLine(digest: ImageDigest): string {
  const parts: string[] = [`${digest.code}「${digest.title}」`]
  if (digest.size) parts.push(digest.size)
  if (digest.count && digest.count > 1) parts.push(`${digest.count}张`)
  if (digest.container) parts.push(`容器:${digest.container}`)
  if (digest.grade || digest.comment) {
    const fb = [digest.grade ? `评级${digest.grade}` : '', digest.comment ? `评语:${digest.comment}` : '']
      .filter(Boolean)
      .join(' ')
    parts.push(fb)
  }
  if (digest.prompt) parts.push(`画面:${digest.prompt}`)
  return `- ${parts.join(' · ')}`
}

export async function copyImageToClipboard(src: string): Promise<void> {
  if (!src || typeof navigator === 'undefined' || !navigator.clipboard?.write) {
    throw Error('当前环境不支持直接复制图片，请改用导出保存。')
  }
  const pngBlob = await exportImageBlob(src, 'png')
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
}

async function decodeImage(src: string): Promise<HTMLImageElement | undefined> {
  if (!src || typeof Image === 'undefined') return undefined
  try {
    const img = new Image()
    img.src = src
    await img.decode()
    return img
  } catch {
    return undefined
  }
}

export type SheetItem = {
  code: string
  title?: string
  src: string
  grade?: string
  score?: number
}

export async function makeAnnotatedContactSheet(
  sources: SheetItem[],
  signal: AbortSignal
): Promise<string | undefined> {
  const items = sources.filter((item) => item.src).slice(0, 12)
  if (!items.length || typeof document === 'undefined') return undefined
  const cols = items.length <= 2 ? items.length : items.length <= 6 ? 3 : 4
  const cellW = cols >= 4 ? 264 : 320
  const cellH = cols >= 4 ? 204 : 236
  const sheet = document.createElement('canvas')
  sheet.width = cols * cellW
  sheet.height = Math.ceil(items.length / cols) * cellH
  const ctx = sheet.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = '#121215'
  ctx.fillRect(0, 0, sheet.width, sheet.height)
  let drawn = 0
  for (const [i, item] of items.entries()) {
    signal.throwIfAborted()
    const x = (i % cols) * cellW
    const y = Math.floor(i / cols) * cellH
    ctx.fillStyle = '#1c1c21'
    ctx.fillRect(x + 6, y + 6, cellW - 12, cellH - 12)
    const img = await decodeImage(item.src)
    if (img) {
      const boxW = cellW - 22
      const boxH = cellH - 52
      const k = Math.min(boxW / img.width, boxH / img.height)
      ctx.drawImage(
        img,
        x + 11 + (boxW - img.width * k) / 2,
        y + 11 + (boxH - img.height * k) / 2,
        img.width * k,
        img.height * k
      )
      drawn++
    }
    const badge = item.grade || ''
    ctx.fillStyle = '#f4f4f6'
    ctx.font = '600 12px system-ui,sans-serif'
    const label = `${item.code}${item.title ? ` · ${item.title.slice(0, 11)}` : ''}`
    ctx.fillText(label, x + 11, y + cellH - 16)
    if (badge) {
      ctx.fillStyle = '#f6d186'
      ctx.font = '600 12px system-ui,sans-serif'
      ctx.fillText(badge, x + cellW - 44, y + cellH - 16)
    }
  }
  return drawn ? sheet.toDataURL('image/jpeg', 0.8) : undefined
}

export async function renderCanvasOverview(
  board: Board,
  signal: AbortSignal
): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined
  const containers = board.containers ?? []
  const freeWorks = topLevelWorks(board)
  const layout = computeBoardLayout(board)
  const boxes = [
    ...Array.from(layout.containers.values()),
    ...freeWorks.map((w) => layout.workRects.get(w.id)!).filter(Boolean),
  ]
  if (!boxes.length) return undefined

  const W = 1024
  const H = 640
  const pad = 40
  const minX = Math.min(...boxes.map((b) => b.x))
  const minY = Math.min(...boxes.map((b) => b.y))
  const maxX = Math.max(...boxes.map((b) => b.x + b.w))
  const maxY = Math.max(...boxes.map((b) => b.y + b.h))
  const spanW = Math.max(200, maxX - minX)
  const spanH = Math.max(160, maxY - minY)
  const scale = Math.min((W - pad * 2) / spanW, (H - pad * 2) / spanH, 1)
  const ox = (W - spanW * scale) / 2 - minX * scale
  const oy = (H - spanH * scale) / 2 - minY * scale
  const toX = (x: number) => ox + x * scale
  const toY = (y: number) => oy + y * scale

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = '#0e0e11'
  ctx.fillRect(0, 0, W, H)

  // Draw provenance lines across ALL works (including works inside containers!)
  ctx.strokeStyle = 'rgba(142,205,255,0.48)'
  ctx.lineWidth = 2
  for (const w of board.works) {
    const tRect = layout.workRects.get(w.id)
    if (!tRect) continue
    for (const sid of w.sourceIds ?? []) {
      const sRect = layout.workRects.get(sid)
      if (!sRect) continue
      const sx = toX(sRect.x + sRect.w)
      const sy = toY(sRect.y + sRect.h / 2)
      const tx = toX(tRect.x)
      const ty = toY(tRect.y + tRect.h / 2)
      ctx.beginPath()
      ctx.moveTo(sx, sy)
      const dx = Math.max(24, Math.abs(tx - sx) * 0.42)
      ctx.bezierCurveTo(sx + dx, sy, tx - dx, ty, tx, ty)
      ctx.stroke()
    }
  }

  for (const c of containers) {
    signal.throwIfAborted()
    const cr = layout.containers.get(c.id)
    if (!cr) continue
    const x = toX(cr.x)
    const y = toY(cr.y)
    const rw = cr.w * scale
    const rh = cr.h * scale
    ctx.fillStyle = 'rgba(26,30,42,0.88)'
    ctx.strokeStyle = 'rgba(168,192,255,0.48)'
    ctx.lineWidth = 1.8
    ctx.fillRect(x, y, rw, rh)
    ctx.strokeRect(x, y, rw, rh)
    ctx.fillStyle = '#e7ecff'
    ctx.font = '600 12px system-ui,sans-serif'
    ctx.fillText(`${c.code} ${c.title.slice(0, 18)} (${cr.items.length})`, x + 8, y + Math.max(14, cr.headerH * scale * 0.68))
    for (const item of cr.items) {
      const ix = toX(item.absX)
      const iy = toY(item.absY)
      const iw = Math.max(6, item.w * scale)
      const ih = Math.max(6, item.h * scale)
      ctx.fillStyle = '#14151c'
      ctx.fillRect(ix, iy, iw, ih)
      if (item.work.kind === 'image' && item.work.images[0]?.src) {
        const img = await decodeImage(item.work.images[0].src)
        if (img) ctx.drawImage(img, ix, iy, iw, ih)
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.28)'
      ctx.lineWidth = 1
      ctx.strokeRect(ix, iy, iw, ih)
      ctx.fillStyle = 'rgba(14,16,22,0.78)'
      ctx.fillRect(ix + 3, iy + 3, Math.min(iw - 6, 48), 15)
      ctx.fillStyle = '#f4f6ff'
      ctx.font = '600 10px system-ui,sans-serif'
      ctx.fillText(item.work.code, ix + 6, iy + 14)
    }
  }

  for (const w of freeWorks) {
    signal.throwIfAborted()
    const wr = layout.workRects.get(w.id)
    if (!wr) continue
    const x = toX(wr.x)
    const y = toY(wr.y)
    const rw = wr.w * scale
    const rh = wr.h * scale
    ctx.fillStyle = '#1d1d21'
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'
    ctx.lineWidth = 1.5
    ctx.fillRect(x, y, rw, rh)
    ctx.strokeRect(x, y, rw, rh)
    if (w.kind === 'image' && w.images[0]?.src) {
      const img = await decodeImage(w.images[0].src)
      if (img) ctx.drawImage(img, x, y, Math.max(8, rw), Math.max(8, rh))
    }
    const fb = workFeedback(w)
    ctx.fillStyle = 'rgba(14,16,22,0.78)'
    ctx.fillRect(x + 4, y + 4, Math.min(rw - 8, 128), 18)
    ctx.fillStyle = '#f4f4f6'
    ctx.font = '600 11px system-ui,sans-serif'
    ctx.fillText(`${w.code} ${w.title.slice(0, 10)}${fb?.grade ? ` [${fb.grade}]` : ''}`, x + 8, y + 17)
  }

  ctx.fillStyle = 'rgba(255,255,255,0.65)'
  ctx.font = '500 12px system-ui,sans-serif'
  ctx.fillText(
    `画布总览 · 容器 ${containers.length} 个 · 作品 ${board.works.length} 件 · 回收站 ${(board.trash ?? []).length} 件`,
    16,
    24
  )
  return canvas.toDataURL('image/jpeg', 0.78)
}
