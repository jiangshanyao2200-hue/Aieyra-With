import { attachment, type Attachment } from '../attachments'
import { getHostBridge } from '../bridge'
import { offline } from '../companion'
import { containsCredential } from '../intents'
import type { Progress } from '../progress'
import { pageUrl } from '../provider-web'
import { project } from './project'

export function publicQuery(text: string) {
  const query = text
    .replace(/^(?:search the web|look up online|browse the web|web[ _-]?search|请你?|帮我|麻烦|先|联网|网上|上网|查一下|搜一下|搜索|查找|检索|\s)+/iu, '')
    .trim()
  if (
    !query ||
    containsCredential(text) ||
    offline(text) ||
    query.length > 260 ||
    /(?:密码|密钥|身份证|银行卡|令牌|私钥|验证码|本地文件|附件|账户|账号|[a-z]+:\/\/|[/\\]Users[/\\]|\.\.[/\\])|[\r\n]|https?:\/\/|\S+@\S+|[a-z]:\\|\d{11}/iu.test(
      query
    )
  ) {
    throw new Error('请提供一条不含私密信息的简短公开检索词。')
  }
  return query
}

export async function lookup(text: string, task: Progress, signal: AbortSignal) {
  const query = publicQuery(text)
  const bridge = getHostBridge()
  if (!bridge?.publicSearch) throw new Error('当前环境没有本机搜索。')
  signal.throwIfAborted()
  task.note('正在搜索')
  task.query(query)
  const id = crypto.randomUUID()
  let raw: string
  const abort = () => {
    void bridge.cancelSearch?.(id).catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    raw = await bridge.publicSearch(query, id)
  } finally {
    signal.removeEventListener('abort', abort)
  }
  signal.throwIfAborted()
  const doc = new DOMParser().parseFromString(raw, 'application/xml')
  const rows = [...doc.querySelectorAll('channel > item')]
    .slice(0, 6)
    .flatMap((item) => {
      const link = item.querySelector('link')?.textContent?.trim()
      const url = pageUrl(link)
      const title = item.querySelector('title')?.textContent?.slice(0, 140)
      const snippet = item.querySelector('description')?.textContent?.slice(0, 460) || title || ''
      if (!url || !snippet || containsCredential(snippet) || containsCredential(title ?? '')) return []
      return [{ url, title, snippet }]
    })
  if (!rows.length) throw new Error('未获得可核实的公开搜索结果，请换个检索词。')
  task.found(rows.map((x) => x.url))
  task.note('整理来源')
  return rows
}

export async function readText(photo: string) {
  const opticalText = getHostBridge()?.opticalText
  if (!opticalText) return ''
  const bitmap = await createImageBitmap(await (await fetch(photo)).blob())
  try {
    const pixels = bitmap.width * bitmap.height
    let scale = pixels > 12000000 ? Math.sqrt(12000000 / pixels) : 1
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建图像画布。')
    for (const quality of [0.94, 0.82, 0.7]) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const url = canvas.toDataURL('image/jpeg', quality)
      if (url.length <= 4000000) return await opticalText(url)
      scale *= 0.75
    }
    return ''
  } finally {
    bitmap.close()
  }
}

// Binary project images are decoded and normalized like chat attachments.
// The caller sends only the pixels to a visual model. The audit trail gets a text receipt.
export async function viewImage(
  scope: string,
  filePath: string,
  vision: boolean,
  task: Progress,
  signal: AbortSignal,
  defaultHome = false
) {
  signal.throwIfAborted()
  const file = await project(scope, { action: 'view_image', path: filePath, defaultHome })
  signal.throwIfAborted()
  if (file.error) throw new Error(file.error)
  let rawBytes: ArrayBuffer | undefined
  if (file.image instanceof ArrayBuffer) {
    rawBytes = file.image
  } else if (typeof file.imageBase64 === 'string' && file.imageBase64) {
    const bin = atob(file.imageBase64)
    const buf = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i)
    rawBytes = buf.buffer
  }
  if (!rawBytes || typeof file.mime !== 'string') throw new Error('未收到项目图片。')
  const photo = await attachment(
    new File([rawBytes], filePath.split(/[\\/]/).pop() || 'image', { type: file.mime }),
    true
  )
  signal.throwIfAborted()
  if (photo.kind !== 'photo') throw new Error('无法显示图片。')
  if (vision) return { photo }
  task.note('正在识别文字')
  const text = await readText(photo.url)
  signal.throwIfAborted()
  if (!text || containsCredential(text)) throw new Error('没有识别出可安全使用的文字，请换用支持识图的模型。')
  return { text }
}

