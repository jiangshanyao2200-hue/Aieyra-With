import { reference, withFile, type Attachment } from './attachments'
import type { Thread, Turn } from './session'

export function letters(n: number) {
  let code = ''
  do {
    code = String.fromCharCode(65 + (n % 26)) + code
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return code
}
export const itemName = (a: Attachment) =>
  a.kind === 'photo' ? a.label : a.name
export const itemText = (a: Attachment) =>
  a.kind === 'photo' ? a.url : a.content
export function put(t: Thread, prev: Attachment[], items: Attachment[]) {
  const out = [...prev]
  let i = t.nextAsset ?? 0
  for (const a of items) {
    if (a.code && out.some((b) => b.code === a.code)) continue
    while (out.some((b) => b.code === letters(i))) i++
    out.push({ ...a, code: a.code || letters(i++) })
  }
  if (out.length > 4) throw new Error('一次最多 4 份素材，分两次发吧。')
  if (
    out.reduce(
      (n, a) =>
        n + (a.kind === 'text' ? (a.blob?.size ?? a.content.length) : 0),
      0
    ) >
    12 * 1024 * 1024
  ) {
    throw new Error('这批文档超过 12 MB，分两次发吧。')
  }
  return out
}
export function nextAsset(t: Thread, items: Attachment[]) {
  let i = t.nextAsset ?? 0
  for (const a of items) {
    if (a.code && /^[A-Z]{1,6}$/.test(a.code)) {
      const n = [...a.code].reduce((x, v) => x * 26 + v.charCodeAt(0) - 64, 0)
      i = Math.max(i, n)
    }
  }
  return i
}
export function photoID(t: Thread, items: Attachment[]) {
  let n = 1
  const base =
    items.find((a) => a.kind === 'photo')?.code?.replace(/\d+$/, '') || 'A'
  for (const a of t.turns) {
    if (a.pictureCode?.replace(/\d+$/, '') === base) {
      n = Math.max(n, Number(a.pictureCode.slice(base.length)) + 1)
    }
  }
  return base + n
}
export function fromTurn(turn: Turn, code: string): Attachment | undefined {
  if (turn.pictureCode === code && turn.picture?.startsWith('data:image/')) {
    return { kind: 'photo', url: turn.picture, label: `生成图 ${code}`, code }
  }
  if (turn.revision?.file.code === code) return turn.revision.file
  return turn.items?.find((a) => a.code === code)
}
export function spoken(t: Thread, items: Attachment[], prompt: string) {
  const q = prompt.normalize('NFKC')
  if (!q || q.length > 1500) return items
  const explicitOnly = /维生素|单元格|表格[中里]|[A-Za-z]\d+[:：][A-Za-z]\d+/.test(q)
  const selected = [...items]
  const codes = new Set<string>()
  for (const m of q.matchAll(
    /(?:^|[^A-Za-z0-9])([A-Za-z]{1,3}\d{0,4})(?=$|[^A-Za-z0-9])/g
  )) {
    const code = m[1].toUpperCase()
    const before = q.slice(0, (m.index ?? 0) + m[0].length - m[1].length)
    if (explicitOnly && !before.endsWith('@')) continue
    if (/[a-zA-Z0-9_.+-]@$/.test(before) || /(?:不要|别|无需|禁止)(?:再)?(?:发送|传|引用|附上|使用|读取|看)\s*@?$/u.test(before)) continue
    if (
      !/(?:[图照附件稿片用把将给在从向到套入和与对看选取或按@据、])\s*$/.test(
        before
      ) &&
      !/^[的图照稿和与上里中]/.test(q.slice((m.index ?? 0) + m[0].length))
    ) {
      continue
    }
    codes.add(code)
  }
  if (codes.size > 4) return items
  for (let i = t.turns.length - 1; i >= 0 && codes.size; i--) {
    for (const code of codes) {
      if (selected.some((a) => a.code === code)) {
        codes.delete(code)
        continue
      }
      const a = fromTurn(t.turns[i], code)
      if (a) {
        selected.push(a)
        codes.delete(code)
      }
    }
  }
  return selected
}
export function attachText(q: string, items: Attachment[]) {
  if (!items.length) return q
  const docs = items.filter((a) => a.kind === 'text')
  const photos = items.filter((a) => a.kind === 'photo')
  const lines = [
    photos.length
      ? `图片按发送顺序编号 ${photos.map((a) => a.code).join('、')}`
      : '',
    ...docs.map((a) => withFile(`资料 ${a.code} ${JSON.stringify(a.name)}`, a)),
  ]
  return [q, ...lines.filter(Boolean)].join('\n\n')
}
export async function packPictures(items: Attachment[], size = 1620000, edge?: number) {
  const photos = items.filter((a) => a.kind === 'photo')
  const cap = Math.floor(size / photos.length)
  const urls: string[] = []
  for (const a of photos) {
    if (a.url.length <= cap && (!edge || (a.edge ?? Infinity) <= edge)) urls.push(a.url)
    else {
      const small = await reference(a.url, cap, edge)
      if (small.kind !== 'photo') throw new Error('读取参考图失败。')
      urls.push(small.url)
    }
  }
  return urls
}
