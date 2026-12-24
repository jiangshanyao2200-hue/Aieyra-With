export type ExportImageFormat = 'png' | 'webp' | 'jpeg'
export type VisionImageDetail = 'low' | 'auto' | 'high'

export type ImportedImage = {
  src: string
  width: number
  height: number
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(Error('读取图片数据失败。'))
    reader.onerror = () => reject(Error('读取图片数据失败。'))
    reader.readAsDataURL(blob)
  })
}

export async function importImageFile(file: File): Promise<ImportedImage> {
  const mime =
    file.type ||
    (/\.png$/i.test(file.name)
      ? 'image/png'
      : /\.jpe?g$/i.test(file.name)
        ? 'image/jpeg'
        : /\.webp$/i.test(file.name)
          ? 'image/webp'
          : '')
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime) || file.size > 16 * 1024 * 1024) {
    throw Error('请选择小于 16 MB 的 PNG、JPEG 或 WebP 图片。')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const naturalW = Math.max(1, bitmap.width)
    const naturalH = Math.max(1, bitmap.height)
    // Preserve exact original pixel bytes whenever dimensions and size are already within canvas limits,
    // avoiding unnecessary lossy WebP re-encoding blur on imported artwork and screenshots.
    if (naturalW <= 2048 && naturalH <= 2048 && file.size <= 6 * 1024 * 1024) {
      const rawDataUrl = await readBlobAsDataUrl(file)
      if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(rawDataUrl)) {
        return { src: rawDataUrl, width: naturalW, height: naturalH }
      }
    }
    const k = Math.min(1, 2048 / Math.max(naturalW, naturalH))
    const width = Math.max(1, Math.round(naturalW * k))
    const height = Math.max(1, Math.round(naturalH * k))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, width, height)
    if (mime === 'image/png') {
      const png = canvas.toDataURL('image/png')
      if (decodeBase64Length(png) <= 4 * 1024 * 1024) {
        return { src: png, width, height }
      }
    }
    return {
      src: canvas.toDataURL('image/webp', 0.96),
      width,
      height,
    }
  } finally {
    bitmap.close()
  }
}

export function download(data: Blob | string, name: string) {
  const a = document.createElement('a')
  a.href = typeof data === 'string' ? data : URL.createObjectURL(data)
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  if (typeof data !== 'string') {
    setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  }
}

function decodeBase64Length(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return dataUrl.length
  const b64 = dataUrl.slice(comma + 1)
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((b64.length * 3) / 4) - pad
}

// Codex-CLI-style bounded vision image encoder for LLM context (separate from high-res edit reference).
// Keeps vision payloads small (~90-260 KB JPEG) so multi-turn multimodal loops stay fast and never blow up context.
export async function prepareVisionImage(
  src: string,
  detail: VisionImageDetail = 'auto'
): Promise<string> {
  if (!src.startsWith('data:image/')) {
    throw Error('看图需要本机图像数据，暂不支持直接发送外链。')
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return src
  }
  const profile =
    detail === 'high'
      ? { maxSide: 1536, maxBytes: 380_000, qualities: [0.86, 0.76, 0.66] }
      : detail === 'low'
        ? { maxSide: 768, maxBytes: 140_000, qualities: [0.78, 0.68, 0.56] }
        : { maxSide: 1024, maxBytes: 220_000, qualities: [0.82, 0.72, 0.62] }

  const img = new Image()
  img.src = src
  await img.decode()
  const currentBytes = decodeBase64Length(src)
  if (
    img.naturalWidth <= profile.maxSide &&
    img.naturalHeight <= profile.maxSide &&
    currentBytes <= profile.maxBytes &&
    /^data:image\/(?:png|jpeg);base64,/i.test(src)
  ) {
    return src
  }
  const scale = Math.min(1, profile.maxSide / Math.max(1, img.naturalWidth, img.naturalHeight))
  let width = Math.max(1, Math.round(img.naturalWidth * scale))
  let height = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  for (let pass = 0; pass < 3; pass++) {
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.fillStyle = '#101218'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    for (const q of profile.qualities) {
      const jpg = canvas.toDataURL('image/jpeg', q)
      if (decodeBase64Length(jpg) <= profile.maxBytes) return jpg
    }
    width = Math.max(256, Math.round(width * 0.78))
    height = Math.max(256, Math.round(height * 0.78))
  }
  return canvas.toDataURL('image/jpeg', 0.54)
}

