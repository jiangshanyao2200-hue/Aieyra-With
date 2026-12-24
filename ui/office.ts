import { zipSync, Unzip, UnzipInflate, strToU8, strFromU8 } from 'fflate'
import { download, exportImageBlob, importImageFile, type ExportImageFormat } from './workspace-media'
import {
  type Work,
  type Content,
  type Page,
  clean,
  documentToMarkdown,
  tableRows,
} from './works'
import { htmlPage, chartSVG } from './render-work'

export const allowed =
  '.docx,.md,.txt,.csv,.tsv,.xlsx,.pptx,.html,.htm,image/png,image/jpeg,image/webp'
export const extensions = {
  document: 'docx',
  image: 'png',
  slides: 'pptx',
  table: 'xlsx',
  html: 'html',
  chart: 'svg',
} as const
export function parseCSV(raw: string, separator = ',') {
  const rows: string[][] = []
  let row: string[] = [],
    field = '',
    quoted = false
  raw = raw.replace(/^\ufeff/, '')
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (raw[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (c === '"' && !field) quoted = true
    else if (c === separator) {
      row.push(field)
      field = ''
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && raw[i + 1] === '\n') i++
      if (field || row.length) rows.push([...row, field])
      field = ''
      row = []
    } else field += c
    if (rows.length > 5001 || row.length > 80 || field.length > 4000)
      throw Error('表格数据过大，请缩小范围。')
  }
  if (quoted) throw Error('表格中存在未结束的引号。')
  if (field || row.length) rows.push([...row, field])
  return tableRows(rows)
}
const letters = (n: number): string =>
  n > 26
    ? letters(Math.floor((n - 1) / 26)) + letters(((n - 1) % 26) + 1)
    : String.fromCharCode(64 + n)
