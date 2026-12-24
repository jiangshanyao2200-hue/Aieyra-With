import { displayRatio } from '../../lib/display-ratio'
// The wire response is kept intact for local history, compression and stop/retry.
// Only standalone markers outside fenced Markdown affect presentation.
export interface Reading {
  parts: string[]
  report?: { title: string; body: string }
}
const markers = ['[[bubble]]', '[[report]]']
function stripTail(text: string) {
  const pos = text.lastIndexOf('\n') + 1
  const last = text.slice(pos).trimStart()
  if (
    last.length &&
    last.length < 10 &&
    markers.some((s) => s.startsWith(last))
  ) {
    return text.slice(0, pos)
  }
  return text
}
export function readReply(
  raw: string,
  live = false,
  prompt = '',
  plain = false
): Reading {
  if (plain || raw.length > 140000) return { parts: [raw] }
  const text = live ? stripTail(raw) : raw
  const parts: string[] = []
  let start = 0,
    fence = '',
    offset = 0,
    report = ''
  for (const line of text.split('\n')) {
    const clean = line.trim()
    const code = /^(?:`{3,}|~{3,})/.exec(clean)?.[0]
    if (code) {
      if (!fence) fence = code
      else if (
        fence[0] === code[0] &&
        code.length >= fence.length &&
        clean.length === code.length
      ) {
        fence = ''
      }
    } else if (!fence && markers.includes(clean)) {
      const before = text.slice(start, offset).trim()
      if (before) parts.push(before)
      start = offset + line.length + 1
      if (clean === '[[report]]') {
        report = text.slice(start).trim()
        start = text.length
        break
      }
    }
    offset += line.length + 1
  }
  const rest = text.slice(start).trim()
  if (rest) parts.push(rest)
  // A provider may return a complete Markdown document without the requested delimiter.
  if (
    !live &&
    !report &&
    parts.length === 1 &&
    /(?:报告|调研|白皮书|分析文档|research report)/iu.test(prompt) &&
    parts[0].length > 320 &&
    /^#{1,3}\s/m.test(parts[0])
  ) {
    report = parts.pop() ?? ''
  }
  const limited =
    parts.length > 4
      ? [...parts.slice(0, 3), parts.slice(3).join('\n\n')]
      : parts
  if (!report) return { parts: limited }
  const first = report.split('\n', 1)[0].trim()
  const title = (
    report.match(/^#{1,3}\s+(.{1,100})$/m)?.[1] ??
    (first.length <= 50 && !/[。！？|<>]/u.test(first) ? first : '分析报告')
  )
    .replaceAll(/[*_~#]/g, '')
    .trim()
    .slice(0, 64)
  return {
    parts: limited,
    report: { title: title || '分析报告', body: report },
  }
}

export function multiplier(value?: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return ''
  }
  return `×${displayRatio(value)}`
}
