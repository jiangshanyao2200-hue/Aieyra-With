import { getHostBridge, type BridgeCall, type BridgeReply } from '../bridge'
import { automatic } from './permissions'
import { applyEdits, bytes, diffSummary, sensitive, validPart as valid } from './project-policy'

export type Reply = BridgeReply
export type Call = BridgeCall

type Folder = FileSystemDirectoryHandle & { values: () => AsyncIterable<FileSystemHandle> }
type Picker = Window & { showDirectoryPicker?: (options: { mode: string }) => Promise<Folder> }
type BrowserCtx = { key: string; root: Folder; seen: Map<string, string> }

let selected: BrowserCtx | undefined
let generation = 0

const safe = (value: string) => !value.includes('\0') && !sensitive.test(value)

export const canChoose = () =>
  !!(getHostBridge()?.capabilities.fs || (typeof window !== 'undefined' && (window as Picker).showDirectoryPicker))

export const keyOf = (user: number, id: string) => `${user  }/${  id}`

async function textOf(entry: FileSystemFileHandle) {
  const f = await entry.getFile()
  if (f.size > bytes) throw new Error()
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await f.arrayBuffer())
  if (!safe(text)) throw new Error()
  return text
}

async function chooseBrowserFolder(key: string): Promise<Reply> {
  const opening = ++generation
  try {
    if (!window.confirm('允许当前对话读取所选项目，并把相关文件片段发送给当前模型？写入前会再次确认。')) {
      return { cancelled: true }
    }
    const root = await (window as Picker).showDirectoryPicker?.({ mode: 'readwrite' })
    if (!root) return { cancelled: true }
    if (opening !== generation || !valid(root.name)) return { cancelled: true }
    selected = { key, root, seen: new Map() }
    return { name: root.name }
  } catch {
    return { cancelled: true }
  }
}

async function browseBrowserFolder(
  dir: Folder,
  parts: string[],
  name: string,
  action: 'list' | 'find',
  rawQuery: unknown,
  current: () => void
): Promise<Reply> {
  let rootDir = dir
  for (const segment of parts) {
    current()
    rootDir = (await rootDir.getDirectoryHandle(segment)) as Folder
  }
  const query = String(rawQuery || '').toLowerCase()
  if (action === 'find' && (!query.trim() || query.length > 150)) return { error: '请提供搜索词' }
  const queue: [Folder, string][] = [[rootDir, name ? `${name  }/` : '']]
  const items: string[] = []
  let count = 0
  let size = 0
  while (queue.length) {
    current()
    const next = queue.shift()
    if (!next) break
    const [here, prefix] = next
    for await (const item of here.values()) {
      current()
      if (!valid(item.name)) continue
      if (++count > 400 || items.length >= 100 || size > 7000) return { items, partial: true }
      const itemPath = prefix + item.name
      if (itemPath.length >= 420 || itemPath.split('/').length > 24) continue
      if (action === 'list') {
        items.push(itemPath + (item.kind === 'directory' ? '/' : ''))
        size += itemPath.length
      } else if (item.kind === 'directory') {
        queue.push([item as Folder, `${itemPath  }/`])
      } else {
        try {
          const line = (await textOf(item as FileSystemFileHandle))
            .split('\n')
            .findIndex((s) => s.toLowerCase().includes(query))
          if (line >= 0 || itemPath.toLowerCase().includes(query)) {
            items.push(itemPath + (line >= 0 ? '#' + (line + 1) : ''))
            size += itemPath.length
          }
        } catch {}
      }
    }
  }
  current()
  return { items }
}

const IMAGE_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