const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
export function spreadsheet(rows: string[][]) {
  const ns = 'http://schemas.openxmlformats.org/',
    main = ns + 'spreadsheetml/2006/main',
    office = ns + 'officeDocument/2006/relationships'
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const rel = (kind: string, file: string) =>
    '<Relationships xmlns="' +
    ns +
    'package/2006/relationships"><Relationship Id="rId1" Type="' +
    office +
    '/' +
    kind +
    '" Target="' +
    file +
    '"/></Relationships>'
  const raw = rows
    .map(
      (row, i) =>
        '<row r="' +
        (i + 1) +
        '">' +
        row
          .map((v, j) => {
            const cell = '<c r="' + letters(j + 1) + (i + 1) + '"'
            // Explicit text cells keep formulas, leading zeroes and long IDs as text.
            return i && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) && v.length <= 15
              ? cell + ' t="n"><v>' + v + '</v></c>'
              : cell +
                  ' t="inlineStr"><is><t xml:space="preserve">' +
                  xml(v) +
                  '</t></is></c>'
          })
          .join('') +
        '</row>'
    )
    .join('')
  const files = {
    '[Content_Types].xml':
      '<Types xmlns="' +
      ns +
      'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
      mime +
      'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' +
      mime +
      'worksheet+xml"/></Types>',
    '_rels/.rels': rel('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml':
      '<workbook xmlns="' +
      main +
      '" xmlns:r="' +
      office +
      '"><sheets><sheet name="数据" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rel('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="' +
      main +
      '"><cols><col min="1" max="' +
      rows[0].length +
      '" width="22" customWidth="1"/></cols><sheetData>' +
      raw +
      '</sheetData></worksheet>',
  }
  const zip = zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, s]) => [
        name,
        strToU8('<?xml version="1.0" encoding="UTF-8"?>' + s),
      ])
    )
  )
  return new Blob([new Uint8Array(zip)], { type: mime + 'sheet' })
}
function textPages(source: string): Page[] {
  if (source.length > 900000)
    throw Error('请按章节导入文本，每次最多 90 万字。')
  const pages: Page[] = []
  for (const chunk of source.split(
    /(?=^#{1,3}\s+|^第[一二三四五六七八九十百千万零〇两\d]+[章回卷](?:\s|$))/mu
  )) {
    if (!chunk.trim()) continue
    const lines = chunk.trim().split(/\r?\n/)
    const title =
      lines.length > 1 && /^(?:#{1,3}\s+|第[一二三四五六七八九十百千万零〇两\d]+[章卷回](?:\s|$))/.test(lines[0])
        ? clean(lines.shift()!.replace(/^#+\s*/, ''), 180)
        : ''
    const rest = lines.join('\n')
    for (let i = 0; i < rest.length; i += 55000)
      pages.push({
        title: i ? '' : title,
        body: clean(rest.slice(i, i + 55000), 60000, true),
      })
  }
  if (!pages.length || pages.length > 200)
    throw Error('请导入 1 到 200 个章节。')
  return pages
}
function unzipBoundedXml(input: Uint8Array): Record<string, Uint8Array> {
  const maxBytes = 16 * 1024 * 1024
  let total = 0
  let overflow: Error | undefined
  const out: Record<string, Uint8Array> = {}
  const uz = new Unzip((file) => {
    if (
      overflow ||
      !/^(?:word\/document|ppt\/slides\/slide\d+|xl\/(?:sharedStrings|worksheets\/sheet\d+))\.xml$/.test(
        file.name
      )
    ) {
      return
    }
    const chunks: Uint8Array[] = []
    let fileBytes = 0
    file.ondata = (err, data, final) => {
      if (overflow) return
      if (err) {
        overflow = Error('无法解压 Office 文档。')
        return
      }
      total += data.byteLength
      fileBytes += data.byteLength
      if (total > maxBytes) {
        overflow = Error('解压后的文字内容过大。')
        file.terminate()
        return
      }
      chunks.push(data)
      if (final) {
        const merged = new Uint8Array(fileBytes)
        let offset = 0
        for (const c of chunks) {
          merged.set(c, offset)
          offset += c.byteLength
        }
        out[file.name] = merged
      }
    }
    file.start()
  })
  uz.register(UnzipInflate)
  uz.push(input, true)
  if (overflow) throw overflow
  return out
}
function officeText(input: Uint8Array, ext: string): Content {
  const files = unzipBoundedXml(input)
  const load = (path: string) => {
    if (!files[path]) throw Error('未找到可读取的 Office 正文。')
    const text = strFromU8(files[path])
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('文档格式不支持。')
    const file = new DOMParser().parseFromString(text, 'application/xml')
    if (file.querySelector('parsererror')) throw Error('无法读取 Office 文档。')
    return file
  }
  const tags = (doc: Document | Element, name: string) =>
    Array.from(doc.getElementsByTagNameNS('*', name))
  const value = (el: Element) =>
    tags(el, 't')
      .map((n) => n.textContent)
      .join('')
  if (ext === 'xlsx') {
    const shared = files['xl/sharedStrings.xml']
      ? tags(load('xl/sharedStrings.xml'), 'si').map(value)
      : []
    const sheetName =
      files['xl/worksheets/sheet1.xml']
        ? 'xl/worksheets/sheet1.xml'
        : Object.keys(files)
            .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0]
    if (!sheetName) throw Error('未找到可读取的工作表。')
    const rows = tags(load(sheetName), 'row')
      .map((r) => {
        const row: string[] = []
        for (const c of tags(r, 'c')) {
          const ref = c.getAttribute('r')?.match(/^[A-Z]+/)?.[0]
          const col = ref
            ? Array.from(ref).reduce(
                (n, x) => 26 * n + x.charCodeAt(0) - 64,
                0
              ) - 1
            : row.length
          if (col >= 80) throw Error('单表最多读取 80 列。')
          const v = tags(c, 'v')[0]?.textContent || '',
            t = c.getAttribute('t')
          row[col] =
            t === 's'
              ? (shared[Number(v)] ?? '')
              : t === 'inlineStr'
                ? value(c)
                : v
        }
        return row
      })
      .filter((r) => r.length)
    return { kind: 'table', rows: tableRows(rows) }
  }
  if (ext === 'docx')
    return {
      kind: 'document',
      subtype: 'document',
      revision: 1,
      pages: textPages(
        tags(load('word/document.xml'), 'p').map(value).join('\n')
      ),
    }
  const pages = Object.keys(files)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((path) => {
      const p = tags(load(path), 'p').map(value).filter(Boolean)
      return {
        title: clean(p.shift() || '幻灯片', 70),
        body: clean(p.join('\n') || '（无正文）', 660),
      }
    })
  if (!pages.length || pages.length > 50)
    throw Error('支持读取 1 到 50 页幻灯片。')
  return { kind: 'slides', pages }
}
export async function loadMaterial(file: File): Promise<Content> {
  if (file.size === 0) throw Error(`文件「${file.name || '未命名'}」为空，无法导入。`)
  if (file.size > 16 * 1024 * 1024) throw Error('单个文件最大 16 MB。')
  const ext = file.name.split('.').at(-1)?.toLowerCase() || ''
  if (file.type.startsWith('image/') || (!file.type && ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext))) {
    let img: { src: string; width: number; height: number }
    try {
      img = await importImageFile(file)
    } catch {
      throw Error(`无法解析图片「${file.name || '图片'}」，请确认图片未损坏。`)
    }
    return {
      kind: 'image',
      operation: 'import',
      images: [
        {
          id: crypto.randomUUID(),
          src: img.src,
          width: img.width,
          height: img.height,
          prompt: '',
          status: 'ready',
        },
      ],
    }
  }
  if (['xlsx', 'docx', 'pptx'].includes(ext))
    return officeText(new Uint8Array(await file.arrayBuffer()), ext)
  if (file.size > 4 * 1024 * 1024) throw Error('文本文件请控制在 4 MB 内。')
  const raw = await file.text()
  if (ext === 'csv' || ext === 'tsv')
    return { kind: 'table', rows: parseCSV(raw, ext === 'csv' ? ',' : '\t') }
  if (ext === 'html' || ext === 'htm')
    return { kind: 'html', html: clean(raw, 240000, true) }
  if (ext === 'md' || ext === 'txt') {
    if (!raw.trim()) throw Error(`文档「${file.name || '文档'}」内容为空，请添加正文后再导入。`)
    return {
      kind: 'document',
      subtype: /^第[一二三四五六七八九十\d]+章/m.test(raw) ? 'novel' : 'document',
      revision: 1,
      pages: textPages(raw),
    }
  }
  throw Error('支持图片（PNG/JPEG/WebP）以及 DOCX、Markdown、TXT 等文档文件。')
}
async function word(title: string, pages: Page[], novel: boolean) {
  const { Document, Packer, Paragraph, HeadingLevel, TextRun } =
    await import('docx')
  const children = [new Paragraph({ text: title, heading: HeadingLevel.TITLE })]
  for (const [i, p] of pages.entries()) {
    if (p.title)
      children.push(
        new Paragraph({
          text: p.title,
          heading: HeadingLevel.HEADING_1,
          pageBreakBefore: novel && i > 0,
        })
      )
    for (const line of p.body.split('\n'))
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: line,
              size: 24,
              font: novel ? 'SimSun' : 'Microsoft YaHei',
            }),
          ],
          spacing: { line: 380, after: 110 },
          indent: novel ? { firstLine: 480 } : undefined,
        })
      )
  }
  return Packer.toBlob(
    new Document({ title, creator: 'Aieyra with', sections: [{ children }] })
  )
}
async function slides(title: string, pages: Page[]) {
  const { default: Presentation } = await import('pptxgenjs')
  const deck = new Presentation()
  deck.layout = 'LAYOUT_WIDE'
  deck.title = title
  deck.author = 'Aieyra with'
  for (const [i, page] of pages.entries()) {
    const slide = deck.addSlide(),
      dark = i % 3 === 0,
      fg = dark ? 'F4F4F3' : '18181A',
      muted = dark ? 'C6C6CA' : '49494B'
    slide.background = { color: dark ? '171719' : 'F6F5F0' }
    const base = {
      fontFace: 'Microsoft YaHei',
      margin: 0,
      fit: 'shrink' as const,
      color: fg,
    }
    slide.addText(page.title || title, {
      ...base,
      x: 0.88,
      y: 1.08,
      w: 11.6,
      h: 1.45,
      fontSize: page.title.length > 28 ? 29 : 40,
      bold: true,
    })
    slide.addText(page.body, {
      ...base,
      x: 0.9,
      y: 2.85,
      w: page.chart ? 4.6 : 11.1,
      h: 3.95,
      fontSize: page.body.length > 170 ? 16 : 23,
      color: muted,
      valign: 'top',
      paraSpaceAfter: 12,
    })
    slide.addShape(deck.ShapeType.line, {
      x: 0.9,
      y: 0.83,
      w: 11.5,
      h: 0,
      line: { color: muted, width: 0.8 },
    })
    if (page.chart) {
      const c = page.chart
      slide.addChart(
        c.mode === 'line' ? deck.ChartType.line : deck.ChartType.bar,
        [{ name: c.unit || page.title, labels: c.labels, values: c.values }],
        {
          x: 5.95,
          y: 2.65,
          w: 6.5,
          h: 4,
          barDir: 'col',
          showLegend: false,
          chartColors: [fg],
          catAxisLabelColor: muted,
          valAxisLabelColor: muted,
          valGridLine: { color: dark ? '48484C' : 'DADADA', size: 0.6 },
          showValue: c.values.length <= 10,
          dataLabelColor: fg,
        }
      )
    }
    slide.addText(String(i + 1).padStart(2, '0') + '  /  ' + pages.length, {
      ...base,
      x: 10.8,
      y: 0.3,
      w: 1.6,
      h: 0.35,
      fontSize: 12,
      align: 'right',
    })
  }
  return (await deck.write({ outputType: 'blob' })) as Blob
}
export async function exportWork(
  w: Work,
  signal: AbortSignal,
  _tick: (s: string) => void,
  mode?: 'txt' | 'md' | ExportImageFormat,
  imageIndex = 0
) {
  signal.throwIfAborted()
  let blob: Blob
  let ext: string = extensions[w.kind]
  let resolvedSlotIdx = imageIndex
  if (w.kind === 'document' && (mode === 'txt' || mode === 'md')) {
    const text =
      mode === 'md'
        ? documentToMarkdown(w.title, w.pages)
        : [w.title, ...w.pages.flatMap((p) => [p.title, p.body])].filter(Boolean).join('\n\n')
    blob = new Blob([text], { type: mode === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' })
    ext = mode
  } else {
    switch (w.kind) {
      case 'document':
        blob = await word(w.title, w.pages, w.subtype === 'novel')
        break
      case 'slides':
        blob = await slides(w.title, w.pages)
        break
      case 'table':
        blob = spreadsheet(w.rows)
        break
      case 'chart':
        blob = new Blob([chartSVG(w)], { type: 'image/svg+xml' })
        break
      case 'html':
        blob = new Blob([htmlPage(w.html)], { type: 'text/html;charset=utf-8' })
        break
      case 'image': {
        const direct = w.images[imageIndex]
        const fallbackIdx = w.images.findIndex((s) => s.src)
        const slot = direct?.src ? direct : fallbackIdx >= 0 ? w.images[fallbackIdx] : undefined
        if (!slot?.src) throw Error('图片尚未生成完成。')
        resolvedSlotIdx = direct?.src ? imageIndex : fallbackIdx
        const fmt: ExportImageFormat = mode === 'jpeg' || mode === 'webp' ? mode : 'png'
        blob = await exportImageBlob(slot.src, fmt)
        ext = fmt
        break
      }
    }
  }
  signal.throwIfAborted()
  const rawSafe = w.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')
  const safeName =
    !rawSafe || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(rawSafe)
      ? `aieyra-${w.code.toLowerCase()}`
      : rawSafe
  const suffix = w.kind === 'image' && w.images.length > 1 ? `-${resolvedSlotIdx + 1}` : ''
  download(blob, `${safeName}${suffix}.${ext}`)
}