export async function ensureOfflineDataUrl(src: string, signal?: AbortSignal): Promise<string> {
  if (src.startsWith('data:image/')) return src
  if (!/^https:\/\//i.test(src)) return ''
  const resp = await fetch(src, { signal, mode: 'cors', credentials: 'omit' })
  if (!resp.ok) return ''
  const blob = await resp.blob()
  if (!blob.size || blob.size > 24 * 1024 * 1024) return ''
  if (blob.type && !/^image\/(?:png|jpe?g|webp)$/i.test(blob.type)) return ''
  const dataUrl = await readBlobAsDataUrl(blob)
  return /^data:image\/(?:png|jpe?g|webp);base64,/i.test(dataUrl) ? dataUrl : ''
}

// Match backend studioPicture limits: <= 1.4 MB raw bytes, <= 3072px side, <= 5M pixels,
// with data URL MIME matching the encoded image bytes.
export async function normalizeReferenceImage(src: string, maxBytes = 1_280_000): Promise<string> {
  if (!src.startsWith('data:image/')) {
    throw Error('参考图需要本机图像数据，暂不支持直接发送外链。')
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return src
  }
  const img = new Image()
  img.src = src
  await img.decode()
  const safeMaxBytes = Math.max(220_000, Math.min(1_280_000, Math.floor(maxBytes)))
  const maxSide = safeMaxBytes < 450_000 ? 1280 : safeMaxBytes < 750_000 ? 1536 : 2048
  const maxPixels = maxSide * maxSide
  const currentBytes = decodeBase64Length(src)
  const fitsDims =
    img.naturalWidth <= maxSide &&
    img.naturalHeight <= maxSide &&
    img.naturalWidth * img.naturalHeight <= maxPixels
  if (fitsDims && currentBytes <= safeMaxBytes && /^data:image\/(?:png|jpeg);base64,/i.test(src)) {
    return src
  }
  const scaleSide = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
  const scalePx = Math.min(1, Math.sqrt(maxPixels / Math.max(1, img.naturalWidth * img.naturalHeight)))
  const scale = Math.min(scaleSide, scalePx)
  let width = Math.max(1, Math.round(img.naturalWidth * scale))
  let height = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  for (let pass = 0; pass < 4; pass++) {
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    const png = canvas.toDataURL('image/png')
    if (decodeBase64Length(png) <= safeMaxBytes) return png
    for (const q of [0.92, 0.85, 0.78, 0.7]) {
      const jpg = canvas.toDataURL('image/jpeg', q)
      if (decodeBase64Length(jpg) <= safeMaxBytes) return jpg
    }
    width = Math.max(256, Math.round(width * 0.75))
    height = Math.max(256, Math.round(height * 0.75))
  }
  const last = canvas.toDataURL('image/jpeg', 0.65)
  if (decodeBase64Length(last) > Math.max(Math.round(safeMaxBytes * 1.2), 1_400_000)) {
    throw Error('参考图体积过大，压缩后仍超过上传上限，请换一张更小的图片。')
  }
  return last
}

export async function measureImage(src: string): Promise<{ width: number; height: number } | undefined> {
  if (typeof Image === 'undefined' || !src) return undefined
  try {
    const img = new Image()
    img.src = src
    await img.decode()
    return { width: img.naturalWidth, height: img.naturalHeight }
  } catch {
    return undefined
  }
}

export async function exportImageBlob(src: string, format: ExportImageFormat = 'png'): Promise<Blob> {
  const img = new Image()
  img.src = src
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  c.getContext('2d')!.drawImage(img, 0, 0)
  const mime = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png'
  const quality = format === 'png' ? undefined : 0.94
  return new Promise<Blob>((ok, no) =>
    c.toBlob((b) => (b ? ok(b) : no(Error('导出图片失败。'))), mime, quality)
  )
}
