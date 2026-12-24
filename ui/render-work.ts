import DOMPurify from 'dompurify'
import type { Content } from './works'
// Preview and downloaded HTML use exactly the same inert, self-contained markup.
export function htmlPage(raw: string) {
  const safe = DOMPurify.sanitize('<div></div>' + raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'script',
      'noscript',
      'form',
      'input',
      'select',
      'textarea',
      'button',
      'iframe',
      'object',
      'embed',
      'link',
      'base',
      'meta',
      'audio',
      'video',
      'source',
      'track',
      'template',
    ],
    FORBID_ATTR: [
      'href',
      'target',
      'src',
      'srcset',
      'action',
      'formaction',
      'poster',
      'background',
      'ping',
      'autofocus',
      'contenteditable',
    ],
    ALLOW_DATA_ATTR: false,
  })
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{font-family:system-ui;color:#171719;background:white}body{margin:0;overflow-wrap:anywhere}</style></head><body>' +
    safe +
    '</body></html>'
  )
}
const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function chartSVG(
  w: Extract<Content, { kind: 'chart' }> & { title: string }
) {
  const { values: v, labels: n } = w
  const lo = Math.min(...v, 0),
    hi = Math.max(...v, 0) || (lo === 0 ? 1 : 0)
  const x = (i: number) => 87 + ((i + 0.5) * 692) / v.length
  const y = (a: number) => 381 - (284 * (a - lo)) / (hi - lo)
  const kind = w.mode === 'line',
    bw = Math.min(66, 472 / v.length)
  const text = (
    x: number,
    y: number,
    value: string,
    anchor = 'middle',
    size = 16
  ) =>
    '<text x="' +
    x +
    '" y="' +
    y +
    '" font-size="' +
    size +
    '" text-anchor="' +
    anchor +
    '">' +
    esc(value) +
    '</text>'
  const short = (s: string, m = 10) =>
    s.length <= m ? s : s.slice(0, m - 1) + '…'
  const number = (a: number) => String(Number(a.toPrecision(4)))
  const grid = Array.from({ length: 5 }, (_, i) => {
    const a = lo + (hi - lo) * (i / 4)
    return (
      '<path stroke="#d7d7d4" d="M86 ' +
      y(a) +
      'H780"/>' +
      text(76, y(a) + 5, short(number(a), 8), 'end', 14)
    )
  }).join('')
  const line = kind
    ? '<polyline points="' +
      v.map((a, i) => x(i) + ',' + y(a)).join(' ') +
      '" fill="none" stroke="#19191b" stroke-width="4" stroke-linejoin="round"/>'
    : ''
  const bars = v
    .map((a, i) => {
      const shape = kind
        ? '<circle cx="' +
          x(i) +
          '" cy="' +
          y(a) +
          '" r="5" stroke="#fff" stroke-width="2"/>'
        : '<rect x="' +
          (x(i) - bw / 2) +
          '" y="' +
          Math.min(y(a), y(0)) +
          '" width="' +
          bw +
          '" height="' +
          Math.max(0.8, Math.abs(y(a) - y(0))) +
          '" rx="' +
          Math.min(6, bw / 3) +
          '"/>'
      return (
        '<g><title>' +
        esc(n[i] + ' ' + a + w.unit) +
        '</title>' +
        shape +
        (i % Math.ceil(v.length / 8) === 0
          ? text(x(i), 417, short(n[i], 5))
          : '') +
        (v.length <= 9
          ? text(x(i), y(a) + (a < 0 ? 18 : -10), short(number(a), 9))
          : '') +
        '</g>'
      )
    })
    .join('')
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 812 446" width="812" height="446" font-family="Segoe UI,Microsoft YaHei,sans-serif" fill="#202022"><rect width="812" height="446" fill="#f6f5f1"/>' +
    text(32, 49, short(w.title, 22), 'start', 26) +
    text(777, 48, short(w.unit), 'end', 17) +
    grid +
    line +
    bars +
    '</svg>'
  )
}