function validImageMagic(mime: string, data: Uint8Array): boolean {
  if (data.length <= 12) return false
  if (mime === 'image/png') {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    return sig.every((b, i) => data[i] === b)
  }
  if (mime === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
  if (mime === 'image/gif') {
    const head = String.fromCharCode(...data.subarray(0, 6))
    return head === 'GIF87a' || head === 'GIF89a'
  }
  return (
    String.fromCharCode(...data.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...data.subarray(8, 12)) === 'WEBP'
  )
}

async function handleBrowserImage(ctx: BrowserCtx, parts: string[], current: () => void): Promise<Reply> {
  const leaf = parts.pop()
  const ext = leaf?.split('.').pop()?.toLowerCase() || ''
  const mime = IMAGE_MIMES[ext]
  if (!leaf || !mime) return { error: '仅支持项目中的 PNG、JPEG、GIF 和 WebP 图片' }
  let dir = ctx.root
  for (const segment of parts) {
    current()
    dir = (await dir.getDirectoryHandle(segment)) as Folder
  }
  current()
  const file = await (await dir.getFileHandle(leaf)).getFile()
  current()
  if (file.size <= 12 || file.size > 10 * 1024 * 1024) return { error: '图片须小于 10 MB' }
  const buffer = await file.arrayBuffer()
  current()
  if (!validImageMagic(mime, new Uint8Array(buffer))) return { error: '图片内容与文件类型不符' }
  return { image: buffer, mime }
}

async function handleBrowserDeliver(
  ctx: BrowserCtx,
  call: Call,
  name: string,
  parts: string[],
  current: () => void
): Promise<Reply> {
  if (parts.length !== 1 || !/\.(?:html|svg)$/i.test(name)) return { error: '请使用单个 HTML 或 SVG 文件名' }
  const dot = name.lastIndexOf('.')
  const base = name.slice(0, dot)
  const ext = name.slice(dot)
  let target = name
  for (let i = 2; i <= 20; i++) {
    current()
    try {
      await ctx.root.getFileHandle(target)
      target = `${base}-${i - 1}${ext}`
    } catch {
      break
    }
  }
  return handleBrowserFile(ctx, { ...call, action: 'write', overwrite: false }, target, [target], current)
}

async function handleBrowserFile(
  ctx: BrowserCtx,
  call: Call,
  name: string,
  parts: string[],
  current: () => void
): Promise<Reply> {
  const { action } = call
  const leaf = parts.pop()
  if (!leaf || !['write', 'read', 'edit'].includes(action)) return { error: '当前工具不可用' }
  const create = action === 'write'
  const overwrite = create && call.overwrite === true
  let next = typeof call.text === 'string' ? call.text : ''
  if (create && (!next || !safe(next) || new Blob([next]).size > bytes)) return { error: '文件内容不可用' }
  if (create && !window.confirm(`${overwrite ? '覆盖' : '创建'} ${name}\n\n${next.slice(0, 1600)}`)) return { error: '用户取消' }
  let dir = ctx.root
  for (const segment of parts) {
    current()
    dir = (await dir.getDirectoryHandle(segment, { create })) as Folder
  }
  let existed = false
  if (create) {
    try {
      await dir.getFileHandle(leaf)
      existed = true
      if (!overwrite) return { error: '文件已存在，请使用 edit 或传 overwrite:true' }
    } catch (err) {
      if ((err as Error).name !== 'NotFoundError') throw err
    }
  }
  current()
  const handle = await dir.getFileHandle(leaf, { create })
  current()
  const text = await textOf(handle)
  current()
  if (action === 'read') {
    if (ctx.seen.size >= 50) ctx.seen.clear()
    ctx.seen.set(name, text)
    const totalLines = text.split(/\r?\n/).length
    if (call.startLine !== undefined || call.endLine !== undefined) {
      const all = text.split(/\r?\n/)
      const start = Math.max(1, Math.min(all.length, Math.floor(Number(call.startLine) || 1)))
      const end = Math.max(start, Math.min(all.length, Math.floor(Number(call.endLine) || start + 199)))
      let slice = ''
      let lastLine = start - 1
      for (let ln = start; ln <= end; ln++) {
        const row = `${ln}: ${all[ln - 1]}\n`
        if (slice.length + row.length > 10000 && slice.length > 0) break
        slice += row
        lastLine = ln
      }
      return {
        text: slice.replace(/\n$/, ''),
        next: lastLine < all.length ? lastLine + 1 : null,
        startLine: start,
        endLine: lastLine,
        lines: totalLines,
      }
    }
    const offset = Math.max(0, Number(call.offset) || 0)
    return { text: text.slice(offset, offset + 8000), next: text.length > offset + 8000 ? offset + 8000 : null, lines: totalLines }
  }
  let diff = create && existed ? diffSummary(text, next) : undefined
  if (!create) {
    let hunks: { before: string; after: string }[] | undefined
    if (Array.isArray(call.edits) && call.edits.length) {
      hunks = call.edits as { before: string; after: string }[]
    } else if (typeof call.before === 'string' && typeof call.after === 'string') {
      hunks = [{ before: call.before, after: call.after }]
    }
    const change = hunks ? applyEdits(text, hunks) : undefined
    if (!change || ctx.seen.get(name) !== text) return { error: '内容已变化或替换片段不唯一，请重新读取' }
    next = change.next
    diff = change.diff
    if (!safe(next) || new Blob([next]).size > bytes) return { error: '文件内容不可用' }
    if (!window.confirm(`修改 ${name}\n\n− ${change.before.slice(0, 600)}\n+ ${change.after.slice(0, 900)}`)) {
      return { error: '用户取消' }
    }
  }
  if ((create && !overwrite && text) || text !== (await textOf(handle)) || selected !== ctx) return { error: '文件或项目已变化' }
  current()
  const writable = await handle.createWritable()
  try {
    current()
    await writable.write(next)
    current()
    await writable.close()
  } catch (e) {
    await writable.abort().catch(() => {})
    throw e
  }
  if ((await textOf(handle)) !== next) return { error: '保存后回读不一致' }
  ctx.seen.set(name, next)
  return {
    saved: name,
    path: name,
    readBack: true,
    bytes: new Blob([next]).size,
    lines: next.split(/\r?\n/).length,
    ...(diff ? { diff } : {}),
  }
}

export async function project(key: string, call: Call): Promise<Reply> {
  const bridge = getHostBridge()
  if (bridge?.project) {
    return (await bridge.project(key, { ...call, automatic: automatic(key) })) ?? { error: '本机连接已失效' }
  }
  const { action } = call
  if (action === 'forget') {
    generation++
    selected = undefined
    return {}
  }
  if (action === 'status') return { name: selected?.key === key ? selected.root.name : '' }
  if (action === 'stop') {
    if (key === selected?.key) generation++
    return {}
  }
  if (action === 'choose') return chooseBrowserFolder(key)
  const ctx = selected
  if (!ctx || key !== ctx.key) return { error: '请先选择项目' }
  const started = generation
  const current = () => {
    if (ctx !== selected || generation !== started) throw new Error('项目操作已停止')
  }
  const name = String(call.path ?? '').replace(/^\.$/, '')
  const parts = name ? name.split('/') : []
  if (name.length >= 420 || !parts.every(valid) || parts.length > 24) return { error: '路径不可用' }
  try {
    if (action === 'list' || action === 'find') {
      return await browseBrowserFolder(ctx.root, parts, name, action, call.query, current)
    }
    if (action === 'preview') return { error: '离线预览仅在桌面程序内可用' }
    if (action === 'view_image') {
      return await handleBrowserImage(ctx, [...parts], current)
    }
    if (action === 'deliver') {
      return await handleBrowserDeliver(ctx, call, name, [...parts], current)
    }
    return await handleBrowserFile(ctx, call, name, parts, current)
  } catch {
    return {
      error: selected !== ctx || started !== generation ? '项目操作已停止' : '请检查文件类型、项目授权和路径',
    }
  }
}