export type StitchedResult = {
  photo: Attachment
  layout: string
  tiles: { index: number; label: string; width: number; height: number }[]
}

function chooseTileGrid(bitmaps: ImageBitmap[]): { cols: number; rows: number } {
  if (bitmaps.length <= 1) return { cols: 1, rows: 1 }
  if (bitmaps.length === 2) {
    const bothWide = bitmaps.every((b) => b.width / Math.max(1, b.height) >= 1.35)
    return bothWide ? { cols: 1, rows: 2 } : { cols: 2, rows: 1 }
  }
  return { cols: 2, rows: Math.ceil(bitmaps.length / 2) }
}

// Stitch 2..4 visual screenshots into one labeled contact sheet (Codex-style),
// preserving original pixel dimensions in each cell header while slashing vision token cost.
export async function stitchImages(
  entries: { photo: Attachment; label: string }[],
  detail: 'auto' | 'low' | 'high' = 'auto'
): Promise<StitchedResult | undefined> {
  if (entries.length < 2 || typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return undefined
  }
  const bitmaps: ImageBitmap[] = []
  try {
    for (const item of entries) {
      if (item.photo.kind !== 'photo') return undefined
      const blob = await (await fetch(item.photo.url)).blob()
      bitmaps.push(await createImageBitmap(blob))
    }
    const { cols, rows } = chooseTileGrid(bitmaps)
    let maxEdge = 1600
    if (detail === 'high') maxEdge = 2048
    else if (detail === 'low') maxEdge = 1024
    const pad = 12
    const headerH = 28
    const cellW = Math.floor((maxEdge - pad * (cols + 1)) / cols)
    const cellH = Math.floor((maxEdge - pad * (rows + 1)) / rows) - headerH
    const actualCellW = Math.max(240, cellW)
    const actualCellH = Math.max(180, cellH)
    const canvas = document.createElement('canvas')
    canvas.width = cols * actualCellW + pad * (cols + 1)
    canvas.height = rows * (actualCellH + headerH) + pad * (rows + 1)
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    ctx.fillStyle = '#111216'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    const tiles: StitchedResult['tiles'] = []
    bitmaps.forEach((bmp, i) => {
      const col = i % cols
      const row = Math.floor(i / cols)
      const x = pad + col * (actualCellW + pad)
      const y = pad + row * (actualCellH + headerH + pad)
      const shortName = entries[i].label.split(/[\\/]/).pop() || `image-${i + 1}`
      const caption = `[${i + 1}] ${shortName} (${bmp.width}x${bmp.height})`
      tiles.push({ index: i + 1, label: shortName, width: bmp.width, height: bmp.height })

      ctx.fillStyle = '#1b1d24'
      ctx.fillRect(x, y, actualCellW, headerH)
      ctx.strokeStyle = '#ffffff24'
      ctx.lineWidth = 1
      ctx.strokeRect(x + 0.5, y + 0.5, actualCellW - 1, actualCellH + headerH - 1)
      ctx.fillStyle = '#e8e8ee'
      ctx.font = '600 13px system-ui, -apple-system, sans-serif'
      ctx.textBaseline = 'middle'
      ctx.fillText(caption.slice(0, 56), x + 8, y + headerH / 2)

      const scale = Math.min(actualCellW / Math.max(1, bmp.width), actualCellH / Math.max(1, bmp.height), 1)
      const drawW = Math.max(1, Math.round(bmp.width * scale))
      const drawH = Math.max(1, Math.round(bmp.height * scale))
      const dx = x + Math.floor((actualCellW - drawW) / 2)
      const dy = y + headerH + Math.floor((actualCellH - drawH) / 2)
      ctx.fillStyle = '#090a0d'
      ctx.fillRect(x + 1, y + headerH, actualCellW - 2, actualCellH - 1)
      ctx.drawImage(bmp, dx, dy, drawW, drawH)
    })

    let url = ''
    for (const quality of [0.86, 0.76, 0.65]) {
      const candidate = canvas.toDataURL('image/jpeg', quality)
      url = candidate
      if (candidate.length <= 950000) break
    }
    if (!url.startsWith('data:image/')) return undefined
    const edge = Math.max(canvas.width, canvas.height)
    return {
      photo: { kind: 'photo', url, label: `拼接对比图 (${entries.length}张)`, edge },
      layout: `${cols}x${rows}`,
      tiles,
    }
  } finally {
    for (const bmp of bitmaps) bmp.close()
  }
}
